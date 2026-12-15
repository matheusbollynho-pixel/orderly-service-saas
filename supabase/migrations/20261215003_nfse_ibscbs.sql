-- NFS-e: grupo IBS/CBS da Reforma Tributária (exigido por prefeituras desde 2026, ex.: Paulo Afonso/Fisco).
-- Guarda o "indicador da operação" (cIndOp, Anexo VII da NFS-e nacional) de cada loja. Preenchido, a nota leva o
-- bloco ibsCbs (CST 000, classificação 000001 = tributação integral). Vazio, a nota sai como antes.
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_nfse_ind_op text;
ALTER TABLE public.store_settings DROP CONSTRAINT IF EXISTS store_settings_fiscal_nfse_ind_op_chk;
ALTER TABLE public.store_settings ADD CONSTRAINT store_settings_fiscal_nfse_ind_op_chk
  CHECK (fiscal_nfse_ind_op IS NULL OR fiscal_nfse_ind_op ~ '^[0-9]{6}$');

-- store_settings libera SELECT coluna a coluna: sem isto a tela de Configurações inteira para de carregar
GRANT SELECT (fiscal_nfse_ind_op) ON public.store_settings TO authenticated;
