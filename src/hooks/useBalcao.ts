import { situacaoCaixa, textoTravaCaixa } from '@/hooks/useCaixaFechado';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { useStore } from '@/contexts/StoreContext';
import { notaDoEstorno } from '@/lib/notaAuto';
import { buscarTodas } from '@/lib/buscarTodas';

// Código do motivo (tela de cancelar venda) → texto que vai na justificativa do cancelamento da nota
const MOTIVO_CANCELAMENTO: Record<string, string> = {
  erro_lancamento: 'Erro de lancamento', preco: 'Cliente nao aprovou o valor', insatisfacao: 'Cliente insatisfeito',
  produto_indisponivel: 'Produto indisponivel', outro: 'Outro motivo',
};

export interface PaymentEntry {
  method: string;
  amount: number;
  /** Cartão de crédito parcelado (2 a 12). Ausente ou 1 = à vista. */
  parcelas?: number;
}

export interface BalcaoOrder {
  id: string;
  numero: number;
  /** Motivo e observação de quando a nota foi cancelada */
  cancel_reason?: string | null;
  cancel_notes?: string | null;
  /** Venda feita pela internet (Instagram / WhatsApp / site) */
  venda_online?: boolean;
  client_name: string | null;
  client_cpf: string | null;
  client_phone: string | null;
  client_address: string | null;
  /** Cadastro do cliente (notas novas, quando escolhido na busca) */
  client_id?: string | null;
  status: 'aberta' | 'finalizada' | 'cancelada' | 'fiado';
  payment_method: string | null;
  payment_methods: PaymentEntry[] | null;
  discount_pct: number;
  subtotal: number;
  discount_amount: number;
  total: number;
  notes: string | null;
  atendente_id: string | null;
  finalized_at: string | null;
  created_at: string;
  updated_at: string;
  balcao_items?: BalcaoItem[];
}

export interface BalcaoItem {
  id: string;
  order_id: string;
  type: 'estoque' | 'avulso';
  product_id: string | null;
  description: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  /** Preço normal quando o item saiu com preço de tipo de cliente (Lojista etc.) */
  preco_tabela?: number | null;
  /** Nome do tipo que deu o preço */
  tipo_preco?: string | null;
  /** Item é serviço (loja com duas contas Asaas: serviço é cobrado na conta de serviços) */
  is_service?: boolean;
  created_at: string;
}

const toISODate = () =>
  new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' }).split('/').reverse().join('-');

/** Notas que a tela do balcão carrega: abertas e no fiado (todas) + as dos últimos dias. */
export const BALCAO_DIAS_RECENTES = 60;

/**
 * recentes: true  -> tela do Balcão (abertas/fiado + últimos 60 dias; as antigas vêm pela busca).
 * recentes: false -> todas as notas, paginando (relatório de comissão do balcão).
 */
