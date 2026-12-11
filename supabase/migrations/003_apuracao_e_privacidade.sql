-- =====================================================================
-- 003: apuração pela Loteria Federal + público não vê total de números
-- =====================================================================

-- 1. Resultado do sorteio guardado na rifa
alter table public.rifas
  add column resultado_numero   int,
  add column resultado_pedido   uuid references public.pedidos(id),
  add column resultado_premios  text[],
  add column resultado_regra    text,
  add column resultado_extracao text,
  add column apurado_em         timestamptz;

-- 2. Funções públicas: trocam total/vendidos por porcentagem
drop function if exists public.listar_rifas();
drop function if exists public.obter_rifa(text);
drop function if exists public.consultar_pedido(uuid);
drop function if exists public.meus_numeros(text);

-- quantos dígitos tem o maior número da rifa (para mostrar 00042 etc.)
create or replace function public._digitos(p_total int, p_zero boolean)
returns int language sql immutable as $$
  select length(((case when p_zero then 0 else 1 end) + p_total - 1)::text);
$$;

create or replace function public.listar_rifas()
returns table (id uuid, slug text, titulo text, subtitulo text, imagem_url text, valor_numero numeric,
               compra_minima int, status text, data_sorteio date, progresso numeric, sorteada boolean)
language sql stable security definer set search_path = public as $$
  select r.id, r.slug, r.titulo, r.subtitulo, r.imagem_url, r.valor_numero, r.compra_minima, r.status, r.data_sorteio,
         round((select count(*) from numeros n join pedidos p on p.id = n.pedido_id
                 where n.rifa_id = r.id and p.status = 'pago') * 100.0 / r.total_numeros, 1),
         r.resultado_numero is not null
    from rifas r
   where r.status in ('ativa','pausada','encerrada')
   order by (r.status = 'ativa') desc, r.criado_em desc;
$$;

create or replace function public.obter_rifa(p_slug text)
returns table (id uuid, slug text, titulo text, subtitulo text, imagem_url text, valor_numero numeric,
               compra_minima int, compra_maxima int, minutos_reserva int, status text, data_sorteio date,
               autorizacao text, mostrar_ranking boolean, progresso numeric, esgotada boolean, digitos int,
               resultado_numero int, resultado_ganhador text, resultado_premios text[], resultado_regra text,
               resultado_extracao text, apurado_em timestamptz)
language sql stable security definer set search_path = public as $$
  with r as (select * from rifas where slug = p_slug and status in ('ativa','pausada','encerrada')),
  c as (
    select count(*) filter (where p.status = 'pago')                    as vendidos,
           count(*) filter (where p.status in ('pago','pendente'))      as ocupados
      from numeros n join pedidos p on p.id = n.pedido_id
     where n.rifa_id = (select id from r)
  )
  select r.id, r.slug, r.titulo, r.subtitulo, r.imagem_url, r.valor_numero,
         -- compra mínima/máxima efetivas (quando sobram poucos, pode levar os últimos)
         least(r.compra_minima, greatest(1, r.total_numeros - c.ocupados))::int,
         least(r.compra_maxima, greatest(1, r.total_numeros - c.ocupados))::int,
         r.minutos_reserva, r.status, r.data_sorteio, r.autorizacao, r.mostrar_ranking,
         round(c.vendidos * 100.0 / r.total_numeros, 1),
         c.ocupados >= r.total_numeros,
         _digitos(r.total_numeros, r.comeca_em_zero),
         r.resultado_numero,
         (select split_part(initcap(p.nome), ' ', 1) || coalesce(' ' || left(nullif(split_part(p.nome, ' ', 2), ''), 1) || '.', '')
            from pedidos p where p.id = r.resultado_pedido),
         r.resultado_premios, r.resultado_regra, r.resultado_extracao, r.apurado_em
    from r, c;
$$;

create or replace function public.consultar_pedido(p_pedido uuid)
returns table (id uuid, status text, quantidade int, valor_total numeric, expira_em timestamptz,
               pix_copia_cola text, pix_qr_base64 text, rifa_titulo text, rifa_slug text,
               digitos int, numeros int[])
language sql stable security definer set search_path = public as $$
  select p.id, p.status, p.quantidade, p.valor_total, p.expira_em,
         case when p.status = 'pendente' then p.pix_copia_cola end,
         case when p.status = 'pendente' then p.pix_qr_base64 end,
         r.titulo, r.slug, _digitos(r.total_numeros, r.comeca_em_zero),
         case when p.status = 'pago'
              then (select array_agg(n.numero order by n.numero) from numeros n where n.pedido_id = p.id) end
    from pedidos p join rifas r on r.id = p.rifa_id
   where p.id = p_pedido;
$$;

create or replace function public.meus_numeros(p_telefone text)
returns table (rifa_titulo text, rifa_slug text, digitos int, pago_em timestamptz, numeros int[])
language sql stable security definer set search_path = public as $$
  select r.titulo, r.slug, _digitos(r.total_numeros, r.comeca_em_zero), p.pago_em,
         (select array_agg(n.numero order by n.numero) from numeros n where n.pedido_id = p.id)
    from pedidos p join rifas r on r.id = p.rifa_id
   where p.telefone = regexp_replace(coalesce(p_telefone,''), '\D', '', 'g')
     and p.status = 'pago'
   order by p.pago_em desc
   limit 50;
$$;

