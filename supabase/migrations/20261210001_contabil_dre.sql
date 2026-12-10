-- Contabilidade, etapa 1: categoria de despesa nas saídas do caixa + resultado do mês (DRE simples).
-- 1) cash_flow.categoria_contabil: tipo de despesa da saída (o dono confirma; a IA/histórico só sugerem).
--    Saída de vale ou pagamento da equipe já conta como "pessoal" sem precisar classificar.
-- 2) contabil_pendentes: saídas do período sem categoria, com sugestão tirada das que a loja já classificou
--    (descrição parecida). O que não tiver sugestão vai para a IA (função contabil-classificar).
-- 3) contabil_classificar: grava a categoria escolhida (só saídas da própria loja).
-- 4) contabil_dre: números do resultado do período (vendas, custo das peças, despesas por categoria,
--    contas pagas, retiradas). A montagem das linhas fica no app (src/components/relatorios/ResultadoMes.tsx).
-- Acesso: dono ou quem tem permissão de Relatórios (igual ao relatorio_resumo).

-- ------------------------------------------------------------------ 1) coluna
alter table public.cash_flow add column if not exists categoria_contabil text;
alter table public.cash_flow drop constraint if exists cash_flow_categoria_contabil_check;
alter table public.cash_flow add constraint cash_flow_categoria_contabil_check check (
  categoria_contabil is null or categoria_contabil in (
    'pecas_servico', 'estoque', 'pessoal', 'aluguel', 'contas', 'alimentacao', 'transporte',
    'manutencao', 'marketing', 'impostos', 'taxas', 'outras', 'retirada_dono'));

create index if not exists cash_flow_store_saida_cat_idx
  on public.cash_flow (store_id, categoria_contabil) where type = 'saida';

-- ------------------------------------------------------------------ acesso
create or replace function public._contabil_pode(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from store_members sm
     where sm.user_id = auth.uid() and sm.active = true and sm.store_id = p_store_id
       and (sm.role = 'owner' or coalesce(sm.permissions->>'relatorios', 'false') = 'true'));
$$;

-- Saída que já é "pessoal" pelo próprio sistema (vale ou pagamento da equipe)
create or replace function public._contabil_saida_pessoal(p_id uuid, p_category text)
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(p_category, '') = 'Vale'
      or exists (select 1 from vales v where v.cash_flow_id = p_id)
      or exists (select 1 from pagamentos_equipe pe where pe.cash_flow_id = p_id);
$$;

-- ------------------------------------------------------------------ 2) pendentes + sugestão do histórico
create or replace function public.contabil_pendentes(p_store_id uuid, p_ini date, p_fim date)
returns table (id uuid, data date, descricao text, valor numeric, categoria_app text,
               sugestao text, exemplo text, origem text)
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
begin
  if p_ini is null or p_fim is null or p_fim < p_ini or p_fim - p_ini > 1100 then
    raise exception 'Periodo invalido';
  end if;
  if not public._contabil_pode(p_store_id) then
    raise exception 'Sem acesso aos relatorios desta loja';
  end if;

  return query
  with saidas as (
    select cf.id, cf.date, cf.description, cf.amount, cf.category, cf.created_at,
           trim(public.texto_busca(cf.description)) as t
      from cash_flow cf
     where cf.store_id = p_store_id and cf.type = 'saida'
       and cf.estorno_de is null and cf.estornado_em is null
       and cf.categoria_contabil is null
       and cf.date between p_ini and p_fim
       and not public._contabil_saida_pessoal(cf.id, cf.category)
     order by cf.date desc, cf.created_at desc
     limit 500
  ), hist as (
    select trim(public.texto_busca(h.description)) as t, h.categoria_contabil as cat, h.description
      from cash_flow h
     where h.store_id = p_store_id and h.type = 'saida' and h.categoria_contabil is not null
  ), pares as (
    select s.id as sid, h.cat, h.description as ex, similarity(s.t, h.t) as sim,
           row_number() over (partition by s.id order by similarity(s.t, h.t) desc) as rn
      from saidas s join hist h on s.t % h.t
  ), votos as (
    select p.sid, p.cat, min(p.ex) as ex,
           row_number() over (partition by p.sid order by sum(p.sim) desc, count(*) desc) as ord
      from pares p
     where p.sim >= 0.5 and p.rn <= 5
     group by p.sid, p.cat
  )
  select s.id, s.date, s.description, s.amount, s.category,
         v.cat, v.ex, case when v.cat is not null then 'historico' end
    from saidas s left join votos v on v.sid = s.id and v.ord = 1
   order by s.date desc, s.created_at desc;
end;
$$;

