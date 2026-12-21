import type { SupabaseClient } from '@supabase/supabase-js';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { ErroConferirFiscal, chamarFiscal, deveEmitirAuto, formasDaNotaAuto } from '@/lib/fiscal';

type ConfigNotaAuto = { fiscal_ativo?: boolean | null; fiscal_auto_formas?: string[] | null } | null;
type Ref = { order_id: string } | { cash_flow_id: string } | { balcao_order_id: string; cpf?: string | null };

// Só as 2 colunas da regra, com cache curto: o gatilho roda em toda OS que fica pronta, então não busca a config inteira.
let cache: { loja: string; ate: number; cfg: ConfigNotaAuto } | null = null;

async function configDaLoja(storeId: string): Promise<ConfigNotaAuto> {
  if (cache && cache.loja === storeId && cache.ate > Date.now()) return cache.cfg;
  const { data } = await (supabase as unknown as SupabaseClient).from('store_settings')
    .select('fiscal_ativo, fiscal_auto_formas').eq('id', storeId).maybeSingle();
  cache = { loja: storeId, ate: Date.now() + 60_000, cfg: (data ?? null) as ConfigNotaAuto };
  return cache.cfg;
}

/** Chame depois de salvar a regra em Configurações, para valer na hora. */
export function esquecerConfigNotaAuto() { cache = null; }

/**
 * Nota automática no ato do pagamento (Configurações › Nota automática).
 * Aqui só filtra o óbvio (fiscal desligado, nenhuma forma marcada, forma conhecida e não marcada) para não chamar
 * o servidor à toa. O servidor decide de novo: forma marcada, OS quitada e pronta/entregue, sem nota anterior.
 * O que ele pula não é erro e não aparece para o usuário.
 */
export async function notaAutomatica(storeId: string | null | undefined, ref: Ref, formas?: string[], aoTerminar?: () => void) {
  if (!storeId) return;
  try {
    const cfg = await configDaLoja(storeId);
    if (!cfg?.fiscal_ativo) return;
    const marcadas = formasDaNotaAuto(cfg);
    if (!marcadas.length || (formas && !deveEmitirAuto(marcadas, formas))) return;
  } catch {
    return;
  }
  try {
    const r = await chamarFiscal<{ status?: string; motivo?: string | null; pulou?: string; nota?: null }>({ acao: 'emitir_nfce', ...ref, auto: true });
    if (r?.pulou !== undefined || r?.nota === null) return;
    if (r.status === 'autorizada') toast.success('Nota fiscal emitida automaticamente.');
    else if (r.status === 'rejeitada') toast.error(`Nota fiscal recusada: ${r.motivo ?? 'veja em Notas fiscais'}`);
    else toast.success('Nota fiscal enviada. Aguardando a SEFAZ...');
  } catch (e) {
    // Item digitado à mão sem NCM conferido: a janela de conferência já abriu e emite depois de gravar
    if (!(e instanceof ErroConferirFiscal)) toast.error(`Nota fiscal automática não saiu: ${(e as Error).message}. Emita pelo botão.`);
  } finally {
    aoTerminar?.();
  }
}

/**
 * Venda fiado com "Fiado (crediário)" marcado na nota automática: NFC-e na hora, com todas as peças e o resto como
 * Pagamento posterior (tPag 91). Os pagamentos do fiado depois não geram nota: vão nessa nota como ECONF.
 */
export async function notaDoFiadoNaVenda(storeId: string | null | undefined, fiadoId: string) {
  if (!storeId) return;
  try {
    const cfg = await configDaLoja(storeId);
    if (!cfg?.fiscal_ativo || !formasDaNotaAuto(cfg).includes('fiado')) return;
  } catch {
    return;
  }
  try {
    const r = await chamarFiscal<{ status?: string; motivo?: string | null; pulou?: string; nota?: null; valor?: number }>({ acao: 'emitir_nfce_fiado', fiado_id: fiadoId, venda: true, auto: true });
    if (r?.pulou !== undefined || r?.nota === null || !r?.status) return;
    if (r.status === 'autorizada') toast.success(`Nota fiscal do fiado emitida (R$ ${(r.valor ?? 0).toFixed(2)}, resto a pagar depois).`);
    else if (r.status === 'rejeitada') toast.error(`Nota fiscal do fiado recusada: ${r.motivo ?? 'veja em Notas fiscais'}`);
    else toast.success('Nota fiscal do fiado enviada. Aguardando a SEFAZ...');
  } catch (e) {
    if (!(e instanceof ErroConferirFiscal)) toast.error(`Nota fiscal do fiado não saiu: ${(e as Error).message}. Use "Nota fiscal" no menu do fiado.`);
  }
}
