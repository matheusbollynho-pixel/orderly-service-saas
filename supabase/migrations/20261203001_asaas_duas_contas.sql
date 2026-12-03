-- Asaas com duas contas: lojas que recebem serviço numa conta e venda de peças em outra (ex.: Rei, CNPJ de serviços).
--  asaas_api_key           = conta principal (peças: Balcão, fiado do Balcão/avulso, site)
--  asaas_api_key_servicos  = conta de serviços (OS, fiado de OS, Pix de OS pelo WhatsApp). Vazia = usa a principal.
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS asaas_api_key_servicos text;
-- Visitante sem login já não lê store_settings além do básico (20261027002); a coluna nova não entra nessa lista.

-- Webhook próprio de cada conta Asaas da loja: endereço com ?loja=&conta= e token só dela,
-- criado pelo servidor na conta do Asaas (ninguém vê o token). Guardado só o hash.
-- Assim um token de loja só confirma pagamento da própria loja e nunca mexe em mensalidade.
CREATE TABLE IF NOT EXISTS public.asaas_webhook_lojas (
  store_id uuid NOT NULL REFERENCES public.store_settings(id) ON DELETE CASCADE,
  conta text NOT NULL CHECK (conta IN ('pecas', 'servicos')),
  token_hash text NOT NULL,
  asaas_webhook_id text,
  conta_nome text,
  conta_doc text,
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, conta)
);
ALTER TABLE public.asaas_webhook_lojas ENABLE ROW LEVEL SECURITY;
-- Sem policy: só o servidor (service_role) lê e grava
REVOKE ALL ON public.asaas_webhook_lojas FROM anon, authenticated;
