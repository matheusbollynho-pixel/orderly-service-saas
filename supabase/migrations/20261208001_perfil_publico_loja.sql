-- Perfil público da loja para as IAs (atendimento, vendas, contabilidade...).
-- Uma fonte só, com lista PERMITIDA de campos: nada de chave de pagamento/WhatsApp/fiscal, telefone ou
-- e-mail do dono, CNPJ, custo ou margem. O que a loja não preencheu simplesmente não vem (a IA diz que
-- vai confirmar com a equipe, em vez de inventar).

-- 1) Campos novos (Configurações › Loja › "Como a IA apresenta sua loja")
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS ia_ramo        text CHECK (char_length(ia_ramo) <= 200),
  ADD COLUMN IF NOT EXISTS ia_o_que_vende text CHECK (char_length(ia_o_que_vende) <= 1000),
  ADD COLUMN IF NOT EXISTS ia_servicos    text CHECK (char_length(ia_servicos) <= 1000),
  ADD COLUMN IF NOT EXISTS ia_nao_faz     text CHECK (char_length(ia_nao_faz) <= 1000),
  ADD COLUMN IF NOT EXISTS site_url       text CHECK (site_url ~* '^https?://[^[:space:]]+$');

COMMENT ON COLUMN public.store_settings.ia_ramo IS 'Ramo da loja, para a IA (ex.: acessórios automotivos e estofaria)';
COMMENT ON COLUMN public.store_settings.ia_servicos IS 'Serviços que a loja faz. A IA só confirma serviço que está aqui, nas notas ou nas OS';
COMMENT ON COLUMN public.store_settings.ia_nao_faz IS 'O que a loja NÃO faz. A IA responde que não faz';
COMMENT ON COLUMN public.store_settings.site_url IS 'Endereço do site da loja (loja online). Usado pela IA para mandar link';

-- A tela lê store_settings coluna a coluna (migração 007): libera só os campos novos
GRANT SELECT (ia_ramo, ia_o_que_vende, ia_servicos, ia_nao_faz, site_url) ON public.store_settings TO authenticated;

-- 2) Perfil público (só o servidor chama: as funções de IA)
CREATE OR REPLACE FUNCTION public.loja_perfil_publico(p_store_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'nome',             s.company_name,
    'ramo',             nullif(btrim(s.ia_ramo), ''),
    'atende',           CASE s.vehicle_type WHEN 'moto' THEN 'motos' WHEN 'carro' THEN 'carros' WHEN 'ambos' THEN 'carros e motos' END,
    'o_que_vende',      nullif(btrim(s.ia_o_que_vende), ''),
    'servicos',         nullif(btrim(s.ia_servicos), ''),
    'nao_faz',          nullif(btrim(s.ia_nao_faz), ''),
    'endereco',         nullif(btrim(s.store_address), ''),
    'telefone',         nullif(btrim(s.store_phone), ''),
    'horario',          nullif(btrim(s.opening_hours), ''),
    'formas_pagamento', nullif(btrim(s.payment_methods), ''),
    'instagram',        coalesce(nullif(btrim(s.instagram_url), ''), nullif(btrim(s.store_instagram), '')),
    'mapa',             nullif(btrim(s.google_maps_url), ''),
    'site',             CASE WHEN s.loja_online_ativa THEN nullif(btrim(s.site_url), '') END,
    'site_compra',      CASE WHEN s.loja_online_ativa AND nullif(btrim(s.site_url), '') IS NOT NULL AND c.store_id IS NOT NULL THEN
                          jsonb_strip_nulls(jsonb_build_object(
                            'retirada_na_loja',     c.retirada_ativa,
                            'entrega_na_cidade',    c.local_ativo,
                            'envio_correios',       c.correios_ativo,
                            'desconto_pix_pct',     nullif(c.pix_desconto_pct, 0),
                            'parcelas_cartao_max',  c.cartao_parcelas_max))
                        END
  ))
  FROM public.store_settings s
  LEFT JOIN public.loja_config c ON c.store_id = s.id
  WHERE s.id = p_store_id;
$$;
REVOKE ALL ON FUNCTION public.loja_perfil_publico(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loja_perfil_publico(uuid) TO service_role;

-- 3) Dados iniciais (só onde está vazio)
-- Rei: site no ar desde 07/12
UPDATE public.store_settings SET site_url = 'https://www.reiestofados.com.br'
 WHERE id = '9ef82448-a97b-4cdd-b307-aefd4e5b8647' AND site_url IS NULL;
-- Bandara (confirmado pelo usuário em 08/12): a frase que estava fixa no código da IA vira cadastro da loja.
-- BAMOTOS fica vazia de propósito: o dono preenche em Configurações › Loja (sem isso a IA diz que vai confirmar com a equipe).
UPDATE public.store_settings
   SET ia_servicos = 'Todos os serviços para motos (ex.: desempenar chassi, freios, motor, elétrica, funilaria).',
       ia_nao_faz  = 'Remendo de pneu.'
 WHERE id = '9fd27114-97d1-48cd-ad09-1b057fa9c185'
   AND ia_servicos IS NULL AND ia_nao_faz IS NULL;
