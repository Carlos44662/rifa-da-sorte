-- 004: mensagens para o comprador falam em "campanha" em vez de "rifa"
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
  if not found then raise exception 'Campanha não encontrada.'; end if;
  if r.status <> 'ativa' then raise exception 'Esta campanha não está aceitando compras no momento.'; end if;
  if p_quantidade is null or p_quantidade < 1 then
    raise exception 'Quantidade inválida.';
  end if;
  if p_quantidade > r.compra_maxima then
    raise exception 'O máximo por compra é de % números.', r.compra_maxima;
  end if;

  perform _expirar_pedidos(p_rifa_id);

  select r.total_numeros - count(*) into v_livres from numeros where rifa_id = p_rifa_id;

  if p_quantidade < r.compra_minima and not (v_livres < r.compra_minima and p_quantidade = v_livres) then
    if v_livres < r.compra_minima and v_livres > 0 then
      raise exception 'Restam só % números: compre exatamente % para levar os últimos.', v_livres, v_livres;
    end if;
    raise exception 'A compra mínima é de % números.', r.compra_minima;
  end if;

  select count(*) into v_pend from pedidos
   where rifa_id = p_rifa_id and telefone = p_telefone and status = 'pendente';
  if v_pend >= 3 then
    raise exception 'Você já tem 3 pagamentos pendentes nesta campanha. Pague ou aguarde eles expirarem.';
  end if;

  if v_livres < p_quantidade then
    if v_livres <= 0 then raise exception 'Todos os números desta campanha já foram reservados ou vendidos.'; end if;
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

revoke execute on function public.reservar_numeros(uuid,int,text,text,text) from public, anon, authenticated;
grant execute on function public.reservar_numeros(uuid,int,text,text,text) to service_role;
