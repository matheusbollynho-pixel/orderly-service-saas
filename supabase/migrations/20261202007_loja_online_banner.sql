-- Banner do topo do site: produtos marcados como destaque (no lugar das ofertas de exemplo fixas no código).
ALTER TABLE public.inventory_products
  ADD COLUMN IF NOT EXISTS site_banner boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS site_banner_chamada text;   -- faixa amarela do banner (ex.: OFERTA DA SEMANA); vazio = usa a categoria

COMMENT ON COLUMN public.inventory_products.site_banner IS 'Aparece no banner rotativo do topo do site (só se também estiver no site, com estoque e preço)';
COMMENT ON COLUMN public.inventory_products.site_banner_chamada IS 'Frase curta da faixa do banner; vazio = nome da categoria do site';

-- Mesma função de antes + banner e chamada (tipo de retorno mudou → drop/create)
DROP FUNCTION IF EXISTS public.loja_online_produtos(uuid);
CREATE FUNCTION public.loja_online_produtos(p_store_id uuid)
RETURNS TABLE (
  id uuid, name text, description text, category text, subcategory text, brand text,
  sale_price numeric, promotional_price numeric, estoque numeric, unit text, color text,
  compatibility text, categoria_id uuid, subcategoria_id uuid, fotos text[],
  banner boolean, banner_chamada text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT p.id, p.name,
         COALESCE(NULLIF(trim(p.site_descricao), ''), p.description) AS description,
         p.category, p.subcategory, p.brand,
         p.sale_price, p.promotional_price,
         LEAST(COALESCE(p.stock_current, 0), 50) AS estoque,
         p.unit, p.color,
         COALESCE(NULLIF(p.compatibility, ''), NULLIF(p.moto_model, '')) AS compatibility,
         c.id AS categoria_id,
         sc.id AS subcategoria_id,
         p.site_fotos AS fotos,
         p.site_banner AS banner,
         NULLIF(trim(p.site_banner_chamada), '') AS banner_chamada
    FROM inventory_products p
    JOIN store_settings s ON s.id = p.store_id
    LEFT JOIN loja_categorias c  ON c.id  = p.site_categoria_id    AND c.ativo  AND c.store_id  = p.store_id
    LEFT JOIN loja_categorias sc ON sc.id = p.site_subcategoria_id AND sc.ativo AND sc.store_id = p.store_id AND sc.parent_id = c.id
   WHERE p.store_id = p_store_id
     AND s.loja_online_ativa AND s.active
     AND p.site_visivel
     AND p.active IS NOT FALSE
     AND p.uso <> 'interno'
     AND COALESCE(p.stock_current, 0) > 0
     AND COALESCE(p.sale_price, 0) > 0
   ORDER BY p.name;
$$;
REVOKE ALL ON FUNCTION public.loja_online_produtos(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.loja_online_produtos(uuid) TO anon, authenticated;
