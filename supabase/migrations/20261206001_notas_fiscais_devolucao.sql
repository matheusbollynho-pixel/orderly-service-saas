-- NF-e de devolução de venda (entrada, finalidade 4): cliente devolveu depois do prazo de cancelamento
-- (arrependimento de 7 dias, defeito, troca). A nota de devolução fica ligada à nota da venda e guarda
-- quais itens (número do item na nota original) e quantos voltaram, para não devolver mais do que foi vendido.

ALTER TABLE public.notas_fiscais
  ADD COLUMN IF NOT EXISTS nota_origem_id uuid REFERENCES public.notas_fiscais(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS devolucao_itens jsonb;   -- [{ "n_item": 1, "quantidade": 1 }]

ALTER TABLE public.notas_fiscais DROP CONSTRAINT IF EXISTS notas_fiscais_origem_check;
ALTER TABLE public.notas_fiscais ADD CONSTRAINT notas_fiscais_origem_check
  CHECK (origem = ANY (ARRAY['balcao', 'os', 'site', 'manual', 'fiado', 'devolucao']));

CREATE INDEX IF NOT EXISTS notas_fiscais_origem_idx ON public.notas_fiscais (nota_origem_id) WHERE nota_origem_id IS NOT NULL;
