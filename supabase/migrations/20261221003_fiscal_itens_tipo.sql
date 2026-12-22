-- Linha DIGITADA À MÃO que a loja conferiu como "não é peça":
--   'servico' → mão de obra lançada como peça (ex.: "revisao", "carga de bateria"): sai da NFC-e e vai para a NFS-e
--               (só se a loja emite NFS-e; senão fica de fora e a NFC-e sai só com as peças);
--   'fora'    → não entra em nota nenhuma (ex.: "teste", "diferença").
-- Mesma chave da memória de peças (fiscal_itens_avulsos): a descrição normalizada. Uma descrição fica em UMA das
-- duas listas: conferir como peça apaga daqui e marcar aqui apaga de lá (gatilhos abaixo).
-- Nada aqui usa IA: quem marca é a loja (tela "Conferir dados fiscais").

create table if not exists public.fiscal_itens_tipo (
  store_id uuid not null references public.store_settings(id) on delete cascade,
  descricao_norm text not null,
  descricao text not null,
  tipo text not null check (tipo in ('servico', 'fora')),
  conferido_por uuid,
  conferido_em timestamptz not null default now(),
  primary key (store_id, descricao_norm)
);
alter table public.fiscal_itens_tipo enable row level security;
drop policy if exists "fiscal_itens_tipo: leitura da loja" on public.fiscal_itens_tipo;
create policy "fiscal_itens_tipo: leitura da loja" on public.fiscal_itens_tipo
  for select to authenticated using (store_id = public.get_my_store_id());
revoke all on public.fiscal_itens_tipo from anon, authenticated;
grant select on public.fiscal_itens_tipo to authenticated;

-- Uma descrição em uma lista só
create or replace function public.fiscal_itens_tipo_exclusivo()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if tg_table_name = 'fiscal_itens_avulsos' then
    delete from fiscal_itens_tipo where store_id = new.store_id and descricao_norm = new.descricao_norm;
  else
    delete from fiscal_itens_avulsos where store_id = new.store_id and descricao_norm = new.descricao_norm;
  end if;
  return null;
end $$;
revoke all on function public.fiscal_itens_tipo_exclusivo() from public, anon, authenticated;

drop trigger if exists fiscal_itens_avulsos_tira_tipo on public.fiscal_itens_avulsos;
create trigger fiscal_itens_avulsos_tira_tipo after insert or update on public.fiscal_itens_avulsos
  for each row execute function public.fiscal_itens_tipo_exclusivo();
drop trigger if exists fiscal_itens_tipo_tira_avulso on public.fiscal_itens_tipo;
create trigger fiscal_itens_tipo_tira_avulso after insert or update on public.fiscal_itens_tipo
  for each row execute function public.fiscal_itens_tipo_exclusivo();

-- Lê o tipo de uma lista de descrições. Usuário: a loja dele. Servidor (service_role): a loja informada.
create or replace function public.fiscal_itens_tipo_ler(p_descricoes text[], p_store_id uuid default null)
returns table (descricao text, tipo text)
language sql stable security definer set search_path to 'public' as $$
  with loja as (
    select case when auth.role() = 'service_role' then p_store_id else public.get_my_store_id() end as id
  )
  select d, f.tipo
    from unnest(coalesce(p_descricoes, '{}'::text[])) d
    join loja on loja.id is not null
    join fiscal_itens_tipo f on f.store_id = loja.id and f.descricao_norm = public.fiscal_desc_norm(d)
$$;
revoke all on function public.fiscal_itens_tipo_ler(text[], uuid) from public, anon;
grant execute on function public.fiscal_itens_tipo_ler(text[], uuid) to authenticated, service_role;

-- Marca (quem pode vender no Balcão). p_itens: [{descricao, tipo: 'servico'|'fora'}]
create or replace function public.fiscal_itens_tipo_marcar(p_itens jsonb)
returns integer
language plpgsql security definer set search_path to 'public' as $$
declare
  v_loja uuid := public.get_my_store_id();
  v jsonb;
  v_desc text; v_tipo text;
  n int := 0;
begin
  if v_loja is null then raise exception 'Usuário sem loja.'; end if;
  if public.pode_acao('balcao') is not true then raise exception 'Sem permissão de Balcão.'; end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) = 0 or jsonb_array_length(p_itens) > 100 then
    raise exception 'Informe de 1 a 100 itens.';
  end if;
  for v in select * from jsonb_array_elements(p_itens) loop
    v_desc := left(trim(coalesce(v->>'descricao', '')), 200);
    if v_desc = '' or public.fiscal_desc_norm(v_desc) = '' then raise exception 'Item sem descrição.'; end if;
    v_tipo := coalesce(v->>'tipo', '');
    if v_tipo not in ('servico', 'fora') then raise exception 'Tipo inválido em "%".', v_desc; end if;
    insert into fiscal_itens_tipo (store_id, descricao_norm, descricao, tipo, conferido_por, conferido_em)
    values (v_loja, public.fiscal_desc_norm(v_desc), v_desc, v_tipo, auth.uid(), now())
    on conflict (store_id, descricao_norm) do update set
      descricao = excluded.descricao, tipo = excluded.tipo,
      conferido_por = excluded.conferido_por, conferido_em = excluded.conferido_em;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.fiscal_itens_tipo_marcar(jsonb) from public, anon;
grant execute on function public.fiscal_itens_tipo_marcar(jsonb) to authenticated;
