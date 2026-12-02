-- Loja online: pedido do site vira nota do Balcão (marcada Online) + aviso de venda nova para a equipe.
-- A nota é criada ABERTA: estoque, caixa e nota fiscal saem quando a loja finaliza, como qualquer venda do Balcão.

-- 1) Pedido ↔ nota do Balcão
ALTER TABLE public.loja_pedidos
  ADD COLUMN IF NOT EXISTS balcao_order_id uuid REFERENCES public.balcao_orders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS loja_pedidos_balcao_idx ON public.loja_pedidos(balcao_order_id) WHERE balcao_order_id IS NOT NULL;

-- 2) Quem da equipe já viu o aviso de cada pedido (o aviso aparece até a pessoa ver)
CREATE TABLE IF NOT EXISTS public.loja_pedidos_vistos (
  pedido_id  uuid NOT NULL REFERENCES public.loja_pedidos(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  visto_em   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pedido_id, user_id)
);
ALTER TABLE public.loja_pedidos_vistos ENABLE ROW LEVEL SECURITY;
CREATE POLICY "loja_pedidos_vistos: cada um os seus" ON public.loja_pedidos_vistos FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid() AND pedido_id IN (
    SELECT p.id FROM loja_pedidos p
     WHERE p.store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active)));

-- 3) Reserva: pedido cuja nota já foi finalizada (ou foi para o fiado) não reserva mais — o estoque já saiu
CREATE OR REPLACE FUNCTION public.loja_reservado(p_product_id uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(sum(i.quantidade), 0)
    FROM loja_pedido_itens i
    JOIN loja_pedidos p ON p.id = i.pedido_id
    LEFT JOIN balcao_orders b ON b.id = p.balcao_order_id
   WHERE i.product_id = p_product_id AND p.status IN ('novo','pago','enviado')
     AND COALESCE(b.status, 'aberta') NOT IN ('finalizada','fiado');
$$;

CREATE OR REPLACE FUNCTION public.loja_online_produtos(p_store_id uuid)
RETURNS TABLE (
  id uuid, name text, description text, category text, subcategory text, brand text,
  sale_price numeric, promotional_price numeric, estoque numeric, unit text, color text,
  compatibility text, categoria_id uuid, subcategoria_id uuid, fotos text[],
  banner boolean, banner_chamada text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT p.id, p.name,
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
   ORDER BY p.name;
$$;

-- 4) Desconto do Pix do site foi definido pelo dono (Entrega e pagamento): a nota criada a partir do
--    pedido não depende da permissão "dar desconto" de quem abriu. Resto da regra igual.
CREATE OR REPLACE FUNCTION public.fn_balcao_permissao_desconto()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  antes numeric := 0;
BEGIN
  IF current_setting('loja.nota_do_site', true) = '1' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    antes := COALESCE(OLD.discount_pct, 0);
  END IF;
  IF COALESCE(NEW.discount_pct, 0) > antes AND NOT public.pode_acao('dar_desconto') THEN
    RAISE EXCEPTION 'Sem permissão para dar desconto. Peça ao gerente.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

-- 5) Abrir o pedido no Balcão: cria a nota (uma vez) com cliente, itens, entrega e desconto; devolve o id
CREATE OR REPLACE FUNCTION public.loja_pedido_abrir_no_balcao(p_pedido_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_p     loja_pedidos;
  v_nota  uuid;
  v_bruto numeric;
  v_pct   numeric := 0;
  v_end   text;
BEGIN
  SELECT * INTO v_p FROM loja_pedidos WHERE id = p_pedido_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado'; END IF;
  IF NOT EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.store_id = v_p.store_id)
     OR NOT pode_acao('balcao') THEN
    RAISE EXCEPTION 'Sem acesso ao Balcão desta loja';
  END IF;

  -- já tem nota viva: só abre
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
END $$;
REVOKE ALL ON FUNCTION public.loja_pedido_abrir_no_balcao(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loja_pedido_abrir_no_balcao(uuid) TO authenticated;

-- 6) Nota finalizada no Balcão = pedido pago. Nota cancelada = pedido volta a ficar sem nota (pode abrir de novo).
CREATE OR REPLACE FUNCTION public.fn_balcao_para_pedido_site() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'finalizada' THEN
      UPDATE loja_pedidos SET status = 'pago', updated_at = now()
       WHERE balcao_order_id = NEW.id AND status = 'novo';
    ELSIF NEW.status = 'cancelada' THEN
      UPDATE loja_pedidos SET balcao_order_id = NULL, updated_at = now()
       WHERE balcao_order_id = NEW.id AND status IN ('novo','pago','enviado');
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_balcao_para_pedido_site ON public.balcao_orders;
CREATE TRIGGER trg_balcao_para_pedido_site AFTER UPDATE OF status ON public.balcao_orders
  FOR EACH ROW EXECUTE FUNCTION public.fn_balcao_para_pedido_site();

-- 7) Status do pedido: cancelar com nota ABERTA cancela a nota junto; com nota já finalizada, bloqueia
--    (cancele a venda no Balcão primeiro, para estoque e caixa voltarem certo)
CREATE OR REPLACE FUNCTION public.loja_pedido_status(p_pedido_id uuid, p_status text, p_rastreio text DEFAULT NULL, p_motivo text DEFAULT NULL)
RETURNS public.loja_pedidos
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_p loja_pedidos; v_equipe boolean; v_dono boolean; v_nota_status text;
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
  IF v_p.status IN ('concluido','cancelado') AND p_status <> v_p.status THEN
    RAISE EXCEPTION 'Pedido já %', CASE v_p.status WHEN 'concluido' THEN 'concluído' ELSE 'cancelado' END;
  END IF;

  IF p_status = 'cancelado' AND v_p.balcao_order_id IS NOT NULL THEN
    SELECT status INTO v_nota_status FROM balcao_orders WHERE id = v_p.balcao_order_id;
    IF v_nota_status IN ('finalizada','fiado') THEN
      RAISE EXCEPTION 'A venda deste pedido já foi finalizada no Balcão. Cancele a venda lá primeiro (o estoque e o caixa voltam).';
    ELSIF v_nota_status = 'aberta' THEN
      UPDATE balcao_orders SET status = 'cancelada', cancel_reason = 'Pedido do site cancelado', updated_at = now()
       WHERE id = v_p.balcao_order_id;
    END IF;
  END IF;

  UPDATE loja_pedidos SET status = p_status,
         rastreio = COALESCE(NULLIF(trim(p_rastreio), ''), rastreio),
         motivo_cancelamento = CASE WHEN p_status = 'cancelado'
                                    THEN COALESCE(NULLIF(trim(p_motivo), ''), CASE WHEN v_equipe THEN 'Cancelado pela loja' ELSE 'Cancelado pelo cliente' END)
                                    ELSE motivo_cancelamento END,
         updated_at = now()
   WHERE id = p_pedido_id RETURNING * INTO v_p;
  RETURN v_p;
END $$;

-- 8) Tempo real: a equipe recebe o pedido novo na hora (respeita as permissões de leitura)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'loja_pedidos') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.loja_pedidos;
  END IF;
END $$;
