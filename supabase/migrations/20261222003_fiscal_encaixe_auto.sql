-- Preenchimento automático dos dados fiscais (encaixe pela família aprovada) vira opção da loja.
-- Desligado: descrição nova digitada à mão abre a conferência antes da nota, como era antes.
-- Padrão desligado (tem loja que prefere ver tudo antes); Bandara já usa e fica ligada.
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_encaixe_auto boolean NOT NULL DEFAULT false;

-- store_settings libera SELECT coluna a coluna: sem isto a tela de Configurações inteira para de carregar
GRANT SELECT (fiscal_encaixe_auto) ON public.store_settings TO authenticated;

UPDATE public.store_settings SET fiscal_encaixe_auto = true WHERE id = '9fd27114-97d1-48cd-ad09-1b057fa9c185';

-- Mesma função de 20261222001, só com a checagem da opção no começo
create or replace function public.fiscal_encaixar(p_descricoes text[], p_store_id uuid)
returns integer
language plpgsql security definer set search_path to 'public' as $$
declare
  d text; n text; f public.fiscal_familias%rowtype; k int := 0;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'Só o servidor encaixa.'; end if;
  if p_store_id is null then return 0; end if;
  if not coalesce((select s.fiscal_encaixe_auto from store_settings s where s.id = p_store_id), false) then return 0; end if;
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
