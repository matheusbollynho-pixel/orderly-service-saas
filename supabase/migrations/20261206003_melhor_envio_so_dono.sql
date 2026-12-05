-- Conectar / desconectar a conta do Melhor Envio: só o DONO da loja (antes bastava a permissão "estoque",
-- que vem liberada por padrão para funcionário). A tela mudou para Configurações › Loja online (só dono).
-- Ver status (melhor_envio_status) continua para qualquer membro da loja.

CREATE OR REPLACE FUNCTION public.melhor_envio_iniciar(p_store_id uuid, p_voltar_para text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_state uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sem login'; END IF;
  IF NOT EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active
                   AND sm.store_id = p_store_id AND sm.role = 'owner') THEN
    RAISE EXCEPTION 'Só o dono da loja conecta o Melhor Envio';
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

CREATE OR REPLACE FUNCTION public.melhor_envio_desconectar(p_store_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sem login'; END IF;
  IF NOT EXISTS (SELECT 1 FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active
                   AND sm.store_id = p_store_id AND sm.role = 'owner') THEN
    RAISE EXCEPTION 'Só o dono da loja desconecta o Melhor Envio';
  END IF;
  DELETE FROM melhor_envio_contas WHERE store_id = p_store_id;
  UPDATE loja_config SET correios_ativo = false, updated_at = now() WHERE store_id = p_store_id;
END $$;
REVOKE ALL ON FUNCTION public.melhor_envio_desconectar(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.melhor_envio_desconectar(uuid) TO authenticated;
