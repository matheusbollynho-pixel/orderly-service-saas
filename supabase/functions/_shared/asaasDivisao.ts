// Lojas com duas contas Asaas (serviço numa, peças na outra): quanto de cada cobrança vai para cada conta.
// Regra: dinheiro de serviço nunca cai na conta de peças e vice-versa. OS/venda com os dois vira DUAS cobranças.
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { chaveAsaas, type ChavesAsaas, type ContaAsaas } from './asaasConta.ts'

/** Valor mínimo que o Asaas aceita numa cobrança. */
export const MINIMO_ASAAS = 5

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

/** A loja tem duas contas Asaas diferentes? */
export function temDuasContas(s: ChavesAsaas | null | undefined): boolean {
  const p = (s?.asaas_api_key ?? '').trim()
  const sv = (s?.asaas_api_key_servicos ?? '').trim()
  return !!p && !!sv && p !== sv
}

export interface BaseDivisao {
  totalServ: number   // valor de serviço da OS/venda (já com desconto da venda)
  totalPecas: number  // valor de peças/produtos
  pagoServ: number    // já pago pelo Asaas na conta de serviços
  pagoPecas: number   // já pago pelo Asaas na conta de peças
  pagoOutros: number  // pago por fora (dinheiro, maquininha, desconto): abate na mesma ordem (ORDEM_ABATE)
}

/**
 * Ordem em que um pagamento parcial abate: primeiro peças, o que passar vai para o serviço.
 * (Trocar a ordem aqui muda tudo: telas, IA, fiado e lembrete.)
 */
export const ORDEM_ABATE: ContaAsaas[] = ['pecas', 'servicos']

/** Quanto ainda falta em cada conta (o que já foi pago pelo Asaas fica na conta em que entrou). */
export function faltaPorConta(b: BaseDivisao): Record<ContaAsaas, number> {
  const falta: Record<ContaAsaas, number> = {
    servicos: Math.max(r2(b.totalServ - b.pagoServ), 0),
    pecas: Math.max(r2(b.totalPecas - b.pagoPecas), 0),
  }
  // Pago por fora não tem conta: abate na ordem (peças, depois serviço)
  let outros = Math.max(b.pagoOutros, 0)
  for (const c of ORDEM_ABATE) {
    const abate = Math.min(outros, falta[c])
    falta[c] = r2(falta[c] - abate)
    outros -= abate
  }
  return falta
}

/**
 * Quanto cobrar em cada conta. `pedido` = valor que o cliente vai pagar agora (vazio = todo o saldo).
 * Saldo todo: uma cobrança por conta (2 Pix se tiver serviço e peça).
 * Parte do saldo: enche na ordem — se couber nas peças, é 1 Pix só de peças; o que passar vai para o serviço.
 * Assim o dinheiro de uma parte nunca entra na conta da outra.
 */
export function dividirCobranca(b: BaseDivisao, pedido?: number | null): Record<ContaAsaas, number> {
  const falta = faltaPorConta(b)
  const resto = r2(falta.servicos + falta.pecas)
  if (resto <= 0) return { servicos: 0, pecas: 0 }
  if (pedido == null || !(pedido > 0) || pedido >= resto - 0.01) return falta
  const out: Record<ContaAsaas, number> = { servicos: 0, pecas: 0 }
  let sobra = r2(pedido)
  for (const c of ORDEM_ABATE) {
    out[c] = r2(Math.min(sobra, falta[c]))
    sobra = r2(sobra - out[c])
  }
  return out
}

const num = (v: unknown) => Number(v) || 0

/** OS: itens marcados como serviço x peças; pagamentos pelo Asaas sabem a conta (payments.asaas_conta). */
export async function baseDaOS(sb: SupabaseClient, orderId: string): Promise<BaseDivisao> {
  const [{ data: mats }, { data: pags }] = await Promise.all([
    sb.from('materials').select('valor, quantidade, is_service').eq('order_id', orderId),
    sb.from('payments').select('amount, discount_amount, asaas_conta').eq('order_id', orderId),
  ])
  const b: BaseDivisao = { totalServ: 0, totalPecas: 0, pagoServ: 0, pagoPecas: 0, pagoOutros: 0 }
  for (const m of mats ?? []) {
    const v = num(m.valor) * (parseFloat(String(m.quantidade)) || 0)
    if (m.is_service) b.totalServ += v; else b.totalPecas += v
  }
  for (const p of pags ?? []) {
    if (p.asaas_conta === 'servicos') b.pagoServ += num(p.amount)
    else if (p.asaas_conta === 'pecas') b.pagoPecas += num(p.amount)
    else b.pagoOutros += num(p.amount)
    b.pagoOutros += num(p.discount_amount)
  }
  return b
}

