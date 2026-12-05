-- Trava: pedido do site que já saiu para entrega (Correios/Jadlog ou entrega local) ou já foi concluído
-- não pode ser cancelado nem voltar de status, e a venda dele no Balcão não pode ser cancelada.
-- Se o cliente devolver o produto, a loja usa "Devolver item" na venda do Balcão (estorna caixa e estoque).
-- Retirada na loja "pronto para retirar" continua cancelável: o produto ainda está na loja.

CREATE OR REPLACE FUNCTION public.loja_pedido_ja_saiu(p_status text, p_entrega_tipo text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
AS $$ SELECT p_status = 'concluido' OR (p_status = 'enviado' AND p_entrega_tipo <> 'retirada') $$;

-- 1) Pedido: não cancela, não volta de status e não apaga depois de sair
CREATE OR REPLACE FUNCTION public.fn_loja_pedido_trava_envio()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF loja_pedido_ja_saiu(OLD.status, OLD.entrega_tipo) THEN
      RAISE EXCEPTION 'O pedido #% já saiu para entrega e não pode ser apagado.', OLD.numero;
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND loja_pedido_ja_saiu(OLD.status, OLD.entrega_tipo) THEN
    IF OLD.status = 'enviado' AND NEW.status = 'concluido' THEN RETURN NEW; END IF;   -- único caminho: entregue
    RAISE EXCEPTION '%', CASE OLD.status
      WHEN 'concluido' THEN 'O pedido #' || OLD.numero || ' já foi concluído e não pode mudar de status. Se o cliente devolver, use "Devolver item" na venda do Balcão.'
      ELSE 'O pedido #' || OLD.numero || ' já saiu para entrega: não dá para cancelar nem voltar o status. Se o cliente devolver, use "Devolver item" na venda do Balcão.'
    END;
  END IF;
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_loja_pedido_trava_envio ON public.loja_pedidos;
CREATE TRIGGER trg_loja_pedido_trava_envio
  BEFORE UPDATE OF status OR DELETE ON public.loja_pedidos
  FOR EACH ROW EXECUTE FUNCTION fn_loja_pedido_trava_envio();

-- 2) Venda do Balcão de um pedido que já saiu: não cancela nem apaga (estoque e caixa voltariam com o produto na rua)
CREATE OR REPLACE FUNCTION public.fn_balcao_trava_pedido_enviado()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER   -- enxerga o pedido mesmo se quem cancela não tiver acesso à tela do site
SET search_path TO 'public'
AS $function$
DECLARE v_num int;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.status IS NOT DISTINCT FROM OLD.status OR NEW.status <> 'cancelada') THEN
    RETURN NEW;
  END IF;
  SELECT p.numero INTO v_num FROM loja_pedidos p
   WHERE p.balcao_order_id = OLD.id AND loja_pedido_ja_saiu(p.status, p.entrega_tipo)
   LIMIT 1;
  IF v_num IS NOT NULL THEN
    RAISE EXCEPTION 'Esta venda é do pedido #% do site, que já saiu para entrega. Não dá para cancelar: se o cliente devolver, use "Devolver item".', v_num;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $function$;

DROP TRIGGER IF EXISTS trg_balcao_trava_pedido_enviado ON public.balcao_orders;
CREATE TRIGGER trg_balcao_trava_pedido_enviado
  BEFORE UPDATE OF status OR DELETE ON public.balcao_orders
  FOR EACH ROW EXECUTE FUNCTION fn_balcao_trava_pedido_enviado();
