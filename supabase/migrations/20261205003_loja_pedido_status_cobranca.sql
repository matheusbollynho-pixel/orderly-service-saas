-- Fecha a brecha: o cliente (ou a equipe) chamando a RPC loja_pedido_status direto cancelava um pedido
-- com cobrança online sem apagar a cobrança no Asaas. Agora esse caso só passa pela edge function.
CREATE OR REPLACE FUNCTION public.loja_pedido_status(p_pedido_id uuid, p_status text, p_rastreio text DEFAULT NULL::text, p_motivo text DEFAULT NULL::text)
 RETURNS loja_pedidos
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_p loja_pedidos; v_equipe boolean; v_dono boolean; v_nota_status text; v_motivo text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sem login'; END IF;
  SELECT * INTO v_p FROM loja_pedidos WHERE id = p_pedido_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado'; END IF;
  v_equipe := EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.store_id = v_p.store_id);
  v_dono   := EXISTS (SELECT 1 FROM loja_clientes lc WHERE lc.id = v_p.loja_cliente_id AND lc.user_id = auth.uid());
  IF p_status NOT IN ('novo','pago','enviado','concluido','cancelado') THEN RAISE EXCEPTION 'Status inválido'; END IF;
  IF NOT v_equipe THEN
    IF NOT (v_dono AND p_status = 'cancelado' AND v_p.status = 'novo') THEN
      RAISE EXCEPTION 'Este pedido não pode mais ser cancelado pelo site. Fale com a loja.';
    END IF;
  END IF;
  -- Pedido pago online com cobrança no Asaas: cancelar só pela função loja-pedido-pagar (acao 'cancelar'),
  -- que apaga a cobrança antes. Por aqui a cobrança ficava aberta e o cliente ainda conseguia pagar.
  IF p_status = 'cancelado' AND v_p.status = 'novo' AND v_p.cobranca IS NOT NULL THEN
    RAISE EXCEPTION 'Este pedido tem pagamento online: cancele pelo botão Cancelar pedido (atualize a página).';
  END IF;
  IF v_p.status IN ('concluido','cancelado') AND p_status <> v_p.status THEN
    RAISE EXCEPTION 'Pedido já %', CASE v_p.status WHEN 'concluido' THEN 'concluído' ELSE 'cancelado' END;
  END IF;

  v_motivo := COALESCE(NULLIF(trim(p_motivo), ''), CASE WHEN v_equipe THEN 'Cancelado pela loja' ELSE 'Cancelado pelo cliente' END);

  IF p_status = 'cancelado' AND v_p.balcao_order_id IS NOT NULL THEN
    SELECT status INTO v_nota_status FROM balcao_orders WHERE id = v_p.balcao_order_id;
    IF v_nota_status IN ('finalizada','fiado') THEN
      RAISE EXCEPTION 'A venda deste pedido já foi finalizada no Balcão. Cancele a venda lá primeiro (o estoque e o caixa voltam).';
    ELSIF v_nota_status = 'aberta' THEN
      UPDATE balcao_orders
         SET status = 'cancelada', cancel_reason = 'outro',
             cancel_notes = left('Pedido #' || v_p.numero || ' do site cancelado: ' || v_motivo, 500),
             updated_at = now()
       WHERE id = v_p.balcao_order_id;
    END IF;
  END IF;

  UPDATE loja_pedidos SET status = p_status,
         rastreio = COALESCE(NULLIF(trim(p_rastreio), ''), rastreio),
         motivo_cancelamento = CASE WHEN p_status = 'cancelado' THEN v_motivo ELSE motivo_cancelamento END,
         updated_at = now()
   WHERE id = p_pedido_id RETURNING * INTO v_p;
  RETURN v_p;
END $function$;
