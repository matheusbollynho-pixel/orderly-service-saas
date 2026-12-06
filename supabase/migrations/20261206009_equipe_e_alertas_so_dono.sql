-- SEGURANÇA (auditoria de 06/12):
-- 1) mechanics / staff_members: a política "store" (FOR ALL) deixava qualquer membro da loja gravar direto pela
--    API — um mecânico podia aumentar a própria % de comissão. O app não grava direto nessas tabelas: a tela
--    Equipe usa salvar_pessoa_equipe() (SECURITY DEFINER, exige a permissão "equipe"), e os gatilhos/funções
--    de comissão também são DEFINER. Fica: membro lê; gravar direto só o dono.
-- 2) store_settings: a 20261206008 liberou para a equipe os limites da agenda e os alertas de WhatsApp
--    (boletos/resumo financeiro), mas esses cartões já são só do dono na tela. Um funcionário podia trocar o
--    número que recebe os alertas e o resumo financeiro do dono. Agora a equipe só muda o prazo de aviso de
--    validade (Relatórios › Validade) e os carimbos de data do sistema.

-- 1) Equipe
DROP POLICY IF EXISTS "mechanics: store" ON public.mechanics;
CREATE POLICY "mechanics: membro le" ON public.mechanics FOR SELECT TO authenticated
  USING (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active = true));
CREATE POLICY "mechanics: dono grava" ON public.mechanics FOR ALL TO authenticated
  USING (public.sou_dono_da_loja(store_id)) WITH CHECK (public.sou_dono_da_loja(store_id));

DROP POLICY IF EXISTS "staff_members: store" ON public.staff_members;
CREATE POLICY "staff_members: membro le" ON public.staff_members FOR SELECT TO authenticated
  USING (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active = true));
CREATE POLICY "staff_members: dono grava" ON public.staff_members FOR ALL TO authenticated
  USING (public.sou_dono_da_loja(store_id)) WITH CHECK (public.sou_dono_da_loja(store_id));

-- 2) store_settings: lista de colunas liberadas para a equipe fica só com validade + carimbos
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

  -- 3) Equipe: só as colunas liberadas (tela Relatórios › Validade + carimbos do sistema).
  --    Lista de LIBERADAS: coluna nova já nasce só do dono.
  FOR v_col IN SELECT k FROM jsonb_object_keys(v_new) AS k LOOP
    IF v_col = ANY (ARRAY[
         'updated_at', 'dias_aviso_validade',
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
