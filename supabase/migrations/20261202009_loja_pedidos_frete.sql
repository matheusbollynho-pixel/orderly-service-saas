-- Loja online — etapas 2 e 3: pedidos do site + entrega (retirada / entrega local) + configuração da loja.
-- O pedido RESERVA os produtos (o site mostra o estoque já descontando pedidos em aberto).
-- A baixa de estoque e o caixa continuam pelo Balcão do SpeedSeekOS, como em qualquer venda.

-- 1) Configuração da loja online (entrega e pagamento), uma linha por loja
CREATE TABLE IF NOT EXISTS public.loja_config (
  store_id            uuid PRIMARY KEY REFERENCES public.store_settings(id) ON DELETE CASCADE,
  retirada_ativa      boolean NOT NULL DEFAULT true,
  retirada_prazo      text    NOT NULL DEFAULT 'Pronto para retirar em até 1 dia útil',
  local_ativo         boolean NOT NULL DEFAULT false,          -- liga quando a loja definir a taxa
  local_nome          text    NOT NULL DEFAULT 'Entrega na cidade',
  local_cep_inicio    text    NOT NULL DEFAULT '00000000',      -- faixa de CEP atendida (só dígitos)
  local_cep_fim       text    NOT NULL DEFAULT '00000000',
  local_taxa          numeric(10,2) NOT NULL DEFAULT 0 CHECK (local_taxa >= 0),
  local_gratis_acima  numeric(10,2) CHECK (local_gratis_acima IS NULL OR local_gratis_acima >= 0),  -- vazio = nunca grátis
  local_prazo         text    NOT NULL DEFAULT 'Entrega em até 1 dia útil',
  correios_ativo      boolean NOT NULL DEFAULT false,          -- Melhor Envio (ainda não ligado)
  pix_desconto_pct    numeric(5,2) NOT NULL DEFAULT 0 CHECK (pix_desconto_pct >= 0 AND pix_desconto_pct <= 30),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (local_cep_inicio ~ '^\d{8}$' AND local_cep_fim ~ '^\d{8}$' AND local_cep_inicio <= local_cep_fim)
);
ALTER TABLE public.loja_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY "loja_config: membros leem" ON public.loja_config FOR SELECT TO authenticated
  USING (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active));
CREATE POLICY "loja_config: estoque edita" ON public.loja_config FOR ALL TO authenticated
  USING (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active) AND pode_acao('estoque'))
  WITH CHECK (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active) AND pode_acao('estoque'));

-- Rei: Paulo Afonso (CEP 48600-000 a 48609-999); taxa e valor do frete grátis a loja define no SpeedSeekOS.
-- Desconto Pix 5% = o que o site já anunciava.
INSERT INTO public.loja_config (store_id, local_nome, local_cep_inicio, local_cep_fim, pix_desconto_pct)
SELECT s.id, 'Entrega em Paulo Afonso', '48600000', '48609999', 5
  FROM store_settings s WHERE s.id = '9ef82448-a97b-4cdd-b307-aefd4e5b8647'
ON CONFLICT (store_id) DO NOTHING;

-- 2) Peso e medidas do produto (para cotar frete dos Correios/transportadoras depois)
ALTER TABLE public.inventory_products
  ADD COLUMN IF NOT EXISTS site_peso_kg        numeric(8,3),
  ADD COLUMN IF NOT EXISTS site_altura_cm      numeric(6,1),
  ADD COLUMN IF NOT EXISTS site_largura_cm     numeric(6,1),
  ADD COLUMN IF NOT EXISTS site_comprimento_cm numeric(6,1);