-- 3. Apuração pela Loteria Federal (só admin)
-- Regra: número = 5 dígitos do prêmio; se passar do total, subtrai o total até caber
-- (resto da divisão). Se o número do 1º prêmio não foi vendido, tenta o 2º, ... até o 5º.
-- Se nenhum dos 5 foi vendido: vale o número vendido imediatamente acima do 1º; se não
-- houver acima, o imediatamente abaixo.
create or replace function public.apurar_sorteio(p_rifa uuid, p_premios text[], p_extracao text, p_confirmar boolean default false)
returns table (numero int, premio_usado int, regra text, nome text, telefone text, email text, pedido_id uuid)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  r        rifas%rowtype;
  v_base   int;
  v_dig    int;
  v_i      int;
  v_p      text;
  v_cand   int;
  v_cand1  int;
  v_num    int;
  v_pedido uuid;
  v_usado  int;
  v_regra  text := '';
  v_prem   text[] := array[]::text[];
begin
  if not is_admin() then raise exception 'Acesso negado'; end if;
  select * into r from rifas where id = p_rifa for update;
  if not found then raise exception 'Rifa não encontrada.'; end if;
  if r.status = 'ativa' then raise exception 'Pause ou encerre as vendas desta rifa antes de apurar o sorteio.'; end if;
  if r.total_numeros > 100000 then raise exception 'A apuração pela Loteria Federal vale para rifas de até 100.000 números.'; end if;
  if p_premios is null or coalesce(array_length(p_premios, 1), 0) <> 5 then
    raise exception 'Informe os 5 primeiros prêmios da Loteria Federal.';
  end if;

  v_base := case when r.comeca_em_zero then 0 else 1 end;
  v_dig  := _digitos(r.total_numeros, r.comeca_em_zero);

  for v_i in 1..5 loop
    v_p := regexp_replace(coalesce(p_premios[v_i], ''), '\D', '', 'g');
    if v_p !~ '^[0-9]{5,6}$' then
      raise exception 'O %º prêmio precisa ter 5 dígitos (ex.: 78095).', v_i;
    end if;
    v_prem := v_prem || right(v_p, 5);
  end loop;

  for v_i in 1..5 loop
    v_cand := right(v_prem[v_i], 5)::int % r.total_numeros;
    if v_base = 1 and v_cand = 0 then v_cand := r.total_numeros; end if;
    if v_i = 1 then v_cand1 := v_cand; end if;

    select n.pedido_id into v_pedido
      from numeros n join pedidos p on p.id = n.pedido_id
     where n.rifa_id = p_rifa and n.numero = v_cand and p.status = 'pago';

    if v_pedido is not null then
      v_regra := v_regra || format('%sº prêmio %s → número %s: vendido. ', v_i, v_prem[v_i], lpad(v_cand::text, v_dig, '0'));
      v_num := v_cand; v_usado := v_i;
      exit;
    end if;
    v_regra := v_regra || format('%sº prêmio %s → número %s: não vendido. ', v_i, v_prem[v_i], lpad(v_cand::text, v_dig, '0'));
  end loop;

  if v_num is null then
    select n.numero, n.pedido_id into v_num, v_pedido
      from numeros n join pedidos p on p.id = n.pedido_id
     where n.rifa_id = p_rifa and p.status = 'pago' and n.numero > v_cand1
     order by n.numero limit 1;
    if v_num is null then
      select n.numero, n.pedido_id into v_num, v_pedido
        from numeros n join pedidos p on p.id = n.pedido_id
       where n.rifa_id = p_rifa and p.status = 'pago' and n.numero < v_cand1
       order by n.numero desc limit 1;
    end if;
    if v_num is null then raise exception 'Nenhum número foi vendido nesta rifa.'; end if;
    v_usado := 0;
    v_regra := v_regra || format('Nenhum dos 5 prêmios foi vendido: vale o primeiro número vendido %s de %s, que é o %s.',
                                 case when v_num > v_cand1 then 'acima' else 'abaixo' end,
                                 lpad(v_cand1::text, v_dig, '0'), lpad(v_num::text, v_dig, '0'));
  end if;

  v_regra := btrim(v_regra);

  if p_confirmar then
    update rifas set resultado_numero = v_num, resultado_pedido = v_pedido, resultado_premios = v_prem,
                     resultado_regra = v_regra, resultado_extracao = nullif(btrim(coalesce(p_extracao, '')), ''),
                     apurado_em = now(), status = 'encerrada'
     where id = p_rifa;
  end if;

  return query
    select v_num, v_usado, v_regra, p.nome, p.telefone, p.email, p.id
      from pedidos p where p.id = v_pedido;
end $$;

-- 4. Permissões
revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function public.listar_rifas()                to anon, authenticated;
grant execute on function public.obter_rifa(text)              to anon, authenticated;
grant execute on function public.consultar_pedido(uuid)        to anon, authenticated;
grant execute on function public.meus_numeros(text)            to anon, authenticated;
grant execute on function public.ranking_publico(uuid, int)    to anon, authenticated;
grant execute on function public.is_admin()                    to anon, authenticated;
grant execute on function public.painel_rifas()                to authenticated;
grant execute on function public.ranking_compradores(uuid,int) to authenticated;
grant execute on function public.dono_do_numero(uuid,int)      to authenticated;
grant execute on function public.numeros_do_pedido(uuid)       to authenticated;
grant execute on function public.apurar_sorteio(uuid,text[],text,boolean) to authenticated;
