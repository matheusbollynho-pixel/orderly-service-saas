// Notas fiscais no app: rótulos, cores e links do PDF/XML (abrem direto no fornecedor, sem chave).
// A emissão/cancelamento passa SEMPRE pela função `fiscal` do servidor.
import { supabase } from '@/integrations/supabase/client';

export type StatusNota = 'enviando' | 'processando' | 'autorizada' | 'rejeitada' | 'denegada' | 'cancelada' | 'contingencia' | 'erro' | 'inutilizada';
export type ModeloNota = 'nfce' | 'nfe' | 'nfse';

export interface NotaFiscal {
  id: string;
  modelo: ModeloNota;
  origem: 'balcao' | 'os' | 'site' | 'manual' | 'fiado' | 'devolucao';
  /** Nota de devolução: a nota da venda que ela devolve */
  nota_origem_id?: string | null;
  devolucao_itens?: { n_item: number; quantidade: number }[] | null;
  balcao_order_id: string | null;
  order_id: string | null;
  ambiente: 'sandbox' | 'producao';
  fornecedor_nota_id: string | null;
  status: StatusNota;
  numero: number | null;
  serie: string | null;
  chave: string | null;
  valor: number | null;
  cpf_cnpj_cliente: string | null;
  motivo: string | null;
  autorizada_em: string | null;
  cancelada_em: string | null;
  cancel_motivo: string | null;
  created_at: string;
  updated_at?: string | null;
  destinatario_nome?: string | null;
  cce_quantidade?: number;
  cce_ultima?: string | null;
  /** Estorno fora do prazo de cancelar (ou devolução parcial): precisa da nota de devolução */
  devolucao_pendente_em?: string | null;
  devolucao_pendente_motivo?: string | null;
  cce_protocolo?: string | null;
  cce_em?: string | null;
}

export const NOME_MODELO: Record<ModeloNota, string> = { nfce: 'NFC-e (cupom)', nfe: 'NF-e', nfse: 'NFS-e (serviço)' };
export const SIGLA_MODELO: Record<ModeloNota, string> = { nfce: 'NFC-e', nfe: 'NF-e', nfse: 'NFS-e' };

export const STATUS_NOTA: Record<StatusNota, { nome: string; cor: string }> = {
  enviando: { nome: 'Enviando', cor: 'text-amber-500' },
  processando: { nome: 'Processando', cor: 'text-amber-500' },
  contingencia: { nome: 'Em contingência', cor: 'text-amber-500' },
  autorizada: { nome: 'Autorizada', cor: 'text-emerald-500' },
  rejeitada: { nome: 'Rejeitada', cor: 'text-red-500' },
  denegada: { nome: 'Denegada', cor: 'text-red-500' },
  erro: { nome: 'Erro no envio', cor: 'text-red-500' },
  cancelada: { nome: 'Cancelada', cor: 'text-muted-foreground' },
  inutilizada: { nome: 'Recusada · número inutilizado', cor: 'text-muted-foreground' },
};

export const emAndamento = (s: StatusNota) => s === 'enviando' || s === 'processando' || s === 'contingencia';

const base = (amb: NotaFiscal['ambiente']) => (amb === 'producao' ? 'https://api.spedy.com.br/v1' : 'https://sandbox-api.spedy.com.br/v1');
const caminho: Record<ModeloNota, string> = { nfce: 'consumer-invoices', nfe: 'product-invoices', nfse: 'service-invoices' };

export const urlPdf = (n: NotaFiscal) => (n.fornecedor_nota_id ? `${base(n.ambiente)}/${caminho[n.modelo]}/${n.fornecedor_nota_id}/pdf` : null);
/**
 * Abre o PDF da nota (cupom/DANFE) numa aba nova, no visualizador do navegador, para ver e imprimir.
 * A Spedy manda o PDF como "baixar" (attachment): abrir o link direto só salvava em Downloads sem mostrar.
 * Busca o arquivo (a Spedy libera CORS) e abre como PDF; se falhar, cai no link direto.
 */
export async function abrirPdf(url: string) {
  const aba = window.open('', '_blank');   // abre já no clique (senão o navegador bloqueia como pop-up)
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(String(r.status));
    const blob = new Blob([await r.arrayBuffer()], { type: 'application/pdf' });
    const local = URL.createObjectURL(blob);
    if (aba) aba.location.href = local; else window.open(local, '_blank');
    setTimeout(() => URL.revokeObjectURL(local), 5 * 60_000);
  } catch {
    if (aba) aba.location.href = url; else window.open(url, '_blank', 'noopener');
  }
}
/**
 * Manda a nota para o cliente no WhatsApp. Se a loja tem o WhatsApp conectado ao sistema, vai o PDF como
 * ARQUIVO pelo número da loja. Senão (ou se falhar), abre o WhatsApp com o link da nota para o funcionário enviar.
 */
