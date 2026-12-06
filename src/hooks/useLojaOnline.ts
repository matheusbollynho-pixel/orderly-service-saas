import { useEffect } from 'react';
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

// ---------------------------------------------------------------- pedidos do site

export type StatusPedidoSite = 'novo' | 'pago' | 'enviado' | 'concluido' | 'cancelado';

export const STATUS_PEDIDO_SITE: Record<StatusPedidoSite, { nome: string; cor: string }> = {
  novo:      { nome: 'Novo — confirmar pagamento', cor: 'bg-yellow-500/15 text-yellow-500 border-yellow-500/30' },
  pago:      { nome: 'Pago — separar', cor: 'bg-blue-500/15 text-blue-400 border-blue-500/30' },
  enviado:   { nome: 'Saiu / pronto p/ retirar', cor: 'bg-purple-500/15 text-purple-400 border-purple-500/30' },
  concluido: { nome: 'Concluído', cor: 'bg-green-500/15 text-green-500 border-green-500/30' },
  cancelado: { nome: 'Cancelado', cor: 'bg-red-500/15 text-red-400 border-red-500/30' },
};

export const PAGAMENTO_SITE: Record<string, string> = {
  pix: 'Pix', cartao: 'Cartão', na_entrega: 'Na entrega / retirada',
};

export interface PedidoSiteItem {
  id: string; product_id: string | null; nome: string; foto: string | null;
  preco_unit: number; quantidade: number; subtotal: number;
}

export interface PedidoSite {
  id: string; numero: number; status: StatusPedidoSite; created_at: string; updated_at: string;
  cliente_nome: string; cliente_telefone: string | null; cliente_email: string | null; cliente_cpf: string | null;
  client_id: string | null;
  entrega_tipo: 'retirada' | 'local' | 'correios'; entrega_nome: string; entrega_prazo: string | null;
  entrega_endereco: {
    destinatario: string; cep: string; logradouro: string; numero: string; complemento: string | null;
    bairro: string; cidade: string; uf: string; referencia: string | null;
  } | null;
  pagamento: string; subtotal: number; desconto: number; frete: number; total: number;
  observacao: string | null; rastreio: string | null; motivo_cancelamento: string | null;
  balcao_order_id: string | null;
  /** Quando o cliente recebeu/retirou (grava ao concluir; conta os 7 dias de arrependimento) */
  entregue_em?: string | null;
  /** Cobrança online (Pix/cartão pelo Asaas) gerada pelo próprio cliente no site */
  cobranca?: { id: string; forma: 'pix' | 'cartao'; valor: number; link: string | null } | null;
  /** nota do Balcão gerada a partir do pedido (status: aberta | finalizada | fiado | cancelada) */
  nota: { status: string; numero: number } | null;
  itens: PedidoSiteItem[];
}

/** Pedidos do site da loja (mais novos primeiro). Atualiza sozinho a cada minuto. */
export function usePedidosSite() {
  const { storeId } = useStore();
  return useQuery({
    queryKey: ['pedidos-site', storeId],
    enabled: !!storeId,
    refetchInterval: 60_000,
    queryFn: async (): Promise<PedidoSite[]> => {
      const { data, error } = await sb
        .from('loja_pedidos')
        .select('*, nota:balcao_order_id(status, numero), itens:loja_pedido_itens(id, product_id, nome, foto, preco_unit, quantidade, subtotal)')
        .eq('store_id', storeId)
        .order('created_at', { ascending: false })
        .limit(300);
      if (error) throw error;
      return data ?? [];
    },
  });
}

