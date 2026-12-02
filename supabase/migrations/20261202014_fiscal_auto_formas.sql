-- Nota automática por forma de pagamento: a loja marca uma por uma (dinheiro, Pix, crédito, débito, transferência).
-- Substitui a escolha única de fiscal_auto ('nao' | 'cartao' | 'todas'), que fica só por compatibilidade.
-- Venda com mais de uma forma: sai nota se QUALQUER parte for de uma forma marcada.
ALTER TABLE public.store_settings ADD COLUMN IF NOT EXISTS fiscal_auto_formas text[];

-- Leva a escolha antiga para a lista nova (só onde ainda não foi preenchida)
UPDATE public.store_settings SET fiscal_auto_formas = CASE fiscal_auto
    WHEN 'cartao' THEN ARRAY['cartao_credito', 'cartao_debito']
    WHEN 'todas'  THEN ARRAY['dinheiro', 'pix', 'cartao_credito', 'cartao_debito', 'transferencia']
    ELSE ARRAY[]::text[]
  END
WHERE fiscal_auto_formas IS NULL;

ALTER TABLE public.store_settings ALTER COLUMN fiscal_auto_formas SET DEFAULT ARRAY[]::text[];
ALTER TABLE public.store_settings ALTER COLUMN fiscal_auto_formas SET NOT NULL;
