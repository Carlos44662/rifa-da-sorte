-- =====================================================================
-- SISTEMA DE RIFAS — estrutura do banco (Supabase / PostgreSQL)
-- Várias rifas ao mesmo tempo, números aleatórios, pagamento Pix (Mercado Pago)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. ADMINISTRADORES
-- ---------------------------------------------------------------------
create table public.admins (
  user_id   uuid primary key references auth.users(id) on delete cascade,
  criado_em timestamptz not null default now()
);

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- ---------------------------------------------------------------------
-- 2. RIFAS (tudo que você edita pelo painel)
-- ---------------------------------------------------------------------
create table public.rifas (
  id               uuid primary key default gen_random_uuid(),
  slug             text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  titulo           text not null check (char_length(titulo) between 3 and 120),
  subtitulo        text not null default '',
  imagem_url       text,
  total_numeros    int  not null check (total_numeros between 10 and 1000000),
  comeca_em_zero   boolean not null default true,      -- true: 00000..49999 | false: 00001..50000
  valor_numero     numeric(10,2) not null check (valor_numero >= 0.01),
  compra_minima    int  not null default 1 check (compra_minima >= 1),
  compra_maxima    int  not null default 10000 check (compra_maxima >= compra_minima),
  minutos_reserva  int  not null default 30 check (minutos_reserva between 30 and 1440), -- Pix do MP exige mínimo de 30 min
  status           text not null default 'rascunho'
                   check (status in ('rascunho','ativa','pausada','encerrada')),
  data_sorteio     date,
  autorizacao      text,                                -- nº do certificado/autorização do sorteio
  mostrar_ranking  boolean not null default false,     -- mostra o top compradores na página pública
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 3. PEDIDOS (cada compra = um Pix)
-- ---------------------------------------------------------------------
create table public.pedidos (
  id              uuid primary key default gen_random_uuid(),
  rifa_id         uuid not null references public.rifas(id) on delete restrict,
  nome            text not null check (char_length(nome) between 3 and 80),
  telefone        text not null check (telefone ~ '^[0-9]{10,11}$'),
  email           text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  quantidade      int  not null check (quantidade > 0),
  valor_unitario  numeric(10,2) not null,
  valor_total     numeric(12,2) not null,
  status          text not null default 'pendente'
                  check (status in ('pendente','pago','expirado','cancelado','pago_sem_numeros')),
  mp_payment_id   text unique,
  pix_copia_cola  text,
  pix_qr_base64   text,
  expira_em       timestamptz not null,
  pago_em         timestamptz,
  criado_em       timestamptz not null default now()
);
create index pedidos_rifa_status_idx on public.pedidos (rifa_id, status);
create index pedidos_telefone_idx    on public.pedidos (telefone);

-- ---------------------------------------------------------------------
-- 4. NÚMEROS OCUPADOS (só guarda os reservados/vendidos; o resto está livre)
-- ---------------------------------------------------------------------
create table public.numeros (
  rifa_id   uuid not null references public.rifas(id) on delete cascade,
  numero    int  not null,
  pedido_id uuid not null references public.pedidos(id) on delete cascade,
  primary key (rifa_id, numero)
);
create index numeros_pedido_idx on public.numeros (pedido_id);

-- ---------------------------------------------------------------------
-- 5. REGRAS DE EDIÇÃO DA RIFA
-- ---------------------------------------------------------------------
create or replace function public._rifa_validar_edicao()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_maior int;
begin
  new.atualizado_em := now();
  if tg_op = 'UPDATE' then
    if new.comeca_em_zero <> old.comeca_em_zero
       and exists (select 1 from numeros where rifa_id = new.id) then
      raise exception 'Não é possível mudar a numeração inicial depois que números foram reservados ou vendidos.';
    end if;
    if new.total_numeros < old.total_numeros then
      select max(numero) into v_maior from numeros where rifa_id = new.id;
      if v_maior is not null
         and v_maior > (case when new.comeca_em_zero then 0 else 1 end) + new.total_numeros - 1 then
        raise exception 'Não dá para reduzir para % números: o número % já foi reservado/vendido.', new.total_numeros, v_maior;
      end if;
    end if;
  end if;
  return new;
end $$;

create trigger rifas_validar_edicao
before insert or update on public.rifas
for each row execute function public._rifa_validar_edicao();

-- ---------------------------------------------------------------------
-- 6. FUNÇÕES INTERNAS
-- ---------------------------------------------------------------------

-- Libera números de pedidos pendentes que passaram do prazo (+2 min de tolerância)
create or replace function public._expirar_pedidos(p_rifa uuid)
returns void language sql security definer set search_path = public as $$
  with exp as (
    update pedidos set status = 'expirado'
     where rifa_id = p_rifa and status = 'pendente'
       and expira_em < now() - interval '2 minutes'
    returning id
  )
  delete from numeros where pedido_id in (select id from exp);
$$;

-- Sorteia p_qtd números livres para o pedido. Retorna quantos conseguiu.
-- Precisa ser chamada com a rifa travada (FOR UPDATE).
create or replace function public._alocar_numeros(p_rifa uuid, p_pedido uuid, p_qtd int)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_total   int;
  v_base    int;
  v_faltam  int := p_qtd;
  v_ins     int;
  v_tent    int := 0;
begin
  select total_numeros, case when comeca_em_zero then 0 else 1 end
    into v_total, v_base from rifas where id = p_rifa;

  -- Tentativas aleatórias rápidas (ótimo enquanto a rifa tem muitos números livres)
  while v_faltam > 0 and v_tent < 8 loop
    insert into numeros (rifa_id, numero, pedido_id)
    select p_rifa, n, p_pedido
      from (select distinct (v_base + floor(random() * v_total))::int as n
              from generate_series(1, v_faltam * 2 + 10)) c
     limit v_faltam
    on conflict do nothing;
    get diagnostics v_ins = row_count;
    v_faltam := v_faltam - v_ins;
    v_tent := v_tent + 1;
  end loop;

  -- Quando a rifa está quase cheia: escolhe entre os que realmente sobraram
  if v_faltam > 0 then
    insert into numeros (rifa_id, numero, pedido_id)
    select p_rifa, s.n, p_pedido
      from generate_series(v_base, v_base + v_total - 1) as s(n)
     where not exists (select 1 from numeros x where x.rifa_id = p_rifa and x.numero = s.n)
     order by random()
     limit v_faltam
    on conflict do nothing;
    get diagnostics v_ins = row_count;
    v_faltam := v_faltam - v_ins;
  end if;

  return p_qtd - v_faltam;
end $$;

-- ---------------------------------------------------------------------
-- 7. FUNÇÕES CHAMADAS PELO SERVIDOR (Edge Function, chave service_role)
-- ---------------------------------------------------------------------

-- Cria o pedido e reserva os números aleatórios
create or replace function public.reservar_numeros(
  p_rifa_id uuid, p_quantidade int, p_nome text, p_telefone text, p_email text
) returns table (pedido_id uuid, valor_total numeric, expira_em timestamptz, titulo text, numeros int[])
language plpgsql security definer set search_path = public as $$
declare
  r         rifas%rowtype;
  v_livres  int;
  v_pend    int;
  v_pedido  uuid;
  v_ok      int;
begin
  p_nome := btrim(p_nome);
  p_telefone := regexp_replace(coalesce(p_telefone,''), '\D', '', 'g');
  p_email := lower(btrim(p_email));

  select * into r from rifas where id = p_rifa_id for update;
  if not found then raise exception 'Rifa não encontrada.'; end if;
  if r.status <> 'ativa' then raise exception 'Esta rifa não está aceitando compras no momento.'; end if;
  if p_quantidade is null or p_quantidade < 1 then
    raise exception 'Quantidade inválida.';
  end if;
  if p_quantidade > r.compra_maxima then
    raise exception 'O máximo por compra é de % números.', r.compra_maxima;
  end if;

  perform _expirar_pedidos(p_rifa_id);

  select r.total_numeros - count(*) into v_livres from numeros where rifa_id = p_rifa_id;

  -- compra mínima (exceto quando sobram menos números que o mínimo: aí pode levar os últimos)
  if p_quantidade < r.compra_minima and not (v_livres < r.compra_minima and p_quantidade = v_livres) then
    if v_livres < r.compra_minima and v_livres > 0 then
      raise exception 'Restam só % números: compre exatamente % para levar os últimos.', v_livres, v_livres;
    end if;
    raise exception 'A compra mínima é de % números.', r.compra_minima;
  end if;

  -- Anti-abuso: no máximo 3 Pix pendentes por telefone na mesma rifa
  select count(*) into v_pend from pedidos
   where rifa_id = p_rifa_id and telefone = p_telefone and status = 'pendente';
  if v_pend >= 3 then
    raise exception 'Você já tem 3 pagamentos pendentes nesta rifa. Pague ou aguarde eles expirarem.';
  end if;

  if v_livres < p_quantidade then
    if v_livres <= 0 then raise exception 'Todos os números desta rifa já foram reservados ou vendidos.'; end if;
    raise exception 'Restam apenas % números disponíveis.', v_livres;
  end if;

  insert into pedidos (rifa_id, nome, telefone, email, quantidade, valor_unitario, valor_total, expira_em)
  values (p_rifa_id, p_nome, p_telefone, p_email, p_quantidade, r.valor_numero,
          round(r.valor_numero * p_quantidade, 2), now() + make_interval(mins => r.minutos_reserva))
  returning id into v_pedido;

  v_ok := _alocar_numeros(p_rifa_id, v_pedido, p_quantidade);
  if v_ok < p_quantidade then
    raise exception 'Não foi possível reservar os números. Tente novamente.';
  end if;

  return query
    select p.id, p.valor_total, p.expira_em, r.titulo,
           (select array_agg(n.numero order by n.numero) from numeros n where n.pedido_id = p.id)
      from pedidos p where p.id = v_pedido;
end $$;

-- Guarda os dados do Pix gerado
create or replace function public.registrar_pix(p_pedido uuid, p_payment_id text, p_copia_cola text, p_qr_base64 text)
returns void language sql security definer set search_path = public as $$
  update pedidos set mp_payment_id = p_payment_id, pix_copia_cola = p_copia_cola, pix_qr_base64 = p_qr_base64
   where id = p_pedido;
$$;

-- Cancela um pedido pendente e libera os números
create or replace function public.cancelar_pedido(p_pedido uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update pedidos set status = 'cancelado' where id = p_pedido and status = 'pendente';
  if found then delete from numeros where pedido_id = p_pedido; end if;
end $$;

-- Confirma pagamento aprovado (idempotente: pode ser chamada várias vezes)
create or replace function public.confirmar_pagamento(p_pedido uuid, p_payment_id text, p_valor numeric)
returns text language plpgsql security definer set search_path = public as $$
declare
  p    pedidos%rowtype;
  v_ok int;
begin
  select * into p from pedidos where id = p_pedido for update;
  if not found then raise exception 'Pedido % não encontrado', p_pedido; end if;
  if p.status in ('pago','pago_sem_numeros') then return p.status; end if;
  if abs(coalesce(p_valor,0) - p.valor_total) > 0.009 then
    raise exception 'Valor pago (%) diferente do valor do pedido (%)', p_valor, p.valor_total;
  end if;

  if p.status = 'pendente' and exists (select 1 from numeros where pedido_id = p.id) then
    update pedidos set status = 'pago', pago_em = now(), mp_payment_id = coalesce(mp_payment_id, p_payment_id)
     where id = p.id;
    return 'pago';
  end if;

  -- Pagamento chegou depois do prazo: tenta sortear novos números
  perform 1 from rifas where id = p.rifa_id for update;
  delete from numeros where pedido_id = p.id;
  v_ok := _alocar_numeros(p.rifa_id, p.id, p.quantidade);
  if v_ok = p.quantidade then
    update pedidos set status = 'pago', pago_em = now(), mp_payment_id = coalesce(mp_payment_id, p_payment_id)
     where id = p.id;
    return 'pago';
  else
    delete from numeros where pedido_id = p.id;
    update pedidos set status = 'pago_sem_numeros', pago_em = now(), mp_payment_id = coalesce(mp_payment_id, p_payment_id)
     where id = p.id;
    return 'pago_sem_numeros'; -- precisa de estorno manual
  end if;
end $$;

-- Dados do pedido para a Edge Function verificar no Mercado Pago
create or replace function public.pedido_para_verificar(p_pedido uuid)
returns table (status text, mp_payment_id text)
language sql security definer set search_path = public as $$
  select status, mp_payment_id from pedidos where id = p_pedido;
$$;

-- ---------------------------------------------------------------------
-- 8. FUNÇÕES PÚBLICAS (site)
-- ---------------------------------------------------------------------

-- Lista de rifas visíveis com o progresso
create or replace function public.listar_rifas()
returns table (id uuid, slug text, titulo text, subtitulo text, imagem_url text, total_numeros int,
               valor_numero numeric, compra_minima int, status text, data_sorteio date, vendidos bigint)
language sql stable security definer set search_path = public as $$
  select r.id, r.slug, r.titulo, r.subtitulo, r.imagem_url, r.total_numeros, r.valor_numero,
         r.compra_minima, r.status, r.data_sorteio,
         (select count(*) from numeros n join pedidos p on p.id = n.pedido_id
           where n.rifa_id = r.id and p.status = 'pago')
    from rifas r
   where r.status in ('ativa','pausada','encerrada')
   order by (r.status = 'ativa') desc, r.criado_em desc;
$$;

-- Uma rifa pelo slug
create or replace function public.obter_rifa(p_slug text)
returns table (id uuid, slug text, titulo text, subtitulo text, imagem_url text, total_numeros int,
               comeca_em_zero boolean, valor_numero numeric, compra_minima int, compra_maxima int,
               minutos_reserva int, status text, data_sorteio date, autorizacao text,
               mostrar_ranking boolean, vendidos bigint, reservados bigint)
language sql stable security definer set search_path = public as $$
  select r.id, r.slug, r.titulo, r.subtitulo, r.imagem_url, r.total_numeros, r.comeca_em_zero,
         r.valor_numero, r.compra_minima, r.compra_maxima, r.minutos_reserva, r.status,
         r.data_sorteio, r.autorizacao, r.mostrar_ranking,
         count(*) filter (where p.status = 'pago'),
         count(*) filter (where p.status = 'pendente')
    from rifas r
    left join numeros n on n.rifa_id = r.id
    left join pedidos p on p.id = n.pedido_id
   where r.slug = p_slug and r.status in ('ativa','pausada','encerrada')
   group by r.id;
$$;

-- Situação de um pedido (o id é um código secreto, só quem comprou tem)
create or replace function public.consultar_pedido(p_pedido uuid)
returns table (id uuid, status text, quantidade int, valor_total numeric, expira_em timestamptz,
               pix_copia_cola text, pix_qr_base64 text, rifa_titulo text, rifa_slug text,
               total_numeros int, numeros int[])
language sql stable security definer set search_path = public as $$
  select p.id, p.status, p.quantidade, p.valor_total, p.expira_em,
         case when p.status = 'pendente' then p.pix_copia_cola end,
         case when p.status = 'pendente' then p.pix_qr_base64 end,
         r.titulo, r.slug, r.total_numeros,
         case when p.status = 'pago'
              then (select array_agg(n.numero order by n.numero) from numeros n where n.pedido_id = p.id) end
    from pedidos p join rifas r on r.id = p.rifa_id
   where p.id = p_pedido;
$$;

-- "Meus números": compras pagas de um telefone (não devolve nome nem e-mail)
create or replace function public.meus_numeros(p_telefone text)
returns table (rifa_titulo text, rifa_slug text, total_numeros int, pago_em timestamptz, numeros int[])
language sql stable security definer set search_path = public as $$
  select r.titulo, r.slug, r.total_numeros, p.pago_em,
         (select array_agg(n.numero order by n.numero) from numeros n where n.pedido_id = p.id)
    from pedidos p join rifas r on r.id = p.rifa_id
   where p.telefone = regexp_replace(coalesce(p_telefone,''), '\D', '', 'g')
     and p.status = 'pago'
   order by p.pago_em desc
   limit 50;
$$;

-- Top compradores público (nome abreviado, só se a rifa permitir)
create or replace function public.ranking_publico(p_rifa uuid, p_limite int default 5)
returns table (posicao bigint, nome text, quantidade bigint)
language sql stable security definer set search_path = public as $$
  with t as (
    select p.telefone, max(p.nome) as nome, sum(p.quantidade) as qtd, min(p.pago_em) as primeiro
      from pedidos p join rifas r on r.id = p.rifa_id
     where p.rifa_id = p_rifa and p.status = 'pago' and r.mostrar_ranking
     group by p.telefone
  )
  select row_number() over (order by qtd desc, primeiro),
         split_part(initcap(nome), ' ', 1) || coalesce(' ' || left(nullif(split_part(nome, ' ', 2), ''), 1) || '.', ''),
         qtd
    from t order by qtd desc, primeiro
   limit least(coalesce(p_limite, 5), 20);
$$;

-- ---------------------------------------------------------------------
-- 9. FUNÇÕES DO PAINEL (só admin)
-- ---------------------------------------------------------------------
create or replace function public.painel_rifas()
returns table (id uuid, slug text, titulo text, status text, total_numeros int, valor_numero numeric,
               vendidos bigint, reservados bigint, arrecadado numeric, pedidos_pagos bigint, compradores bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Acesso negado'; end if;
  return query
  select r.id, r.slug, r.titulo, r.status, r.total_numeros, r.valor_numero,
         coalesce(sum(p.quantidade) filter (where p.status = 'pago'), 0)::bigint,
         coalesce(sum(p.quantidade) filter (where p.status = 'pendente' and p.expira_em > now()), 0)::bigint,
         coalesce(sum(p.valor_total) filter (where p.status in ('pago','pago_sem_numeros')), 0),
         count(p.id) filter (where p.status = 'pago'),
         count(distinct p.telefone) filter (where p.status = 'pago')
    from rifas r left join pedidos p on p.rifa_id = r.id
   group by r.id
   order by r.criado_em desc;
end $$;

-- Quem comprou mais números
create or replace function public.ranking_compradores(p_rifa uuid, p_limite int default 50)
returns table (posicao bigint, nome text, telefone text, email text, quantidade bigint,
               valor numeric, compras bigint, primeira_compra timestamptz, ultima_compra timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Acesso negado'; end if;
  return query
  with t as (
    select p.telefone, (array_agg(p.nome order by p.pago_em desc))[1] as nome,
           (array_agg(p.email order by p.pago_em desc))[1] as email,
           sum(p.quantidade)::bigint as qtd, sum(p.valor_total) as valor, count(*) as compras,
           min(p.pago_em) as primeira, max(p.pago_em) as ultima
      from pedidos p
     where p.rifa_id = p_rifa and p.status = 'pago'
     group by p.telefone
  )
  select row_number() over (order by t.qtd desc, t.primeira), t.nome, t.telefone, t.email,
         t.qtd, t.valor, t.compras, t.primeira, t.ultima
    from t order by t.qtd desc, t.primeira
   limit coalesce(p_limite, 50);
end $$;

-- De quem é o número X (para conferir o ganhador)
create or replace function public.dono_do_numero(p_rifa uuid, p_numero int)
returns table (numero int, status text, nome text, telefone text, email text, pago_em timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Acesso negado'; end if;
  return query
  select n.numero, p.status, p.nome, p.telefone, p.email, p.pago_em
    from numeros n join pedidos p on p.id = n.pedido_id
   where n.rifa_id = p_rifa and n.numero = p_numero;
end $$;

-- Números de um pedido (painel)
create or replace function public.numeros_do_pedido(p_pedido uuid)
returns int[] language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Acesso negado'; end if;
  return (select array_agg(numero order by numero) from numeros where pedido_id = p_pedido);
end $$;

-- ---------------------------------------------------------------------
-- 10. SEGURANÇA (RLS + permissões)
-- ---------------------------------------------------------------------
alter table public.admins  enable row level security;
alter table public.rifas   enable row level security;
alter table public.pedidos enable row level security;
alter table public.numeros enable row level security;

create policy admins_ver_proprio on public.admins for select to authenticated using (user_id = auth.uid());

create policy rifas_admin_ver      on public.rifas for select to authenticated using (is_admin());
create policy rifas_admin_criar    on public.rifas for insert to authenticated with check (is_admin());
create policy rifas_admin_editar   on public.rifas for update to authenticated using (is_admin()) with check (is_admin());
create policy rifas_admin_excluir  on public.rifas for delete to authenticated using (is_admin());

create policy pedidos_admin_ver on public.pedidos for select to authenticated using (is_admin());
-- numeros: nenhum acesso direto; só pelas funções

-- Funções: ninguém executa por padrão
revoke execute on all functions in schema public from public, anon, authenticated;

-- Site público
grant execute on function public.listar_rifas()                to anon, authenticated;
grant execute on function public.obter_rifa(text)              to anon, authenticated;
grant execute on function public.consultar_pedido(uuid)        to anon, authenticated;
grant execute on function public.meus_numeros(text)            to anon, authenticated;
grant execute on function public.ranking_publico(uuid, int)    to anon, authenticated;
grant execute on function public.is_admin()                    to anon, authenticated;

-- Painel (a função confere se é admin)
grant execute on function public.painel_rifas()                to authenticated;
grant execute on function public.ranking_compradores(uuid,int) to authenticated;
grant execute on function public.dono_do_numero(uuid,int)      to authenticated;
grant execute on function public.numeros_do_pedido(uuid)       to authenticated;

-- Servidor (Edge Function)
grant execute on function public.reservar_numeros(uuid,int,text,text,text) to service_role;
grant execute on function public.registrar_pix(uuid,text,text,text)        to service_role;
grant execute on function public.cancelar_pedido(uuid)                     to service_role;
grant execute on function public.confirmar_pagamento(uuid,text,numeric)    to service_role;
grant execute on function public.pedido_para_verificar(uuid)               to service_role;
