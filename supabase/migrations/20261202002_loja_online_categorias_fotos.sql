-- Loja online, parte 2: categorias do site (com subcategorias), "mostrar no site", fotos e
-- descrição do produto para o site. A categoria do ESTOQUE (category) continua separada:
-- ela é interna (relatórios); a do site é a vitrine que o cliente vê.

-- 1) Categorias do site (subcategoria = linha com parent_id)
CREATE TABLE IF NOT EXISTS public.loja_categorias (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.store_settings(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES public.loja_categorias(id) ON DELETE CASCADE,
  nome text NOT NULL CHECK (length(trim(nome)) > 0),
  foto_url text,
  ordem integer NOT NULL DEFAULT 0,
  destaque boolean NOT NULL DEFAULT false,   -- aparece na barra do topo e nas bolinhas do site
  ativo boolean NOT NULL DEFAULT true,        -- esconder sem apagar
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS loja_categorias_store_idx ON public.loja_categorias(store_id, parent_id, ordem);

ALTER TABLE public.loja_categorias ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "loja_categorias: membros leem" ON public.loja_categorias;
CREATE POLICY "loja_categorias: membros leem" ON public.loja_categorias
  FOR SELECT TO authenticated
  USING (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active));

DROP POLICY IF EXISTS "loja_categorias: estoque edita" ON public.loja_categorias;
CREATE POLICY "loja_categorias: estoque edita" ON public.loja_categorias
  FOR ALL TO authenticated
  USING (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active) AND pode_acao('estoque'))
  WITH CHECK (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active) AND pode_acao('estoque'));

-- Subcategoria precisa ser da mesma loja que a categoria-mãe, e só 1 nível
CREATE OR REPLACE FUNCTION public.fn_loja_categoria_pai_valido() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pai record;
BEGIN
  IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
  SELECT store_id, parent_id INTO pai FROM loja_categorias WHERE id = NEW.parent_id;
  IF NOT FOUND OR pai.store_id <> NEW.store_id THEN
    RAISE EXCEPTION 'Categoria-mãe não encontrada nesta loja';
  END IF;
  IF pai.parent_id IS NOT NULL THEN
    RAISE EXCEPTION 'Subcategoria não pode ter subcategoria';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_loja_categoria_pai_valido ON public.loja_categorias;
CREATE TRIGGER trg_loja_categoria_pai_valido BEFORE INSERT OR UPDATE ON public.loja_categorias
  FOR EACH ROW EXECUTE FUNCTION public.fn_loja_categoria_pai_valido();

-- 2) Produto: campos da loja online (nascem fora do site)
ALTER TABLE public.inventory_products
  ADD COLUMN IF NOT EXISTS site_visivel boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS site_categoria_id uuid REFERENCES public.loja_categorias(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS site_subcategoria_id uuid REFERENCES public.loja_categorias(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS site_descricao text,
  ADD COLUMN IF NOT EXISTS site_fotos text[] NOT NULL DEFAULT '{}';

-- 3) Fotos: bucket próprio. Qualquer um lê (site); só membro da loja envia/apaga, e só na pasta da loja
--    (caminho: <store_id>/<arquivo>). O bucket public-files antigo não é usado aqui.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('loja-produtos', 'loja-produtos', true, 2097152, ARRAY['image/webp', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = 2097152,
  allowed_mime_types = ARRAY['image/webp', 'image/jpeg', 'image/png'];

DROP POLICY IF EXISTS "loja-produtos: membro envia" ON storage.objects;
CREATE POLICY "loja-produtos: membro envia" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'loja-produtos'
    AND (storage.foldername(name))[1] IN (SELECT sm.store_id::text FROM public.store_members sm WHERE sm.user_id = auth.uid() AND sm.active)
    AND public.pode_acao('estoque'));

DROP POLICY IF EXISTS "loja-produtos: membro apaga" ON storage.objects;
CREATE POLICY "loja-produtos: membro apaga" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'loja-produtos'
    AND (storage.foldername(name))[1] IN (SELECT sm.store_id::text FROM public.store_members sm WHERE sm.user_id = auth.uid() AND sm.active)
    AND public.pode_acao('estoque'));

-- 4) Catálogo público: agora só produto marcado "mostrar no site", com categoria e fotos
DROP FUNCTION IF EXISTS public.loja_online_produtos(uuid);
CREATE FUNCTION public.loja_online_produtos(p_store_id uuid)
RETURNS TABLE (
  id uuid, name text, description text, category text, subcategory text, brand text,
  sale_price numeric, promotional_price numeric, estoque numeric, unit text, color text,
  compatibility text, categoria_id uuid, subcategoria_id uuid, fotos text[]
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
         p.site_fotos AS fotos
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

-- 5) Categorias públicas do site (só ativas; o site esconde as que ficarem sem produto)
CREATE OR REPLACE FUNCTION public.loja_online_categorias(p_store_id uuid)
RETURNS TABLE (id uuid, parent_id uuid, nome text, foto_url text, ordem integer, destaque boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT c.id, c.parent_id, c.nome, c.foto_url, c.ordem, c.destaque
    FROM loja_categorias c
    JOIN store_settings s ON s.id = c.store_id
   WHERE c.store_id = p_store_id AND c.ativo AND s.loja_online_ativa AND s.active
     AND (c.parent_id IS NULL OR EXISTS (SELECT 1 FROM loja_categorias m WHERE m.id = c.parent_id AND m.ativo))
   ORDER BY c.parent_id NULLS FIRST, c.ordem, c.nome;
$$;
REVOKE ALL ON FUNCTION public.loja_online_categorias(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.loja_online_categorias(uuid) TO anon, authenticated;
