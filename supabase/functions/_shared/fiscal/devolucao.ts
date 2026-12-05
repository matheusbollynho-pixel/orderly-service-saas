// NF-e de DEVOLUÇÃO de venda (entrada, finalidade 4). Quando o cliente devolve (arrependimento de 7 dias,
// defeito, troca), a loja emite uma NF-e de entrada que referencia a nota da venda (NF-e ou NFC-e).
// Os itens, NCM, CFOP e impostos saem do XML AUTORIZADO da nota original (público na Spedy), para a
// devolução espelhar a venda: mesmo item, mesmo valor unitário, desconto e frete proporcionais.
// Sem nada de Deno (só texto), para dar para testar no vitest.

export interface ImpostoLido {
  origem: number
  csosn: string | null
  cst: string | null
}
export interface ItemLido {
  nItem: number
  codigo: string
  gtin: string | null
  descricao: string
  ncm: string
  cest: string | null
  cfop: number
  unidade: string
  quantidade: number
  valorUnitario: number
  valorProdutos: number
  desconto: number
  frete: number
  outros: number
  icms: ImpostoLido
}
export interface DestLido {
  documento: string
  nome: string
  logradouro: string
  numero: string
  complemento: string | null
  bairro: string
  cidadeIbge: string
  cidade: string
  uf: string
  cep: string
  email: string | null
}
export interface NotaLida {
  chave: string
  modelo: 55 | 65
  serie: string
  numero: number
  emitidaEm: string
  ufEmitente: string
  crt: number
  /** Venda para outro estado (idDest = 2)? */
  interestadual: boolean
  dest: DestLido | null
  /** Só o CPF/CNPJ, quando a nota (NFC-e) não tem endereço do cliente */
  docConsumidor: string | null
  itens: ItemLido[]
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const texto = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ENT[e]).trim()
const tag = (x: string, nome: string): string | null => {
  const m = x.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([^<]*)</${nome}>`))
  return m ? texto(m[1]) : null
}
const bloco = (x: string, nome: string): string | null => {
  const m = x.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`))
  return m ? m[1] : null
}
const n = (v: string | null) => (v == null || v === '' ? 0 : Number(v))
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

/** Lê o XML autorizado (nfeProc) de uma NF-e ou NFC-e. Lança erro claro se não for uma nota válida. */
export function lerXmlNota(xml: string): NotaLida {
  const inf = bloco(xml, 'infNFe')
  if (!inf) throw new Error('Não consegui ler o XML da nota original.')
  const id = xml.match(/<infNFe[^>]*\sId="NFe(\d{44})"/)?.[1] ?? tag(xml, 'chNFe')
  if (!id || id.length !== 44) throw new Error('XML da nota original sem chave de acesso.')
  const ide = bloco(inf, 'ide') ?? ''
  const emit = bloco(inf, 'emit') ?? ''
  const enderEmit = bloco(emit, 'enderEmit') ?? ''
  const destB = bloco(inf, 'dest')
  let dest: DestLido | null = null
  let docConsumidor: string | null = null
  if (destB) {
    docConsumidor = tag(destB, 'CPF') ?? tag(destB, 'CNPJ')
    const end = bloco(destB, 'enderDest')
    if (end && docConsumidor) {
      dest = {
        documento: docConsumidor,
        nome: tag(destB, 'xNome') ?? '',
        logradouro: tag(end, 'xLgr') ?? '',
        numero: tag(end, 'nro') ?? 'S/N',
        complemento: tag(end, 'xCpl'),
        bairro: tag(end, 'xBairro') ?? '',
        cidadeIbge: tag(end, 'cMun') ?? '',
        cidade: tag(end, 'xMun') ?? '',
        uf: (tag(end, 'UF') ?? '').toUpperCase(),
        cep: tag(end, 'CEP') ?? '',
        email: tag(destB, 'email'),
      }
    }
  }
  const itens: ItemLido[] = []
  for (const m of inf.matchAll(/<det\s+nItem="(\d+)"[^>]*>([\s\S]*?)<\/det>/g)) {
    const prod = bloco(m[2], 'prod') ?? ''
    const icmsB = bloco(m[2], 'ICMS') ?? ''
    const ean = tag(prod, 'cEAN')
    itens.push({
      nItem: Number(m[1]),
      codigo: tag(prod, 'cProd') ?? '',
      gtin: ean && /^\d+$/.test(ean) ? ean : null,
      descricao: tag(prod, 'xProd') ?? 'ITEM',
      ncm: tag(prod, 'NCM') ?? '',
      cest: tag(prod, 'CEST'),
      cfop: n(tag(prod, 'CFOP')),
      unidade: tag(prod, 'uCom') ?? 'UN',
      quantidade: n(tag(prod, 'qCom')),
      valorUnitario: n(tag(prod, 'vUnCom')),
      valorProdutos: n(tag(prod, 'vProd')),
      desconto: n(tag(prod, 'vDesc')),
      frete: n(tag(prod, 'vFrete')),
      outros: n(tag(prod, 'vOutro')),
      icms: { origem: n(tag(icmsB, 'orig')), csosn: tag(icmsB, 'CSOSN'), cst: tag(icmsB, 'CST') },
    })
  }
  if (!itens.length) throw new Error('A nota original não tem itens no XML.')
  return {
    chave: id,
    modelo: tag(ide, 'mod') === '65' ? 65 : 55,
    serie: tag(ide, 'serie') ?? '',
    numero: n(tag(ide, 'nNF')),
    emitidaEm: tag(ide, 'dhEmi') ?? '',
    ufEmitente: (tag(enderEmit, 'UF') ?? '').toUpperCase(),
    crt: n(tag(emit, 'CRT')),
    interestadual: tag(ide, 'idDest') === '2',
    dest,
    docConsumidor,
    itens,
  }
}

