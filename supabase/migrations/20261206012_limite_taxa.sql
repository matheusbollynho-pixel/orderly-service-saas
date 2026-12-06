-- "Catraca" contra abuso (mesmo padrão do nosso.food): contador por janela fixa, sem serviço externo.
-- verificar_limite_taxa('frete:ip:1.2.3.4', 20, 60) → true se ainda cabe (e conta +1), false se estourou.
-- Só o servidor (service role / funções do banco) usa; o navegador não lê nem chama.
-- 1º uso: melhor-envio-frete (cotação nova vai para a API do Melhor Envio com a conta da loja).

CREATE TABLE IF NOT EXISTS public.limite_taxa (
  chave    text        NOT NULL,
  janela   timestamptz NOT NULL,
  contador integer     NOT NULL DEFAULT 0,
  PRIMARY KEY (chave, janela)
);
ALTER TABLE public.limite_taxa ENABLE ROW LEVEL SECURITY;  -- sem políticas: ninguém de fora lê/grava
REVOKE ALL ON public.limite_taxa FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.verificar_limite_taxa(p_chave text, p_max integer, p_janela_seg integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_janela timestamptz := to_timestamp(floor(extract(epoch FROM now()) / p_janela_seg) * p_janela_seg);
  v_n integer;
BEGIN
  INSERT INTO limite_taxa (chave, janela, contador) VALUES (p_chave, v_janela, 1)
  ON CONFLICT (chave, janela) DO UPDATE SET contador = limite_taxa.contador + 1
  RETURNING contador INTO v_n;
  -- faxina de vez em quando (janelas com mais de 1 dia)
  IF random() < 0.01 THEN
    DELETE FROM limite_taxa WHERE janela < now() - interval '1 day';
  END IF;
  RETURN v_n <= p_max;
END;
$function$;
REVOKE ALL ON FUNCTION public.verificar_limite_taxa(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verificar_limite_taxa(text, integer, integer) TO service_role;