-- 3) Pedidos do site
CREATE TABLE IF NOT EXISTS public.loja_pedidos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id         uuid NOT NULL REFERENCES public.store_settings(id) ON DELETE CASCADE,
  numero           int  NOT NULL,
  loja_cliente_id  uuid NOT NULL REFERENCES public.loja_clientes(id) ON DELETE RESTRICT,
  client_id        uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  cliente_nome     text NOT NULL,
  cliente_telefone text,
  cliente_email    text,
  cliente_cpf      text,
  -- novo = aguardando a loja confirmar o pagamento | pago = separar | enviado = saiu p/ entrega ou pronto p/ retirar
  -- concluido = entregue (venda lançada no Balcão) | cancelado
  status           text NOT NULL DEFAULT 'novo' CHECK (status IN ('novo','pago','enviado','concluido','cancelado')),
  entrega_tipo     text NOT NULL CHECK (entrega_tipo IN ('retirada','local','correios')),
  entrega_nome     text NOT NULL,
  entrega_prazo    text,
  entrega_endereco jsonb,
  pagamento        text NOT NULL CHECK (pagamento IN ('pix','cartao','na_entrega')),
  subtotal         numeric(12,2) NOT NULL,
  desconto         numeric(12,2) NOT NULL DEFAULT 0,
  frete            numeric(12,2) NOT NULL DEFAULT 0,
  total            numeric(12,2) NOT NULL,
  observacao       text,
  rastreio         text,
  motivo_cancelamento text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, numero)
);
CREATE INDEX IF NOT EXISTS loja_pedidos_store_idx   ON public.loja_pedidos(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS loja_pedidos_cliente_idx ON public.loja_pedidos(loja_cliente_id);

CREATE TABLE IF NOT EXISTS public.loja_pedido_itens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pedido_id   uuid NOT NULL REFERENCES public.loja_pedidos(id) ON DELETE CASCADE,
  product_id  uuid REFERENCES public.inventory_products(id) ON DELETE SET NULL,
  nome        text NOT NULL,
  foto        text,
  preco_unit  numeric(12,2) NOT NULL,
  quantidade  int NOT NULL CHECK (quantidade > 0),
  subtotal    numeric(12,2) NOT NULL
);
CREATE INDEX IF NOT EXISTS loja_pedido_itens_pedido_idx  ON public.loja_pedido_itens(pedido_id);
CREATE INDEX IF NOT EXISTS loja_pedido_itens_produto_idx ON public.loja_pedido_itens(product_id);

ALTER TABLE public.loja_pedidos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loja_pedido_itens ENABLE ROW LEVEL SECURITY;
-- Leitura: o cliente vê os seus; a equipe vê os da loja. Gravação só pelas funções abaixo.
CREATE POLICY "loja_pedidos: cliente ve os seus" ON public.loja_pedidos FOR SELECT TO authenticated
  USING (loja_cliente_id IN (SELECT lc.id FROM loja_clientes lc WHERE lc.user_id = auth.uid()));
CREATE POLICY "loja_pedidos: equipe ve" ON public.loja_pedidos FOR SELECT TO authenticated
  USING (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active));
CREATE POLICY "loja_pedido_itens: cliente ve os seus" ON public.loja_pedido_itens FOR SELECT TO authenticated
  USING (pedido_id IN (SELECT p.id FROM loja_pedidos p JOIN loja_clientes lc ON lc.id = p.loja_cliente_id WHERE lc.user_id = auth.uid()));
CREATE POLICY "loja_pedido_itens: equipe ve" ON public.loja_pedido_itens FOR SELECT TO authenticated
  USING (pedido_id IN (SELECT p.id FROM loja_pedidos p
                        WHERE p.store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active)));