export async function enviarNotaWhatsApp(a: { pdf: string; telefone?: string | null; texto: string; nomeArquivo: string }): Promise<'arquivo' | 'link'> {
  const fone = String(a.telefone ?? '').replace(/\D/g, '');
  const destino = fone ? (fone.length <= 11 ? `55${fone}` : fone) : '';
  if (destino.length >= 12) {
    try {
      const { sendWhatsApp } = await import('@/services/whatsappService');
      const r = await sendWhatsApp({ to: destino, fileUrl: a.pdf, fileName: a.nomeArquivo, caption: a.texto });
      if (r?.success !== false) return 'arquivo';
    } catch { /* cai no link */ }
  }
  window.open(`https://wa.me/${destino}?text=${encodeURIComponent(`${a.texto}
${a.pdf}`)}`, '_blank', 'noopener');
  return 'link';
}
export const urlXml = (n: NotaFiscal) => (n.fornecedor_nota_id ? `${base(n.ambiente)}/${caminho[n.modelo]}/${n.fornecedor_nota_id}/xml` : null);

/** A nota parou porque tem item digitado à mão sem dados fiscais conferidos (lista em `conferir`). */
export class ErroConferirFiscal extends Error {
  constructor(message: string, public conferir: string[]) { super(message); }
}

// Quem abre a janela "Conferir dados fiscais" (ConferenciaFiscalHost, montado uma vez no App).
// corpo = a emissão que parou (sai de novo depois de salvar); null = só conferir, sem emitir (ex.: revisar item encaixado)
type AbrirConferencia = (descricoes: string[], corpo: Record<string, unknown> | null) => void;
let abrirConferencia: AbrirConferencia | null = null;
export function registrarConferenciaFiscal(fn: AbrirConferencia | null) { abrirConferencia = fn; }
export function abrirConferenciaFiscal(descricoes: string[]) { abrirConferencia?.(descricoes, null); }

/**
 * Chama a função do servidor e devolve o erro já em português.
 * Item à mão sem conferência: abre a janela de conferência (que emite de novo depois de gravar) e lança
 * ErroConferirFiscal. Em lote (várias notas seguidas), passe { semConferencia: true } para não abrir uma janela por venda.
 */
export async function chamarFiscal<T = Record<string, unknown>>(corpo: Record<string, unknown>, opcoes?: { semConferencia?: boolean }): Promise<T> {
  const { data, error } = await supabase.functions.invoke('fiscal', { body: corpo });
  let msg: string | null = null;
  let conferir: string[] | null = null;
  if (error) {
    // Erro HTTP: a mensagem útil vem no corpo da resposta
    msg = error.message;
    try {
      const j = await (error as { context?: Response }).context?.json();
      if (j?.error) msg = j.error;
      if (Array.isArray(j?.conferir)) conferir = j.conferir.map(String);
    } catch { /* mantém */ }
  } else if (data?.error) {
    msg = data.error;
    if (Array.isArray(data?.conferir)) conferir = data.conferir.map(String);
  }
  if (msg !== null) {
    if (conferir?.length) {
      if (!opcoes?.semConferencia) abrirConferencia?.(conferir, corpo);
      throw new ErroConferirFiscal(msg, conferir);
    }
    throw new Error(msg);
  }
  return data as T;
}

// ---------------------------------------------------------------- conferente fiscal
export type NivelAviso = 'erro' | 'atencao' | 'info' | 'ok';
export interface AvisoFiscal {
  nivel: NivelAviso;
  titulo: string;
  detalhe?: string;
  acao?: 'revisar_ncm' | 'conferir_ncm_ia' | 'certificado' | 'configuracao' | 'notas' | 'contador';
}
export type SituacaoIa = 'ok' | 'nao_precisou' | 'desligada' | 'sem_limite' | 'sem_plano' | 'falhou';
export interface ResultadoNcmIa { conferidos: number; nao_combina: number; faltam: number; ia: SituacaoIa }
export interface ExplicacaoRejeicao {
  o_que_aconteceu: string; o_que_fazer: string; certeza?: 'alta' | 'baixa';
  fonte: 'tabela' | 'ia' | 'sistema' | 'sem_ia'; codigo: string | null; mensagem: string;
}