// CFOP da venda → CFOP da devolução (entrada). 5xxx volta como 1xxx (mesmo estado), 6xxx como 2xxx.
const CFOP_DEVOLUCAO: Record<number, number> = {
  5101: 1201, 5102: 1202, 5103: 1203, 5104: 1204, 5401: 1410, 5403: 1411, 5405: 1411,
  6101: 2201, 6102: 2202, 6103: 2203, 6104: 2204, 6107: 2201, 6108: 2202, 6401: 2410, 6403: 2411, 6404: 2411,
}
export function cfopDevolucao(cfopVenda: number): number | null {
  return CFOP_DEVOLUCAO[cfopVenda] ?? null
}

export interface ItemDevolver { nItem: number; quantidade: number }
export interface DestDevolucao {
  documento: string; nome: string; logradouro: string; numero: string; complemento?: string | null
  bairro: string; cep: string; cidade: string; uf: string; cidadeIbge: string; email?: string | null; telefone?: string | null
}
export interface Devolucao {
  idIntegracao: string
  emitidaEm: string
  nota: NotaLida
  itens: ItemDevolver[]
  /** Quanto de cada item (nItem) já foi devolvido em outras notas de devolução vivas */
  jaDevolvido?: Record<number, number>
  destinatario: DestDevolucao
  /** Devolve também o frete da venda, proporcional (arrependimento: o cliente recebe tudo de volta) */
  comFrete?: boolean
  motivo?: string | null
  autorizadosXml?: string[]
}

const IND_IE_NAO_CONTRIBUINTE = 'nonTaxPayer'

