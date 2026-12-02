-- Loja online — envio para todo o Brasil pelo Melhor Envio.
-- Cada loja conecta a PRÓPRIA conta Melhor Envio (OAuth do app "SpeedSeekOS").
-- O token fica numa tabela que só o servidor (edge functions) lê: o navegador nunca vê.
-- O site cota pelo servidor; a cotação fica gravada e o pedido só aceita o valor gravado (o site não decide frete).

-- 1) Conta Melhor Envio da loja (tokens) — sem política nenhuma = só service_role lê/grava
CREATE TABLE IF NOT EXISTS public.melhor_envio_contas (
  store_id       uuid PRIMARY KEY REFERENCES public.store_settings(id) ON DELETE CASCADE,
  access_token   text NOT NULL,
  refresh_token  text NOT NULL,
  expires_at     timestamptz NOT NULL,
  conta_nome     text,
  conta_email    text,
  conectado_por  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  conectado_em   timestamptz NOT NULL DEFAULT now(),
  atualizado_em  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.melhor_envio_contas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.melhor_envio_contas FROM anon, authenticated;

-- 2) "state" do OAuth (protege o retorno da autorização). Vale 15 minutos, uso único.
CREATE TABLE IF NOT EXISTS public.melhor_envio_oauth_estados (
  state       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES public.store_settings(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  voltar_para text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.melhor_envio_oauth_estados ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.melhor_envio_oauth_estados FROM anon, authenticated;

-- 3) Cotações feitas para o site (o pedido usa uma delas; vale 2 horas)
CREATE TABLE IF NOT EXISTS public.loja_frete_cotacoes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES public.store_settings(id) ON DELETE CASCADE,
  cep         text NOT NULL CHECK (cep ~ '^\d{8}$'),
  itens_chave text NOT NULL,
  servico_id  int  NOT NULL,
  nome        text NOT NULL,
  empresa     text NOT NULL,
  valor       numeric(10,2) NOT NULL CHECK (valor >= 0),
  prazo_dias  int,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expira_em   timestamptz NOT NULL DEFAULT now() + interval '2 hours'
);
CREATE INDEX IF NOT EXISTS loja_frete_cotacoes_busca_idx ON public.loja_frete_cotacoes(store_id, cep, itens_chave, created_at DESC);
ALTER TABLE public.loja_frete_cotacoes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.loja_frete_cotacoes FROM anon, authenticated;

-- 4) Configuração: CEP de onde a loja posta e dias a somar ao prazo da transportadora (separar/postar)
ALTER TABLE public.loja_config
  ADD COLUMN IF NOT EXISTS origem_cep text CHECK (origem_cep IS NULL OR origem_cep ~ '^\d{8}$'),
  ADD COLUMN IF NOT EXISTS correios_dias_extra int NOT NULL DEFAULT 1 CHECK (correios_dias_extra BETWEEN 0 AND 15);

-- Rei: CEP do endereço da loja (Av. Eraldo Rocha, 560 — 48603-500)
UPDATE public.loja_config SET origem_cep = '48603500'
 WHERE store_id = '9ef82448-a97b-4cdd-b307-aefd4e5b8647' AND origem_cep IS NULL;

-- 5) Chave dos itens (mesma regra para a cotação e para o pedido): "produto:qtd,produto:qtd" em ordem
CREATE OR REPLACE FUNCTION public.loja_itens_chave(p_itens jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT string_agg(lower(i->>'product_id') || ':' || ((i->>'quantidade')::int)::text, ',' ORDER BY lower(i->>'product_id') COLLATE "C", (i->>'quantidade')::int)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_itens) = 'array' THEN p_itens ELSE '[]'::jsonb END) i;
$$;
REVOKE ALL ON FUNCTION public.loja_itens_chave(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loja_itens_chave(jsonb) TO service_role;

-- 6) Status da conexão para a tela do SpeedSeekOS (sem token)
CREATE OR REPLACE FUNCTION public.melhor_envio_status(p_store_id uuid)
RETURNS TABLE (conectado boolean, conta_nome text, conta_email text, conectado_em timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT (c.store_id IS NOT NULL), c.conta_nome, c.conta_email, c.conectado_em
    FROM (SELECT 1) x
    LEFT JOIN melhor_envio_contas c ON c.store_id = p_store_id
   WHERE EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.store_id = p_store_id);
