// Compra feita para a moto do cliente (gasolina, peça que a loja não tem): o item da OS e a saída
// do caixa ficam ligados (função os_compra_fora no banco). A saída já entra como "Peças e insumos".
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';
import { matchesSearch } from '@/lib/textSearch';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export type FormaCompra = 'dinheiro' | 'pix' | 'cartao';
export const FORMAS_COMPRA: { id: FormaCompra; nome: string }[] = [
  { id: 'dinheiro', nome: 'Dinheiro' },
  { id: 'pix', nome: 'PIX' },
  { id: 'cartao', nome: 'Cartão' },
];

export interface CompraDaOs {
  id: string;
  amount: number;
  payment_method: string | null;
  description: string | null;
  material_compra_id: string | null;
  date: string;
}

/** Saídas do caixa ligadas a uma OS (compras feitas para a moto), sem as estornadas */
export function useComprasDaOs(orderId: string | null | undefined, ativo = true) {
  return useQuery({
    queryKey: ['compras-os', orderId],
    enabled: !!orderId && ativo,
    queryFn: async (): Promise<CompraDaOs[]> => {
      const { data, error } = await db.from('cash_flow')
        .select('id, amount, payment_method, description, material_compra_id, date')
        .eq('order_id', orderId).eq('type', 'saida')
        .is('estorno_de', null).is('estornado_em', null)
        .order('created_at');
      if (error) throw error;
      return (data ?? []).map((c: CompraDaOs) => ({ ...c, amount: Number(c.amount) || 0 }));
    },
  });
}

export interface LancarCompra {
  orderId: string;
  custo: number;
  forma: FormaCompra;
  descricao?: string;
  /** Item que já está na OS: só liga a compra a ele */
  materialId?: string;
  /** Sem materialId: cria o item na OS com esse preço para o cliente */
  valor?: number | null;
  quantidade?: string;
  mechanicId?: string | null;
  precoTabela?: number | null;
  tipoPreco?: string | null;
}

export function useLancarCompraOs() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (c: LancarCompra) => {
      const { data, error } = await db.rpc('os_compra_fora', {
        p_order_id: c.orderId,
        p_custo: c.custo,
        p_forma: c.forma,
        p_descricao: c.descricao ?? null,
        p_material_id: c.materialId ?? null,
        p_valor: c.valor ?? null,
        p_quantidade: c.quantidade ?? '01',
        p_mechanic_id: c.mechanicId ?? null,
        p_preco_tabela: c.precoTabela ?? null,
        p_tipo_preco: c.tipoPreco ?? null,
      });
      if (error) throw error;
      return data as { cash_id: string; material_id: string | null };
    },
    onSuccess: (_d, c) => {
      qc.invalidateQueries({ queryKey: ['service-orders'] });
      qc.invalidateQueries({ queryKey: ['compras-os', c.orderId] });
      qc.invalidateQueries({ queryKey: ['cash-flow'] });
      qc.invalidateQueries({ queryKey: ['cash-flow-summary'] });
      qc.invalidateQueries({ queryKey: ['cash-flow-period'] });
      toast.success(c.materialId || c.valor == null ? 'Compra lançada no caixa.' : 'Item na OS e compra lançada no caixa.');
    },
    onError: (e: Error) => {
      toast.error('Não consegui lançar a compra', { description: e.message });
    },
  });
}

export interface OsParaCompra { id: string; equipment: string | null; client_name: string | null; status: string }

/** OS em andamento (e entregues nos últimos 7 dias) para ligar uma saída do caixa */
export function useOsParaCompra(ativo: boolean) {
  const { storeId } = useStore();
  return useQuery({
    queryKey: ['os-para-compra', storeId],
    enabled: ativo && !!storeId,
    staleTime: 60_000,
    queryFn: async (): Promise<OsParaCompra[]> => {
      const desde = new Date(Date.now() - 7 * 86400000).toISOString();
      const { data, error } = await db.from('service_orders')
        .select('id, equipment, client_name, status')
        .eq('store_id', storeId)
        .neq('equipment', '__QR_WALKIN_PLACEHOLDER__')
        .or(`status.neq.concluida_entregue,updated_at.gte.${desde}`)
        .order('created_at', { ascending: false })
        .limit(80);
      if (error) throw error;
      return data ?? [];
    },
  });
}

export const filtrarOs = (lista: OsParaCompra[], busca: string) => {
  const q = busca.trim().toLowerCase();
  return (q ? lista.filter((o) => matchesSearch(q, o.equipment ?? '', o.client_name ?? '')) : lista).slice(0, 8);
};
