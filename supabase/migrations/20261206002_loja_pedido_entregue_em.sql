-- Data em que o cliente recebeu (ou retirou) o pedido do site. Conta o prazo de 7 dias do direito de
-- arrependimento (CDC art. 49) e os 90 dias de garantia no "Quero devolver" do site.
--  * grava sozinha quando a loja marca "Entregue — concluir";
--  * a equipe corrige pela tela (ex.: marcou dias depois de o rastreio mostrar entregue).

ALTER TABLE public.loja_pedidos ADD COLUMN IF NOT EXISTS entregue_em timestamptz;

-- Pedidos já concluídos: a última mudança foi a conclusão
UPDATE public.loja_pedidos SET entregue_em = updated_at WHERE status = 'concluido' AND entregue_em IS NULL;

CREATE OR REPLACE FUNCTION public.fn_loja_pedido_entregue_em()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.status = 'concluido' AND OLD.status IS DISTINCT FROM 'concluido' AND NEW.entregue_em IS NULL THEN
    NEW.entregue_em := now();
  END IF;
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_loja_pedido_entregue_em ON public.loja_pedidos;
CREATE TRIGGER trg_loja_pedido_entregue_em
  BEFORE UPDATE OF status ON public.loja_pedidos
  FOR EACH ROW EXECUTE FUNCTION fn_loja_pedido_entregue_em();

-- Equipe da loja corrige a data de entrega (dia em que o cliente recebeu; não pode ser futura nem antes do pedido)
CREATE OR REPLACE FUNCTION public.loja_pedido_data_entrega(p_pedido_id uuid, p_data date)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE v_p loja_pedidos; v_hoje date := (now() AT TIME ZONE 'America/Bahia')::date;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sem login'; END IF;
  SELECT * INTO v_p FROM loja_pedidos WHERE id = p_pedido_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado'; END IF;
  IF NOT EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.store_id = v_p.store_id) THEN
    RAISE EXCEPTION 'Sem acesso a este pedido';
  END IF;
  IF v_p.status <> 'concluido' THEN RAISE EXCEPTION 'Só pedido entregue (concluído) tem data de entrega.'; END IF;
  IF p_data IS NULL OR p_data > v_hoje THEN RAISE EXCEPTION 'A data de entrega não pode ser depois de hoje.'; END IF;
  IF p_data < (v_p.created_at AT TIME ZONE 'America/Bahia')::date THEN RAISE EXCEPTION 'A data de entrega não pode ser antes do pedido.'; END IF;
  UPDATE loja_pedidos SET entregue_em = (p_data + time '12:00') AT TIME ZONE 'America/Bahia', updated_at = now()
   WHERE id = p_pedido_id RETURNING entregue_em INTO v_p.entregue_em;
  RETURN v_p.entregue_em;
END $function$;

REVOKE ALL ON FUNCTION public.loja_pedido_data_entrega(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loja_pedido_data_entrega(uuid, date) TO authenticated;

-- ---------------------------------------------------------------- entrega concluída sozinha (Melhor Envio)
-- O cron loja-entregas-conferir lê as etiquetas ENTREGUES no Melhor Envio da loja e conclui o pedido com a
-- data real. Precisa da permissão de ler etiquetas (orders-read): conta conectada antes disso tem que reconectar.
ALTER TABLE public.melhor_envio_contas ADD COLUMN IF NOT EXISTS escopos text;

DROP FUNCTION IF EXISTS public.melhor_envio_status(uuid);
CREATE FUNCTION public.melhor_envio_status(p_store_id uuid)
RETURNS TABLE(conectado boolean, conta_nome text, conta_email text, conectado_em timestamptz, confere_entregas boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT (c.store_id IS NOT NULL), c.conta_nome, c.conta_email, c.conectado_em, coalesce(c.escopos LIKE '%orders-read%', false)
    FROM (SELECT 1) x
    LEFT JOIN melhor_envio_contas c ON c.store_id = p_store_id
   WHERE EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.store_id = p_store_id);
$function$;
REVOKE ALL ON FUNCTION public.melhor_envio_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.melhor_envio_status(uuid) TO authenticated, service_role;

DO $$ BEGIN
  PERFORM cron.unschedule('loja-entregas-conferir');
EXCEPTION WHEN OTHERS THEN NULL; END $$;
SELECT cron.schedule('loja-entregas-conferir', '40 */3 * * *',
  $cron$select public.cron_http('loja-entregas-conferir', 'loja-entregas-conferir')$cron$);
