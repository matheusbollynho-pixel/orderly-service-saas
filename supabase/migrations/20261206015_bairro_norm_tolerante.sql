-- Comparação de bairro mais tolerante (site x tabela da loja), igual em src/lib/entregaBairro.ts:
--   sem acento, minúsculo, só letras/números (já era)
--   + romano isolado vira número: "Tancredo Neves I" = "Tancredo Neves 1"
--   + abreviações: "Jd" = "Jardim", "Vl" = "Vila", "N Sra"/"Nsa Sra" = "Nossa Senhora", "Sto" = "Santo", "Sta" = "Santa"
--   + palavra "bairro" ignorada ("Bairro Centro" = "Centro")
CREATE OR REPLACE FUNCTION public.bairro_norm(p text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  WITH a AS (
    SELECT ' ' || regexp_replace(lower(translate(trim(coalesce(p, '')),
      'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
      'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc')), '[^a-z0-9]+', ' ', 'g') || ' ' AS s
  ), b AS (
    SELECT replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(s,
      ' bairro ', ' '), ' jd ', ' jardim '), ' vl ', ' vila '), ' nsa sra ', ' nossa senhora '), ' n sra ', ' nossa senhora '),
      ' sto ', ' santo '), ' sta ', ' santa '),
      ' vi ', ' 6 '), ' iv ', ' 4 '), ' iii ', ' 3 '), ' ii ', ' 2 '), ' i ', ' 1 ') AS s FROM a
  )
  SELECT nullif(trim(regexp_replace(replace(s, ' v ', ' 5 '), ' +', ' ', 'g')), '') FROM b;
$$;

-- O índice único usa a função: refaz com a regra nova
REINDEX INDEX public.loja_bairros_loja_nome;
