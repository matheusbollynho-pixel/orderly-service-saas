-- NCM certo nos produtos (item 11). Nada aqui usa IA: a sugestão vem da tabela oficial e dos
-- produtos da própria loja, e o dono sempre confirma ("Usar") antes de gravar.

-- 1) Tabela NCM oficial (Portal Único Siscomex, perfil público). Só os códigos de 8 dígitos vigentes.
--    descricao_completa junta os níveis de cima (o nome do código sozinho costuma ser só "Outros").
--    Os dados são carregados à parte (script ncm_carregar em ferramentas/sql-speedseekos).
create table if not exists public.ncm_oficial (
  codigo text primary key check (codigo ~ '^[0-9]{8}$'),
  descricao text not null,
  descricao_completa text not null,
  capitulo smallint not null,
  busca text not null
);
alter table public.ncm_oficial enable row level security;
drop policy if exists "ncm_oficial: leitura" on public.ncm_oficial;
create policy "ncm_oficial: leitura" on public.ncm_oficial for select to authenticated using (true);
revoke all on public.ncm_oficial from anon, authenticated;
grant select on public.ncm_oficial to authenticated;

-- 2) "Este NCM está certo": o dono conferiu um código que a revisão achou estranho (não pergunta de novo)
alter table public.inventory_products add column if not exists ncm_conferido_em timestamptz;

-- 3) Texto para comparar (minúsculo, sem acento)
create or replace function public.texto_busca(t text)
returns text language sql immutable as $$
  select lower(translate(coalesce(t, ''),
    'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
    'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'))
$$;

-- 4) Revisão: produtos ativos da loja com NCM vazio, inexistente na tabela oficial, ou de capítulo
--    que não combina com loja de veículos (01 a 21: animais, plantas, alimentos).
--    Sugestão = o código que os produtos PARECIDOS da mesma loja usam (mesma primeira palavra do nome
--    e nome parecido; só produtos com NCM aceito votam). Não é certeza: se a loja errou o NCM de um
--    grupo inteiro, a sugestão repete o erro. Por isso a tela mostra a descrição oficial e o dono confirma.
--    forte = pelo menos 3 parecidos e 60% do peso no mesmo código.
create or replace function public.ncm_revisao(p_store_id uuid)
returns table (product_id uuid, nome text, ncm_atual text, ncm_atual_descricao text, motivo text,
               sugestao text, sugestao_descricao text, votos int, exemplo text, forte boolean)
language sql stable security definer set search_path to 'public', 'extensions'
as $$
  with loja as (
    select s.id from store_settings s
     where s.id = p_store_id
       and (exists (select 1 from store_members sm where sm.store_id = s.id and sm.user_id = auth.uid() and sm.active = true)
            or is_saas_admin())
  ), prods as (
    select p.id, p.name, nullif(regexp_replace(coalesce(p.ncm, ''), '\D', '', 'g'), '') as ncm,
           p.ncm_conferido_em, trim(texto_busca(p.name)) as t
      from inventory_products p join loja on p.store_id = loja.id
     where p.active
  ), cls as (
    select pr.*, split_part(pr.t, ' ', 1) as w1, o.descricao_completa,
           case when pr.ncm is null or pr.ncm ~ '^0+$' then 'sem_ncm'
                when o.codigo is null then 'nao_existe'
                when o.capitulo between 1 and 21 and pr.ncm_conferido_em is null then 'nao_combina'
           end as motivo
      from prods pr left join ncm_oficial o on o.codigo = pr.ncm
  ), pares as (
    select r.id, b.ncm, b.name, similarity(r.t, b.t) as sim
      from cls r join cls b on b.w1 = r.w1 and b.motivo is null and b.id <> r.id
     where r.motivo is not null and r.w1 <> ''
  ), top as (
    select * from (select p.*, row_number() over (partition by p.id order by p.sim desc) as rn
                     from pares p where p.sim >= 0.35) x
     where rn <= 10
  ), votos as (
    select t.id, t.ncm, count(*)::int as votos, (array_agg(t.name order by t.sim desc))[1] as exemplo,
           sum(t.sim) / nullif(sum(sum(t.sim)) over (partition by t.id), 0) as parcela,
           row_number() over (partition by t.id order by sum(t.sim) desc, count(*) desc) as ord
      from top t group by t.id, t.ncm
  )
  select r.id, r.name, r.ncm, r.descricao_completa, r.motivo,
         v.ncm, o2.descricao_completa, v.votos, v.exemplo,
         coalesce(v.votos >= 3 and v.parcela >= 0.6, false)
    from cls r
    left join votos v on v.id = r.id and v.ord = 1
    left join ncm_oficial o2 on o2.codigo = v.ncm
   where r.motivo is not null
   order by r.motivo, coalesce(v.votos >= 3 and v.parcela >= 0.6, false) desc, r.name
$$;
revoke all on function public.ncm_revisao(uuid) from public, anon;
grant execute on function public.ncm_revisao(uuid) to authenticated;

-- 5) Busca na tabela oficial: por código (começo) ou por palavras da descrição (todas precisam aparecer)
create or replace function public.ncm_buscar(p_texto text)
returns table (codigo text, descricao_completa text)
language sql stable set search_path to 'public'
as $$
  with q as (
    select regexp_replace(coalesce(p_texto, ''), '\D', '', 'g') as dig, texto_busca(p_texto) as t
  ), palavras as (
    select array_agg('%' || w || '%') as ws
      from q, regexp_split_to_table(q.t, '\s+') w
     where length(w) >= 3
  )
  select o.codigo, o.descricao_completa
    from ncm_oficial o, q, palavras
   where (length(q.dig) >= 4 and q.t ~ '^[0-9. ]+$' and o.codigo like q.dig || '%')
      or (palavras.ws is not null and o.busca like all (palavras.ws))
   order by o.codigo
   limit 30
$$;
revoke all on function public.ncm_buscar(text) from public, anon;
grant execute on function public.ncm_buscar(text) to authenticated;
