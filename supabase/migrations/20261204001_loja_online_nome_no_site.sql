-- "Nome no site": nome legível para o cliente da loja online, sem mexer no nome do cadastro
-- (que o balcão procura e que sai na nota fiscal). Vazio = o site usa o nome normal.
ALTER TABLE public.inventory_products ADD COLUMN IF NOT EXISTS site_nome text;
COMMENT ON COLUMN public.inventory_products.site_nome IS 'Nome mostrado na loja online (vazio = usa name)';

CREATE OR REPLACE FUNCTION public.loja_online_produtos(p_store_id uuid)
 RETURNS TABLE(id uuid, name text, description text, category text, subcategory text, brand text, sale_price numeric, promotional_price numeric, estoque numeric, unit text, color text, compatibility text, categoria_id uuid, subcategoria_id uuid, fotos text[], banner boolean, banner_chamada text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT p.id, COALESCE(NULLIF(trim(p.site_nome), ''), p.name) AS name,
         COALESCE(NULLIF(trim(p.site_descricao), ''), p.description) AS description,
         p.category, p.subcategory, p.brand,
         p.sale_price, p.promotional_price,
         LEAST(COALESCE(p.stock_current, 0) - COALESCE(r.qtd, 0), 50) AS estoque,
         p.unit, p.color,
         COALESCE(NULLIF(p.compatibility, ''), NULLIF(p.moto_model, '')) AS compatibility,
         c.id AS categoria_id,
         sc.id AS subcategoria_id,
         p.site_fotos AS fotos,
         p.site_banner AS banner,
         NULLIF(trim(p.site_banner_chamada), '') AS banner_chamada
    FROM inventory_products p
    JOIN store_settings s ON s.id = p.store_id
    LEFT JOIN (SELECT i.product_id, sum(i.quantidade) AS qtd
                 FROM loja_pedido_itens i
                 JOIN loja_pedidos lp ON lp.id = i.pedido_id
                 LEFT JOIN balcao_orders b ON b.id = lp.balcao_order_id
                WHERE lp.store_id = p_store_id AND lp.status IN ('novo','pago','enviado')
                  AND COALESCE(b.status, 'aberta') NOT IN ('finalizada','fiado')
                GROUP BY i.product_id) r ON r.product_id = p.id
    LEFT JOIN loja_categorias c  ON c.id  = p.site_categoria_id    AND c.ativo  AND c.store_id  = p.store_id
    LEFT JOIN loja_categorias sc ON sc.id = p.site_subcategoria_id AND sc.ativo AND sc.store_id = p.store_id AND sc.parent_id = c.id
   WHERE p.store_id = p_store_id
     AND s.loja_online_ativa AND s.active
     AND p.site_visivel
     AND p.active IS NOT FALSE
     AND p.uso <> 'interno'
     AND COALESCE(p.stock_current, 0) - COALESCE(r.qtd, 0) > 0
     AND COALESCE(p.sale_price, 0) > 0
   ORDER BY 2;
$function$
;

CREATE OR REPLACE FUNCTION public.loja_pedido_criar(p_store_id uuid, p_itens jsonb, p_entrega_tipo text, p_endereco_id uuid, p_pagamento text, p_observacao text, p_cotacao_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lc       loja_clientes;
  v_end      loja_enderecos;
  v_cfg      record;
  v_frete    record;
  v_cot      loja_frete_cotacoes;
  v_item     jsonb;
  v_prod     record;
  v_qtd      int;
  v_preco    numeric;
  v_disp     numeric;
  v_subtotal numeric := 0;
  v_desconto numeric := 0;
  v_pedido   loja_pedidos;
  v_numero   int;
  v_linhas   jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Entre na sua conta para finalizar o pedido'; END IF;
  SELECT * INTO v_lc FROM loja_clientes WHERE user_id = auth.uid() AND store_id = p_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Complete seu cadastro antes de finalizar o pedido'; END IF;
  SELECT * INTO v_cfg FROM loja_online_config(p_store_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'Loja indisponível'; END IF;
  IF p_pagamento NOT IN ('pix','cartao','na_entrega') THEN RAISE EXCEPTION 'Forma de pagamento inválida'; END IF;
  IF jsonb_typeof(p_itens) <> 'array' OR jsonb_array_length(p_itens) = 0 THEN RAISE EXCEPTION 'Carrinho vazio'; END IF;
  IF jsonb_array_length(p_itens) > 40 THEN RAISE EXCEPTION 'Itens demais no pedido'; END IF;
  IF (SELECT count(*) FROM loja_pedidos WHERE loja_cliente_id = v_lc.id AND status = 'novo') >= 5 THEN
    RAISE EXCEPTION 'Você já tem pedidos aguardando confirmação. Fale com a loja no WhatsApp.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('loja_pedidos:' || p_store_id::text));

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_itens) LOOP
    v_qtd := (v_item->>'quantidade')::int;
    IF v_qtd IS NULL OR v_qtd < 1 OR v_qtd > 50 THEN RAISE EXCEPTION 'Quantidade inválida'; END IF;
    SELECT p.id, COALESCE(NULLIF(trim(p.site_nome), ''), p.name) AS name, p.sale_price, p.promotional_price, p.stock_current, p.site_fotos
      INTO v_prod
      FROM inventory_products p
     WHERE p.id = (v_item->>'product_id')::uuid AND p.store_id = p_store_id
       AND p.site_visivel AND p.active IS NOT FALSE AND p.uso <> 'interno' AND COALESCE(p.sale_price, 0) > 0
     FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Um produto do carrinho não está mais disponível no site'; END IF;
    v_disp := COALESCE(v_prod.stock_current, 0) - loja_reservado(v_prod.id);
    IF v_disp < v_qtd THEN
      RAISE EXCEPTION 'Estoque insuficiente de "%": disponível %', v_prod.name, greatest(floor(v_disp), 0);
    END IF;
    v_preco := CASE WHEN COALESCE(v_prod.promotional_price, 0) > 0 AND v_prod.promotional_price < v_prod.sale_price
                    THEN v_prod.promotional_price ELSE v_prod.sale_price END;
    v_subtotal := v_subtotal + v_preco * v_qtd;
    v_linhas := v_linhas || jsonb_build_object('product_id', v_prod.id, 'nome', v_prod.name,
      'foto', (v_prod.site_fotos)[1], 'preco', v_preco, 'qtd', v_qtd);
  END LOOP;

  -- Entrega
  IF p_entrega_tipo = 'retirada' THEN
    SELECT * INTO v_frete FROM loja_frete_opcoes(p_store_id, NULL, v_subtotal) f WHERE f.tipo = 'retirada';
    IF NOT FOUND THEN RAISE EXCEPTION 'Retirada na loja indisponível'; END IF;
  ELSIF p_entrega_tipo = 'local' THEN
    SELECT * INTO v_end FROM loja_enderecos WHERE id = p_endereco_id AND loja_cliente_id = v_lc.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Escolha o endereço de entrega'; END IF;
    SELECT * INTO v_frete FROM loja_frete_opcoes(p_store_id, v_end.cep, v_subtotal) f WHERE f.tipo = 'local';
    IF NOT FOUND THEN RAISE EXCEPTION 'Ainda não entregamos nesse CEP. Escolha retirar na loja ou fale com a gente no WhatsApp.'; END IF;
  ELSIF p_entrega_tipo = 'correios' THEN
    IF NOT v_cfg.correios_ativo THEN RAISE EXCEPTION 'Envio pelos Correios/transportadoras indisponível no momento'; END IF;
    SELECT * INTO v_end FROM loja_enderecos WHERE id = p_endereco_id AND loja_cliente_id = v_lc.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Escolha o endereço de entrega'; END IF;
    SELECT * INTO v_cot FROM loja_frete_cotacoes
     WHERE id = p_cotacao_id AND store_id = p_store_id
       AND cep = regexp_replace(coalesce(v_end.cep, ''), '\D', '', 'g')
       AND itens_chave = loja_itens_chave(p_itens)
       AND expira_em > now();
    IF NOT FOUND THEN RAISE EXCEPTION 'O valor do frete mudou ou expirou. Escolha o frete de novo.'; END IF;
    SELECT 'correios'::text AS tipo, v_cot.nome AS nome,
           CASE WHEN v_cot.prazo_dias IS NULL THEN NULL
                ELSE 'Entrega em até ' || v_cot.prazo_dias || CASE WHEN v_cot.prazo_dias = 1 THEN ' dia útil' ELSE ' dias úteis' END END AS prazo,
           v_cot.valor AS valor
      INTO v_frete;
  ELSE
    RAISE EXCEPTION 'Escolha como quer receber';
  END IF;

  IF p_pagamento = 'pix' THEN v_desconto := round(v_subtotal * v_cfg.pix_desconto_pct / 100, 2); END IF;

  SELECT COALESCE(max(numero), 0) + 1 INTO v_numero FROM loja_pedidos WHERE store_id = p_store_id;

  INSERT INTO loja_pedidos (store_id, numero, loja_cliente_id, client_id, cliente_nome, cliente_telefone, cliente_email,
                            cliente_cpf, entrega_tipo, entrega_nome, entrega_prazo, entrega_endereco, pagamento,
                            subtotal, desconto, frete, total, observacao)
  VALUES (p_store_id, v_numero, v_lc.id, v_lc.client_id, v_lc.nome, v_lc.telefone, v_lc.email, v_lc.cpf,
          p_entrega_tipo, v_frete.nome, v_frete.prazo,
          CASE WHEN v_end.id IS NULL THEN NULL ELSE jsonb_build_object(
            'destinatario', v_end.destinatario, 'cep', v_end.cep, 'logradouro', v_end.logradouro, 'numero', v_end.numero,
            'complemento', v_end.complemento, 'bairro', v_end.bairro, 'cidade', v_end.cidade, 'uf', v_end.uf,
            'referencia', v_end.referencia) END,
          p_pagamento, v_subtotal, v_desconto, v_frete.valor, v_subtotal - v_desconto + v_frete.valor,
          NULLIF(left(trim(coalesce(p_observacao, '')), 500), ''))
  RETURNING * INTO v_pedido;

  INSERT INTO loja_pedido_itens (pedido_id, product_id, nome, foto, preco_unit, quantidade, subtotal)
  SELECT v_pedido.id, (l->>'product_id')::uuid, l->>'nome', l->>'foto', (l->>'preco')::numeric, (l->>'qtd')::int,
         (l->>'preco')::numeric * (l->>'qtd')::int
    FROM jsonb_array_elements(v_linhas) l;

  RETURN jsonb_build_object('id', v_pedido.id, 'numero', v_pedido.numero, 'total', v_pedido.total);
END $function$
;
