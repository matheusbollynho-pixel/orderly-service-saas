-- NFS-e (nota de serviço / mão de obra da OS) pelo sistema, para qualquer loja do plano fiscal.
-- Os códigos do serviço variam por prefeitura e por loja: cada loja guarda os seus, copiados de uma NFS-e que ela
-- já emitiu (a tela mostra quais a prefeitura dela pede). Nada vem preenchido: sem LC 116 e ISS a nota não sai.
-- Desligado por padrão; a própria loja liga depois de preencher os códigos.

ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_nfse_ativo boolean NOT NULL DEFAULT false;
-- Item da lista de serviços da LC 116 (ex.: 14.01)
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_nfse_item_lc116 text;
-- Código do serviço na prefeitura
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_nfse_cod_municipal text;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_nfse_cnae text;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_nfse_nbs text;
-- Código de tributação nacional (só quem emite pelo Emissor Nacional)
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_nfse_cod_nacional text;
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_nfse_aliquota_iss numeric(5,2);
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_nfse_tributacao text NOT NULL DEFAULT 'taxationInMunicipality';

ALTER TABLE public.store_settings DROP CONSTRAINT IF EXISTS store_settings_fiscal_nfse_iss_chk;
ALTER TABLE public.store_settings ADD CONSTRAINT store_settings_fiscal_nfse_iss_chk
  CHECK (fiscal_nfse_aliquota_iss IS NULL OR (fiscal_nfse_aliquota_iss >= 0 AND fiscal_nfse_aliquota_iss <= 10));
ALTER TABLE public.store_settings DROP CONSTRAINT IF EXISTS store_settings_fiscal_nfse_tributacao_chk;
ALTER TABLE public.store_settings ADD CONSTRAINT store_settings_fiscal_nfse_tributacao_chk
  CHECK (fiscal_nfse_tributacao IN ('taxationInMunicipality', 'taxationOutsideMunicipality', 'exemption', 'immune',
    'suspendedByCourt', 'suspendedByAdministrativeProcedure', 'exportation', 'nonIncidence'));

-- store_settings libera SELECT coluna a coluna: sem isto a tela de Configurações inteira para de carregar
GRANT SELECT (fiscal_nfse_ativo, fiscal_nfse_item_lc116, fiscal_nfse_cod_municipal, fiscal_nfse_cnae, fiscal_nfse_nbs,
  fiscal_nfse_cod_nacional, fiscal_nfse_aliquota_iss, fiscal_nfse_tributacao) ON public.store_settings TO authenticated;
