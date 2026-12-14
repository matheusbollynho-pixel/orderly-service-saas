-- Dados fiscais de item DIGITADO À MÃO (sem produto no estoque) na nota fiscal.
-- Antes: todo item à mão saía com o NCM/CFOP/CSOSN padrão da loja (o mesmo código para gasolina, pneu, peça...).
-- Agora: a loja confere uma vez os dados de cada descrição (com sugestão) e o servidor usa essa memória na nota.
-- Item à mão que nunca foi conferido NÃO sai com dado chutado: a nota pede a conferência antes de ir para a SEFAZ.
-- Nada aqui usa IA: a sugestão (fiscal-sugerir-itens) é só sugestão; a gravação valida NCM e CEST nas tabelas oficiais.

-- 1) CEST oficial (Convênio ICMS 142/18, anexos II a XXVI). Os dados são carregados à parte
--    (script cest_carregar em ferramentas/sql-speedseekos). ncm = prefixo de 2 a 8 dígitos.
--    Ter CEST NÃO quer dizer que tem substituição tributária: a cláusula 20ª pede o CEST na nota mesmo sem ST.
create table if not exists public.cest_oficial (
  cest text not null check (cest ~ '^[0-9]{7}$'),
  ncm text not null check (ncm ~ '^[0-9]{2,8}$'),
  segmento smallint not null,
  descricao text not null,
  porta_a_porta boolean not null default false,
  primary key (cest, ncm)
);
create index if not exists cest_oficial_ncm_idx on public.cest_oficial (ncm);
alter table public.cest_oficial enable row level security;
drop policy if exists "cest_oficial: leitura" on public.cest_oficial;
create policy "cest_oficial: leitura" on public.cest_oficial for select to authenticated using (true);
revoke all on public.cest_oficial from anon, authenticated;
grant select on public.cest_oficial to authenticated;

-- CEST possíveis de um NCM (o prefixo mais longo primeiro). Fora o segmento 28 (venda porta a porta).
create or replace function public.cest_do_ncm(p_ncm text)
returns table (cest text, descricao text, ncm text, segmento smallint)
language sql stable set search_path to 'public' as $$
  select c.cest, c.descricao, c.ncm, c.segmento
    from cest_oficial c
   where not c.porta_a_porta
     and length(regexp_replace(coalesce(p_ncm, ''), '\D', '', 'g')) = 8
     and regexp_replace(p_ncm, '\D', '', 'g') like c.ncm || '%'
   order by length(c.ncm) desc, c.cest
$$;
revoke all on function public.cest_do_ncm(text) from public, anon;
grant execute on function public.cest_do_ncm(text) to authenticated, service_role;

-- 2) Memória da loja: descrição do item à mão → dados fiscais conferidos
create or replace function public.fiscal_desc_norm(t text)
returns text language sql immutable as $$
  select regexp_replace(trim(public.texto_busca(t)), '\s+', ' ', 'g')
$$;

create table if not exists public.fiscal_itens_avulsos (
  store_id uuid not null references public.store_settings(id) on delete cascade,
  descricao_norm text not null,
  descricao text not null,
  ncm text not null check (ncm ~ '^[0-9]{8}$'),
  unidade text not null check (unidade ~ '^[A-Z]{1,6}$'),
  cest text check (cest ~ '^[0-9]{7}$'),
  csosn text not null check (csosn in ('101','102','103','201','202','203','300','400','500','900')),
  cfop text not null check (cfop ~ '^[0-9]{4}$'),
  origem smallint not null check (origem between 0 and 8),
  conferido_por uuid,
  conferido_em timestamptz not null default now(),
  primary key (store_id, descricao_norm)
);
alter table public.fiscal_itens_avulsos enable row level security;
drop policy if exists "fiscal_itens_avulsos: leitura da loja" on public.fiscal_itens_avulsos;
create policy "fiscal_itens_avulsos: leitura da loja" on public.fiscal_itens_avulsos
  for select to authenticated using (store_id = public.get_my_store_id());
revoke all on public.fiscal_itens_avulsos from anon, authenticated;
grant select on public.fiscal_itens_avulsos to authenticated;

-- Lê a memória para uma lista de descrições. Usuário: a loja dele. Servidor (service_role): a loja informada.
create or replace function public.fiscal_itens_avulsos_ler(p_descricoes text[], p_store_id uuid default null)
returns table (descricao text, ncm text, unidade text, cest text, csosn text, cfop text, origem smallint, conferido_em timestamptz)
language sql stable security definer set search_path to 'public' as $$
  with loja as (
    select case when auth.role() = 'service_role' then p_store_id else public.get_my_store_id() end as id
  )
  select d, f.ncm, f.unidade, f.cest, f.csosn, f.cfop, f.origem, f.conferido_em
    from unnest(coalesce(p_descricoes, '{}'::text[])) d
    join loja on loja.id is not null
    join fiscal_itens_avulsos f on f.store_id = loja.id and f.descricao_norm = public.fiscal_desc_norm(d)
$$;
revoke all on function public.fiscal_itens_avulsos_ler(text[], uuid) from public, anon;
grant execute on function public.fiscal_itens_avulsos_ler(text[], uuid) to authenticated, service_role;