$$;
REVOKE ALL ON FUNCTION public.melhor_envio_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.melhor_envio_status(uuid) TO authenticated;

-- 7) Começar a conexão: grava o "state" (quem pode mexer na entrega do site pode conectar)
CREATE OR REPLACE FUNCTION public.melhor_envio_iniciar(p_store_id uuid, p_voltar_para text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_state uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sem login'; END IF;
  IF NOT EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.store_id = p_store_id)
     OR NOT pode_acao('estoque') THEN
    RAISE EXCEPTION 'Sem permissão para conectar o Melhor Envio';
  END IF;
  IF p_voltar_para !~ '^(https://app\.speedseekos\.com\.br|https://[a-z0-9-]+\.vercel\.app|http://localhost:\d+)(/[^\s]*)?$' THEN
    RAISE EXCEPTION 'Endereço de retorno inválido';
  END IF;
  DELETE FROM melhor_envio_oauth_estados WHERE created_at < now() - interval '1 day';
  INSERT INTO melhor_envio_oauth_estados (store_id, user_id, voltar_para)
  VALUES (p_store_id, auth.uid(), p_voltar_para) RETURNING state INTO v_state;
  RETURN v_state;
END $$;
REVOKE ALL ON FUNCTION public.melhor_envio_iniciar(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.melhor_envio_iniciar(uuid, text) TO authenticated;

-- 8) Desconectar (apaga o token e desliga o envio nacional no site)
CREATE OR REPLACE FUNCTION public.melhor_envio_desconectar(p_store_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sem login'; END IF;
  IF NOT EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.store_id = p_store_id)
     OR NOT pode_acao('estoque') THEN
    RAISE EXCEPTION 'Sem permissão';
  END IF;
  DELETE FROM melhor_envio_contas WHERE store_id = p_store_id;
  UPDATE loja_config SET correios_ativo = false, updated_at = now() WHERE store_id = p_store_id;
END $$;
REVOKE ALL ON FUNCTION public.melhor_envio_desconectar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.melhor_envio_desconectar(uuid) TO authenticated;

-- 9) O site só oferece "Correios e transportadoras" se: ligado + conta conectada + CEP de origem
CREATE OR REPLACE FUNCTION public.loja_online_config(p_store_id uuid)
RETURNS TABLE (retirada_ativa boolean, retirada_prazo text, local_ativo boolean, local_nome text,
               local_cep_inicio text, local_cep_fim text, local_taxa numeric, local_gratis_acima numeric,
               local_prazo text, correios_ativo boolean, pix_desconto_pct numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(c.retirada_ativa, true), COALESCE(c.retirada_prazo, 'Pronto para retirar em até 1 dia útil'),
         COALESCE(c.local_ativo, false), COALESCE(c.local_nome, 'Entrega na cidade'),
         c.local_cep_inicio, c.local_cep_fim, COALESCE(c.local_taxa, 0), c.local_gratis_acima,
         COALESCE(c.local_prazo, ''),
         COALESCE(c.correios_ativo, false) AND c.origem_cep IS NOT NULL
           AND EXISTS (SELECT 1 FROM melhor_envio_contas m WHERE m.store_id = s.id),
         COALESCE(c.pix_desconto_pct, 0)
    FROM store_settings s LEFT JOIN loja_config c ON c.store_id = s.id
   WHERE s.id = p_store_id AND s.loja_online_ativa AND s.active;
$$;

-- 10) Pedido: aceita "correios" só com uma cotação válida (mesma loja, CEP do endereço, mesmos itens, no prazo)
DROP FUNCTION IF EXISTS public.loja_pedido_criar(uuid, jsonb, text, uuid, text, text);
CREATE OR REPLACE FUNCTION public.loja_pedido_criar(
  p_store_id uuid, p_itens jsonb, p_entrega_tipo text, p_endereco_id uuid, p_pagamento text, p_observacao text,
  p_cotacao_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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
END $$;
REVOKE ALL ON FUNCTION public.loja_pedido_criar(uuid, jsonb, text, uuid, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loja_pedido_criar(uuid, jsonb, text, uuid, text, text, uuid) TO authenticated;
