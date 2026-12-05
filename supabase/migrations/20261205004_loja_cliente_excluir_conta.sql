-- LGPD: o cliente do site exclui a própria conta (Minha conta › Meus dados › Excluir minha conta).
--
-- O que acontece:
--  * pedido em andamento (novo/pago/enviado) bloqueia: primeiro conclui ou cancela;
--  * pedidos cancelados são apagados;
--  * pedidos concluídos ficam (nota fiscal, garantia e defesa da loja: LGPD art. 7º II e VI, art. 16 I),
--    soltos da conta e sem e-mail e telefone;
--  * cadastro do site e endereços são apagados;
--  * a ficha do cliente no SpeedSeek só é apagada se foi criada pelo site e não tem nenhum histórico na loja
--    (se ele já é cliente do balcão/oficina, a ficha é da loja e fica);
--  * o login é apagado se a pessoa não é cliente de outra loja nem funcionário.

-- Pedido concluído fica guardado sem a conta do site
ALTER TABLE public.loja_pedidos ALTER COLUMN loja_cliente_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.loja_cliente_excluir_conta(p_store_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_uid  uuid := auth.uid();
  v_lc   loja_clientes;
  v_cli  uuid;
  v_canc int := 0;
  v_mant int := 0;
  v_ficha boolean := false;
  v_login boolean := false;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Entre na sua conta primeiro'; END IF;
  SELECT * INTO v_lc FROM loja_clientes WHERE user_id = v_uid AND store_id = p_store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conta não encontrada nesta loja'; END IF;

  IF EXISTS (SELECT 1 FROM loja_pedidos WHERE loja_cliente_id = v_lc.id AND status IN ('novo','pago','enviado')) THEN
    RAISE EXCEPTION 'Você tem pedido em andamento. Cancele o pedido em Meus pedidos (se ainda não pagou) ou espere ele ser entregue, e depois exclua a conta.';
  END IF;

  DELETE FROM loja_pedidos WHERE loja_cliente_id = v_lc.id AND status = 'cancelado';
  GET DIAGNOSTICS v_canc = ROW_COUNT;

  UPDATE loja_pedidos
     SET loja_cliente_id = NULL, cliente_email = NULL, cliente_telefone = NULL, updated_at = now()
   WHERE loja_cliente_id = v_lc.id;
  GET DIAGNOSTICS v_mant = ROW_COUNT;

  v_cli := v_lc.client_id;
  DELETE FROM loja_clientes WHERE id = v_lc.id;   -- endereços vão junto

  -- Ficha do SpeedSeek: só se nasceu no site e não tem nada ligado a ela (apagar levaria motos/lembretes junto)
  IF v_cli IS NOT NULL
     AND EXISTS (SELECT 1 FROM clients c WHERE c.id = v_cli AND c.notes = 'Cadastro pelo site')
     AND NOT EXISTS (SELECT 1 FROM loja_clientes WHERE client_id = v_cli)
     AND NOT EXISTS (SELECT 1 FROM loja_pedidos WHERE client_id = v_cli)
     AND NOT EXISTS (SELECT 1 FROM balcao_orders WHERE client_id = v_cli)
     AND NOT EXISTS (SELECT 1 FROM service_orders WHERE client_id = v_cli)
     AND NOT EXISTS (SELECT 1 FROM motorcycles WHERE client_id = v_cli)
     AND NOT EXISTS (SELECT 1 FROM maintenance_reminders WHERE client_id = v_cli)
     AND NOT EXISTS (SELECT 1 FROM birthday_discounts WHERE client_id = v_cli)
     AND NOT EXISTS (SELECT 1 FROM satisfaction_ratings WHERE client_id = v_cli)
     AND NOT EXISTS (SELECT 1 FROM appointments WHERE client_id = v_cli)
     AND NOT EXISTS (SELECT 1 FROM encomendas WHERE client_id = v_cli) THEN
    DELETE FROM clients WHERE id = v_cli;
    v_ficha := true;
  END IF;

  -- Login: só se não é cliente de outra loja nem funcionário de nenhuma
  IF NOT EXISTS (SELECT 1 FROM loja_clientes WHERE user_id = v_uid)
     AND NOT EXISTS (SELECT 1 FROM store_members WHERE user_id = v_uid) THEN
    DELETE FROM auth.users WHERE id = v_uid;
    v_login := true;
  END IF;

  RETURN jsonb_build_object('ok', true, 'pedidos_apagados', v_canc, 'pedidos_mantidos', v_mant,
                            'ficha_apagada', v_ficha, 'login_apagado', v_login);
END $function$;

REVOKE ALL ON FUNCTION public.loja_cliente_excluir_conta(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loja_cliente_excluir_conta(uuid) TO authenticated;
