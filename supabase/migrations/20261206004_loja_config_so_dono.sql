-- Entrega e pagamento do site (loja_config: formas de entrega, taxa, faixa de CEP, desconto no Pix, parcelas)
-- é regra da loja: só o DONO altera. A tela foi para Configurações › Loja online (só dono).
-- Antes bastava a permissão "estoque", liberada por padrão para funcionário.
-- Ler continua para qualquer membro (a tela de pedidos e o cálculo do pedido usam).

DROP POLICY IF EXISTS "loja_config: estoque edita" ON public.loja_config;
DROP POLICY IF EXISTS "loja_config: dono edita" ON public.loja_config;
CREATE POLICY "loja_config: dono edita" ON public.loja_config FOR ALL TO authenticated
  USING (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.role = 'owner'))
  WITH CHECK (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active AND sm.role = 'owner'));
