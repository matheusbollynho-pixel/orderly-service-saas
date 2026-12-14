-- Venda de balcão (depois de 20261214001):
-- 1) Lojas que ainda estão começando voltam a numerar do 1 (Bandara fica como está: 155 vendas já impressas).
-- 2) Venda aberta e vazia pode ser descartada (apagada) em vez de cancelada.
-- 3) Se a venda apagada era a última da loja, o contador volta (o próximo número reaproveita).
--    Venda cancelada continua existindo e guarda o número.

-- 1) Renumerar 1..n pela ordem em que foram criadas (empate: pelo número antigo).
--    Passa por negativo antes para não bater no índice único (store_id, numero).
--    Os gatilhos de update da tabela não olham o número (desconto, histórico, status).
update public.balcao_orders set numero = -numero
 where store_id <> '9fd27114-97d1-48cd-ad09-1b057fa9c185';
update public.balcao_orders b set numero = r.n
  from (select id, row_number() over (partition by store_id order by created_at, -numero) as n
          from public.balcao_orders where store_id <> '9fd27114-97d1-48cd-ad09-1b057fa9c185') r
 where b.id = r.id;

update public.balcao_numeracao b
   set ultimo = coalesce((select max(o.numero) from public.balcao_orders o where o.store_id = b.store_id), 0);

-- 2) Descartar venda aberta sem nada lançado
create or replace function public.descartar_venda_balcao(p_order_id uuid)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v balcao_orders%rowtype;
begin
  select * into v from balcao_orders
   where id = p_order_id
     and store_id in (select sm.store_id from store_members sm where sm.user_id = auth.uid() and sm.active = true)
   for update;
  if not found then raise exception 'Venda não encontrada'; end if;
  if v.status <> 'aberta' then raise exception 'Só dá para descartar venda aberta. Venda finalizada se cancela.'; end if;
  if exists (select 1 from balcao_items where order_id = p_order_id) then
    raise exception 'A venda tem itens. Tire os itens ou cancele a venda.'; end if;
  if exists (select 1 from cash_flow where balcao_order_id = p_order_id)
     or exists (select 1 from inventory_movements where balcao_order_id = p_order_id)
     or exists (select 1 from notas_fiscais where balcao_order_id = p_order_id)
     or exists (select 1 from loja_pedidos where balcao_order_id = p_order_id) then
    raise exception 'A venda tem caixa, estoque, nota fiscal ou pedido do site ligado. Cancele em vez de descartar.'; end if;
  delete from balcao_orders where id = p_order_id;
end $$;
revoke all on function public.descartar_venda_balcao(uuid) from public, anon;
grant execute on function public.descartar_venda_balcao(uuid) to authenticated;

-- 3) Apagou a última venda da loja: o contador volta para o maior número que sobrou
create or replace function public.fn_balcao_numero_devolve()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  update balcao_numeracao b
     set ultimo = coalesce((select max(o.numero) from balcao_orders o where o.store_id = old.store_id), 0)
   where b.store_id = old.store_id and b.ultimo = old.numero;
  return old;
end $$;
revoke all on function public.fn_balcao_numero_devolve() from public, anon, authenticated;

drop trigger if exists trg_balcao_numero_devolve on public.balcao_orders;
create trigger trg_balcao_numero_devolve after delete on public.balcao_orders
for each row execute function public.fn_balcao_numero_devolve();
