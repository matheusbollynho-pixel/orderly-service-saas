import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';

// Loja online (site da loja): categorias do site e fotos dos produtos.
// Tabelas novas ainda fora dos tipos gerados → acesso via `any`, como no resto do app.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sb = supabase as any;

export interface LojaCategoria {
  id: string;
  store_id: string;
  parent_id: string | null;
  nome: string;
  foto_url: string | null;
  ordem: number;
  destaque: boolean;
  ativo: boolean;
}

export const MAX_FOTOS_PRODUTO = 5;

/** A loja tem o site ligado? Só aí aparecem as telas de loja online. */
export function useLojaOnlineAtiva() {
  const { storeId } = useStore();
  return useQuery({
    queryKey: ['loja-online-ativa', storeId],
    enabled: !!storeId,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data } = await sb.from('store_settings').select('loja_online_ativa').eq('id', storeId).maybeSingle();
      return data?.loja_online_ativa === true;
    },
  });
}

/** Todas as categorias do site da loja (ativas e escondidas), mães antes das filhas. */
export function useLojaCategorias() {
  const { storeId } = useStore();
  return useQuery({
    queryKey: ['loja-categorias', storeId],
    enabled: !!storeId,
    queryFn: async (): Promise<LojaCategoria[]> => {
      const { data, error } = await sb
        .from('loja_categorias')
        .select('id, store_id, parent_id, nome, foto_url, ordem, destaque, ativo')
        .eq('store_id', storeId)
        .order('ordem')
        .order('nome');
      if (error) throw error;
      return data ?? [];
    },
  });
}

export function useSalvarCategoria() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (c: Partial<LojaCategoria> & { nome?: string }): Promise<LojaCategoria> => {
      const { id, ...campos } = c;
      if (campos.nome !== undefined) campos.nome = campos.nome.trim();
      const q = id
        ? sb.from('loja_categorias').update(campos).eq('id', id)
        : sb.from('loja_categorias').insert({ ...campos, store_id: storeId });
      const { data, error } = await q.select('id, store_id, parent_id, nome, foto_url, ordem, destaque, ativo').single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['loja-categorias', storeId] }),
  });
}

export function useExcluirCategoria() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await sb.from('loja_categorias').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['loja-categorias', storeId] });
      qc.invalidateQueries({ queryKey: ['inventory-products'] });
    },
  });
}

/** Reduz a foto no aparelho (lado maior 1200px, WebP) antes de enviar: ~100 KB em vez de 3-5 MB. */
async function reduzirFoto(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const escala = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * escala);
  const h = Math.round(bitmap.height * escala);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Não consegui preparar a foto');
  ctx.fillStyle = '#ffffff'; // PNG transparente fica com fundo branco
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', 0.82));
  if (!blob) throw new Error('Não consegui converter a foto');
  return blob;
}

/** Envia a foto para o bucket da loja (pasta = store_id) e devolve o link público. */
export async function enviarFotoLoja(storeId: string, file: File, pasta: 'produtos' | 'categorias'): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Escolha um arquivo de imagem');
  const blob = await reduzirFoto(file);
  const caminho = `${storeId}/${pasta}/${crypto.randomUUID()}.webp`;
  const { error } = await supabase.storage.from('loja-produtos').upload(caminho, blob, {
    contentType: 'image/webp',
    cacheControl: '31536000',
    upsert: false,
  });
  if (error) throw error;
  return supabase.storage.from('loja-produtos').getPublicUrl(caminho).data.publicUrl;
}

/** Apaga do bucket uma foto que saiu do produto/categoria (ignora link de fora do bucket). */
export async function apagarFotoLoja(url: string) {
  const marca = '/object/public/loja-produtos/';
  const i = url.indexOf(marca);
  if (i < 0) return;
  await supabase.storage.from('loja-produtos').remove([decodeURIComponent(url.slice(i + marca.length))]);
}
