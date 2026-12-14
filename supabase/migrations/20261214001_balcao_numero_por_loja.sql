-- Venda de balcão: numeração por loja (antes era uma sequência única para todas as lojas).
-- Números que já existem ficam como estão (já foram impressos/enviados ao cliente);
-- cada loja continua a partir do maior número dela.

create table if not exists public.balcao_numeracao (
  store_id uuid primary key,
  ultimo integer not null default 0
);
alter table public.balcao_numeracao enable row level security;
revoke all on public.balcao_numeracao from public, anon, authenticated;

insert into public.balcao_numeracao (store_id, ultimo)
select store_id, max(numero) from public.balcao_orders group by store_id
on conflict (store_id) do update set ultimo = greatest(balcao_numeracao.ultimo, excluded.ultimo);

create or replace function public.fn_balcao_numero_por_loja()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  insert into balcao_numeracao as b (store_id, ultimo) values (new.store_id, 1)
  on conflict (store_id) do update set ultimo = b.ultimo + 1
  returning b.ultimo into new.numero;
  return new;
end $$;
revoke all on function public.fn_balcao_numero_por_loja() from public, anon, authenticated;

drop trigger if exists trg_balcao_numero_por_loja on public.balcao_orders;
create trigger trg_balcao_numero_por_loja before insert on public.balcao_orders
for each row execute function public.fn_balcao_numero_por_loja();

alter table public.balcao_orders alter column numero drop default;
create unique index if not exists balcao_orders_store_numero_key on public.balcao_orders (store_id, numero);