export function useMudarStatusPedido() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { id: string; status: StatusPedidoSite; rastreio?: string; motivo?: string }) => {
      // Pedido novo: cancela pelo servidor, que apaga a cobrança Pix/cartão no Asaas antes (o cliente não paga um cancelado)
      if (a.status === 'cancelado') {
        const { data: atual } = await sb.from('loja_pedidos').select('status').eq('id', a.id).maybeSingle();
        if (atual?.status === 'novo') {
          const { error } = await supabase.functions.invoke('loja-pedido-pagar', { body: { pedido_id: a.id, acao: 'cancelar', motivo: a.motivo ?? '' } });
          if (error) {
            const ctx = (error as { context?: Response }).context;
            const corpo = ctx && typeof ctx.json === 'function' ? await ctx.json().catch(() => null) : null;
            throw new Error(corpo?.error ?? 'Não consegui cancelar o pedido.');
          }
          return;
        }
      }
      const { error } = await sb.rpc('loja_pedido_status', {
        p_pedido_id: a.id, p_status: a.status, p_rastreio: a.rastreio ?? null, p_motivo: a.motivo ?? null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pedidos-site', storeId] });
      qc.invalidateQueries({ queryKey: ['pedidos-site-novos-qtd', storeId] });
    },
  });
}

/** Corrige o dia em que o cliente recebeu o pedido (equipe) */
export function useDataEntregaPedido() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { id: string; data: string }) => {
      const { error } = await sb.rpc('loja_pedido_data_entrega', { p_pedido_id: a.id, p_data: a.data });
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pedidos-site', storeId] }),
  });
}

