-- Base compartilhada de NCM entre as lojas (sugestão para item digitado à mão).
-- Regras:
--  - só NCM e unidade; nunca devolve descrição, nome de loja, preço ou cliente de outra loja;
--  - só o que foi CONFERIDO por gente: item à mão conferido (fiscal_itens_avulsos) ou produto com NCM conferido (ncm_conferido_em);
--  - só sugere quando 2+ lojas diferentes concordam e esse NCM ganha dos outros (empate = não sugere);
--  - a loja que pede não conta (ela já tem a própria memória e os próprios produtos).
-- Só para o servidor (fiscal-sugerir-itens).

create or replace function public.fiscal_outras_lojas(p_store_id uuid, p_descricoes text[])
returns table (descricao text, ncm text, lojas integer, unidade text)
language sql stable security definer set search_path to 'public', 'extensions' as $$
  with base as (
    select f.store_id, f.ncm, f.unidade, f.descricao_norm as t
      from fiscal_itens_avulsos f
     where f.store_id <> p_store_id
    union all
    select p.store_id, p.ncm, upper(coalesce(nullif(trim(p.unit), ''), 'UN')), public.fiscal_desc_norm(p.name)
      from inventory_products p
      join ncm_oficial o on o.codigo = p.ncm
     where p.store_id <> p_store_id and p.active and p.ncm_conferido_em is not null
  ), itens as (
    select d, public.fiscal_desc_norm(d) as t from unnest(coalesce(p_descricoes, '{}'::text[])) d
  ), pares as (
    select i.d, b.store_id, b.ncm, b.unidade
      from itens i join base b on similarity(i.t, b.t) >= 0.5
     where i.t <> ''
  ), por_ncm as (
    select d, ncm, count(distinct store_id)::int as lojas, mode() within group (order by unidade) as unidade
      from pares group by d, ncm
  ), ordem as (
    select *, row_number() over (partition by d order by lojas desc, ncm) as ord,
           lead(lojas) over (partition by d order by lojas desc, ncm) as segundo
      from por_ncm
  )
  select d, ncm, lojas, unidade from ordem
   where ord = 1 and lojas >= 2 and lojas > coalesce(segundo, 0)
$$;
revoke all on function public.fiscal_outras_lojas(uuid, text[]) from public, anon, authenticated;
grant execute on function public.fiscal_outras_lojas(uuid, text[]) to service_role;
