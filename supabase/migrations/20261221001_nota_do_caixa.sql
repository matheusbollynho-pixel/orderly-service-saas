-- Nota automática também para venda lançada direto no caixa (Fluxo de caixa › Nova transação, entrada).
-- A NFC-e fica ligada ao lançamento; uma nota válida por lançamento e modelo (mesma trava da OS e do balcão).
ALTER TABLE public.notas_fiscais
  ADD COLUMN IF NOT EXISTS cash_flow_id uuid REFERENCES public.cash_flow(id) ON DELETE SET NULL;

ALTER TABLE public.notas_fiscais DROP CONSTRAINT IF EXISTS notas_fiscais_origem_check;
ALTER TABLE public.notas_fiscais ADD CONSTRAINT notas_fiscais_origem_check
  CHECK (origem = ANY (ARRAY['balcao', 'os', 'site', 'manual', 'fiado', 'devolucao', 'caixa']));

CREATE UNIQUE INDEX IF NOT EXISTS notas_fiscais_uma_por_caixa ON public.notas_fiscais (cash_flow_id, modelo)
  WHERE cash_flow_id IS NOT NULL AND status NOT IN ('rejeitada', 'denegada', 'cancelada', 'erro', 'inutilizada');