-- ------------------------------------------------------------------ 3) gravar categoria
create or replace function public.contabil_classificar(p_store_id uuid, p_itens jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  if not public._contabil_pode(p_store_id) then
    raise exception 'Sem acesso aos relatorios desta loja';
  end if;
  if jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) > 500 then
    raise exception 'Lista invalida';
  end if;

  update cash_flow cf
     set categoria_contabil = nullif(i->>'cat', '')
    from jsonb_array_elements(p_itens) i
   where cf.id = (i->>'id')::uuid
     and cf.store_id = p_store_id
     and cf.type = 'saida';
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ------------------------------------------------------------------ 4) números do resultado
create or replace function public.contabil_dre(p_store_id uuid, p_ini date, p_fim date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tz constant text := 'America/Fortaleza';
  r jsonb;
begin
  if p_ini is null or p_fim is null or p_fim < p_ini or p_fim - p_ini > 1100 then
    raise exception 'Periodo invalido';
  end if;
  if not public._contabil_pode(p_store_id) then
    raise exception 'Sem acesso aos relatorios desta loja';
  end if;

  with saidas as (
    select cf.amount as valor,
           coalesce(cf.categoria_contabil,
                    case when public._contabil_saida_pessoal(cf.id, cf.category) then 'pessoal' end) as cat
      from cash_flow cf
     where cf.store_id = p_store_id and cf.type = 'saida'
       and cf.estorno_de is null and cf.estornado_em is null
       and cf.date between p_ini and p_fim
  ), contas as (
    -- Contas a pagar marcadas como pagas (não passam pelo caixa)
    select b.valor,
           case b.categoria when 'fornecedor' then 'pecas_servico' when 'aluguel' then 'aluguel'
                            when 'conta_fixa' then 'contas' when 'imposto' then 'impostos' else 'outras' end as cat
      from boletos b
     where b.store_id = p_store_id and b.paid_at between p_ini and p_fim
  ), juntas as (
    select cat, valor, false as conta from saidas
    union all
    select cat, valor, true from contas
  )
  select jsonb_build_object(
    'periodo', jsonb_build_object('ini', p_ini, 'fim', p_fim),
    'resumo', public._relatorio_resumo_calc(p_store_id, p_ini, p_fim),
    'categorias', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'cat', g.cat, 'valor', g.valor, 'qtd', g.qtd,
                 'valor_contas', g.valor_contas, 'qtd_contas', g.qtd_contas)
               order by g.valor desc)
          from (select coalesce(cat, 'sem_categoria') as cat,
                       round(sum(valor), 2) as valor,
                       count(*) as qtd,
                       round(coalesce(sum(valor) filter (where conta), 0), 2) as valor_contas,
                       count(*) filter (where conta) as qtd_contas
                  from juntas group by 1) g), '[]'::jsonb),
    'retiradas', (
        select round(coalesce(sum(cf.amount), 0), 2) from cash_flow cf
         where cf.store_id = p_store_id and cf.type = 'retirada'
           and cf.estorno_de is null and cf.estornado_em is null
           and cf.date between p_ini and p_fim),
    -- Custo das peças vendidas do estoque (mesma conta do financeiro_resumo)
    'pecas', (
        select jsonb_build_object(
          'faturamento', round(coalesce(sum(qtd * preco) filter (where custo > 0), 0), 2),
          'custo',       round(coalesce(sum(qtd * custo) filter (where custo > 0), 0), 2),
          'sem_custo_produtos', count(distinct produto) filter (where custo <= 0 and qtd > 0),
          'sem_custo_valor', round(coalesce(sum(qtd * preco) filter (where custo <= 0), 0), 2))
          from inventory_movements mv
          join inventory_products p on p.id = mv.product_id
          cross join lateral (select
              case when mv.type = 'devolucao' then -1 else 1 end * abs(mv.quantity) as qtd,
              coalesce(mv.unit_price,
                       (select s.unit_price from inventory_movements s
                         where mv.type = 'devolucao' and mv.order_id is not null and s.order_id = mv.order_id
                           and s.product_id = mv.product_id and s.type = 'saida_os' and s.unit_price is not null
                         order by s.created_at desc limit 1),
                       p.sale_price, 0) as preco,
              coalesce(nullif(mv.unit_cost, 0), p.cost_price, 0) as custo,
              p.id as produto) c
         where mv.store_id = p_store_id
           and mv.type in ('saida_venda', 'saida_balcao', 'saida_os', 'devolucao')
           and coalesce(mv.local, 'loja') <> 'almox'
           and not (coalesce(mv.skip_cash_flow_trigger, false) and coalesce(mv.notes, '') like 'Kit: %')
           and (mv.created_at at time zone v_tz)::date between p_ini and p_fim)
  ) into r;
  return r;
end;
$$;

revoke all on function public._contabil_pode(uuid) from public, anon;
revoke all on function public._contabil_saida_pessoal(uuid, text) from public, anon;
revoke all on function public.contabil_pendentes(uuid, date, date) from public, anon;
revoke all on function public.contabil_classificar(uuid, jsonb) from public, anon;
revoke all on function public.contabil_dre(uuid, date, date) from public, anon;
-- _contabil_pode e _contabil_saida_pessoal: só por dentro das funções acima (sem grant)
grant execute on function public.contabil_pendentes(uuid, date, date) to authenticated;
grant execute on function public.contabil_classificar(uuid, jsonb) to authenticated;
grant execute on function public.contabil_dre(uuid, date, date) to authenticated;
