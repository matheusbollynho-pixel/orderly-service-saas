// Cobrança online de pedido do site (Asaas): apagar antes de cancelar o pedido.
import { asaasRequest } from './asaasCobrar.ts'

export type CobrancaPedido = { id: string; parcelamento_id?: string | null } | null | undefined

const PAGO = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH']

/**
 * 'paga'   → o cliente já pagou: NÃO cancelar o pedido (o aviso do Asaas vai finalizar a venda)
 * 'apagada'→ cobrança removida no Asaas (ou não existia): pode cancelar
 * 'erro'   → não consegui confirmar no Asaas: não cancelar agora (tenta de novo depois)
 */
export async function apagarCobrancaPedido(chave: string, c: CobrancaPedido): Promise<'paga' | 'apagada' | 'erro'> {
  if (!c?.id) return 'apagada'
  const atual = await asaasRequest(chave, 'GET', `/payments/${c.id}`).catch(() => null)
  if (!atual) return 'erro'
  if (atual.deleted) return 'apagada'
  if (PAGO.includes(atual.status)) return 'paga'
  // Parcelado: confere se alguma parcela já foi paga antes de apagar o parcelamento inteiro
  if (c.parcelamento_id) {
    const parcelas = await asaasRequest(chave, 'GET', `/installments/${c.parcelamento_id}/payments`).catch(() => null)
    if (!parcelas) return 'erro'
    if ((parcelas.data ?? []).some((p: { status: string }) => PAGO.includes(p.status))) return 'paga'
  }
  const ok = await asaasRequest(chave, 'DELETE', c.parcelamento_id ? `/installments/${c.parcelamento_id}` : `/payments/${c.id}`)
    .then(() => true).catch(() => false)
  return ok ? 'apagada' : 'erro'
}
