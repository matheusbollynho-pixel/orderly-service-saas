-- SEGURANÇA (auditoria do site, 06/12): o que um visitante SEM login conseguia fazer só com a chave pública
-- (a mesma que vai no site da loja). Funções no Postgres nascem executáveis por PUBLIC; as SECURITY DEFINER
-- abaixo não conferiam quem chama.

-- 1) Visão de estoque baixo: rodava como dono do banco (sem RLS) → qualquer um lia produtos de TODAS as lojas
--    com custo, margem, fornecedor e observações. Ninguém usa (app, site e funções). Passa a respeitar o RLS
--    de inventory_products (membro só vê a própria loja) e sai do alcance do anônimo.
ALTER VIEW public.inventory_low_stock SET (security_invoker = true);
REVOKE ALL ON public.inventory_low_stock FROM anon;

-- 2) Apagar fotos de checklist antigas: qualquer um chamava com 0 dias e apagava as fotos de checklist de todas
--    as lojas. Só o cron (postgres) usa.
REVOKE EXECUTE ON FUNCTION public.delete_old_checklist_photos() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.delete_old_checklist_photos(integer) FROM PUBLIC, anon, authenticated;

-- 3) Função de teste antiga: lançava pagamento de R$ 0,01 na última OS de um cliente "Matheus" e disparava a
--    pesquisa. Ninguém chama (o app tinha só um export sem uso).
DROP FUNCTION IF EXISTS public.test_satisfaction_survey_4seconds();

-- 4) Envio da pesquisa de satisfação por WhatsApp para qualquer telefone: só o gatilho de pagamentos
--    (trigger_send_survey_rpc, SECURITY DEFINER) usa.
REVOKE EXECUTE ON FUNCTION public.send_satisfaction_message_rpc(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- 5) Falhas do cron (mensagens internas de erro): o anônimo passava (a checagem só olhava 'authenticated').
--    Agora só super admin (painel) ou servidor (system-health-check).
CREATE OR REPLACE FUNCTION public.get_failed_cron_runs(since timestamp with time zone)
 RETURNS TABLE(jobname text, status text, start_time timestamp with time zone, return_message text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'cron'
AS $function$
BEGIN
  IF NOT (public.is_saas_admin() OR coalesce(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'Acesso negado';
  END IF;
  RETURN QUERY SELECT j.jobname, d.status, d.start_time, d.return_message
    FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid
   WHERE d.start_time >= since AND d.status = 'failed' ORDER BY d.start_time DESC;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.get_failed_cron_runs(timestamp with time zone) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_failed_cron_runs(timestamp with time zone) TO authenticated, service_role;

-- 6) Folha / prévia de pagamento da equipe e recálculo de kit: são do app (login de membro), não do visitante.
REVOKE EXECUTE ON FUNCTION public.folha_equipe(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.periodo_pagamento(uuid, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.previa_pagamento(uuid, date, date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fn_kit_recalcular(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.folha_equipe(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.periodo_pagamento(uuid, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.previa_pagamento(uuid, date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_kit_recalcular(uuid) TO authenticated, service_role;

-- 7) Avaliações: qualquer um gravava avaliação em qualquer loja (aparece no painel e no feed público).
--    As páginas públicas gravam pela função satisfaction-public (servidor), não por esta política.
DROP POLICY IF EXISTS "satisfaction_ratings: anon insert" ON public.satisfaction_ratings;
