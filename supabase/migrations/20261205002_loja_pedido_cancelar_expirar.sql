-- Pedido do site pago online: cancelar (cliente/loja) e vencer (24 h sem pagar) passam pelo servidor,
-- que apaga a cobrança no Asaas ANTES de cancelar (senão o cliente ainda pagava um pedido cancelado).

-- 1) Cancela um pedido "novo" (e a venda aberta dele no Balcão). Só o servidor chama.
CREATE OR REPLACE FUNCTION public.loja_pedido_cancelar_servidor(p_pedido_id uuid, p_motivo text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE v_p loja_pedidos; v_nota_status text;
BEGIN
  SELECT * INTO v_p FROM loja_pedidos WHERE id = p_pedido_id FOR UPDATE;
  IF NOT FOUND OR v_p.status <> 'novo' THEN RETURN false; END IF;
  IF v_p.balcao_order_id IS NOT NULL THEN
    SELECT status INTO v_nota_status FROM balcao_orders WHERE id = v_p.balcao_order_id;
    IF v_nota_status IN ('finalizada','fiado') THEN RETURN false; END IF;   -- pagou nesse meio-tempo
    IF v_nota_status = 'aberta' THEN
      UPDATE balcao_orders
         SET status = 'cancelada', cancel_reason = 'outro',
             cancel_notes = left('Pedido #' || v_p.numero || ' do site cancelado: ' || p_motivo, 500),
             updated_at = now()
       WHERE id = v_p.balcao_order_id;
    END IF;
  END IF;
  UPDATE loja_pedidos SET status = 'cancelado', motivo_cancelamento = p_motivo, updated_at = now()
   WHERE id = p_pedido_id;
  RETURN true;
END $function$;
REVOKE ALL ON FUNCTION public.loja_pedido_cancelar_servidor(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loja_pedido_cancelar_servidor(uuid, text) TO service_role;

-- 2) De hora em hora: pedido online sem pagamento há mais de 24 h é cancelado (libera o estoque reservado)
DO $$ BEGIN
  PERFORM cron.unschedule('loja-pedidos-expirar');
EXCEPTION WHEN OTHERS THEN NULL; END $$;
SELECT cron.schedule('loja-pedidos-expirar', '15 * * * *',
  $cron$select public.cron_http('loja-pedidos-expirar', 'loja-pedidos-expirar')$cron$);
