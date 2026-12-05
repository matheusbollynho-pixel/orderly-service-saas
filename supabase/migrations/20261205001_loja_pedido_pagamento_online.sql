-- Site cobra sozinho (Pix/cartão pelo Asaas): ao fazer o pedido, o servidor abre a venda no Balcão e gera a cobrança.
-- Quando o cliente paga, o asaas-webhook finaliza a venda (estoque + caixa) e o gatilho marca o pedido como pago.

-- 1) Cobrança online do pedido (id no Asaas, forma, valor, link, Pix copia e cola) para o cliente pagar e voltar a pagar
ALTER TABLE public.loja_pedidos ADD COLUMN IF NOT EXISTS cobranca jsonb;

-- 2) Abre a venda do pedido no Balcão SEM checar funcionário: usada só pelo servidor (edge function loja-pedido-pagar)
CREATE OR REPLACE FUNCTION public.loja_pedido_venda(p_pedido_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_p     loja_pedidos;
  v_nota  uuid;
  v_bruto numeric;
  v_pct   numeric := 0;
  v_end   text;
BEGIN
  SELECT * INTO v_p FROM loja_pedidos WHERE id = p_pedido_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado'; END IF;

  -- já tem nota viva: só devolve
  IF v_p.balcao_order_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM balcao_orders b WHERE b.id = v_p.balcao_order_id AND b.status <> 'cancelada') THEN
    RETURN v_p.balcao_order_id;
  END IF;
  IF v_p.status IN ('cancelado','concluido') THEN
    RAISE EXCEPTION 'Pedido % — não dá para abrir no Balcão', CASE v_p.status WHEN 'cancelado' THEN 'cancelado' ELSE 'concluído' END;
  END IF;

  -- desconto do Pix vale só sobre os produtos; a nota aplica % sobre tudo (produtos + entrega)
  v_bruto := v_p.subtotal + v_p.frete;
  IF v_p.desconto > 0 AND v_bruto > 0 THEN v_pct := round(v_p.desconto / v_bruto * 100, 4); END IF;

  IF v_p.entrega_endereco IS NOT NULL THEN
    v_end := concat_ws(', ', v_p.entrega_endereco->>'logradouro', v_p.entrega_endereco->>'numero',
                       NULLIF(v_p.entrega_endereco->>'complemento', ''), v_p.entrega_endereco->>'bairro',
                       (v_p.entrega_endereco->>'cidade') || '-' || (v_p.entrega_endereco->>'uf'),
                       'CEP ' || (v_p.entrega_endereco->>'cep'));
  END IF;

  PERFORM set_config('loja.nota_do_site', '1', true);
  INSERT INTO balcao_orders (store_id, client_name, client_cpf, client_phone, client_address, client_id,
                             payment_method, discount_pct, subtotal, discount_amount, total, notes, venda_online)
  VALUES (v_p.store_id, v_p.cliente_nome, v_p.cliente_cpf, v_p.cliente_telefone, v_end, v_p.client_id,
          CASE v_p.pagamento WHEN 'pix' THEN 'pix' WHEN 'cartao' THEN 'cartao_credito' ELSE 'dinheiro' END,
          v_pct, v_bruto, v_p.desconto, v_p.total,
          concat_ws(E'\n', 'Pedido #' || v_p.numero || ' do site — ' || v_p.entrega_nome,
                    'Pagamento escolhido: ' || CASE v_p.pagamento WHEN 'pix' THEN 'Pix' WHEN 'cartao' THEN 'Cartão' ELSE 'Na entrega/retirada' END,
                    CASE WHEN v_p.observacao IS NOT NULL THEN 'Obs. do cliente: ' || v_p.observacao END),
          true)
  RETURNING id INTO v_nota;
  PERFORM set_config('loja.nota_do_site', '', true);

  INSERT INTO balcao_items (order_id, store_id, type, product_id, description, quantity, unit_price, total_price)
  SELECT v_nota, v_p.store_id, CASE WHEN i.product_id IS NOT NULL THEN 'estoque' ELSE 'avulso' END,
         i.product_id, i.nome, i.quantidade, i.preco_unit, i.subtotal
    FROM loja_pedido_itens i WHERE i.pedido_id = v_p.id;
  IF v_p.frete > 0 THEN
    INSERT INTO balcao_items (order_id, store_id, type, description, quantity, unit_price, total_price)
    VALUES (v_nota, v_p.store_id, 'avulso', 'Taxa de entrega (' || v_p.entrega_nome || ')', 1, v_p.frete, v_p.frete);
  END IF;

  UPDATE loja_pedidos SET balcao_order_id = v_nota, updated_at = now() WHERE id = v_p.id;
  RETURN v_nota;
END $function$;

REVOKE ALL ON FUNCTION public.loja_pedido_venda(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loja_pedido_venda(uuid) TO service_role;

-- 3) Botão "Abrir venda no Balcão" da equipe: mesma coisa, com a checagem de funcionário na frente
CREATE OR REPLACE FUNCTION public.loja_pedido_abrir_no_balcao(p_pedido_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_store uuid;
BEGIN
  SELECT store_id INTO v_store FROM loja_pedidos WHERE id = p_pedido_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado'; END IF;
  IF NOT EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.store_id = v_store)
     OR NOT pode_acao('balcao') THEN
    RAISE EXCEPTION 'Sem acesso ao Balcão desta loja';
  END IF;
  RETURN public.loja_pedido_venda(p_pedido_id);
END $function$;

-- 4) Cartão no site: até quantas parcelas e até quantas SEM juros (a loja paga a taxa). Acima disso o cliente
--    paga o acréscimo da tabela "Repassar juros" (store_settings.asaas_acrescimo_parcelas). Padrão: só à vista.
ALTER TABLE public.loja_config
  ADD COLUMN IF NOT EXISTS cartao_parcelas_max  int NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS cartao_sem_juros_ate int NOT NULL DEFAULT 1;
DO $$ BEGIN
  ALTER TABLE public.loja_config ADD CONSTRAINT loja_config_cartao_parcelas_ck
    CHECK (cartao_parcelas_max BETWEEN 1 AND 12 AND cartao_sem_juros_ate BETWEEN 1 AND 12);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- O site lê as parcelas e o % de acréscimo de cada uma (para mostrar "3x de R$ X sem juros" / "6x de R$ Y")
CREATE OR REPLACE FUNCTION public.loja_online_parcelas(p_store_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
           'max', COALESCE(c.cartao_parcelas_max, 1),
           'sem_juros_ate', LEAST(COALESCE(c.cartao_sem_juros_ate, 1), COALESCE(c.cartao_parcelas_max, 1)),
           'acrescimos', COALESCE(s.asaas_acrescimo_parcelas::jsonb, '{}'::jsonb))
    FROM store_settings s LEFT JOIN loja_config c ON c.store_id = s.id
   WHERE s.id = p_store_id AND s.loja_online_ativa AND s.active;
$function$;
REVOKE ALL ON FUNCTION public.loja_online_parcelas(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.loja_online_parcelas(uuid) TO anon, authenticated;