/** Último dia para o cliente desistir (7 dias corridos depois do dia em que recebeu), no formato AAAA-MM-DD */
export function fimArrependimento(entregueEm: string): string {
  const dia = new Date(new Date(entregueEm).toLocaleString('en-US', { timeZone: 'America/Bahia' }));
  dia.setDate(dia.getDate() + 7);
  return `${dia.getFullYear()}-${String(dia.getMonth() + 1).padStart(2, '0')}-${String(dia.getDate()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- entrega e pagamento do site

export interface LojaConfig {
  store_id: string;
  retirada_ativa: boolean;
  retirada_prazo: string;
  local_ativo: boolean;
  local_nome: string;
  local_cep_inicio: string;
  local_cep_fim: string;
  local_taxa: number;
  local_gratis_acima: number | null;
  local_prazo: string;
  local_outros_entrega: boolean;    // com tabela de bairros: entrega em bairro fora da lista (com a taxa acima)?
  correios_ativo: boolean;
  origem_cep: string | null;        // CEP de onde a loja posta (Melhor Envio)
  correios_dias_extra: number;      // dias somados ao prazo da transportadora (separar/postar)
  pix_desconto_pct: number;
  cartao_parcelas_max: number;      // cartão no site: até quantas parcelas
  cartao_sem_juros_ate: number;     // até quantas a loja paga a taxa (acima disso o cliente paga o acréscimo)
}

export const CONFIG_PADRAO: Omit<LojaConfig, 'store_id'> = {
  retirada_ativa: true,
  retirada_prazo: 'Pronto para retirar em até 1 dia útil',
  local_ativo: false,
  local_nome: 'Entrega na cidade',
  local_cep_inicio: '00000000',
  local_cep_fim: '00000000',
  local_taxa: 0,
  local_gratis_acima: null,
  local_prazo: 'Entrega em até 1 dia útil',
  local_outros_entrega: true,
  correios_ativo: false,
  origem_cep: null,
  correios_dias_extra: 1,
  pix_desconto_pct: 0,
  cartao_parcelas_max: 1,
  cartao_sem_juros_ate: 1,
};

export function useLojaConfig() {
  const { storeId } = useStore();
  return useQuery({
    queryKey: ['loja-config', storeId],
    enabled: !!storeId,
    queryFn: async (): Promise<LojaConfig> => {
      const { data, error } = await sb.from('loja_config').select('*').eq('store_id', storeId).maybeSingle();
      if (error) throw error;
      const c = data ?? { ...CONFIG_PADRAO, store_id: storeId };
      return {
        ...c,
        local_taxa: Number(c.local_taxa) || 0,
        local_gratis_acima: c.local_gratis_acima == null ? null : Number(c.local_gratis_acima),
        pix_desconto_pct: Number(c.pix_desconto_pct) || 0,
        local_outros_entrega: c.local_outros_entrega !== false,
        origem_cep: c.origem_cep ?? null,
        correios_dias_extra: c.correios_dias_extra == null ? 1 : Number(c.correios_dias_extra),
        cartao_parcelas_max: Number(c.cartao_parcelas_max) || 1,
        cartao_sem_juros_ate: Number(c.cartao_sem_juros_ate) || 1,
      };
    },
  });
}

export function useSalvarLojaConfig() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (c: Omit<LojaConfig, 'store_id'>) => {
      const { error } = await sb.from('loja_config').upsert({ ...c, store_id: storeId, updated_at: new Date().toISOString() });
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['loja-config', storeId] }),
  });
}

// ---------------------------------------------------------------- Melhor Envio (envio para todo o Brasil)

export interface MelhorEnvioStatus {
  conectado: boolean; conta_nome: string | null; conta_email: string | null; conectado_em: string | null;
  /** Conexão tem permissão de ler as etiquetas (conclui sozinho o pedido entregue)? Conta antiga: reconectar */
  confere_entregas?: boolean;
}

/** A loja conectou a conta Melhor Envio? (o token nunca chega ao navegador) */
export function useMelhorEnvioStatus(ligado = true) {
  const { storeId } = useStore();
  return useQuery({
    queryKey: ['melhor-envio-status', storeId],
    enabled: !!storeId && ligado,
    queryFn: async (): Promise<MelhorEnvioStatus> => {
      const { data, error } = await sb.rpc('melhor_envio_status', { p_store_id: storeId });
      if (error) throw error;
      const r = Array.isArray(data) ? data[0] : data;
      return { conectado: !!r?.conectado, conta_nome: r?.conta_nome ?? null, conta_email: r?.conta_email ?? null, conectado_em: r?.conectado_em ?? null, confere_entregas: r?.confere_entregas === true };
    },
  });
}

/** Leva a pessoa para a tela "Autorizar" do Melhor Envio; depois ela volta para esta mesma tela. */
export function useConectarMelhorEnvio() {
  const { storeId } = useStore();
  return useMutation({
    /** caminho: para onde voltar depois de autorizar (ex.: '/config?aba=loja-online'); padrão = tela atual */
    mutationFn: async (caminho?: string) => {
      const voltar = `${window.location.origin}${caminho ?? window.location.pathname}`;
      const { data, error } = await supabase.functions.invoke('melhor-envio-oauth', { body: { store_id: storeId, voltar_para: voltar } });
      if (error) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const msg = await (error as any)?.context?.json?.().then((j: { error?: string }) => j?.error).catch(() => null);
        throw new Error(msg || 'Não consegui abrir o Melhor Envio');
      }
      if (!data?.url) throw new Error(data?.error || 'Não consegui abrir o Melhor Envio');
      window.location.assign(data.url);
    },
  });
}

export function useDesconectarMelhorEnvio() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const { error } = await sb.rpc('melhor_envio_desconectar', { p_store_id: storeId });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['melhor-envio-status', storeId] });
      qc.invalidateQueries({ queryKey: ['loja-config', storeId] });
    },
  });
}

/** Produtos do site sem peso/medidas (sem isso o Melhor Envio não cota o carrinho). */
export function useProdutosSiteSemMedidas(ligado = true) {
  const { storeId } = useStore();
  return useQuery({
    queryKey: ['site-sem-medidas', storeId],
    enabled: !!storeId && ligado,
    queryFn: async (): Promise<number> => {
      const { count, error } = await sb.from('inventory_products').select('id', { count: 'exact', head: true })
        .eq('store_id', storeId).eq('site_visivel', true)
        .or('site_peso_kg.is.null,site_peso_kg.lte.0,site_altura_cm.is.null,site_altura_cm.lte.0,site_largura_cm.is.null,site_largura_cm.lte.0,site_comprimento_cm.is.null,site_comprimento_cm.lte.0');
      if (error) throw error;
      return count ?? 0;
    },
  });
}

// ---------------------------------------------------------------- aviso de venda nova + Balcão

/** Pedido do site vira nota do Balcão (aberta, marcada Online). Devolve o id da nota (cria uma vez só). */
export function useAbrirPedidoNoBalcao() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (pedidoId: string): Promise<string> => {
      const { data, error } = await sb.rpc('loja_pedido_abrir_no_balcao', { p_pedido_id: pedidoId });
      if (error) throw error;
      return data as string;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pedidos-site', storeId] });
      qc.invalidateQueries({ queryKey: ['balcao-orders'] });
    },
  });
}

export interface PedidoNaoVisto {
  id: string; numero: number; created_at: string; cliente_nome: string; total: number;
  entrega_tipo: string; entrega_nome: string; pagamento: string; qtd_itens: number;
}

/**
 * Pedidos do site que precisam da loja (pagar na entrega, ou pago online) e que este usuário ainda não viu.
 * Chega na hora pelo tempo real; se o app estava fechado, aparece ao abrir.
 */
export function usePedidosNaoVistos(ligado: boolean) {
  const { storeId } = useStore();
  const qc = useQueryClient();
  const chave = ['pedidos-site-nao-vistos', storeId];

  useEffect(() => {
    if (!ligado || !storeId) return;
    const atualizar = () => {
      qc.invalidateQueries({ queryKey: ['pedidos-site-nao-vistos', storeId] });
      qc.invalidateQueries({ queryKey: ['pedidos-site', storeId] });
      qc.invalidateQueries({ queryKey: ['pedidos-site-novos-qtd', storeId] });
    };
    const canal = supabase
      .channel(`loja-pedidos-${storeId}-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'loja_pedidos', filter: `store_id=eq.${storeId}` }, atualizar)
      .subscribe();
    return () => { supabase.removeChannel(canal); };
  }, [ligado, storeId, qc]);

  const consulta = useQuery({
    queryKey: chave,
    enabled: ligado && !!storeId,
    refetchInterval: 60_000,          // reserva, se o tempo real cair
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<PedidoNaoVisto[]> => {
      const { data: auth } = await supabase.auth.getUser();
      const uid = auth.user?.id;
      if (!uid) return [];
      const [{ data: pedidos, error }, { data: vistos }] = await Promise.all([
        sb.from('loja_pedidos')
          .select('id, numero, created_at, cliente_nome, total, entrega_tipo, entrega_nome, pagamento, itens:loja_pedido_itens(quantidade)')
          // Precisa da loja: pedido para pagar na entrega/retirada (novo) ou pago online (o Pix/cartão caiu).
          // Pedido online ainda sem pagamento não avisa: quem age é o cliente.
          .eq('store_id', storeId)
          .or('and(status.eq.novo,pagamento.eq.na_entrega),and(status.eq.pago,cobranca.not.is.null)')
          .order('created_at', { ascending: true }).limit(30),
        sb.from('loja_pedidos_vistos').select('pedido_id').eq('user_id', uid),
      ]);
      if (error) throw error;
      const jaVi = new Set(((vistos ?? []) as { pedido_id: string }[]).map((v) => v.pedido_id));
      return ((pedidos ?? []) as (Omit<PedidoNaoVisto, 'qtd_itens'> & { itens: { quantidade: number }[] })[])
        .filter((p) => !jaVi.has(p.id))
        .map(({ itens, ...p }) => ({ ...p, total: Number(p.total) || 0, qtd_itens: itens.reduce((a, i) => a + Number(i.quantidade), 0) }));
    },
  });

  const marcarVistos = async (ids: string[]) => {
    if (!ids.length) return;
    const { data: auth } = await supabase.auth.getUser();
    const uid = auth.user?.id;
    if (!uid) return;
    await sb.from('loja_pedidos_vistos').upsert(ids.map((pedido_id) => ({ pedido_id, user_id: uid })), { ignoreDuplicates: true });
    qc.invalidateQueries({ queryKey: chave });
  };

  return { pedidos: consulta.data ?? [], marcarVistos };
}

/** Quantos pedidos do site estão esperando a loja (novo p/ pagar na entrega + pago p/ separar) — número na aba. */
export function useQtdPedidosNovos(ligado: boolean) {
  const { storeId } = useStore();
  return useQuery({
    queryKey: ['pedidos-site-novos-qtd', storeId],
    enabled: ligado && !!storeId,
    refetchInterval: 60_000,
    queryFn: async () => {
      // Esperando a loja: novo para pagar na entrega/retirada + pago (separar)
      const { count } = await sb.from('loja_pedidos').select('id', { count: 'exact', head: true }).eq('store_id', storeId)
        .or('and(status.eq.novo,pagamento.eq.na_entrega),status.eq.pago');
      return count ?? 0;
    },
  }).data ?? 0;
}
