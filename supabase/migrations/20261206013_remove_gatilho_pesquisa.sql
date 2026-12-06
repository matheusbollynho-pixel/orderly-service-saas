-- Pesquisa de satisfação: gatilho antigo em payments sabotava a pesquisa de verdade.
-- Desde 17/11 a função send-satisfaction-survey exige CRON_SECRET (o gatilho não manda → 403),
-- mas o gatilho marcava a OS como "pesquisa enviada" ANTES de chamar. Resultado: OS paga nunca
-- recebia a pesquisa (send-satisfaction-bulk só pega satisfaction_survey_sent_at IS NULL) e ainda
-- gastava a cota diária da loja. A pesquisa oficial é só a send-satisfaction-bulk (cron gotejamento).

DROP TRIGGER IF EXISTS trigger_payment_send_survey ON public.payments;
DROP FUNCTION IF EXISTS public.trigger_send_survey_rpc();
DROP FUNCTION IF EXISTS public.send_satisfaction_message_rpc(uuid, text, text);

-- Devolve para a fila as OS entregues nos últimos 7 dias que o gatilho marcou sem enviar
-- (marcação no mesmo instante de um pagamento e nenhuma avaliação criada).
-- Fora: a OS de teste da Rei de 06/12.
UPDATE public.service_orders so
   SET satisfaction_survey_sent_at = NULL
 WHERE so.status = 'concluida_entregue'
   AND so.satisfaction_survey_sent_at > now() - interval '7 days'
   AND so.id <> '761da317-6406-480d-a7bd-137a0fed20c8'
   AND NOT EXISTS (SELECT 1 FROM public.satisfaction_ratings r WHERE r.order_id = so.id)
   AND EXISTS (SELECT 1 FROM public.payments p WHERE p.order_id = so.id
                AND abs(extract(epoch FROM so.satisfaction_survey_sent_at - p.created_at)) < 2);