/** Venda do Balcão: itens marcados como serviço x produtos, com o desconto da venda aplicado nos dois. */
export async function baseDoBalcao(sb: SupabaseClient, orderId: string): Promise<BaseDivisao> {
  const [{ data: venda }, { data: itens }, { data: caixa }] = await Promise.all([
    sb.from('balcao_orders').select('discount_pct, payment_methods').eq('id', orderId).maybeSingle(),
    sb.from('balcao_items').select('unit_price, quantity, is_service').eq('order_id', orderId),
    sb.from('cash_flow').select('amount, asaas_conta').eq('balcao_order_id', orderId),
  ])
  const fator = 1 - Math.min(Math.max(num(venda?.discount_pct), 0), 100) / 100
  const b: BaseDivisao = { totalServ: 0, totalPecas: 0, pagoServ: 0, pagoPecas: 0, pagoOutros: 0 }
  for (const i of itens ?? []) {
    const v = num(i.unit_price) * num(i.quantity) * fator
    if (i.is_service) b.totalServ += v; else b.totalPecas += v
  }
  const manuais = Array.isArray(venda?.payment_methods) ? venda!.payment_methods : []
  for (const p of manuais as { amount?: number }[]) b.pagoOutros += num(p.amount)
  for (const c of caixa ?? []) {
    if (c.asaas_conta === 'servicos') b.pagoServ += num(c.amount)
    else if (c.asaas_conta === 'pecas') b.pagoPecas += num(c.amount)
    else b.pagoOutros += num(c.amount)
  }
  return b
}

export interface FiadoParaDividir {
  origin_type: string | null
  origin_id: string | null
  original_amount: number | null
  interest_accrued: number | null
  items: unknown
}

/**
 * Fiado: quanto é serviço. De OS/Balcão, pela origem; avulso, pelos itens marcados (items[].servico).
 * Juros entram na mesma proporção. Pagamentos pelo Asaas sabem a conta (fiado_payments.asaas_conta).
 */
export async function baseDoFiado(sb: SupabaseClient, fiadoId: string, f: FiadoParaDividir): Promise<BaseDivisao> {
  let fracServ = 0
  if (f.origin_id && (f.origin_type === 'os' || f.origin_type === 'balcao')) {
    const o = f.origin_type === 'os' ? await baseDaOS(sb, f.origin_id) : await baseDoBalcao(sb, f.origin_id)
    const t = o.totalServ + o.totalPecas
    fracServ = t > 0 ? o.totalServ / t : 0
  } else {
    const itens = Array.isArray(f.items) ? f.items as { qty?: number; value?: number; servico?: boolean }[] : []
    let serv = 0, tudo = 0
    for (const i of itens) {
      const v = num(i.value) * (num(i.qty) || 1)
      tudo += v
      if (i.servico) serv += v
    }
    fracServ = tudo > 0 ? serv / tudo : 0
  }
  const total = num(f.original_amount) + num(f.interest_accrued)
  const b: BaseDivisao = { totalServ: r2(total * fracServ), totalPecas: 0, pagoServ: 0, pagoPecas: 0, pagoOutros: 0 }
  b.totalPecas = r2(total - b.totalServ)
  const { data: pags } = await sb.from('fiado_payments').select('amount, asaas_conta').eq('fiado_id', fiadoId)
  for (const p of pags ?? []) {
    if (p.asaas_conta === 'servicos') b.pagoServ += num(p.amount)
    else if (p.asaas_conta === 'pecas') b.pagoPecas += num(p.amount)
    else b.pagoOutros += num(p.amount)
  }
  return b
}

/**
 * Pix de OS pelo robô do WhatsApp (gera um Pix só): qual chave usar. Loja com duas contas e OS com serviço
 * e peça ainda em aberto = `misturada` (o robô não gera; a loja manda os dois links pela tela da OS).
 */
export async function chaveDaOS(sb: SupabaseClient, orderId: string, s: ChavesAsaas): Promise<{ chave: string; misturada: boolean }> {
  if (!temDuasContas(s)) return { chave: chaveAsaas(s, 'servicos'), misturada: false }
  const d = dividirCobranca(await baseDaOS(sb, orderId), null)
  if (d.servicos > 0 && d.pecas > 0) return { chave: '', misturada: true }
  return { chave: chaveAsaas(s, d.pecas > 0 ? 'pecas' : 'servicos'), misturada: false }
}

/**
 * Resposta do cliente a "quer pagar tudo ou quanto?": 'tudo'/'total'/'sim' = o pendente; número = aquele valor
 * (limitado ao pendente). null = não respondeu um valor (falou de outra coisa).
 */
export function lerValorPix(texto: string, pendente: number): number | null {
  const t = (texto || '').toLowerCase().trim()
  // "não", "depois", "amanhã" = não é agora (sai do pedido de valor)
  if (/(^|\s)n[aã]o(\s|$|[,.!])|depois|amanh[aã]|outra hora|mais tarde/.test(t)) return null
  if (/(^|\s)(tudo|total|inteiro|integral|completo|todo|sim)(\s|$|[,.!])/.test(t) && !/\d/.test(t)) return r2(pendente)
  const m = t.replace(/r\$\s*/g, '').match(/\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?/)
  if (!m) return null
  let s = m[0]
  if (/\.\d{3}/.test(s)) s = s.replace(/\./g, '')
  const v = Number(s.replace(',', '.'))
  if (!Number.isFinite(v) || v <= 0) return null
  return r2(Math.min(v, pendente))
}