-- Quantidade reservada por pedidos do site ainda não concluídos/cancelados
CREATE OR REPLACE FUNCTION public.loja_reservado(p_product_id uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(sum(i.quantidade), 0)
    FROM loja_pedido_itens i JOIN loja_pedidos p ON p.id = i.pedido_id
   WHERE i.product_id = p_product_id AND p.status IN ('novo','pago','enviado');
$$;
REVOKE ALL ON FUNCTION public.loja_reservado(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loja_reservado(uuid) TO authenticated;

-- 4) Catálogo: mesmo de antes, com o estoque já descontando as reservas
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
                 FROM loja_pedido_itens i JOIN loja_pedidos lp ON lp.id = i.pedido_id
                WHERE lp.store_id = p_store_id AND lp.status IN ('novo','pago','enviado')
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

-- 5) Configuração pública (só o que o site precisa mostrar)
CREATE OR REPLACE FUNCTION public.loja_online_config(p_store_id uuid)
RETURNS TABLE (retirada_ativa boolean, retirada_prazo text, local_ativo boolean, local_nome text,
               local_cep_inicio text, local_cep_fim text, local_taxa numeric, local_gratis_acima numeric,
               local_prazo text, correios_ativo boolean, pix_desconto_pct numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(c.retirada_ativa, true), COALESCE(c.retirada_prazo, 'Pronto para retirar em até 1 dia útil'),
         COALESCE(c.local_ativo, false), COALESCE(c.local_nome, 'Entrega na cidade'),
         c.local_cep_inicio, c.local_cep_fim, COALESCE(c.local_taxa, 0), c.local_gratis_acima,
         COALESCE(c.local_prazo, ''), COALESCE(c.correios_ativo, false), COALESCE(c.pix_desconto_pct, 0)
    FROM store_settings s LEFT JOIN loja_config c ON c.store_id = s.id
   WHERE s.id = p_store_id AND s.loja_online_ativa AND s.active;
$$;
REVOKE ALL ON FUNCTION public.loja_online_config(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.loja_online_config(uuid) TO anon, authenticated;

-- 6) Opções de entrega para um CEP e valor de compra
CREATE OR REPLACE FUNCTION public.loja_frete_opcoes(p_store_id uuid, p_cep text, p_subtotal numeric)
RETURNS TABLE (tipo text, nome text, prazo text, valor numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; v_cep text := regexp_replace(coalesce(p_cep, ''), '\D', '', 'g');
BEGIN
  SELECT * INTO c FROM loja_online_config(p_store_id);
  IF NOT FOUND THEN RETURN; END IF;
  IF c.retirada_ativa THEN
    tipo := 'retirada'; nome := 'Retirar na loja'; prazo := c.retirada_prazo; valor := 0; RETURN NEXT;
  END IF;
  IF c.local_ativo AND length(v_cep) = 8 AND v_cep BETWEEN c.local_cep_inicio AND c.local_cep_fim THEN
    tipo := 'local'; nome := c.local_nome; prazo := c.local_prazo;
    valor := CASE WHEN c.local_gratis_acima IS NOT NULL AND coalesce(p_subtotal, 0) >= c.local_gratis_acima THEN 0 ELSE c.local_taxa END;
    RETURN NEXT;
  END IF;
  -- correios (Melhor Envio): entra aqui quando a conta for ligada
END $$;
REVOKE ALL ON FUNCTION public.loja_frete_opcoes(uuid, text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.loja_frete_opcoes(uuid, text, numeric) TO anon, authenticated;

-- 7) Criar pedido: preço, estoque, frete e desconto calculados AQUI (o site não decide valor nenhum)
--    p_itens = [{"product_id": "...", "quantidade": 2}, ...]
CREATE OR REPLACE FUNCTION public.loja_pedido_criar(
  p_store_id uuid, p_itens jsonb, p_entrega_tipo text, p_endereco_id uuid, p_pagamento text, p_observacao text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_lc       loja_clientes;
  v_end      loja_enderecos;
  v_cfg      record;
  v_frete    record;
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

  -- Trava a numeração da loja (pedidos simultâneos não pegam o mesmo número)
  PERFORM pg_advisory_xact_lock(hashtext('loja_pedidos:' || p_store_id::text));

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_itens) LOOP
    v_qtd := (v_item->>'quantidade')::int;
    IF v_qtd IS NULL OR v_qtd < 1 OR v_qtd > 50 THEN RAISE EXCEPTION 'Quantidade inválida'; END IF;
    -- FOR UPDATE: dois clientes comprando o último item ao mesmo tempo esperam um pelo outro
    SELECT p.id, p.name, p.sale_price, p.promotional_price, p.stock_current, p.site_fotos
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
  ELSIF p_entrega_tipo IN ('local','correios') THEN
    SELECT * INTO v_end FROM loja_enderecos WHERE id = p_endereco_id AND loja_cliente_id = v_lc.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Escolha o endereço de entrega'; END IF;
    SELECT * INTO v_frete FROM loja_frete_opcoes(p_store_id, v_end.cep, v_subtotal) f WHERE f.tipo = p_entrega_tipo;
    IF NOT FOUND THEN RAISE EXCEPTION 'Ainda não entregamos nesse CEP. Escolha retirar na loja ou fale com a gente no WhatsApp.'; END IF;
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
END $$;
REVOKE ALL ON FUNCTION public.loja_pedido_criar(uuid, jsonb, text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loja_pedido_criar(uuid, jsonb, text, uuid, text, text) TO authenticated;

-- 8) Mudar status. Equipe da loja: qualquer mudança. Cliente: só cancelar o próprio pedido enquanto for "novo".
CREATE OR REPLACE FUNCTION public.loja_pedido_status(p_pedido_id uuid, p_status text, p_rastreio text DEFAULT NULL, p_motivo text DEFAULT NULL)
RETURNS public.loja_pedidos
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_p loja_pedidos; v_equipe boolean; v_dono boolean;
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
  UPDATE loja_pedidos SET status = p_status,
         rastreio = COALESCE(NULLIF(trim(p_rastreio), ''), rastreio),
         motivo_cancelamento = CASE WHEN p_status = 'cancelado'
                                    THEN COALESCE(NULLIF(trim(p_motivo), ''), CASE WHEN v_equipe THEN 'Cancelado pela loja' ELSE 'Cancelado pelo cliente' END)
                                    ELSE motivo_cancelamento END,
         updated_at = now()
   WHERE id = p_pedido_id RETURNING * INTO v_p;
  RETURN v_p;
END $$;
REVOKE ALL ON FUNCTION public.loja_pedido_status(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loja_pedido_status(uuid, text, text, text) TO authenticated;
