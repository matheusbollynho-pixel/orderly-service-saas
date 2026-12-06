-- SEGURANÇA (parte 2 de 2): o navegador não lê mais as chaves do Asaas nem o token do WhatsApp.
-- APLICAR SÓ DEPOIS de publicar o app que não usa select('*') em store_settings (useStoreSettings com lista
-- de colunas, asaas_contas_loja, admin_lojas_whatsapp). Antes disso, a tela de Configurações quebra.
-- Como "authenticated" tinha SELECT na tabela inteira, revoga a tabela e devolve coluna por coluna (todas menos
-- as secretas). ATENÇÃO para migrations futuras: coluna NOVA em store_settings precisa de
--   GRANT SELECT (nova_coluna) ON public.store_settings TO authenticated;
-- senão o app não consegue ler a coluna nova.
-- O servidor (service role, edge functions) continua lendo tudo.

REVOKE SELECT ON public.store_settings FROM authenticated;

DO $$
DECLARE v_cols text;
BEGIN
  SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO v_cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'store_settings'
     AND column_name NOT IN ('asaas_api_key', 'asaas_api_key_servicos', 'whatsapp_instance_token');
  EXECUTE format('GRANT SELECT (%s) ON public.store_settings TO authenticated', v_cols);
END $$;
