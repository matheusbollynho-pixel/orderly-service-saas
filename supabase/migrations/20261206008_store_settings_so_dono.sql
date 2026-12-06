-- SEGURANÇA: configurações da loja (store_settings) só o DONO muda pelo navegador.
-- Antes, a política "store_settings: owner update" deixava qualquer membro ativo (funcionário, gerente) mudar
-- regras de nota fiscal, juros das parcelas, dados da empresa, textos, loja online etc. pela API — a tela de
-- Configurações já era só do dono, mas a trava não estava no banco.
-- Regra nova (mesmo gatilho trg_store_settings_protege, criado na 20261206006):
--   1) Colunas de cobrança/plano/integração: só servidor (auth.uid() nulo) ou super admin — igual antes.
--   2) Todas as outras: só o dono (store_members.role = 'owner'), servidor ou super admin.
--      EXCEÇÃO: o que telas da equipe gravam de propósito (lista "liberadas_equipe"):
--        Agenda (LimitesAgendaCard): max_agendamentos_dia, max_por_horario
--        Boletos (AlertasBoletoCard): boleto_notify_phone_1/2, alerta_validade_whatsapp, financeiro_resumo_*
--        Relatórios › Validade (ValidadeEstoque): dias_aviso_validade
--        + carimbos de data que o sistema mexe (updated_at, *_enviado_em).
-- É lista de LIBERADAS (não de bloqueadas): coluna nova em store_settings já nasce só do dono. Se uma tela da
-- equipe passar a gravar coluna nova, acrescente aqui.

CREATE OR REPLACE FUNCTION public.fn_store_settings_protege()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_col text;
  v_new jsonb := to_jsonb(NEW);
  v_old jsonb := to_jsonb(OLD);
BEGIN
  IF auth.uid() IS NULL OR public.is_saas_admin() THEN
    RETURN NEW;
  END IF;

  -- 1) Só o suporte do SpeedSeekOS
  FOREACH v_col IN ARRAY ARRAY[
    'plan', 'trial_ends_at', 'custom_features', 'active',
    'ai_monthly_budget_brl', 'ai_monthly_limit', 'ai_budget_avulso_desde',
    'asaas_api_key', 'asaas_api_key_servicos', 'asaas_customer_id',
    'whatsapp_instance_url', 'whatsapp_instance_token', 'whatsapp_provider',
    'subdomain', 'custom_domain', 'owner_email', 'id'
  ] LOOP
    IF (v_new -> v_col) IS DISTINCT FROM (v_old -> v_col) THEN
      RAISE EXCEPTION 'Só o suporte do SpeedSeekOS altera "%" desta loja.', v_col USING ERRCODE = '42501';
    END IF;
  END LOOP;

  -- 2) Dono da loja: pode o resto
  IF EXISTS (SELECT 1 FROM store_members sm
              WHERE sm.user_id = auth.uid() AND sm.active AND sm.store_id = NEW.id AND sm.role = 'owner') THEN
    RETURN NEW;
  END IF;

  -- 3) Equipe: só as colunas liberadas
  FOR v_col IN SELECT k FROM jsonb_object_keys(v_new) AS k LOOP
    IF v_col = ANY (ARRAY[
         'updated_at',
         'max_agendamentos_dia', 'max_por_horario',
         'boleto_notify_phone_1', 'boleto_notify_phone_2', 'alerta_validade_whatsapp',
         'financeiro_resumo_diario', 'financeiro_resumo_semanal',
         'dias_aviso_validade',
         'alerta_validade_enviado_em', 'financeiro_diario_enviado_em', 'financeiro_semanal_enviado_em'
       ]) THEN
      CONTINUE;
    END IF;
    IF (v_new -> v_col) IS DISTINCT FROM (v_old -> v_col) THEN
      RAISE EXCEPTION 'Só o dono da loja altera "%" nas configurações.', v_col USING ERRCODE = '42501';
    END IF;
  END LOOP;

  RETURN NEW;
END $function$;