async function chamarConferente<T>(corpo: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('fiscal-conferente', { body: corpo });
  if (error) {
    let msg = error.message;
    try { const j = await (error as { context?: Response }).context?.json(); if (j?.error) msg = j.error; } catch { /* mantém */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}
/** IA confere se o NCM combina com o nome do produto. Sem ids = próximo lote da loja. */
export const conferirNcmComIa = (produtoIds?: string[]) =>
  chamarConferente<ResultadoNcmIa>({ modo: 'ncm_produtos', ...(produtoIds ? { produto_ids: produtoIds } : {}) });
export const explicarRejeicao = (notaId: string) =>
  chamarConferente<ExplicacaoRejeicao>({ modo: 'explicar_rejeicao', nota_id: notaId });
export const MSG_IA: Partial<Record<SituacaoIa, string>> = {
  desligada: 'O conferente está desligado em Configurações › IAs.',
  sem_limite: 'O limite de IA do mês acabou.',
  sem_plano: 'O plano da loja não inclui IA.',
  falhou: 'A IA não respondeu agora. Tente de novo.',
};

/** Junta números em faixas seguidas: [1,2,3,5,7,8] → [[1,3],[5,5],[7,8]] (uma inutilização por faixa). */
export function faixasSeguidas(nums: number[]): [number, number][] {
  const ord = [...new Set(nums.filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const n of ord) {
    const ult = out[out.length - 1];
    if (ult && n === ult[1] + 1) ult[1] = n; else out.push([n, n]);
  }
  return out;
}
export const textoFaixa = ([de, ate]: [number, number]) => (de === ate ? `${de}` : `${de} a ${ate}`);

/** Dias até o certificado vencer (negativo = vencido; null = sem data). */
export function diasParaVencer(validade: string | null | undefined, hoje = new Date()): number | null {
  if (!validade) return null;
  const v = new Date(validade);
  if (Number.isNaN(v.getTime())) return null;
  return Math.floor((v.getTime() - hoje.getTime()) / 86_400_000);
}

export type FiscalAuto = 'nao' | 'cartao' | 'todas';

/** Formas de pagamento que a loja pode marcar para a nota automática (fiado não: venda no fiado não fica "finalizada"). */
export const FORMAS_NOTA_AUTO: { v: string; nome: string }[] = [
  { v: 'dinheiro', nome: 'Dinheiro' },
  { v: 'pix', nome: 'Pix' },
  { v: 'cartao_credito', nome: 'Cartão de crédito' },
  { v: 'cartao_debito', nome: 'Cartão de débito' },
  { v: 'transferencia', nome: 'Transferência' },
  // Venda fiado: nota NA VENDA com o valor todo (resto como Pagamento posterior); os pagamentos depois vão nela como ECONF
  { v: 'fiado', nome: 'Fiado (crediário)' },
];

/** Forma gravada na venda → código da lista acima (vendas antigas têm 'cartao', 'credito', 'debito'). */
function formaNormal(f: string): string[] {
  const s = (f || '').toLowerCase();
  if (/credito|crédito/.test(s)) return ['cartao_credito'];
  if (/debito|débito/.test(s)) return ['cartao_debito'];
  if (/^cart(a|ã)o$/.test(s)) return ['cartao_credito', 'cartao_debito'];
  return [s];
}

/** Formas marcadas pela loja. Sem a coluna nova (migration não aplicada), traduz a escolha antiga. */
export function formasDaNotaAuto(settings: { fiscal_auto_formas?: string[] | null; fiscal_auto?: FiscalAuto | null } | null | undefined): string[] {
  if (Array.isArray(settings?.fiscal_auto_formas)) return settings!.fiscal_auto_formas!;
  if (settings?.fiscal_auto === 'todas') return FORMAS_NOTA_AUTO.map((x) => x.v);
  if (settings?.fiscal_auto === 'cartao') return ['cartao_credito', 'cartao_debito'];
  return [];
}

/**
 * A venda finalizada deve gerar NFC-e sozinha? Sim se QUALQUER parte do pagamento for de uma forma marcada.
 * A parte em fiado não conta aqui: a nota da venda fiado sai pela tela Fiados (notaDoFiadoNaVenda).
 */
export function deveEmitirAuto(marcadas: string[] | null | undefined, formas: string[]): boolean {
  if (!marcadas?.length) return false;
  return formas.some((f) => formaNormal(f).some((x) => x !== 'fiado' && marcadas.includes(x)));
}
