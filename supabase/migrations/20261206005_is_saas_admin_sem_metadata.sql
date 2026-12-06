-- SEGURANÇA: super admin do SpeedSeekOS só pela tabela super_admins.
-- Antes is_saas_admin() também aceitava raw_user_meta_data->>'is_saas_admin' = 'true' — e o metadata do usuário
-- é editável pelo próprio usuário (supabase.auth.updateUser({ data })). Qualquer conta (inclusive cliente que se
-- cadastra no site de uma loja, mesmo projeto) podia virar super admin: ler/alterar store_settings de todas as lojas
-- (chaves Asaas, token WhatsApp, plano), saas_subscriptions e chamar admin_bloquear_loja/admin_registrar_pagamento.
-- super_admins tem RLS (só leitura do próprio registro; escrita só service_role).
CREATE OR REPLACE FUNCTION public.is_saas_admin()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.super_admins WHERE user_id = auth.uid());
$function$;
