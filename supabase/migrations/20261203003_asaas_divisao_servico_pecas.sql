-- Lojas com duas contas Asaas: serviço numa, peças na outra. OS/venda com os dois gera duas cobranças.
-- 1) Item do Balcão pode ser marcado como serviço (OS já tem materials.is_service).
ALTER TABLE public.balcao_items ADD COLUMN IF NOT EXISTS is_service boolean NOT NULL DEFAULT false;

-- 2) Em qual conta Asaas entrou cada pagamento (o aviso de pagamento da loja sabe a conta).
--    Vazio = pagamento por fora (dinheiro, maquininha) ou de antes desta mudança.
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS asaas_conta text
  CHECK (asaas_conta IS NULL OR asaas_conta IN ('pecas', 'servicos'));
ALTER TABLE public.cash_flow ADD COLUMN IF NOT EXISTS asaas_conta text
  CHECK (asaas_conta IS NULL OR asaas_conta IN ('pecas', 'servicos'));
ALTER TABLE public.fiado_payments ADD COLUMN IF NOT EXISTS asaas_conta text
  CHECK (asaas_conta IS NULL OR asaas_conta IN ('pecas', 'servicos'));

-- 3) Fiado com serviço e peça: as cobranças em aberto (uma por conta). asaas_payment_url continua com a primeira.
--    Fiado avulso marca serviço no próprio item (items[].servico = true); de OS/Balcão, pela origem.
ALTER TABLE public.fiados ADD COLUMN IF NOT EXISTS asaas_cobrancas jsonb;