-- Grava a conferência (quem pode vender no Balcão). Valida NCM e CEST nas tabelas oficiais.
-- p_itens: [{descricao, ncm, unidade, cest, csosn, cfop, origem}]
create or replace function public.fiscal_itens_avulsos_conferir(p_itens jsonb)
returns integer
language plpgsql security definer set search_path to 'public' as $$
declare
  v_loja uuid := public.get_my_store_id();
  v jsonb;
  v_desc text; v_ncm text; v_cest text; v_un text; v_csosn text; v_cfop text; v_origem int;
  n int := 0;
begin
  if v_loja is null then raise exception 'Usuário sem loja.'; end if;
  if public.pode_acao('balcao') is not true then raise exception 'Sem permissão de Balcão.'; end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) = 0 or jsonb_array_length(p_itens) > 100 then
    raise exception 'Informe de 1 a 100 itens.';
  end if;
  for v in select * from jsonb_array_elements(p_itens) loop
    v_desc := left(trim(coalesce(v->>'descricao', '')), 200);
    if v_desc = '' then raise exception 'Item sem descrição.'; end if;
    v_ncm := regexp_replace(coalesce(v->>'ncm', ''), '\D', '', 'g');
    if not exists (select 1 from ncm_oficial o where o.codigo = v_ncm) then
      raise exception 'O NCM "%" de "%" não existe na tabela oficial.', coalesce(v->>'ncm', ''), v_desc;
    end if;
    v_cest := nullif(regexp_replace(coalesce(v->>'cest', ''), '\D', '', 'g'), '');
    if v_cest is not null and not exists (select 1 from public.cest_do_ncm(v_ncm) c where c.cest = v_cest) then
      raise exception 'O CEST % não é do NCM % (item "%").', v_cest, v_ncm, v_desc;
    end if;
    v_un := upper(regexp_replace(coalesce(v->>'unidade', ''), '[^A-Za-z]', '', 'g'));
    if v_un !~ '^[A-Z]{1,6}$' then raise exception 'Unidade inválida em "%".', v_desc; end if;
    v_csosn := coalesce(v->>'csosn', '');
    if v_csosn not in ('101','102','103','201','202','203','300','400','500','900') then raise exception 'CSOSN inválido em "%".', v_desc; end if;
    v_cfop := regexp_replace(coalesce(v->>'cfop', ''), '\D', '', 'g');
    if v_cfop !~ '^[0-9]{4}$' then raise exception 'CFOP inválido em "%".', v_desc; end if;
    v_origem := case when coalesce(v->>'origem', '') ~ '^[0-8]$' then (v->>'origem')::int end;
    if v_origem is null then raise exception 'Origem inválida em "%".', v_desc; end if;

    insert into fiscal_itens_avulsos (store_id, descricao_norm, descricao, ncm, unidade, cest, csosn, cfop, origem, conferido_por, conferido_em)
    values (v_loja, public.fiscal_desc_norm(v_desc), v_desc, v_ncm, v_un, v_cest, v_csosn, v_cfop, v_origem, auth.uid(), now())
    on conflict (store_id, descricao_norm) do update set
      descricao = excluded.descricao, ncm = excluded.ncm, unidade = excluded.unidade, cest = excluded.cest,
      csosn = excluded.csosn, cfop = excluded.cfop, origem = excluded.origem,
      conferido_por = excluded.conferido_por, conferido_em = excluded.conferido_em;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.fiscal_itens_avulsos_conferir(jsonb) from public, anon;
grant execute on function public.fiscal_itens_avulsos_conferir(jsonb) to authenticated;

-- 3) Sugestão pelos produtos PARECIDOS da própria loja (mesma ideia da Revisar NCM). Só para o servidor.
--    Ignora NCM que não existe e código de animal/alimento (cap. 1 a 21) não conferido pelo dono.
--    word_similarity: quanto da descrição curta digitada aparece dentro do nome (longo) do produto.
create or replace function public.fiscal_parecidos(p_store_id uuid, p_descricoes text[])
returns table (descricao text, ncm text, votos integer, parcela numeric, exemplo text, unidade text)
language sql stable security definer set search_path to 'public', 'extensions' as $$
  with prods as (
    select p.name, p.ncm, upper(coalesce(nullif(trim(p.unit), ''), 'UN')) as unidade, trim(texto_busca(p.name)) as t
      from inventory_products p
      join ncm_oficial o on o.codigo = p.ncm
     where p.store_id = p_store_id and p.active
       and (o.capitulo not between 1 and 21 or p.ncm_conferido_em is not null)
  ), itens as (
    select d, trim(texto_busca(d)) as t from unnest(coalesce(p_descricoes, '{}'::text[])) d
  ), pares as (
    select i.d, pr.ncm, pr.name, pr.unidade, word_similarity(i.t, pr.t) as sim,
           row_number() over (partition by i.d order by word_similarity(i.t, pr.t) desc) as rn
      from itens i join prods pr on word_similarity(i.t, pr.t) >= 0.6
     where i.t <> ''
  ), votos as (
    select d, ncm, count(*)::int as votos, (array_agg(name order by sim desc))[1] as exemplo,
           mode() within group (order by unidade) as unidade,
           sum(sim) / nullif(sum(sum(sim)) over (partition by d), 0) as parcela,
           row_number() over (partition by d order by sum(sim) desc, count(*) desc) as ord
      from pares where rn <= 10 group by d, ncm
  )
  select d, ncm, votos, round(parcela::numeric, 2), exemplo, unidade from votos where ord = 1
$$;
revoke all on function public.fiscal_parecidos(uuid, text[]) from public, anon, authenticated;
grant execute on function public.fiscal_parecidos(uuid, text[]) to service_role;
