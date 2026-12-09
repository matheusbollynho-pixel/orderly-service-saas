-- "Você quis dizer...?" da IA de atendimento: acha produto parecido mesmo com erro de digitação
-- ("vonix" -> Vonixx, "tapet" -> Tapete). Só sugere: a IA pergunta ao cliente se é aquele.
-- Só produto ativo, que não é de uso interno e tem estoque. Só o servidor (funções de IA) chama.
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

CREATE OR REPLACE FUNCTION public.loja_produtos_parecidos(p_store_id uuid, p_texto text, p_limite int DEFAULT 5)
RETURNS TABLE (id uuid, nome text, quantidade numeric, sale_price numeric, promotional_price numeric,
               category text, site_visivel boolean, semelhanca real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions'
AS $$
  WITH q AS (
    SELECT lower(translate(coalesce(p_texto, ''),
      'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç',
      'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc')) AS t
  ), c AS (
    SELECT p.id, coalesce(nullif(btrim(p.site_nome), ''), p.name) AS nome, p.stock_current::numeric AS quantidade,
           p.sale_price, p.promotional_price, p.category, p.site_visivel,
           greatest(
             extensions.word_similarity(q.t, lower(translate(p.name || ' ' || coalesce(p.brand, ''),
               'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç', 'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'))),
             extensions.word_similarity(q.t, lower(translate(coalesce(p.site_nome, ''),
               'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç', 'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc')))
           ) AS semelhanca
      FROM public.inventory_products p, q
     WHERE p.store_id = p_store_id AND p.active AND p.uso <> 'interno' AND coalesce(p.stock_current, 0) > 0
       AND length(q.t) >= 3
  )
  SELECT * FROM c WHERE semelhanca >= 0.35
   ORDER BY semelhanca DESC, nome
   LIMIT least(greatest(coalesce(p_limite, 5), 1), 10);
$$;
REVOKE ALL ON FUNCTION public.loja_produtos_parecidos(uuid, text, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loja_produtos_parecidos(uuid, text, int) TO service_role;
