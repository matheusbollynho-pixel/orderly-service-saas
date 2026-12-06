-- SEGURANÇA (parte 1 de 2 — só acrescenta; pode aplicar antes de publicar o app):
-- 1) Colunas de cobrança/plano/integração de store_settings só mudam pelo servidor (service role, funções com
--    auth.uid() nulo) ou pelo super admin. Antes, a política "owner update" deixava QUALQUER membro da loja
--    (inclusive funcionário) mudar plan, trial_ends_at, chaves do Asaas, token do WhatsApp etc. pelo navegador.
-- 2) asaas_contas_loja(): a tela só precisa saber se a loja tem 1 ou 2 contas Asaas, sem ler as chaves.
-- 3) admin_lojas_whatsapp(): token do WhatsApp das lojas só para o super admin (painel).
-- Parte 2 (20261206007) esconde as colunas secretas do navegador — aplicar SÓ depois de publicar o app novo.

CREATE OR REPLACE FUNCTION public.fn_store_settings_protege()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE v_col text;
BEGIN
  IF auth.uid() IS NULL OR public.is_saas_admin() THEN
    RETURN NEW;
  END IF;
  FOREACH v_col IN ARRAY ARRAY[
    'plan', 'trial_ends_at', 'custom_features', 'active',
    'ai_monthly_budget_brl', 'ai_monthly_limit', 'ai_budget_avulso_desde',
    'asaas_api_key', 'asaas_api_key_servicos', 'asaas_customer_id',
    'whatsapp_instance_url', 'whatsapp_instance_token', 'whatsapp_provider',
    'subdomain', 'custom_domain', 'owner_email'
  ] LOOP
    IF (to_jsonb(NEW) -> v_col) IS DISTINCT FROM (to_jsonb(OLD) -> v_col) THEN
      RAISE EXCEPTION 'Só o suporte do SpeedSeekOS altera "%" desta loja.', v_col USING ERRCODE = '42501';
    END IF;
  END LOOP;
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_store_settings_protege ON public.store_settings;
CREATE TRIGGER trg_store_settings_protege
  BEFORE UPDATE ON public.store_settings
  FOR EACH ROW EXECUTE FUNCTION public.fn_store_settings_protege();

-- Quantas contas Asaas a loja tem (sem expor as chaves). Membro ativo da loja.
CREATE OR REPLACE FUNCTION public.asaas_contas_loja(p_store_id uuid)
RETURNS TABLE(pecas boolean, servicos boolean, duas_contas boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT nullif(trim(s.asaas_api_key), '') IS NOT NULL,
         nullif(trim(s.asaas_api_key_servicos), '') IS NOT NULL,
         nullif(trim(s.asaas_api_key), '') IS NOT NULL AND nullif(trim(s.asaas_api_key_servicos), '') IS NOT NULL
           AND trim(s.asaas_api_key) <> trim(s.asaas_api_key_servicos)
    FROM store_settings s
   WHERE s.id = p_store_id
     AND EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.store_id = p_store_id);
$function$;
REVOKE ALL ON FUNCTION public.asaas_contas_loja(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.asaas_contas_loja(uuid) TO authenticated;

-- Token do WhatsApp de todas as lojas: só super admin (painel /admin).
CREATE OR REPLACE FUNCTION public.admin_lojas_whatsapp()
RETURNS TABLE(store_id uuid, whatsapp_instance_token text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.is_saas_admin() THEN RAISE EXCEPTION 'Só super admin'; END IF;
  RETURN QUERY SELECT s.id, s.whatsapp_instance_token FROM store_settings s;
END $function$;
REVOKE ALL ON FUNCTION public.admin_lojas_whatsapp() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_lojas_whatsapp() TO authenticated;
