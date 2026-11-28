-- Repassar juros do parcelamento no cartão (Asaas): % de acréscimo por número de parcelas, por loja.
-- Ex.: {"2": 3.5, "6": 8}. Vazio = a opção "Repassar juros ao cliente" não aparece.
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS asaas_acrescimo_parcelas jsonb NOT NULL DEFAULT '{}'::jsonb;
SELECT count(*) AS lojas FROM public.store_settings WHERE asaas_acrescimo_parcelas = '{}'::jsonb;
