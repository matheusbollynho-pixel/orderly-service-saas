-- Notificações do próprio Asaas para o cliente (e-mail/SMS R$ 0,99 por cobrança paga; WhatsApp R$ 0,55 por mensagem).
-- O SpeedSeekOS já manda o link pelo WhatsApp da loja; por padrão o sistema cria/atualiza o cliente no Asaas
-- com notificationDisabled = true. A loja pode ligar de volta em Configurações > Cobrança online.
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS asaas_notificar_cliente boolean NOT NULL DEFAULT false;

-- Quem já cobrava pelo Asaas antes desta mudança continua como estava (notificações do Asaas ligadas)
UPDATE public.store_settings SET asaas_notificar_cliente = true
WHERE coalesce(trim(asaas_api_key), '') <> '' OR coalesce(trim(asaas_api_key_servicos), '') <> '';
