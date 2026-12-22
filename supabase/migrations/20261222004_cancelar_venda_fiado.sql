-- Cancelar venda do balcão que foi para o FIADO.
-- Antes: só a venda "finalizada" estornava caixa e devolvia estoque. A venda no fiado ficava com o estoque baixado,
-- a entrada (pago na hora) no caixa e o fiado aberto, cobrando o cliente.
-- Agora, venda no fiado:
--   * estorna no caixa o que entrou ligado à venda (a entrada paga na hora);
--   * fiado ainda existe: devolve o estoque, passa a nota do fiado para a venda (o estorno da nota acha por ela) e apaga o fiado;
--   * fiado já excluído na tela Fiados: o estoque já voltou lá, então não devolve de novo;
--   * o que o cliente já tinha pago do fiado (recebimentos não têm ligação com o caixa) a tela avisa para
--     devolver e estornar o "Fiado recebido" no Caixa.
-- Mesmo nome, parâmetros e retorno: CREATE OR REPLACE mantém as permissões.
CREATE OR REPLACE FUNCTION public.cancelar_nota_balcao(p_order_id uuid, p_motivo text, p_obs text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v balcao_orders%ROWTYPE;
  r record;
  m inventory_movements%ROWTYPE;
  v_fiados uuid[] := '{}';
  v_vivas int;
BEGIN
  IF coalesce(btrim(p_motivo), '') = '' THEN RAISE EXCEPTION 'Selecione o motivo do cancelamento'; END IF;

  SELECT * INTO v FROM balcao_orders
   WHERE id = p_order_id
     AND store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active = true)
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nota nao encontrada'; END IF;
  IF v.status = 'cancelada' THEN RAISE EXCEPTION 'Nota ja cancelada'; END IF;

  IF v.status = 'fiado' THEN
    SELECT coalesce(array_agg(f.id), '{}') INTO v_fiados FROM fiados f
     WHERE f.origin_type = 'balcao' AND f.origin_id = p_order_id::text AND f.store_id = v.store_id;
    -- A nota do fiado passa a apontar para a venda (senão some o vínculo quando o fiado é apagado)
    SELECT count(*) INTO v_vivas FROM notas_fiscais n
     WHERE n.fiado_id = ANY (v_fiados) AND n.balcao_order_id IS NULL
       AND n.status NOT IN ('rejeitada', 'denegada', 'cancelada', 'erro', 'inutilizada')
     GROUP BY n.modelo ORDER BY count(*) DESC LIMIT 1;
    IF coalesce(v_vivas, 0) > 1 THEN
      RAISE EXCEPTION 'Este fiado tem mais de uma nota fiscal válida. Cancele as notas em Mais › Notas fiscais e depois cancele a venda.';
    END IF;
    UPDATE notas_fiscais SET balcao_order_id = p_order_id
     WHERE fiado_id = ANY (v_fiados) AND balcao_order_id IS NULL;
  END IF;

  IF v.status IN ('finalizada', 'fiado') THEN
    -- Caixa: estorna (nao apaga)
    FOR r IN SELECT id FROM cash_flow
              WHERE balcao_order_id = p_order_id AND store_id = v.store_id
                AND estornado_em IS NULL AND estorno_de IS NULL LOOP
      PERFORM estornar_cash_interno(r.id, 'Nota cancelada: ' || btrim(p_motivo));
    END LOOP;
    -- Estoque: devolve as pecas que a nota baixou (fiado excluído na tela Fiados já devolveu)
    IF v.status = 'finalizada' OR cardinality(v_fiados) > 0 THEN
      FOR m IN SELECT * FROM inventory_movements
                WHERE balcao_order_id = p_order_id AND type = 'saida_balcao' LOOP
        INSERT INTO inventory_movements (store_id, product_id, type, quantity, unit_price, notes, balcao_order_id)
        VALUES (v.store_id, m.product_id, 'devolucao', m.quantity, m.unit_price, 'Nota de balcao cancelada', p_order_id);
      END LOOP;
    END IF;
  END IF;

  IF v.status = 'fiado' AND cardinality(v_fiados) > 0 THEN
    -- O fiado some junto com a venda (não fica cobrando o cliente)
    DELETE FROM fiados WHERE id = ANY (v_fiados);
  END IF;

  UPDATE balcao_orders
     SET status = 'cancelada', cancel_reason = btrim(p_motivo), cancel_notes = nullif(btrim(coalesce(p_obs, '')), ''), updated_at = now()
   WHERE id = p_order_id;
END $function$;
