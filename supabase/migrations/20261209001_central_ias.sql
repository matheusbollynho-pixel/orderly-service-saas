-- Central de IAs (Configurações › IAs)
-- 1) A loja liga/desliga cada IA. Lista das DESLIGADAS: vazia = tudo ligado (nada muda para quem já usa).
--    Ids em supabase/functions/_shared/iasCatalogo.ts. O atendimento no WhatsApp continua em ai_enabled.
alter table public.store_settings
  add column if not exists ia_desligadas text[] not null default '{}';

-- 2) Gasto de IA da loja no período do orçamento (a tabela ai_usage_log só o admin da plataforma lê).
--    Mesmo período do checkAiBudget: desde o dia 1º do mês, ou desde o saldo avulso quando houver.
--    Só devolve dados da loja de quem chama (membro ativo) ou para o admin da plataforma.
create or replace function public.ia_uso_do_mes(p_store_id uuid)
returns table (function_name text, usos bigint, custo_usd numeric, desde timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  with loja as (
    select s.id,
           case when s.ai_budget_avulso_desde is not null and s.ai_monthly_budget_brl is not null
                then s.ai_budget_avulso_desde
                else date_trunc('month', now()) end as desde
      from store_settings s
     where s.id = p_store_id
       and (exists (select 1 from store_members sm
                     where sm.store_id = s.id and sm.user_id = auth.uid() and sm.active = true)
            or is_saas_admin())
  )
  select u.function_name, count(*)::bigint, coalesce(sum(u.cost_usd), 0)::numeric, l.desde
    from loja l
    join ai_usage_log u on u.store_id = l.id and u.created_at >= l.desde
   group by u.function_name, l.desde
$$;

revoke all on function public.ia_uso_do_mes(uuid) from public, anon;
grant execute on function public.ia_uso_do_mes(uuid) to authenticated;