/** Monta o corpo do POST /v1/product-invoices da NF-e de devolução. Lança erro claro se algo não fecha. */
export function montarDevolucao(d: Devolucao) {
  const { nota } = d
  if (nota.crt !== 1 && nota.crt !== 4) {
    throw new Error('Nota de devolução no regime normal (Lucro Presumido/Real) ainda não é emitida pelo sistema. Fale com o suporte.')
  }
  const escolhidos = d.itens.filter((i) => Number(i.quantidade) > 0)
  if (!escolhidos.length) throw new Error('Escolha pelo menos um item e a quantidade que voltou.')

  const dest = d.destinatario
  const doc = String(dest.documento ?? '').replace(/\D/g, '')
  const faltam: string[] = []
  if (doc.length !== 11 && doc.length !== 14) faltam.push('CPF/CNPJ')
  if (!dest.nome?.trim()) faltam.push('nome')
  if (!dest.logradouro?.trim()) faltam.push('rua')
  if (!dest.bairro?.trim()) faltam.push('bairro')
  if (String(dest.cep ?? '').replace(/\D/g, '').length !== 8) faltam.push('CEP')
  if (!dest.cidade?.trim()) faltam.push('cidade')
  if (String(dest.uf ?? '').trim().length !== 2) faltam.push('UF')
  if (String(dest.cidadeIbge ?? '').replace(/\D/g, '').length !== 7) faltam.push('código IBGE da cidade')
  if (faltam.length) throw new Error(`Faltam dados de quem devolveu: ${faltam.join(', ')}.`)
  const ufDest = dest.uf.trim().toUpperCase()
  const interestadual = ufDest !== nota.ufEmitente
  // A devolução segue a venda: venda interna (5xxx) volta como 1xxx; para outro estado (6xxx), como 2xxx
  if (interestadual !== nota.interestadual) {
    throw new Error(nota.interestadual
      ? `A venda foi para outro estado, mas o endereço de quem devolveu está em ${ufDest}. Confira o endereço (tem que ser o mesmo da venda).`
      : `A venda foi dentro do estado (${nota.ufEmitente}), mas o endereço de quem devolveu está em ${ufDest}. Confira o endereço.`)
  }

  const porItem = new Map(nota.itens.map((i) => [i.nItem, i]))
  let bruto = 0, desconto = 0, frete = 0, outros = 0
  const items = escolhidos.map((e) => {
    const o = porItem.get(Number(e.nItem))
    if (!o) throw new Error(`O item ${e.nItem} não existe na nota original.`)
    const ja = Number(d.jaDevolvido?.[o.nItem] ?? 0)
    const resta = Math.round((o.quantidade - ja) * 10000) / 10000
    const q = Number(e.quantidade)
    if (q > resta + 0.00005) {
      throw new Error(resta > 0
        ? `${o.descricao}: só dá para devolver ${resta} (vendido ${o.quantidade}${ja > 0 ? `, já devolvido ${ja}` : ''}).`
        : `${o.descricao} já foi devolvido inteiro.`)
    }
    const cfop = cfopDevolucao(o.cfop)
    if (!cfop) throw new Error(`Não sei a devolução do CFOP ${o.cfop} (${o.descricao}). Fale com o suporte.`)
    // Item inteiro (o que falta todo de uma vez): os valores exatos da venda menos o que já voltou; parte: proporcional
    const fracao = o.quantidade > 0 ? q / o.quantidade : 0
    const fecha = Math.abs(q - resta) < 0.00005
    const fracaoJa = o.quantidade > 0 ? ja / o.quantidade : 0
    const parte = (v: number) => (fecha ? r2(v - r2(v * fracaoJa)) : r2(v * fracao))
    const total = fecha && ja === 0 ? r2(o.valorProdutos) : r2(q * o.valorUnitario)
    const vDesc = parte(o.desconto)
    const vFrete = d.comFrete ? parte(o.frete) : 0
    const vOutro = parte(o.outros)
    bruto = r2(bruto + total); desconto = r2(desconto + vDesc); frete = r2(frete + vFrete); outros = r2(outros + vOutro)
    const csosn = Number(String(o.icms.csosn ?? '102').replace(/\D/g, '')) || 102
    return {
      code: o.codigo.slice(0, 60) || 'ITEM',
      ...(o.gtin ? { gtinCode: o.gtin } : {}),
      description: o.descricao.slice(0, 120),
      ncm: o.ncm,
      ...(o.cest ? { cest: o.cest } : {}),
      cfop,
      unit: o.unidade.slice(0, 6),
      quantity: q,
      unitAmount: o.valorUnitario,
      totalAmount: total,
      unitTax: o.unidade.slice(0, 6),
      quantityTax: q,
      unitTaxAmount: o.valorUnitario,
      ...(vDesc > 0 ? { discountAmount: vDesc } : {}),
      ...(vFrete > 0 ? { freightAmount: vFrete } : {}),
      ...(vOutro > 0 ? { othersAmount: vOutro } : {}),
      makeupTotal: true,
      // Grupo DFeReferenciado: chave e número do item na nota de origem (obrigatório na devolução, NT 2025.002-RTC)
      sourceDocument: { accessKey: nota.chave, itemNumber: o.nItem },
      // Simples: espelha o CSOSN da venda. PIS/COFINS 99 (outras operações; o 49 da venda é "outras SAÍDAS")
      taxes: { icms: { origin: o.icms.origem, csosn }, pis: { cst: 99 }, cofins: { cst: 99 } },
    }
  })
  const valorNota = r2(bruto - desconto + frete + outros)
  if (!(valorNota > 0)) throw new Error('O valor da devolução ficou zerado.')

  const dataVenda = nota.emitidaEm ? nota.emitidaEm.slice(0, 10).split('-').reverse().join('/') : ''
  const nomeNota = nota.modelo === 65 ? 'NFC-e' : 'NF-e'
  const obs = [
    `Devolucao referente a ${nomeNota} n. ${nota.numero} serie ${nota.serie}${dataVenda ? ` de ${dataVenda}` : ''}, chave ${nota.chave}.`,
    d.motivo?.trim() ? `Motivo: ${d.motivo.trim()}.` : '',
  ].filter(Boolean).join(' ')

  return {
    integrationId: d.idIntegracao,
    effectiveDate: d.emitidaEm,
    operationType: 'incoming',
    purposeType: 'devolution',
    operationNature: 'Devolucao de venda',
    destination: interestadual ? 'interstate' : 'internal',
    presenceType: 'none',
    isFinalCustomer: true,
    sendEmailToCustomer: false,
    ...(d.autorizadosXml?.length ? { authorizedPersons: d.autorizadosXml.slice(0, 10) } : {}),
    receiver: {
      name: dest.nome.trim().slice(0, 60),
      federalTaxNumber: doc,
      stateTaxNumberIndicator: IND_IE_NAO_CONTRIBUINTE,
      ...(dest.email ? { email: dest.email.trim() } : {}),
      ...(dest.telefone && dest.telefone.replace(/\D/g, '').length >= 10 ? { phoneNumber: dest.telefone.replace(/\D/g, '') } : {}),
      address: {
        street: dest.logradouro.trim().slice(0, 60),
        number: (dest.numero || 'S/N').trim().slice(0, 60),
        ...(dest.complemento ? { additionalInformation: dest.complemento.trim().slice(0, 60) } : {}),
        district: dest.bairro.trim().slice(0, 60),
        postalCode: dest.cep.replace(/\D/g, ''),
        city: { code: dest.cidadeIbge.replace(/\D/g, ''), name: dest.cidade.trim(), state: ufDest },
      },
    },
    items,
    referencedDocuments: [{ accessKey: nota.chave }],
    // Devolução não tem pagamento na nota (tPag 90); o dinheiro volta pelo "Devolver item" da venda
    payments: [{ method: 'noPayment', amount: 0 }],
    // Frete da volta por conta da loja (destinatário da mercadoria nesta nota de entrada)
    transport: { freightModality: frete > 0 ? 'byReceiver' : 'free' },
    total: {
      invoiceAmount: valorNota, productAmount: bruto,
      ...(desconto > 0 ? { discountAmount: desconto } : {}),
      ...(frete > 0 ? { freightAmount: frete } : {}),
      ...(outros > 0 ? { othersAmount: outros } : {}),
    },
    additionalInformation: obs.slice(0, 2000),
  }
}

/** Quantidades já devolvidas por item, somando as notas de devolução vivas (devolucao_itens = [{n_item, quantidade}]). */
export function somarDevolvidos(notas: { devolucao_itens: unknown }[]): Record<number, number> {
  const out: Record<number, number> = {}
  for (const nt of notas) {
    for (const i of (Array.isArray(nt.devolucao_itens) ? nt.devolucao_itens : []) as { n_item: number; quantidade: number }[]) {
      out[Number(i.n_item)] = Math.round(((out[Number(i.n_item)] ?? 0) + Number(i.quantidade || 0)) * 10000) / 10000
    }
  }
  return out
}
