// Tradutor do fornecedor fiscal SPEDY. Tudo que é específico da Spedy fica aqui;
// trocar de fornecedor = escrever outro arquivo com as mesmas funções.
// Sem nada de Deno (só fetch), para dar para testar no vitest.

export type Ambiente = 'sandbox' | 'producao'
export type StatusNota = 'processando' | 'autorizada' | 'rejeitada' | 'denegada' | 'cancelada' | 'contingencia' | 'erro'

export const baseUrl = (amb: Ambiente) => (amb === 'producao' ? 'https://api.spedy.com.br/v1' : 'https://sandbox-api.spedy.com.br/v1')

export function statusSpedy(s: string | null | undefined): StatusNota {
  switch (s) {
    case 'authorized': return 'autorizada'
    case 'rejected': return 'rejeitada'
    case 'denied': return 'denegada'
    case 'canceled': return 'cancelada'
    case 'inContingent': return 'contingencia'
    case 'removed': case 'disabled': return 'erro'
    default: return 'processando' // created, enqueued, received
  }
}

// --------------------------------------------------------------- montagem da NFC-e

export interface ItemVenda {
  codigo: string
  descricao: string
  quantidade: number
  valorUnitario: number
  unidade: string
  ncm: string | null
  cfop: string | null
  csosn: string | null
  origem: number | null
  gtin?: string | null
  cest?: string | null
  /** Regime normal: CST de PIS/COFINS do produto (vazio = padrão da loja) */
  pisCofinsCst?: number | null
}
export interface PagamentoVenda { forma: string; valor: number }
export type Regime = 'simples' | 'normal'
export interface PadroesFiscais {
  ncm: string | null
  cfop: string
  csosn: string
  origem: number
  /** CST de PIS/COFINS no Simples (49 = outras saídas) */
  pisCofinsCst: number
  /** Simples Nacional (CSOSN) ou regime normal - Lucro Presumido/Real (CST + alíquotas). Padrão: simples */
  regime?: Regime
  /** Regime normal: alíquota interna de ICMS da UF, em % (ex.: 20.5 na BA) */
  icmsAliquota?: number | null
  /** Regime normal: CST de PIS/COFINS (1 = tributável, 4 = monofásico revenda, 6 = alíquota zero...) e alíquotas em % */
  pisCofinsCstNormal?: number
  pisAliquota?: number
  cofinsAliquota?: number
  /** Regime normal: FCP (Fundo de Combate à Pobreza) em %, destacado à parte do ICMS (ex.: BA 2,5) */
  fcpAliquota?: number | null
}

/** Item com ICMS já recolhido por substituição tributária (ST)? Vale para os dois regimes. */
export const itemComSt = (csosn: string | null, cfop: string | null) =>
  ['500', '201', '202', '203', '60', '10', '70'].includes(String(csosn ?? '').replace(/\D/g, '')) || String(cfop ?? '').replace(/\D/g, '') === '5405'
const CST_PIS_COM_VALOR = [1, 2]
export interface VendaNfce {
  idIntegracao: string
  itens: ItemVenda[]
  desconto: number
  pagamentos: PagamentoVenda[]
  cpf?: string | null
  online?: boolean
  /** Data/hora da emissão no horário de Brasília (AAAA-MM-DDTHH:MM:SS). Sempre a de AGORA: a SEFAZ recusa NFC-e atrasada (704). */
  emitidaEm?: string
  /** CPF/CNPJ autorizados a baixar o XML na SEFAZ (grupo autXML): o escritório de contabilidade */
  autorizadosXml?: string[]
  /** Informações complementares [infCpl], ex.: "Venda #0283" para achar a venda pelo PDF da nota */
  observacao?: string | null
}

/** CNPJ da SEFAZ-BA: a Bahia exige o grupo autXML na NF-e; sem contador, informa este (rejeição 486). */
export const CNPJ_SEFAZ_BA = '13937073000156'
/** Quem pode baixar o XML: o contador da loja; na Bahia sem contador, a própria SEFAZ-BA. */
export function autorizadosXml(contadorDoc: string | null | undefined, ufEmitente: string | null | undefined): string[] {
  const d = String(contadorDoc ?? '').replace(/\D/g, '')
  if (d.length === 11 || d.length === 14) return [d]
  return String(ufEmitente ?? '').toUpperCase() === 'BA' ? [CNPJ_SEFAZ_BA] : []
}

