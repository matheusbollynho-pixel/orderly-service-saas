-- Conferente fiscal: a IA confere se o NCM de cada produto combina com o nome dele
-- (ex.: "TANQUE LANDER" com 4011.40.00, que é pneu de moto). Cada produto é conferido uma vez por NCM;
-- se o NCM do produto mudar, ele volta a ser conferido. Nada é gravado no produto sem o dono clicar:
-- o resultado aparece no "Revisar NCM" do estoque e no aviso dentro da venda (ncm_revisao).

-- 1) Resultado da conferência por produto + NCM (só o servidor grava)
create table if not exists public.fiscal_ncm_ia (
  product_id uuid not null references public.inventory_products(id) on delete cascade,
  ncm text not null check (ncm ~ '^[0-9]{8}$'),
  store_id uuid not null,
  resultado text not null check (resultado in ('combina', 'nao_combina', 'nao_sei')),
  motivo text,
  ncm_sugerido text check (ncm_sugerido is null or ncm_sugerido ~ '^[0-9]{8}$'),
  checado_em timestamptz not null default now(),
  primary key (product_id, ncm)
);
create index if not exists fiscal_ncm_ia_store_idx on public.fiscal_ncm_ia (store_id, resultado);
alter table public.fiscal_ncm_ia enable row level security;
drop policy if exists "fiscal_ncm_ia: leitura da loja" on public.fiscal_ncm_ia;
create policy "fiscal_ncm_ia: leitura da loja" on public.fiscal_ncm_ia for select to authenticated
  using (store_id in (select sm.store_id from public.store_members sm where sm.user_id = auth.uid() and sm.active = true));
revoke all on public.fiscal_ncm_ia from anon, authenticated;
grant select on public.fiscal_ncm_ia to authenticated;

-- 2) Próximos produtos para a IA conferir: ativos, com NCM que existe e não é de animal/alimento
--    (esses a revisão já mostra), que o dono ainda não marcou como certo e que não foram conferidos
--    com o NCM de hoje. p_ids: só estes produtos (ex.: os da venda). Só o servidor chama.
create or replace function public.fiscal_ncm_ia_pendentes(p_store_id uuid, p_limite int default 40, p_ids uuid[] default null)
returns table (product_id uuid, nome text, ncm text, ncm_descricao text, faltam bigint)
language sql stable security definer set search_path to 'public' as $$
  with base as (
    select p.id, p.name, regexp_replace(coalesce(p.ncm, ''), '\D', '', 'g') as ncm
      from inventory_products p
     where p.store_id = p_store_id and p.active and p.ncm_conferido_em is null
       and (p_ids is null or p.id = any(p_ids))
  ), pend as (
    select b.id, b.name, b.ncm, o.descricao_completa
      from base b join ncm_oficial o on o.codigo = b.ncm
     where o.capitulo not between 1 and 21
       and not exists (select 1 from fiscal_ncm_ia f where f.product_id = b.id and f.ncm = b.ncm)
  )
  select id, name, ncm, descricao_completa, count(*) over ()
    from pend order by name limit greatest(1, least(coalesce(p_limite, 40), 60))
$$;
revoke all on function public.fiscal_ncm_ia_pendentes(uuid, int, uuid[]) from public, anon, authenticated;
grant execute on function public.fiscal_ncm_ia_pendentes(uuid, int, uuid[]) to service_role;

-- 3) Revisão de NCM: além de sem NCM / código inexistente / capítulo de animal-alimento,
--    mostra o que a IA achou que não combina ('ia_nao_combina'). Sugestão: o código dos produtos
--    parecidos da loja (se for diferente do atual); senão, o que a IA sugeriu (código que existe).
drop function if exists public.ncm_revisao(uuid);
create function public.ncm_revisao(p_store_id uuid)
returns table (product_id uuid, nome text, ncm_atual text, ncm_atual_descricao text, motivo text,
               sugestao text, sugestao_descricao text, votos int, exemplo text, forte boolean, ia_motivo text)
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
    select pr.*, split_part(pr.t, ' ', 1) as w1, o.descricao_completa, ia.motivo as ia_motivo, ia.ncm_sugerido as ia_sugerido,
           case when pr.ncm is null or pr.ncm ~ '^0+$' then 'sem_ncm'
                when o.codigo is null then 'nao_existe'
                when o.capitulo between 1 and 21 and pr.ncm_conferido_em is null then 'nao_combina'
                when ia.resultado = 'nao_combina' and pr.ncm_conferido_em is null then 'ia_nao_combina'
           end as motivo
      from prods pr
      left join ncm_oficial o on o.codigo = pr.ncm
      left join fiscal_ncm_ia ia on ia.product_id = pr.id and ia.ncm = pr.ncm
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
  ), final as (
    select r.*, v.votos as v_votos, v.exemplo as v_exemplo, v.parcela as v_parcela,
           case when v.ncm is not null and v.ncm is distinct from r.ncm then v.ncm end as v_ncm,
           (select o.codigo from ncm_oficial o where o.codigo = r.ia_sugerido and r.ia_sugerido is distinct from r.ncm) as ia_ok
      from cls r left join votos v on v.id = r.id and v.ord = 1
     where r.motivo is not null
  )
  select f.id, f.name, f.ncm, f.descricao_completa, f.motivo,
         coalesce(f.v_ncm, case when f.motivo = 'ia_nao_combina' then f.ia_ok end),
         o2.descricao_completa,
         case when f.v_ncm is not null then f.v_votos end,
         case when f.v_ncm is not null then f.v_exemplo end,
         coalesce(f.v_ncm is not null and f.v_votos >= 3 and f.v_parcela >= 0.6, false),
         case when f.motivo = 'ia_nao_combina' then f.ia_motivo end
    from final f
    left join ncm_oficial o2 on o2.codigo = coalesce(f.v_ncm, case when f.motivo = 'ia_nao_combina' then f.ia_ok end)
   order by f.motivo, coalesce(f.v_ncm is not null and f.v_votos >= 3 and f.v_parcela >= 0.6, false) desc, f.name
$$;
revoke all on function public.ncm_revisao(uuid) from public, anon;
grant execute on function public.ncm_revisao(uuid) to authenticated;
