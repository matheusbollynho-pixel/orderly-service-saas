-- Entrega por bairro (qualquer loja do SaaS): cada bairro com a sua regra.
--   'taxa'            → sempre cobra a taxa
--   'taxa_gratis'     → cobra a taxa; grátis a partir de valor_limite
--   'minimo_gratis'   → grátis a partir de valor_limite; abaixo disso não entrega
--   'nao_entrega'     → não entrega no bairro
-- Bairro fora da lista: vale a regra antiga da loja (local_taxa / local_gratis_acima), se
-- loja_config.local_outros_entrega = true; senão não entrega. Loja sem bairro cadastrado: nada muda.
-- Usado no site (loja_frete_opcoes / loja_pedido_criar, calculado no servidor) e no Balcão (lista lida pelo app).

CREATE OR REPLACE FUNCTION public.bairro_norm(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT nullif(regexp_replace(lower(translate(trim(coalesce(p, '')),
    'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
    'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc')), '[^a-z0-9]+', ' ', 'g'), '');
$$;

CREATE TABLE IF NOT EXISTS public.loja_bairros (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL,
  nome          text NOT NULL CHECK (length(trim(nome)) BETWEEN 1 AND 80),
  regra         text NOT NULL DEFAULT 'taxa' CHECK (regra IN ('taxa', 'taxa_gratis', 'minimo_gratis', 'nao_entrega')),
  taxa          numeric(10,2) NOT NULL DEFAULT 0 CHECK (taxa >= 0),
  valor_limite  numeric(10,2) CHECK (valor_limite IS NULL OR valor_limite >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (regra NOT IN ('taxa_gratis', 'minimo_gratis') OR valor_limite IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS loja_bairros_loja_nome ON public.loja_bairros (store_id, public.bairro_norm(nome));

ALTER TABLE public.loja_bairros ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.loja_bairros FROM anon;
DROP POLICY IF EXISTS "loja_bairros: membros leem" ON public.loja_bairros;
CREATE POLICY "loja_bairros: membros leem" ON public.loja_bairros FOR SELECT TO authenticated
  USING (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active));
DROP POLICY IF EXISTS "loja_bairros: dono grava" ON public.loja_bairros;
CREATE POLICY "loja_bairros: dono grava" ON public.loja_bairros FOR ALL TO authenticated
  USING (public.sou_dono_da_loja(store_id)) WITH CHECK (public.sou_dono_da_loja(store_id));

ALTER TABLE public.loja_config ADD COLUMN IF NOT EXISTS local_outros_entrega boolean NOT NULL DEFAULT true;

-- Taxa de um bairro para um valor de compra. entrega=false: não entrega (bairro bloqueado ou abaixo do mínimo).
-- Só para uso interno (funções do servidor); o app calcula a mesma regra a partir da tabela.
CREATE OR REPLACE FUNCTION public.loja_taxa_bairro(p_store_id uuid, p_bairro text, p_subtotal numeric)
RETURNS TABLE(entrega boolean, valor numeric, bairro text, minimo numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b loja_bairros; c loja_config; v_sub numeric := coalesce(p_subtotal, 0);
BEGIN
  SELECT * INTO c FROM loja_config WHERE store_id = p_store_id;
  IF NOT EXISTS (SELECT 1 FROM loja_bairros WHERE store_id = p_store_id) THEN
    -- Loja sem tabela de bairros: regra única de antes
    entrega := true; bairro := NULL; minimo := NULL;
    valor := CASE WHEN c.local_gratis_acima IS NOT NULL AND v_sub >= c.local_gratis_acima THEN 0 ELSE coalesce(c.local_taxa, 0) END;
    RETURN NEXT; RETURN;
  END IF;
  SELECT * INTO b FROM loja_bairros WHERE store_id = p_store_id AND bairro_norm(nome) = bairro_norm(p_bairro);
  IF NOT FOUND THEN
    bairro := NULL; minimo := NULL;
    entrega := coalesce(c.local_outros_entrega, true);
    valor := CASE WHEN NOT entrega THEN NULL
                  WHEN c.local_gratis_acima IS NOT NULL AND v_sub >= c.local_gratis_acima THEN 0
                  ELSE coalesce(c.local_taxa, 0) END;
    RETURN NEXT; RETURN;
  END IF;
  bairro := b.nome; minimo := NULL;
  IF b.regra = 'nao_entrega' THEN entrega := false; valor := NULL;
  ELSIF b.regra = 'taxa' THEN entrega := true; valor := b.taxa;
  ELSIF b.regra = 'taxa_gratis' THEN entrega := true; valor := CASE WHEN v_sub >= b.valor_limite THEN 0 ELSE b.taxa END;
  ELSE -- minimo_gratis
    minimo := b.valor_limite;
    IF v_sub >= b.valor_limite THEN entrega := true; valor := 0; ELSE entrega := false; valor := NULL; END IF;
  END IF;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION public.loja_taxa_bairro(uuid, text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loja_taxa_bairro(uuid, text, numeric) TO service_role;

-- Opções de entrega do site: agora recebe o bairro do endereço.
-- tipo 'local_minimo': bairro com pedido mínimo não atingido (o site mostra o aviso; o pedido não aceita).
DROP FUNCTION IF EXISTS public.loja_frete_opcoes(uuid, text, numeric);
CREATE OR REPLACE FUNCTION public.loja_frete_opcoes(p_store_id uuid, p_cep text, p_subtotal numeric, p_bairro text DEFAULT NULL)
 RETURNS TABLE(tipo text, nome text, prazo text, valor numeric)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE c record; t record; v_cep text := regexp_replace(coalesce(p_cep, ''), '\D', '', 'g');
BEGIN
  SELECT * INTO c FROM loja_online_config(p_store_id);
  IF NOT FOUND THEN RETURN; END IF;
  IF c.retirada_ativa THEN
    tipo := 'retirada'; nome := 'Retirar na loja'; prazo := c.retirada_prazo; valor := 0; RETURN NEXT;
  END IF;
  IF c.local_ativo AND length(v_cep) = 8 AND v_cep BETWEEN c.local_cep_inicio AND c.local_cep_fim THEN
    SELECT * INTO t FROM loja_taxa_bairro(p_store_id, p_bairro, p_subtotal);
    IF t.entrega THEN
      tipo := 'local'; nome := c.local_nome || coalesce(' · ' || t.bairro, ''); prazo := c.local_prazo; valor := t.valor;
      RETURN NEXT;
    ELSIF t.minimo IS NOT NULL THEN
      tipo := 'local_minimo'; nome := c.local_nome || coalesce(' · ' || t.bairro, '');
      prazo := 'Entrega grátis no bairro a partir de R$ ' || replace(to_char(t.minimo, 'FM99990.00'), '.', ',');
      valor := NULL; RETURN NEXT;
    END IF;
  END IF;
END $function$;
REVOKE ALL ON FUNCTION public.loja_frete_opcoes(uuid, text, numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.loja_frete_opcoes(uuid, text, numeric, text) TO anon, authenticated, service_role;

-- Pedido do site: passa o bairro do endereço escolhido.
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
    SELECT * INTO v_frete FROM loja_frete_opcoes(p_store_id, v_end.cep, v_subtotal, v_end.bairro) f WHERE f.tipo = 'local';
    IF NOT FOUND THEN RAISE EXCEPTION 'Ainda não entregamos nesse endereço (ou o pedido não chegou ao mínimo do bairro). Escolha retirar na loja ou fale com a gente no WhatsApp.'; END IF;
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
END $function$;
