-- Resultado do mês no WhatsApp do dono (dia 1º, 8h): fechamento do mês anterior.
-- 1) _contabil_dre_calc: a conta do contabil_dre sem checagem de login, para o robô (só service_role).
--    contabil_dre continua igual para o app: mesma checagem de acesso, mesmo resultado.
-- 2) store_settings.financeiro_resumo_mensal (liga/desliga, DESLIGADO em todas as lojas) e a marca de envio.
--    Leitura coluna a coluna: as colunas novas precisam de grant select, senão Configurações quebra.
-- 3) Agenda: dia 1º às 8h de Brasília (11h UTC). Só manda para loja que ligar a chave.

-- ------------------------------------------------------------------ 1) cálculo interno
create or replace function public._contabil_dre_calc(p_store_id uuid, p_ini date, p_fim date)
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

create or replace function public.contabil_dre(p_store_id uuid, p_ini date, p_fim date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public._contabil_pode(p_store_id) then
    raise exception 'Sem acesso aos relatorios desta loja';
  end if;
  return public._contabil_dre_calc(p_store_id, p_ini, p_fim);
end;
$$;

revoke all on function public._contabil_dre_calc(uuid, date, date) from public, anon, authenticated;
grant execute on function public._contabil_dre_calc(uuid, date, date) to service_role;
revoke all on function public.contabil_dre(uuid, date, date) from public, anon;
grant execute on function public.contabil_dre(uuid, date, date) to authenticated;

-- ------------------------------------------------------------------ 2) liga/desliga e marca de envio
alter table public.store_settings add column if not exists financeiro_resumo_mensal boolean not null default false;
alter table public.store_settings add column if not exists financeiro_mensal_enviado_em date;
grant select (financeiro_resumo_mensal, financeiro_mensal_enviado_em) on public.store_settings to authenticated;

-- ------------------------------------------------------------------ 3) agenda
select cron.unschedule(jobid) from cron.job where jobname = 'financeiro-resumo-mensal';
select cron.schedule('financeiro-resumo-mensal', '0 11 1 * *',
  $$select public.cron_http('financeiro-resumo-mensal', 'financeiro-resumo', '{"tipo":"mensal"}'::jsonb, 60000)$$);
