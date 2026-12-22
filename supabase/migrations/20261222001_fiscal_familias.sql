-- Famílias de itens digitados à mão (ex.: "Retentor" = retento bengala, retentor de piao, retentores...), com o código
-- fiscal que o DONO aprovou para a família. Quando chega uma descrição que a loja nunca conferiu, o servidor encaixa
-- na PRIMEIRA família cujo padrão bate (a ordem importa: "filtro de oleo" cai em filtro antes de cair em óleo) e grava
-- na memória da loja marcada com a família (encaixe_familia), para o dono revisar depois. A nota não para.
-- Família tipo 'conferir' (ex.: gasolina, linha com 2 itens) não encaixa: abre a conferência, como antes.
-- Nada aqui usa IA: padrões de texto revisados e códigos aprovados pelo dono.

create table if not exists public.fiscal_familias (
  store_id uuid not null references public.store_settings(id) on delete cascade,
  id text not null check (id ~ '^[a-z0-9_]{1,40}$'),
  ordem integer not null,
  nome text not null,
  tipo text not null check (tipo in ('peca', 'servico', 'fora', 'conferir')),
  padroes text[] not null check (cardinality(padroes) > 0),   -- expressões regulares (Postgres); basta uma bater
  excecoes text[] not null default '{}',                      -- se uma bater, a família não vale
  ncm text, unidade text, cest text, csosn text, cfop text, origem smallint,
  primary key (store_id, id),
  unique (store_id, ordem),
  check (tipo <> 'peca' or (
    ncm ~ '^[0-9]{8}$' and unidade ~ '^[A-Z]{1,6}$' and (cest is null or cest ~ '^[0-9]{7}$')
    and csosn in ('101','102','103','201','202','203','300','400','500','900') and cfop ~ '^[0-9]{4}$' and origem between 0 and 8))
);
alter table public.fiscal_familias enable row level security;
drop policy if exists "fiscal_familias: leitura da loja" on public.fiscal_familias;
create policy "fiscal_familias: leitura da loja" on public.fiscal_familias
  for select to authenticated using (store_id = public.get_my_store_id());
revoke all on public.fiscal_familias from anon, authenticated;
grant select on public.fiscal_familias to authenticated;

-- Memória: de qual família veio (null = conferido por gente)
alter table public.fiscal_itens_avulsos add column if not exists encaixe_familia text;
alter table public.fiscal_itens_tipo add column if not exists encaixe_familia text;

-- Quem confere à mão (conferido_por preenchido) tira a marca de "encaixado pela regra"
create or replace function public.fiscal_encaixe_limpa()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if new.conferido_por is not null then new.encaixe_familia := null; end if;
  return new;
end $$;
drop trigger if exists fiscal_itens_avulsos_encaixe on public.fiscal_itens_avulsos;
create trigger fiscal_itens_avulsos_encaixe before insert or update on public.fiscal_itens_avulsos
  for each row execute function public.fiscal_encaixe_limpa();
drop trigger if exists fiscal_itens_tipo_encaixe on public.fiscal_itens_tipo;
create trigger fiscal_itens_tipo_encaixe before insert or update on public.fiscal_itens_tipo
  for each row execute function public.fiscal_encaixe_limpa();

-- Família da descrição (já normalizada). Só a primeira que bate vale.
create or replace function public.fiscal_familia_de(p_store_id uuid, p_norm text)
returns setof public.fiscal_familias
language sql stable security definer set search_path to 'public' as $$
  select f.* from fiscal_familias f
   where f.store_id = p_store_id
     and exists (select 1 from unnest(f.padroes) r where p_norm ~ r)
     and not exists (select 1 from unnest(f.excecoes) r where p_norm ~ r)
   order by f.ordem limit 1
$$;
revoke all on function public.fiscal_familia_de(uuid, text) from public, anon, authenticated;
grant execute on function public.fiscal_familia_de(uuid, text) to service_role;

-- Encaixa as descrições que a loja nunca conferiu. Só o servidor (função fiscal). Devolve quantas encaixou.
create or replace function public.fiscal_encaixar(p_descricoes text[], p_store_id uuid)
returns integer
language plpgsql security definer set search_path to 'public' as $$
declare
  d text; n text; f public.fiscal_familias%rowtype; k int := 0;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Só o servidor encaixa.'; end if;
  if p_store_id is null then return 0; end if;
  for d in select distinct left(trim(x), 200) from unnest(coalesce(p_descricoes, '{}'::text[])) x where trim(coalesce(x, '')) <> '' loop
    n := public.fiscal_desc_norm(d);
    continue when n = ''
      or exists (select 1 from fiscal_itens_avulsos a where a.store_id = p_store_id and a.descricao_norm = n)
      or exists (select 1 from fiscal_itens_tipo t where t.store_id = p_store_id and t.descricao_norm = n);
    select * into f from public.fiscal_familia_de(p_store_id, n);
    continue when not found or f.tipo = 'conferir';
    if f.tipo = 'peca' then
      insert into fiscal_itens_avulsos (store_id, descricao_norm, descricao, ncm, unidade, cest, csosn, cfop, origem, conferido_por, conferido_em, encaixe_familia)
      values (p_store_id, n, d, f.ncm, f.unidade, f.cest, f.csosn, f.cfop, f.origem, null, now(), f.id)
      on conflict (store_id, descricao_norm) do nothing;
    else
      insert into fiscal_itens_tipo (store_id, descricao_norm, descricao, tipo, conferido_por, conferido_em, encaixe_familia)
      values (p_store_id, n, d, f.tipo, null, now(), f.id)
      on conflict (store_id, descricao_norm) do nothing;
    end if;
    k := k + 1;
  end loop;
  return k;
end $$;
revoke all on function public.fiscal_encaixar(text[], uuid) from public, anon, authenticated;
grant execute on function public.fiscal_encaixar(text[], uuid) to service_role;

-- O dono confere o que foi encaixado: "está certo" tira a marca (quem pode vender no Balcão)
create or replace function public.fiscal_encaixe_confirmar(p_descricoes text[])
returns integer
language plpgsql security definer set search_path to 'public' as $$
declare v_loja uuid := public.get_my_store_id(); a int; b int;
begin
  if v_loja is null then raise exception 'Usuário sem loja.'; end if;
  if public.pode_acao('balcao') is not true then raise exception 'Sem permissão de Balcão.'; end if;
  update fiscal_itens_avulsos set conferido_por = auth.uid(), conferido_em = now()
   where store_id = v_loja and encaixe_familia is not null and descricao_norm in (select public.fiscal_desc_norm(x) from unnest(p_descricoes) x);
  get diagnostics a = row_count;
  update fiscal_itens_tipo set conferido_por = auth.uid(), conferido_em = now()
   where store_id = v_loja and encaixe_familia is not null and descricao_norm in (select public.fiscal_desc_norm(x) from unnest(p_descricoes) x);
  get diagnostics b = row_count;
  return a + b;
end $$;
revoke all on function public.fiscal_encaixe_confirmar(text[]) from public, anon;
grant execute on function public.fiscal_encaixe_confirmar(text[]) to authenticated;
