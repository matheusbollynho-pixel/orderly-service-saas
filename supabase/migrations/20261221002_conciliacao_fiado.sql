-- Fiado com nota NA VENDA: o resto vai como "Pagamento posterior" (tPag 91) e cada recebimento depois é
-- informado nessa mesma nota pelo evento de conciliação financeira (ECONF, 110750), sem nota nova.
-- Esta tabela guarda o que já foi informado, para não mandar o mesmo pagamento duas vezes.
CREATE TABLE IF NOT EXISTS public.notas_fiscais_eventos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.store_settings(id) ON DELETE CASCADE,
  nota_id uuid NOT NULL REFERENCES public.notas_fiscais(id) ON DELETE CASCADE,
  tipo text NOT NULL DEFAULT 'conciliacao' CHECK (tipo IN ('conciliacao')),
  ref text NOT NULL,                 -- id do pagamento informado (fiado_payments.id)
  forma text NOT NULL,
  valor numeric(12,2) NOT NULL CHECK (valor > 0),
  pago_em timestamptz,
  status text NOT NULL DEFAULT 'enviando'
    CHECK (status IN ('enviando', 'processando', 'registrado', 'rejeitado', 'cancelado', 'erro')),
  fornecedor_evento_id text,
  protocolo text,
  motivo text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notas_fiscais_eventos_nota_idx ON public.notas_fiscais_eventos (nota_id);
-- Um evento "vivo" por pagamento e nota (rejeitado/erro pode ser reenviado)
CREATE UNIQUE INDEX IF NOT EXISTS notas_fiscais_eventos_um_por_pagamento ON public.notas_fiscais_eventos (nota_id, ref)
  WHERE status IN ('enviando', 'processando', 'registrado');

ALTER TABLE public.notas_fiscais_eventos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "notas_fiscais_eventos: ler" ON public.notas_fiscais_eventos;
CREATE POLICY "notas_fiscais_eventos: ler" ON public.notas_fiscais_eventos FOR SELECT TO authenticated
  USING (store_id = get_my_store_id());
-- Gravar só pela função do servidor (service role)