export function useBalcao(opcoes: { recentes?: boolean } = {}) {
  const queryClient = useQueryClient();
  const { storeId } = useStore();
  const recentes = opcoes.recentes === true;

  // ── Lista de notas ────────────────────────────────────────────
  const ordersQuery = useQuery({
    queryKey: ['balcao-orders', recentes ? 'recentes' : 'todas'],
    queryFn: async () => {
      if (!recentes) {
        // Antes: uma consulta só, que o banco corta em 1000 notas sem avisar
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return buscarTodas<BalcaoOrder>((de, ate) => (supabase as any)
          .from('balcao_orders')
          .select('*, balcao_items(*)')
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(de, ate));
      }
      const desde = new Date(Date.now() - BALCAO_DIAS_RECENTES * 86_400_000).toISOString();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sb = supabase as any;
      const [pendentes, ultimas] = await Promise.all([
        sb.from('balcao_orders').select('*, balcao_items(*)').in('status', ['aberta', 'fiado'])
          .order('created_at', { ascending: false }).limit(1000),
        sb.from('balcao_orders').select('*, balcao_items(*)').gte('created_at', desde)
          .order('created_at', { ascending: false }).limit(1000),
      ]);
      if (pendentes.error) throw pendentes.error;
      if (ultimas.error) throw ultimas.error;
      const porId = new Map<string, BalcaoOrder>();
      for (const o of [...(pendentes.data ?? []), ...(ultimas.data ?? [])] as BalcaoOrder[]) porId.set(o.id, o);
      return [...porId.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
    staleTime: 5000, // tempo real (useRealtimeSync) atualiza; sem repetição a cada 60s
  });

  // ── Criar nova nota ───────────────────────────────────────────
  const createOrderMutation = useMutation({
    mutationFn: async (clientName?: string) => {
      if (!storeId) throw new Error('Store não carregada. Tente novamente.');
      const { data, error } = await supabase
        .from('balcao_orders')
        .insert({ store_id: storeId, client_name: clientName || null })
        .select()
        .single();
      if (error) throw error;
      return data as BalcaoOrder;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['balcao-orders'] });
    },
    onError: (e: Error) => toast.error(`Erro ao criar nota: ${e.message}`),
  });

  // ── Atualizar nota (client, payment, discount, totals) ────────
  const updateOrderMutation = useMutation({
    mutationFn: async (updates: Partial<BalcaoOrder> & { id: string }) => {
      const { id, ...rest } = updates;
      const { data, error } = await supabase
        .from('balcao_orders')
        .update({ ...rest, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      return data as BalcaoOrder;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['balcao-orders'] });
    },
    onError: (e: Error) => toast.error(`Erro ao atualizar nota: ${e.message}`),
  });

  // ── Adicionar item ────────────────────────────────────────────
  const addItemMutation = useMutation({
    mutationFn: async (item: Omit<BalcaoItem, 'id' | 'created_at'>) => {
      const { data, error } = await supabase
        .from('balcao_items')
        .insert({
          store_id: storeId!,
          order_id: item.order_id,
          type: item.type,
          product_id: item.product_id ?? null,
          description: item.description,
          quantity: item.quantity,
          unit_price: item.unit_price,
          total_price: item.unit_price * item.quantity,
          // Preço de tipo de cliente (Lojista etc.): guarda o normal para destacar
          ...(item.tipo_preco ? { preco_tabela: item.preco_tabela ?? null, tipo_preco: item.tipo_preco } : {}),
          ...(item.is_service ? { is_service: true } : {}),
        } as never)
        .select()
        .single();
      if (error) throw error;
      return data as BalcaoItem;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['balcao-orders'] });
    },
    onError: (e: Error) => toast.error(`Erro ao adicionar item: ${e.message}`),
  });

  // ── Atualizar item ────────────────────────────────────────────
  const updateItemMutation = useMutation({
    mutationFn: async (updates: Partial<BalcaoItem> & { id: string }) => {
      const { id, ...rest } = updates;
      if (rest.unit_price !== undefined || rest.quantity !== undefined) {
        // Recalcular total_price
        const { data: current } = await supabase
          .from('balcao_items')
          .select('unit_price, quantity')
          .eq('id', id)
          .single();
        const qty = rest.quantity ?? current?.quantity ?? 1;
        const price = rest.unit_price ?? current?.unit_price ?? 0;
        rest.total_price = qty * price;
      }
      const { data, error } = await supabase
        .from('balcao_items')
        .update(rest)
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      return data as BalcaoItem;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['balcao-orders'] });
    },
    onError: (e: Error) => toast.error(`Erro ao atualizar item: ${e.message}`),
  });

  // ── Remover item ──────────────────────────────────────────────
  const removeItemMutation = useMutation({
    mutationFn: async (itemId: string) => {
      const { error } = await supabase.from('balcao_items').delete().eq('id', itemId);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['balcao-orders'] });
    },
    onError: (e: Error) => toast.error(`Erro ao remover item: ${e.message}`),
  });

  // ── Finalizar nota (admin) ────────────────────────────────────
  const finalizeOrderMutation = useMutation({
    mutationFn: async (orderId: string) => {
      // Buscar nota com itens
      const { data: order, error: fetchErr } = await supabase
        .from('balcao_orders')
        .select('*, balcao_items(*)')
        .eq('id', orderId)
        .single();
      if (fetchErr) throw fetchErr;
      if (order.status !== 'aberta') throw new Error('Nota não está aberta');
      // Caixa fechado (loja que usa abertura de caixa): para antes de dar baixa no estoque
      const caixa = await situacaoCaixa(storeId!);
      if (caixa.bloqueado) throw new Error(textoTravaCaixa(caixa, 'finalizar'));

      // Criar movimentações de estoque para itens do tipo estoque
      let firstMovId: string | null = null;
      for (const item of (order.balcao_items ?? []) as BalcaoItem[]) {
        if (item.type === 'estoque' && item.product_id) {
          const { data: mov, error: movErr } = await supabase
            .from('inventory_movements')
            .insert({
              store_id: storeId!,
              product_id: item.product_id,
              type: 'saida_balcao',
              quantity: item.quantity,
              unit_price: item.unit_price,
              notes: `Nota Balcão #${orderId.slice(0, 8)}${order.client_name ? ` - ${order.client_name}` : ''}`,
              balcao_order_id: orderId,
            })
            .select()
            .single();
          if (movErr) throw movErr;
          if (!firstMovId) firstMovId = mov.id;
        }
      }

      // Lançar no caixa — uma entrada por forma de pagamento
      const itemsSummary = (order.balcao_items as BalcaoItem[])
        .map(i => `${i.quantity}x ${i.description}`).join(', ');
      const description = `Nota Balcão${order.client_name ? ` - ${order.client_name}` : ''}: ${itemsSummary}`;

      // Calcular total real a partir dos itens (fonte da verdade, evita depender de order.total stale)
      const itemsSubtotal = (order.balcao_items as BalcaoItem[]).reduce(
        (s, i) => s + i.unit_price * i.quantity, 0
      );
      const effectiveTotal = order.discount_pct > 0
        ? itemsSubtotal * (1 - order.discount_pct / 100)
        : itemsSubtotal;

      const rawPayments: PaymentEntry[] =
        Array.isArray(order.payment_methods) && order.payment_methods.length > 0
          ? order.payment_methods
          : [{ method: order.payment_method ?? 'dinheiro', amount: effectiveTotal }];

      // Se todos os amounts são 0 mas o total é positivo, distribui o total pelo único método
      const paymentsTotal = rawPayments.reduce((s, p) => s + (p.amount || 0), 0);
      const payments: PaymentEntry[] = paymentsTotal === 0 && effectiveTotal > 0
        ? [{ ...(rawPayments[0] ?? {}), method: rawPayments[0]?.method ?? order.payment_method ?? 'dinheiro', amount: effectiveTotal }]
        : rawPayments;

      const discountNotes = order.discount_pct > 0
        ? `Desconto ${order.discount_pct}% = R$ ${order.discount_amount.toFixed(2)}`
        : null;

      for (let i = 0; i < payments.length; i++) {
        const pm = payments[i];
        if (!pm.amount || pm.amount <= 0) continue;
        const { error: cfErr } = await supabase.from('cash_flow').insert({
          store_id: storeId!,
          type: 'entrada',
          amount: pm.amount,
          description: pm.method === 'cartao_credito' && (pm.parcelas ?? 1) > 1 ? `${description} (crédito ${pm.parcelas}x)` : description,
          category: 'venda_balcao',
          payment_method: pm.method,
          date: toISODate(),
          notes: discountNotes,
          inventory_movement_id: i === 0 ? firstMovId : null,
          balcao_order_id: orderId,
        });
        if (cfErr) throw cfErr;
      }

      // Atualizar status
      const { error: updErr } = await supabase
        .from('balcao_orders')
        .update({ status: 'finalizada', finalized_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', orderId);
      if (updErr) throw updErr;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['balcao-orders'] });
      queryClient.invalidateQueries({ queryKey: ['cash-flow'] });
      queryClient.invalidateQueries({ queryKey: ['cash-flow-summary'] });
      queryClient.invalidateQueries({ queryKey: ['inventory-products'] });
      toast.success('Nota finalizada! Caixa e estoque atualizados.');
    },
    onError: (e: Error) => toast.error(`Erro ao finalizar: ${e.message}`),
  });

  // ── Cancelar nota (admin) ─────────────────────────────────────
  const cancelOrderMutation = useMutation({
    mutationFn: async ({ orderId, cancelReason, cancelNotes }: { orderId: string; cancelReason: string; cancelNotes?: string }) => {
      // Função no banco: estorna no caixa, devolve as peças ao estoque e marca cancelada com motivo.
      // O app não consegue apagar lançamento do caixa direto.
      const db = supabase as unknown as SupabaseClient;
      // Venda no fiado: o fiado some junto. Antes, soma o que o cliente já tinha pago dele (para avisar depois).
      let recebidoFiado = 0;
      const { data: fs } = await db.from('fiados').select('id').eq('origin_type', 'balcao').eq('origin_id', orderId);
      const ids = ((fs ?? []) as { id: string }[]).map((f) => f.id);
      if (ids.length) {
        const { data: pags } = await db.from('fiado_payments').select('amount').in('fiado_id', ids);
        recebidoFiado = ((pags ?? []) as { amount: number | null }[]).reduce((s, p) => s + Math.max(Number(p.amount) || 0, 0), 0);
      }
      const { error } = await db.rpc('cancelar_nota_balcao', {
        p_order_id: orderId, p_motivo: cancelReason, p_obs: cancelNotes || null,
      });
      if (error) throw error;
      return recebidoFiado;
    },
    onSuccess: (recebidoFiado, vars) => {
      queryClient.invalidateQueries({ queryKey: ['balcao-orders'] });
      queryClient.invalidateQueries({ queryKey: ['cash-flow'] });
      queryClient.invalidateQueries({ queryKey: ['cash-flow-summary'] });
      queryClient.invalidateQueries({ queryKey: ['inventory-products'] });
      toast.success('Nota cancelada.');
      if (recebidoFiado > 0) {
        toast.warning(`O cliente já tinha pago R$ ${recebidoFiado.toFixed(2)} deste fiado. Devolva o dinheiro e estorne o "Fiado recebido" no Caixa.`, { duration: 15000 });
      }
      // Nota fiscal da venda: cancela se ainda está no prazo; senão avisa que precisa de devolução
      const motivoNota = [MOTIVO_CANCELAMENTO[vars.cancelReason] ?? vars.cancelReason, vars.cancelNotes].filter(Boolean).join(' - ');
      void notaDoEstorno(storeId, 'balcao', vars.orderId, motivoNota).then(() => queryClient.invalidateQueries({ queryKey: ['nota-venda'] }));
    },
    onError: (e: Error) => toast.error(`Erro ao cancelar: ${e.message}`),
  });

  // ── Descartar venda aberta e vazia (apaga; se era a última, o número volta) ──
  const discardOrderMutation = useMutation({
    mutationFn: async (orderId: string) => {
      const { error } = await (supabase as unknown as SupabaseClient).rpc('descartar_venda_balcao', { p_order_id: orderId });
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['balcao-orders'] });
      toast.success('Venda descartada.');
    },
    onError: (e: Error) => toast.error(`Erro ao descartar: ${e.message}`),
  });

  return {
    orders: ordersQuery.data ?? [],
    isLoading: ordersQuery.isLoading,

    createOrder: createOrderMutation.mutateAsync,
    isCreating: createOrderMutation.isPending,

    updateOrder: updateOrderMutation.mutateAsync,

    addItem: addItemMutation.mutateAsync,
    updateItem: updateItemMutation.mutateAsync,
    removeItem: removeItemMutation.mutateAsync,

    finalizeOrder: finalizeOrderMutation.mutateAsync,
    isFinalizing: finalizeOrderMutation.isPending,

    cancelOrder: cancelOrderMutation.mutateAsync,
    isCancelling: cancelOrderMutation.isPending,

    discardOrder: discardOrderMutation.mutateAsync,
    isDiscarding: discardOrderMutation.isPending,
  };
}
