-- Nota fiscal do FIADO: sai quando o fiado é pago (cada pagamento), não quando a venda vai para o fiado.
-- A nota guarda o que usou: os itens (e quantas unidades) e quanto de cada pagamento. Assim a próxima nota
-- sabe o que já foi declarado e nada sai duas vezes.

ALTER TABLE public.notas_fiscais ADD COLUMN IF NOT EXISTS fiado_id uuid REFERENCES public.fiados(id) ON DELETE SET NULL;
-- [{chave, descricao, quantidade, valor_unitario, product_id}] + desconto: dá para reenviar a mesma nota
ALTER TABLE public.notas_fiscais ADD COLUMN IF NOT EXISTS fiado_itens jsonb;
ALTER TABLE public.notas_fiscais ADD COLUMN IF NOT EXISTS fiado_desconto numeric;
-- [{ref, forma, valor}]: quanto de cada pagamento do fiado esta nota declarou
ALTER TABLE public.notas_fiscais ADD COLUMN IF NOT EXISTS fiado_pagamentos jsonb;

ALTER TABLE public.notas_fiscais DROP CONSTRAINT IF EXISTS notas_fiscais_origem_check;
ALTER TABLE public.notas_fiscais ADD CONSTRAINT notas_fiscais_origem_check
  CHECK (origem = ANY (ARRAY['balcao'::text, 'os'::text, 'site'::text, 'manual'::text, 'fiado'::text]));

CREATE INDEX IF NOT EXISTS notas_fiscais_fiado_idx ON public.notas_fiscais (fiado_id) WHERE fiado_id IS NOT NULL;

-- Trava: uma nota do fiado sendo montada por vez (pagamento pelo Asaas e baixa manual ao mesmo tempo)
CREATE UNIQUE INDEX IF NOT EXISTS notas_fiscais_fiado_montando ON public.notas_fiscais (fiado_id)
  WHERE fiado_id IS NOT NULL AND status = 'montando';
