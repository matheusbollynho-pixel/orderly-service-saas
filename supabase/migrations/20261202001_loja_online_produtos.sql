-- Loja online (site da loja): catálogo público lido sem login.
-- A tabela inventory_products continua fechada pelo RLS (só membros da loja).
-- O site chama loja_online_produtos(store_id) com a chave pública e recebe SÓ
-- campos de vitrine: nada de custo, margem, fornecedor, fiscal, localização ou lote.
-- Só responde para loja que ligou a loja online (padrão: desligada em todas).

ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS loja_online_ativa boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.loja_online_produtos(p_store_id uuid)
RETURNS TABLE (
  id uuid,
  name text,
  description text,
  category text,
  subcategory text,
  brand text,
  sale_price numeric,
  promotional_price numeric,
  estoque numeric,
  unit text,
  color text,
  compatibility text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.id, p.name, p.description, p.category, p.subcategory, p.brand,
         p.sale_price, p.promotional_price,
         -- Teto de 50: o site só precisa saber se tem e limitar o carrinho; não expõe o estoque real.
         LEAST(COALESCE(p.stock_current, 0), 50) AS estoque,
         p.unit, p.color,
         COALESCE(NULLIF(p.compatibility, ''), NULLIF(p.moto_model, '')) AS compatibility
    FROM inventory_products p
    JOIN store_settings s ON s.id = p.store_id
   WHERE p.store_id = p_store_id
     AND s.loja_online_ativa = true
     AND s.active = true
     AND p.active IS NOT FALSE
     AND p.uso <> 'interno'
     AND COALESCE(p.stock_current, 0) > 0
     AND COALESCE(p.sale_price, 0) > 0
   ORDER BY p.name;
$$;

REVOKE ALL ON FUNCTION public.loja_online_produtos(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.loja_online_produtos(uuid) TO anon, authenticated;

-- Quem liga/desliga: o dono pela tela (quando existir) ou o super admin. Nenhuma policy nova:
-- store_settings já é editável só por quem pode editar a loja.