/** Agora no horário de Brasília, no formato que a Spedy espera (sem fuso). */
export function agoraBrasilia(d = new Date()): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`
}

const r2 = (v: number) => Math.round(v * 100) / 100
// GTIN válido (8, 12, 13 ou 14 dígitos com dígito verificador certo); inválido vai como "SEM GTIN" para não dar rejeição
const gtinValido = (c: string | null | undefined) => {
  if (!c || !/^(\d{8}|\d{12,14})$/.test(c)) return false
  const d = c.split('').map(Number)
  const dv = d.pop()!
  const soma = d.reverse().reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (soma % 10)) % 10 === dv
}

/** Forma de pagamento do app → enum da Spedy */
export function formaSpedy(forma: string): string {
  const f = (forma || '').toLowerCase()
  if (f === 'dinheiro') return 'money'
  if (f === 'pix') return 'pix'
  if (f === 'cartao_debito' || f === 'debito') return 'debitCard'
  if (f.startsWith('cartao') || f === 'credito') return 'creditCard'
  if (f === 'fiado') return 'deferredPayment' // resto do fiado: Pagamento posterior (tPag 91); cada recebimento vai por ECONF
  if (f === 'boleto') return 'billetBanking'
  if (f === 'transferencia') return 'bankTransfer'
  return 'other'
}

/** Um pagamento da nota. Cartão leva o grupo <card> com tpIntegra 2 (maquininha não integrada ao sistema):
 *  sem ele a SEFAZ rejeita com 391. A Spedy só preenchia sozinha no crédito; no débito a nota 4 da Bandara voltou rejeitada. */
export function pagamentoNota(forma: string, valor: number) {
  const method = formaSpedy(forma)
  return {
    method,
    amount: r2(valor),
    ...(method === 'creditCard' || method === 'debitCard' ? { card: { isIntegratedPayment: false } } : {}),
  }
}

/** Recebimento informado na nota (evento de conciliação financeira, ECONF 110750) */
export interface RecebimentoConciliar { forma: string; valor: number; quando: string }

/** Corpo do POST /v1/consumer-invoices/{id}/events para informar recebimentos de uma nota com Pagamento posterior. */
export function montarConciliacao(recebimentos: RecebimentoConciliar[]) {
  const lista = recebimentos.filter((x) => x.valor > 0)
  if (!lista.length || lista.length > 100) throw new Error('A conciliação precisa de 1 a 100 recebimentos.')
  return {
    type: 'financialReconciliation',
    financialReconciliation: {
      payments: lista.map((x) => {
        const method = formaSpedy(x.forma)
        return {
          method,
          ...(method === 'other' ? { description: (x.forma || 'Outro').slice(0, 60) } : {}),
          amount: r2(x.valor),
          date: dataBrasilia(x.quando) ?? new Date().toISOString(),
        }
      }),
    },
  }
}

export type StatusEvento = 'processando' | 'registrado' | 'rejeitado' | 'cancelado'
/** Situação do evento na Spedy → nossa */
export function statusEvento(s: unknown): StatusEvento {
  const v = String(s ?? '').toLowerCase()
  return v === 'registered' ? 'registrado' : v === 'rejected' ? 'rejeitado' : v === 'canceled' ? 'cancelado' : 'processando'
}
export interface RetornoEvento { idFornecedor: string; status: StatusEvento; protocolo: string | null; motivo: string | null }
function lerEvento(d: Record<string, unknown>): RetornoEvento {
  const codigo = d.code != null ? String(d.code) : ''
  const texto = d.message != null ? String(d.message).replace(/\s+/g, ' ').trim() : ''
  return { idFornecedor: String(d.id), status: statusEvento(d.status), protocolo: (d.protocol as string) || null, motivo: texto ? `${codigo ? codigo + ' - ' : ''}${texto}` : null }
}

/** Monta o corpo do POST /v1/consumer-invoices. Lança erro com mensagem clara se faltar dado fiscal. */
/** Ajustes usados pela NF-e (venda para outro estado): CFOP 6xxx e alíquota interestadual por item. */
export interface AjustesNota {
  cfop?: (cfop: number, comSt: boolean) => number
  icmsRate?: (it: ItemVenda) => number
}

export function montarNfce(v: VendaNfce, pad: PadroesFiscais, aj: AjustesNota = {}) {
  if (!v.itens.length) throw new Error('A venda não tem itens.')
  const faltando: string[] = []
  const itens = v.itens.map((it) => {
    const ncm = (it.ncm || pad.ncm || '').replace(/\D/g, '')
    if (ncm.length !== 8) faltando.push(it.descricao)
    const total = r2(it.quantidade * it.valorUnitario)
    return { it, ncm, total }
  })
  if (faltando.length) {
    throw new Error(`Sem NCM (código fiscal do produto): ${faltando.join(', ')}. Cadastre o NCM no produto ou um NCM padrão nas configurações fiscais.`)
  }
  const normal = pad.regime === 'normal'
  // Simples: 201/202/203 = ICMS ST cobrado NA VENDA (a loja é a substituta) e exige os valores de ST, que o sistema não
  // calcula. Trava antes de enviar (nota recusada gasta número). Quem revende com ST já pago na compra usa 500.
  if (!normal) {
    const stNaVenda = itens.filter((x) => ['201', '202', '203'].includes(String(x.it.csosn || pad.csosn).replace(/\D/g, '')))
    if (stNaVenda.length) {
      throw new Error(`CSOSN ${String(stNaVenda[0].it.csosn || pad.csosn)} (ICMS ST cobrado na venda) precisa dos valores de ST, que o sistema não calcula: ${stNaVenda.map((x) => x.it.descricao).join(', ')}. Confira o CSOSN do produto com o contador (ST já pago na compra = 500).`)
    }
  }
  // Item que vai com ICMS ST (Simples: CSOSN 500; normal: CST 60) sem CEST: a SEFAZ recusa (806) e o número
  // se perde. Trava antes de enviar. O CEST vem da tabela oficial pelo NCM, no cadastro do produto.
  const vaiComSt = (it: ItemVenda) => normal ? itemComSt(it.csosn, it.cfop) : String(it.csosn || pad.csosn).replace(/\D/g, '') === '500'
  const stSemCest = itens.filter((x) => vaiComSt(x.it) && !String(x.it.cest ?? '').replace(/\D/g, ''))
  if (stSemCest.length) {
    throw new Error(`Item com ICMS ST sem CEST (a SEFAZ recusa, rejeição 806): ${stSemCest.map((x) => x.it.descricao).join(', ')}. Preencha o CEST no cadastro do produto.`)
  }
  if (normal && !aj.icmsRate && itens.some((x) => !itemComSt(x.it.csosn, x.it.cfop)) && !(Number(pad.icmsAliquota) > 0)) {
    throw new Error('Configure a alíquota de ICMS da loja (configurações fiscais) para emitir no regime normal.')
  }
  const fcp = Number(pad.fcpAliquota) || 0
  let somaBaseIcms = 0, somaIcms = 0, somaFcp = 0, somaPis = 0, somaCofins = 0
  const bruto = r2(itens.reduce((s, x) => s + x.total, 0))
  const desconto = Math.min(r2(v.desconto || 0), bruto)
  // Impostos do item conforme o regime da loja (valor líquido = já com a parte do desconto)
  const impostos = (it: ItemVenda, liquido: number) => {
    const origin = it.origem ?? pad.origem
    if (!normal) {
      return {
        // 101 (com permissão de crédito) sai como 102: NFC-e não aceita 101 (rejeição 383) e o sistema não informa
        // o crédito (pCredSN / vCredICMSSN). Venda a consumidor final não tem crédito a passar.
        icms: { origin, csosn: ((c) => (c === 101 ? 102 : c))(Number((it.csosn || pad.csosn).replace(/\D/g, ''))) },
        pis: { cst: pad.pisCofinsCst },
        cofins: { cst: pad.pisCofinsCst },
      }
    }
    let icms: Record<string, number>
    if (itemComSt(it.csosn, it.cfop)) {
      icms = { origin, cst: 60 }
    } else {
      const rate = aj.icmsRate ? aj.icmsRate(it) : Number(pad.icmsAliquota)
      const amount = r2(liquido * rate / 100)
      somaBaseIcms = r2(somaBaseIcms + liquido); somaIcms = r2(somaIcms + amount)
      icms = { origin, cst: 0, baseTaxModality: 3, baseTax: liquido, baseTaxReduction: 0, rate, amount }
      if (fcp > 0) {
        const vFcp = r2(liquido * fcp / 100)
        somaFcp = r2(somaFcp + vFcp)
        icms = { ...icms, fcpRate: fcp, fcpAmount: vFcp }
      }
    }
    const cstPis = it.pisCofinsCst ?? pad.pisCofinsCstNormal ?? 1
    const pisCofins = (aliq: number | undefined, soma: (v: number) => void) => {
      if (!CST_PIS_COM_VALOR.includes(cstPis)) return { cst: cstPis }
      const rate = Number(aliq) || 0
      const amount = r2(liquido * rate / 100)
      soma(amount)
      return { cst: cstPis, baseTax: liquido, rate, amount }
    }
    return {
      icms,
      pis: pisCofins(pad.pisAliquota ?? 0.65, (v) => { somaPis = r2(somaPis + v) }),
      cofins: pisCofins(pad.cofinsAliquota ?? 3, (v) => { somaCofins = r2(somaCofins + v) }),
    }
  }
  // Desconto da venda dividido entre os itens pelo peso de cada um (o último fecha a conta)
  let resto = desconto
  const corpoItens = itens.map((x, i) => {
    const d = i === itens.length - 1 ? r2(resto) : r2(bruto > 0 ? desconto * (x.total / bruto) : 0)
    resto = r2(resto - d)
    const liquido = r2(x.total - d)
    const unidade = (x.it.unidade || 'UN').toUpperCase().slice(0, 6)
    const gtin = gtinValido(x.it.gtin) ? x.it.gtin! : undefined
    return {
      code: (x.it.codigo || '').slice(0, 60) || 'ITEM',
      ...(gtin ? { gtinCode: gtin } : {}),
      description: x.it.descricao.slice(0, 120),
      ncm: x.ncm,
      ...(x.it.cest ? { cest: x.it.cest } : {}),
      cfop: (() => {
        const st = itemComSt(x.it.csosn, x.it.cfop)
        const base = Number((x.it.cfop || (itemComSt(x.it.csosn, null) ? '5405' : pad.cfop)).replace(/\D/g, ''))
        return aj.cfop ? aj.cfop(base, st) : base
      })(),
      unit: unidade,
      quantity: x.it.quantidade,
      unitAmount: r2(x.it.valorUnitario),
      totalAmount: x.total,
      unitTax: unidade,
      quantityTax: x.it.quantidade,
      unitTaxAmount: r2(x.it.valorUnitario),
      ...(d > 0 ? { discountAmount: d } : {}),
      makeupTotal: true,
      taxes: impostos(x.it, liquido),
    }
  })
  const totalNota = r2(bruto - desconto)
  // Pagamentos: se não fecham com o total, vai tudo na forma principal
  const pags = v.pagamentos.filter((p) => p.valor > 0)
  const soma = r2(pags.reduce((s, p) => s + p.valor, 0))
  const payments = pags.length && Math.abs(soma - totalNota) < 0.01
    ? pags.map((p) => pagamentoNota(p.forma, p.valor))
    : [pagamentoNota(pags[0]?.forma ?? v.pagamentos[0]?.forma ?? 'dinheiro', totalNota)]
  // 000.000.000-00 (todos os dígitos iguais) = cliente sem documento: NFC-e sai como consumidor não identificado
  const cpfBruto = (v.cpf || '').replace(/\D/g, '')
  const cpf = /^(\d)\1+$/.test(cpfBruto) ? '' : cpfBruto
  return {
    integrationId: v.idIntegracao,
    ...(v.emitidaEm ? { issuedOn: v.emitidaEm } : {}),
    isFinalCustomer: true,
    operationType: 'outgoing',
    destination: 'internal',
    // NFC-e só aceita presencial (1) ou entrega em domicílio (4): "internet" é rejeição 717. Pedido do site com
    // retirada na loja é presencial; com entrega/envio vai em NF-e (montarNfe troca para internet).
    presenceType: 'presence',
    operationNature: 'Venda de Mercadoria',
    sendEmailToCustomer: false,
    ...(v.autorizadosXml?.length ? { authorizedPersons: v.autorizadosXml.slice(0, 10) } : {}),
    ...(v.observacao ? { additionalInformation: v.observacao.slice(0, 2000) } : {}),
    ...(cpf.length === 11 || cpf.length === 14 ? { receiver: { federalTaxNumber: cpf } } : {}),
    items: corpoItens,
    payments,
    total: {
      invoiceAmount: totalNota, productAmount: bruto, ...(desconto > 0 ? { discountAmount: desconto } : {}),
      ...(normal ? { icmsBaseTax: somaBaseIcms, icmsAmount: somaIcms, ...(somaFcp > 0 ? { fcpAmount: somaFcp } : {}), pisAmount: somaPis, cofinsAmount: somaCofins } : {}),
    },
  }
}

// --------------------------------------------------------------- NF-e (modelo 55, cliente com CNPJ)

export interface Destinatario {
  documento: string            // CNPJ (14) ou CPF (11)
  nome: string                 // razão social
  ie?: string | null           // números ou 'ISENTO'
  ieIndicador?: 'contribuinte' | 'isento' | 'nao_contribuinte' | null
  email?: string | null
  telefone?: string | null
  logradouro: string
  numero: string
  complemento?: string | null
  bairro: string
  cep: string
  cidade: string
  uf: string
  cidadeIbge: string
}
export interface VendaNfe extends VendaNfce {
  destinatario: Destinatario
  /** UF de quem emite (ex.: 'BA') — decide se é venda interna ou para outro estado */
  ufEmitente: string
  /** Cliente vai revender/usar na produção? (lojista com IE = sim). Padrão: contribuinte com IE não é consumidor final */
  consumidorFinal?: boolean
  /** Frete cobrado do cliente (pedido do site): vai em vFrete, dividido nos itens, e soma no total da nota */
  frete?: number
  /** Mercadoria sai para entrega/envio por conta da loja (modFrete 0 = CIF) */
  comEntrega?: boolean
  /** A Spedy manda o XML e o PDF para o e-mail do destinatário */
  enviarEmail?: boolean
}

const IND_IE = { contribuinte: 'taxPayer', isento: 'exempt', nao_contribuinte: 'nonTaxPayer' } as const
// Regiões que recebem 7% quando a venda sai do Sul/Sudeste (exceto ES): Norte, Nordeste, Centro-Oeste e ES
const UF_SUL_SUDESTE = ['SP', 'RJ', 'MG', 'PR', 'SC', 'RS']
const ORIGEM_IMPORTADA = [1, 2, 3, 8]

/** CFOP de venda interna (5xxx) → interestadual (6xxx). 5405 (ST já retido) vira 6404. */
export function cfopInterestadual(cfop: number): number {
  if (cfop === 5405) return 6404
  const s = String(cfop)
  return s.startsWith('5') ? Number('6' + s.slice(1)) : cfop
}

/** Alíquota de ICMS em venda para outro estado: 4% importado; 7% do Sul/Sudeste para N/NE/CO/ES; senão 12%. */
export function aliquotaInterestadual(ufOrigem: string, ufDestino: string, origemProduto: number): number {
  if (ORIGEM_IMPORTADA.includes(origemProduto)) return 4
  const o = ufOrigem.toUpperCase(), d = ufDestino.toUpperCase()
  if (UF_SUL_SUDESTE.includes(o) && !UF_SUL_SUDESTE.includes(d)) return 7
  return 12
}

/** Monta o corpo do POST /v1/product-invoices. Lança erro claro se faltar dado do cliente. */
export function montarNfe(v: VendaNfe, pad: PadroesFiscais) {
  const d = v.destinatario
  const doc = (d.documento || '').replace(/\D/g, '')
  const faltam: string[] = []
  if (doc.length !== 14 && doc.length !== 11) faltam.push('CNPJ/CPF')
  if (!d.nome?.trim()) faltam.push('razão social')
  if (!d.logradouro?.trim()) faltam.push('rua')
  if (!d.bairro?.trim()) faltam.push('bairro')
  if ((d.cep || '').replace(/\D/g, '').length !== 8) faltam.push('CEP')
  if (!d.cidade?.trim()) faltam.push('cidade')
  if ((d.uf || '').trim().length !== 2) faltam.push('UF')
  if ((d.cidadeIbge || '').replace(/\D/g, '').length !== 7) faltam.push('código IBGE da cidade')
  if (faltam.length) throw new Error(`Faltam dados do cliente para a NF-e: ${faltam.join(', ')}. Use o "Buscar CNPJ" no cadastro do cliente.`)

  const ieNum = (d.ie || '').replace(/\D/g, '')
  const indicador = d.ieIndicador
    ?? (doc.length === 14 && ieNum ? 'contribuinte' : doc.length === 14 && /isento/i.test(d.ie || '') ? 'isento' : 'nao_contribuinte')
  if (indicador === 'contribuinte' && !ieNum) throw new Error('Cliente marcado como contribuinte de ICMS, mas sem Inscrição Estadual.')
  const ufE = (v.ufEmitente || '').toUpperCase(), ufD = d.uf.toUpperCase()
  if (ufE.length !== 2) throw new Error('UF da loja emitente não configurada.')
  const interestadual = ufE !== ufD
  const consumidorFinal = v.consumidorFinal ?? indicador !== 'contribuinte'
  // Venda para consumidor final não contribuinte em outro estado exige DIFAL (partilha do ICMS) no regime normal: ainda não feito.
  // Simples Nacional não recolhe DIFAL nessa venda (STF, ADI 5469) e a SEFAZ dispensa o grupo ICMSUFDest para CRT 1 (regra 694).
  if (interestadual && indicador === 'nao_contribuinte' && pad.regime === 'normal') {
    throw new Error('Venda para outro estado a não contribuinte (DIFAL) ainda não é emitida pelo sistema. Fale com o contador.')
  }

  const aj: AjustesNota = interestadual
    ? { cfop: (c) => cfopInterestadual(c), icmsRate: (it) => aliquotaInterestadual(ufE, ufD, it.origem ?? pad.origem) }
    : {}
  // FCP é de operação interna; em venda para outro estado não vai
  const base = montarNfce({ ...v, cpf: null, online: v.online }, interestadual ? { ...pad, fcpAliquota: null } : pad, aj)

  // Frete cobrado do cliente: dividido nos itens pelo valor de cada um (o último fecha) e somado ao total.
  // As formas de pagamento da venda já incluem o frete; se não fecharem, vai tudo na forma principal.
  const frete = r2(Math.max(0, Number(v.frete) || 0))
  let items = base.items
  let total: typeof base.total & { freightAmount?: number } = base.total
  let payments = base.payments
  if (frete > 0) {
    // No regime normal o frete entra na base do ICMS: ainda não feito
    if (pad.regime === 'normal') throw new Error('NF-e com frete no regime normal (Lucro Presumido/Real) ainda não é emitida pelo sistema. Fale com o suporte.')
    const soma = items.reduce((s, i) => s + i.totalAmount, 0)
    let resto = frete
    items = items.map((i, k) => {
      const f = k === items.length - 1 ? r2(resto) : r2(soma > 0 ? frete * (i.totalAmount / soma) : 0)
      resto = r2(resto - f)
      return { ...i, freightAmount: f }
    })
    const valorNota = r2(base.total.invoiceAmount + frete)
    total = { ...base.total, freightAmount: frete, invoiceAmount: valorNota }
    const pags = v.pagamentos.filter((p) => p.valor > 0)
    const somaPags = r2(pags.reduce((s, p) => s + p.valor, 0))
    payments = pags.length && Math.abs(somaPags - valorNota) < 0.01
      ? pags.map((p) => pagamentoNota(p.forma, p.valor))
      : [pagamentoNota(pags[0]?.forma ?? v.pagamentos[0]?.forma ?? 'dinheiro', valorNota)]
  }
  return {
    ...base,
    items,
    total,
    payments,
    ...(v.comEntrega != null ? { transport: { freightModality: v.comEntrega ? 'byIssuer' : 'free' } } : {}),
    ...(v.enviarEmail && d.email ? { sendEmailToCustomer: true } : {}),
    presenceType: v.online ? 'internet' : 'presence',
    isFinalCustomer: consumidorFinal,
    destination: interestadual ? 'interstate' : 'internal',
    receiver: {
      name: d.nome.trim().slice(0, 60),
      federalTaxNumber: doc,
      stateTaxNumberIndicator: IND_IE[indicador],
      ...(indicador === 'contribuinte' ? { stateTaxNumber: ieNum } : indicador === 'isento' ? { stateTaxNumber: 'ISENTO' } : {}),
      ...(d.email ? { email: d.email.trim() } : {}),
      ...(d.telefone && d.telefone.replace(/\D/g, '').length >= 10 ? { phoneNumber: d.telefone.replace(/\D/g, '') } : {}),
      address: {
        street: d.logradouro.trim().slice(0, 60),
        number: (d.numero || 'S/N').trim().slice(0, 60),
        ...(d.complemento ? { additionalInformation: d.complemento.trim().slice(0, 60) } : {}),
        district: d.bairro.trim().slice(0, 60),
        postalCode: d.cep.replace(/\D/g, ''),
        city: { code: d.cidadeIbge.replace(/\D/g, ''), name: d.cidade.trim(), state: ufD },
      },
    },
    ...(v.observacao ? { additionalInformation: v.observacao.slice(0, 2000) } : {}),
  }
}

// --------------------------------------------------------------- NFS-e (nota de serviço / mão de obra)

/** Códigos fiscais do serviço da loja. Vêm de uma NFS-e que a loja já emitiu (nada é chutado). */
export interface ConfigNfse {
  /** Item da lista de serviços da LC 116, ex.: "14.01" */
  itemLc116: string | null
  /** Código do serviço na prefeitura */
  codigoMunicipal: string | null
  cnae: string | null
  nbs: string | null
  /** Código de tributação nacional (só no Emissor Nacional) */
  codigoNacional: string | null
  /** Alíquota do ISS em %, ex.: 5 */
  aliquotaIss: number | null
  /** taxationInMunicipality, exemption, immune... (padrão: tributado no município) */
  tributacao: string | null
  /** Indicador da operação do IBS/CBS (cIndOp, Anexo VII da NFS-e), ex.: "050101". Vazio = nota sem o grupo IBS/CBS. */
  indOp?: string | null
}
export interface ServicoNfse {
  idIntegracao: string
  linhas: { descricao: string; quantidade: number; valorUnitario: number }[]
  desconto: number
  tomador?: { documento: string | null; nome: string | null; email?: string | null } | null
  /** Vai no fim da discriminação, ex.: "Veículo: CG 160 placa ABC1D23" */
  observacao?: string | null
}

const brl = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const TRIBUTACOES = ['taxationInMunicipality', 'taxationOutsideMunicipality', 'exemption', 'immune', 'suspendedByCourt', 'suspendedByAdministrativeProcedure', 'exportation', 'nonIncidence']

/** CPF ou CNPJ com dígitos verificadores certos (só números na entrada). */
export function documentoValido(v: string | null | undefined): boolean {
  const d = String(v ?? '').replace(/\D/g, '')
  if (/^(\d)\1+$/.test(d)) return false
  if (d.length === 11) {
    const dv = (n: number) => { let s = 0; for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i); return (s * 10) % 11 % 10 }
    return dv(9) === Number(d[9]) && dv(10) === Number(d[10])
  }
  if (d.length === 14) {
    const dv = (base: string) => { let s = 0, p = base.length - 7; for (const n of base) { s += Number(n) * p--; if (p < 2) p = 9 } const r = s % 11; return r < 2 ? 0 : 11 - r }
    const d1 = dv(d.slice(0, 12)); const d2 = dv(d.slice(0, 12) + d1)
    return d.endsWith(`${d1}${d2}`)
  }
  return false
}

/** O que falta configurar para emitir NFS-e (lista vazia = pronto). */
export function faltaConfigNfse(c: ConfigNfse): string[] {
  const f: string[] = []
  if (!String(c.itemLc116 ?? '').trim()) f.push('item da lista de serviços (LC 116)')
  if (!(Number(c.aliquotaIss) >= 0) || c.aliquotaIss == null) f.push('alíquota do ISS')
  return f
}

/** Monta o corpo do POST /v1/service-invoices. Valor dos serviços cheio + desconto incondicionado destacado na nota;
 *  o ISS é sobre o valor com desconto (o que o cliente pagou). */
export function montarNfse(s: ServicoNfse, c: ConfigNfse) {
  const linhas = s.linhas.filter((l) => l.quantidade > 0 && l.valorUnitario > 0)
  if (!linhas.length) throw new Error('A OS não tem serviço com valor.')
  const falta = faltaConfigNfse(c)
  if (falta.length) throw new Error(`Configure a nota de serviço (Configurações › Nota fiscal): ${falta.join(', ')}.`)
  const bruto = r2(linhas.reduce((t, l) => t + l.quantidade * l.valorUnitario, 0))
  const desconto = Math.min(Math.max(r2(s.desconto || 0), 0), bruto)
  const valor = r2(bruto - desconto)
  if (!(valor > 0)) throw new Error('O serviço ficou sem valor depois do desconto: não sai NFS-e.')
  const texto = [
    ...linhas.map((l) => `${l.quantidade !== 1 ? `${String(l.quantidade).replace('.', ',')} x ` : ''}${l.descricao.replace(/\s+/g, ' ').trim()} - R$ ${brl(r2(l.quantidade * l.valorUnitario))}`),
    ...(desconto > 0 ? [`Desconto: R$ ${brl(desconto)}`] : []),
    ...(s.observacao ? [s.observacao.trim()] : []),
  ].join('\n').slice(0, 2000)
  const aliq = Number(c.aliquotaIss) || 0
  const doc = String(s.tomador?.documento ?? '').replace(/\D/g, '')
  const docOk = (doc.length === 11 || doc.length === 14) && !/^(\d)\1+$/.test(doc)
  const nome = String(s.tomador?.nome ?? '').trim()
  const email = String(s.tomador?.email ?? '').trim()
  const trib = TRIBUTACOES.includes(String(c.tributacao)) ? String(c.tributacao) : 'taxationInMunicipality'
  const so = (v: string | null) => String(v ?? '').trim() || undefined
  const indOp = String(c.indOp ?? '').replace(/\D/g, '')
  return {
    integrationId: s.idIntegracao,
    description: texto,
    sendEmailToCustomer: false,
    federalServiceCode: so(c.itemLc116),
    ...(so(c.codigoMunicipal) ? { cityServiceCode: so(c.codigoMunicipal) } : {}),
    ...(so(c.cnae) ? { cnaeCode: so(c.cnae) } : {}),
    ...(so(c.nbs) ? { nbsCode: so(c.nbs) } : {}),
    ...(so(c.codigoNacional) ? { nationalTaxationCode: so(c.codigoNacional) } : {}),
    taxationType: trib,
    // Reforma Tributária: CST 000 + classificação 000001 (tributação integral); na transição é só informativo.
    // A empresa precisa estar com "campos da Reforma Tributária" ligado na Spedy.
    ...(indOp.length === 6 ? { ibsCbs: { cst: 0, classification: 1, operationIndicatorCode: indOp, isPersonalUse: false } } : {}),
    ...(docOk ? { receiver: { federalTaxNumber: doc, ...(nome ? { name: nome.slice(0, 115) } : {}), ...(/^\S+@\S+\.\S+$/.test(email) ? { email } : {}) } } : {}),
    total: {
      invoiceAmount: bruto,
      ...(desconto > 0 ? { discountUnconditionedAmount: desconto } : {}),
      issBaseTax: valor, issRate: aliq, issAmount: r2(valor * aliq / 100),
      netAmount: valor,
    },
  }
}

// --------------------------------------------------------------- chamadas

/** Erro da Spedy em português legível (ela devolve lista [{message, path}] ou {message}/{errors}). */
export function mensagemErro(status: number, dados: unknown): string {
  if (status === 401 || status === 403) return 'O fornecedor da nota recusou a chave deste CNPJ. Fale com o suporte.'
  const lista = Array.isArray(dados) ? dados
    : (dados as { errors?: unknown })?.errors && Array.isArray((dados as { errors: unknown[] }).errors) ? (dados as { errors: unknown[] }).errors
    : null
  let msg: string
  if (lista) {
    msg = lista.map((e) => {
      const x = e as { message?: string; path?: string | null } | string
      return typeof x === 'string' ? x : `${x.message ?? ''}${x.path ? ` (${x.path})` : ''}`
    }).filter(Boolean).join('; ')
  } else if (typeof dados === 'string') msg = dados
  else msg = (dados as { message?: string; title?: string })?.message || (dados as { title?: string })?.title || JSON.stringify(dados)
  if (status >= 500) return `O fornecedor da nota está fora do ar agora (${status}). Tente de novo em alguns minutos.`
  return `Nota recusada: ${String(msg || 'erro ' + status).slice(0, 500)}`
}

async function chamar(amb: Ambiente, chave: string, metodo: string, caminho: string, corpo?: unknown) {
  const r = await fetch(`${baseUrl(amb)}${caminho}`, {
    method: metodo,
    headers: { 'X-Api-Key': chave, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  })
  const texto = await r.text()
  let dados: unknown = null
  try { dados = texto ? JSON.parse(texto) : null } catch { dados = texto }
  if (!r.ok) throw new Error(mensagemErro(r.status, dados))
  return dados as Record<string, unknown>
}

export interface RetornoNota {
  idFornecedor: string
  status: StatusNota
  numero: number | null
  serie: string | null
  chave: string | null
  protocolo: string | null
  autorizadaEm: string | null
  motivo: string | null
}

/** A Spedy manda o horário de Brasília sem fuso ("2026-11-26T09:18:13"). Sem o fuso, o banco grava como UTC
 *  e a nota aparece 3 horas antes. Data que já tem fuso (Z ou ±hh:mm) fica como veio. */
export function dataBrasilia(s: string | null | undefined): string | null {
  if (!s) return null
  return /(Z|[+-]\d{2}:?\d{2})$/i.test(s.trim()) ? s.trim() : `${s.trim()}-03:00`
}

function lerNota(d: Record<string, unknown>): RetornoNota {
  const auth = (d.authorization ?? {}) as { date?: string; protocol?: string }
  const det = (d.processingDetail ?? {}) as { message?: string; code?: string; status?: string }
  const status = statusSpedy(d.status as string)
  return {
    idFornecedor: String(d.id),
    status,
    numero: Number(d.number) > 0 ? Number(d.number) : null,
    // NFS-e não tem "series": a série é a do RPS/DPS
    serie: d.series != null ? String(d.series) : (d.rps as { series?: unknown } | null)?.series != null ? String((d.rps as { series: unknown }).series) : null,
    chave: (d.accessKey as string) || null,
    protocolo: auth.protocol || null,
    autorizadaEm: status === 'autorizada' ? dataBrasilia(auth.date) : null,
    motivo: motivoNota(status, det),
  }
}

/** Motivo para mostrar: recusa da nota; ou, em nota autorizada, um pedido que falhou depois (ex.: cancelamento recusado). */
export function motivoNota(status: StatusNota, det: { message?: string; code?: string; status?: string }): string | null {
  const texto = det.message ? `${det.code ? det.code + ' - ' : ''}${det.message}` : null
  if (['rejeitada', 'denegada', 'erro'].includes(status)) return texto
  if (status === 'autorizada' && det.status === 'failed' && texto) return `Último pedido recusado pela SEFAZ (a nota continua valendo): ${texto}`
  return null
}

export interface RetornoInutilizacao { idFornecedor: string | null; status: 'processando' | 'inutilizada' | 'rejeitada'; protocolo: string | null; motivo: string | null }

/** Lê a resposta da inutilização (formato não documentado pela Spedy: leitura tolerante). */
export function lerInutilizacao(d: Record<string, unknown> | null): RetornoInutilizacao {
  const st = String(d?.status ?? '').toLowerCase()
  // Formato real (sandbox 25/11): { id, status, protocolNumber, messageCode, messageText }
  const det = (d?.processingDetail ?? {}) as { message?: string; code?: string }
  const codigo = String(d?.messageCode ?? det.code ?? '')
  const texto = String(d?.messageText ?? det.message ?? '').replace(/\s+/g, ' ').trim()
  const status = ['disabled', 'authorized', 'success', 'homologated'].includes(st) || codigo === '102' ? 'inutilizada'
    : ['rejected', 'denied', 'error', 'failed'].includes(st) ? 'rejeitada' : 'processando'
  return {
    idFornecedor: d?.id != null ? String(d.id) : null,
    status,
    protocolo: (d?.protocolNumber as string) || ((d?.authorization as { protocol?: string })?.protocol) || null,
    motivo: texto ? `${codigo ? codigo + ' - ' : ''}${texto}` : null,
  }
}

export interface CertificadoInfo { validade: string | null; titular: string | null; ativo: boolean }

/** Certificado ativo (o de validade mais longa) da lista da Spedy */
export function certificadoAtivo(lista: unknown): CertificadoInfo | null {
  const itens = (Array.isArray(lista) ? lista : []) as { expirationAt?: string; subject?: string; isActive?: boolean }[]
  const ativos = itens.filter((c) => c.isActive !== false).sort((a, b) => String(b.expirationAt).localeCompare(String(a.expirationAt)))
  const c = ativos[0] ?? itens[0]
  return c ? { validade: c.expirationAt ?? null, titular: c.subject ?? null, ativo: c.isActive !== false } : null
}

/** Envia o certificado A1 (multipart). O arquivo e a senha só passam pela memória, nada é guardado. */
async function enviarCertificado(amb: Ambiente, chave: string, empresaId: string, arquivo: Uint8Array, nome: string, senha: string) {
  const form = new FormData()
  form.append('certificateFile', new Blob([new Uint8Array(arquivo)], { type: 'application/x-pkcs12' }), nome)
  form.append('password', senha)
  const r = await fetch(`${baseUrl(amb)}/companies/${empresaId}/certificates`, { method: 'POST', headers: { 'X-Api-Key': chave, Accept: 'application/json' }, body: form })
  const texto = await r.text()
  if (!r.ok) {
    let dados: unknown = texto
    try { dados = JSON.parse(texto) } catch { /* texto puro */ }
    const msg = mensagemErro(r.status, dados).replace(/^Nota recusada: /, '')
    const e = new Error(r.status === 401 || r.status === 403 ? msg : `Certificado recusado: ${msg}`) as Error & { status?: number }
    e.status = r.status
    throw e
  }
}

export const spedy = {
  emitirNfce: async (amb: Ambiente, chave: string, corpo: unknown) => lerNota(await chamar(amb, chave, 'POST', '/consumer-invoices', corpo)),
  consultarNfce: async (amb: Ambiente, chave: string, id: string) => lerNota(await chamar(amb, chave, 'GET', `/consumer-invoices/${id}`)),
  /** Envia evento do emitente (ex.: ECONF) para NFC-e autorizada. Assíncrono: volta 'processando'. */
  eventoNfce: async (amb: Ambiente, chave: string, id: string, corpo: unknown) => lerEvento(await chamar(amb, chave, 'POST', `/consumer-invoices/${id}/events`, corpo)),
  /** Eventos da NFC-e (para saber se o ECONF foi registrado ou rejeitado) */
  eventosNfce: async (amb: Ambiente, chave: string, id: string) => {
    const d = await chamar(amb, chave, 'GET', `/consumer-invoices/${id}/events`) as unknown
    return (Array.isArray(d) ? d : []).map((x) => lerEvento(x as Record<string, unknown>))
  },
  cancelarNfce: async (amb: Ambiente, chave: string, id: string, motivo: string) => {
    await chamar(amb, chave, 'DELETE', `/consumer-invoices/${id}`, { reason: motivo })
  },
  inutilizarNfce: async (amb: Ambiente, chave: string, serie: number, de: number, ate: number, motivo: string) =>
    lerInutilizacao(await chamar(amb, chave, 'POST', '/consumer-invoices/disablements', { series: serie, initialNumber: de, finalNumber: ate, reason: motivo })),
  /** Procura a inutilização na lista (não há GET por id documentado) */
  consultarInutilizacaoNfce: async (amb: Ambiente, chave: string, id: string) => {
    const lista = await chamar(amb, chave, 'GET', '/consumer-invoices/disablements?page=1&pageSize=50')
    const item = ((lista.items ?? []) as Record<string, unknown>[]).find((x) => String(x.id) === id) ?? null
    return item ? lerInutilizacao(item) : null
  },
  enviarCertificado,
  listarCertificados: async (amb: Ambiente, chave: string, empresaId: string) =>
    certificadoAtivo(await chamar(amb, chave, 'GET', `/companies/${empresaId}/certificates`)),
  /** UF da empresa emitente cadastrada na Spedy (ex.: 'BA') */
  ufDaEmpresa: async (amb: Ambiente, chave: string, empresaId: string) => {
    const e = await chamar(amb, chave, 'GET', `/companies/${empresaId}`)
    return String(((e.address as { city?: { state?: string } })?.city?.state) ?? '').toUpperCase()
  },
  emitirNfe: async (amb: Ambiente, chave: string, corpo: unknown) => lerNota(await chamar(amb, chave, 'POST', '/product-invoices', corpo)),
  consultarNfe: async (amb: Ambiente, chave: string, id: string) => lerNota(await chamar(amb, chave, 'GET', `/product-invoices/${id}`)),
  cancelarNfe: async (amb: Ambiente, chave: string, id: string, motivo: string) => {
    await chamar(amb, chave, 'DELETE', `/product-invoices/${id}`, { reason: motivo })
  },
  /** Carta de correção (CC-e): texto de 15 a 1000 letras; não corrige valor, imposto, item nem emitente/destinatário */
  corrigirNfe: async (amb: Ambiente, chave: string, id: string, texto: string) =>
    chamar(amb, chave, 'POST', `/product-invoices/${id}/corrections`, { letter: texto }), // a doc diz 'description', a API exige 'letter' (testado 26/11)
  /** Município, regime e CNAEs do CNPJ emitente cadastrados na Spedy (para saber qual provedor de NFS-e vale) */
  empresaNfse: async (amb: Ambiente, chave: string, empresaId: string) => {
    const e = await chamar(amb, chave, 'GET', `/companies/${empresaId}`)
    const cidade = ((e.address as { city?: { code?: string; name?: string; state?: string } })?.city) ?? {}
    const atividades = (Array.isArray(e.economicActivities) ? e.economicActivities : []) as { code?: string; type?: string }[]
    return {
      cidadeIbge: String(cidade.code ?? '').replace(/\D/g, ''), cidade: cidade.name ?? null, uf: cidade.state ?? null,
      regime: (e.taxRegime as string) ?? null,
      cnaes: atividades.filter((a) => a.code).map((a) => ({ codigo: String(a.code), principal: a.type === 'main' })),
    }
  },
  /** Como a NFS-e está configurada na Spedy. Só o que é seguro mostrar: nada de usuário/senha do provedor. */
  configNfseEmpresa: async (amb: Ambiente, chave: string, empresaId: string) => {
    const s = await chamar(amb, chave, 'GET', `/companies/${empresaId}/settings`)
    const n = (s.serviceInvoice ?? {}) as { series?: string; issueType?: string; nextNumber?: number; environmentType?: string; userName?: string; password?: string }
    return {
      metodo: n.issueType ?? null, serie: n.series ?? null, proximoNumero: n.nextNumber ?? null, ambiente: n.environmentType ?? null,
      temCredencial: !!(n.userName || n.password),
    }
  },
  /** O que a prefeitura exige (consulta pública da Spedy, sem chave): provedores, códigos usados e um exemplo autorizado */
  municipioNfse: async (amb: Ambiente, ibge: string) => {
    const r = await fetch(`${baseUrl(amb)}/service-invoices/cities/${ibge}/settings`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) })
    if (r.status === 404) return null
    if (!r.ok) throw new Error(`Não consegui consultar o município na Spedy (${r.status}).`)
    return await r.json() as Record<string, unknown>
  },
  emitirNfse: async (amb: Ambiente, chave: string, corpo: unknown) => lerNota(await chamar(amb, chave, 'POST', '/service-invoices', corpo)),
  consultarNfse: async (amb: Ambiente, chave: string, id: string) => lerNota(await chamar(amb, chave, 'GET', `/service-invoices/${id}`)),
  cancelarNfse: async (amb: Ambiente, chave: string, id: string, motivo: string) => {
    await chamar(amb, chave, 'DELETE', `/service-invoices/${id}`, { reason: motivo })
  },
  /** Link público do XML (não precisa de chave) */
  urlXml: (amb: Ambiente, modelo: 'nfce' | 'nfe' | 'nfse', id: string) =>
    `${baseUrl(amb)}/${modelo === 'nfe' ? 'product-invoices' : modelo === 'nfse' ? 'service-invoices' : 'consumer-invoices'}/${id}/xml`,
  urlPdfNfce: (amb: Ambiente, id: string) => `${baseUrl(amb)}/consumer-invoices/${id}/pdf`,
  urlXmlNfce: (amb: Ambiente, id: string) => `${baseUrl(amb)}/consumer-invoices/${id}/xml`,
}
