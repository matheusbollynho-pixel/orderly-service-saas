// Nota fiscal do FIADO: sai quando o dinheiro entra, não quando a venda vai para o fiado.
// Cada pagamento recebido libera crédito de PEÇAS (serviço e juros não entram na NFC-e). A nota leva os itens
// que cabem INTEIROS nesse crédito (por unidade, quando a quantidade é inteira) e as formas de pagamento que
// pagaram aquele valor, na ordem em que entraram. O que sobra fica de crédito para a próxima nota.
// Sem nada de Deno: testado no vitest.

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100

export interface ItemFiadoNota {
  chave: string              // id estável do item (item da venda, material da OS, posição no fiado avulso)
  descricao: string
  quantidade: number
  valorUnitario: number      // preço cheio (vai na nota)
  liquidoUnitario: number    // já com a parte do desconto da venda/OS (é o que o cliente paga)
  productId: string | null
}

export interface PagamentoFiadoNota {
  ref: string                // id do pagamento (fiado_payments, payments da OS ou forma da venda)
  forma: string
  valor: number
  conta: 'pecas' | 'servicos' | null   // conta Asaas em que entrou (null = por fora: abate primeiro das peças)
  quando: string             // ISO, para a ordem de entrada
}

/** Nota do fiado já emitida (ou em andamento): o que ela consumiu. */
export interface NotaFiadoFeita {
  itens: { chave: string; quantidade: number }[]
  pagamentos: { ref: string; valor: number }[]
}

export interface NotaFiadoMontada {
  itens: { chave: string; descricao: string; quantidade: number; valorUnitario: number; productId: string | null }[]
  desconto: number
  valor: number
  pagamentos: { ref: string; forma: string; valor: number }[]
}

export interface ResultadoNotaFiado {
  nota: NotaFiadoMontada | null
  /** Crédito de peças (já filtrado pelas formas) ainda sem nota, depois desta nota */
  sobra: number
  /** Quanto o cliente ainda precisa pagar (além da sobra) para fechar o próximo item, os 2 próximos, os 3 próximos */
  proximos: number[]
  /** Itens de peça que ainda não estão em nota (depois desta nota) */
  pendentes: { descricao: string; quantidade: number; valor: number }[]
}

/** Forma gravada → códigos da configuração de nota automática ('cartao' antigo vale crédito e débito). */
export function formaNormalizada(f: string): string[] {
  const s = (f || '').toLowerCase()
  if (/credito|crédito/.test(s)) return ['cartao_credito']
  if (/debito|débito/.test(s)) return ['cartao_debito']
  if (/^cart(a|ã)o$/.test(s)) return ['cartao_credito', 'cartao_debito']
  return [s]
}

/**
 * Quanto de cada pagamento é de PEÇAS. Pela ordem de entrada: o que entrou na conta Asaas de peças é peça;
 * o da conta de serviços não é; o que entrou por fora abate primeiro das peças até fechar o valor delas.
 */
export function parteDePecas(pagamentos: PagamentoFiadoNota[], totalPecas: number) {
  let falta = Math.max(r2(totalPecas), 0)
  return [...pagamentos].sort((a, b) => a.quando.localeCompare(b.quando)).map((p) => {
    const v = Math.max(r2(p.valor), 0)
    let pecas = 0
    if (p.conta === 'pecas') pecas = v
    else if (p.conta == null) pecas = Math.min(v, falta)
    falta = Math.max(r2(falta - pecas), 0)
    return { ref: p.ref, forma: p.forma, quando: p.quando, pecas: r2(pecas) }
  })
}

const inteiro = (q: number) => Math.abs(q - Math.round(q)) < 1e-9

/**
 * Quantas unidades de cada item entram na nota: a combinação que chega mais perto do crédito sem passar
 * (ex.: crédito 50 com itens de 40 e 50 → o de 50, sem sobrar 10). Quantidade quebrada (1,5 L) só entra inteira.
 * Venda muito grande: cai no "maior primeiro", que é rápido.
 */
function escolherUnidades(itens: { falta: number; liquido: number }[], credito: number): number[] {
  const unidades: { k: number; q: number; c: number }[] = []
  itens.forEach((x, k) => {
    if (inteiro(x.falta)) for (let n = 0; n < Math.round(x.falta); n++) unidades.push({ k, q: 1, c: Math.round(x.liquido * 100) })
    else unidades.push({ k, q: x.falta, c: Math.round(x.falta * x.liquido * 100) })
  })
  const C = Math.round(credito * 100)
  const out = itens.map(() => 0)
  const usaveis = unidades.filter((u) => u.c > 0 && u.c <= C)
  if (!usaveis.length) return out
  if (usaveis.length > 200 || C > 2_000_000) {
    let resta = C
    for (const u of [...usaveis].sort((a, b) => b.c - a.c)) if (u.c <= resta) { out[u.k] += u.q; resta -= u.c }
    return out
  }
  // Mochila 0/1 em centavos: de[s] = unidade que chegou primeiro na soma s (reconstrói voltando)
  const de = new Int32Array(C + 1).fill(-1)
  const alcanca = new Uint8Array(C + 1)
  alcanca[0] = 1
  usaveis.forEach((u, j) => {
    for (let s = C; s >= u.c; s--) if (!alcanca[s] && alcanca[s - u.c]) { alcanca[s] = 1; de[s] = j }
  })
  let s = C
  while (s > 0 && !alcanca[s]) s--
  while (s > 0) { const u = usaveis[de[s]]; out[u.k] += u.q; s -= u.c }
  return out.map((q) => r2(q))
}

/**
 * Monta a próxima nota do fiado. `formas` = só o dinheiro dessas formas vira nota (regra da loja);
 * null = todas (botão manual).
 */
export function montarNotaFiado(p: {
  itens: ItemFiadoNota[]
  pagamentos: PagamentoFiadoNota[]
  notas: NotaFiadoFeita[]
  formas: string[] | null
}): ResultadoNotaFiado {
  const totalPecas = r2(p.itens.reduce((s, i) => s + i.quantidade * i.liquidoUnitario, 0))

  // Crédito por pagamento: parte de peças menos o que notas anteriores já usaram
  const usado = new Map<string, number>()
  const jaNotado = new Map<string, number>()
  for (const n of p.notas) {
    for (const x of n.pagamentos) usado.set(x.ref, r2((usado.get(x.ref) ?? 0) + x.valor))
    for (const x of n.itens) jaNotado.set(x.chave, (jaNotado.get(x.chave) ?? 0) + x.quantidade)
  }
  const vale = (forma: string) => p.formas == null || formaNormalizada(forma).some((f) => p.formas!.includes(f))
  const credito = parteDePecas(p.pagamentos, totalPecas)
    .map((x) => ({ ...x, livre: Math.max(r2(x.pecas - (usado.get(x.ref) ?? 0)), 0) }))
    .filter((x) => x.livre > 0 && vale(x.forma))
  let saldo = r2(credito.reduce((s, x) => s + x.livre, 0))

  // Itens que ainda faltam (quantidade sem nota)
  const restantes = p.itens
    .map((i) => ({ i, falta: Math.max(i.quantidade - (jaNotado.get(i.chave) ?? 0), 0) }))
    .filter((x) => x.falta > 1e-9 && x.i.liquidoUnitario > 0)

  // Itens inteiros (por unidade quando a quantidade é inteira) que mais aproveitam o crédito
  const qtd = escolherUnidades(restantes.map((x) => ({ falta: x.falta, liquido: x.i.liquidoUnitario })), saldo)
  const escolhidos: { i: ItemFiadoNota; q: number }[] = []
  restantes.forEach((x, k) => {
    if (!(qtd[k] > 0)) return
    escolhidos.push({ i: x.i, q: qtd[k] })
    saldo = r2(saldo - qtd[k] * x.i.liquidoUnitario)
    x.falta = r2(x.falta - qtd[k])
  })

  let nota: NotaFiadoMontada | null = null
  if (escolhidos.length) {
    const bruto = r2(escolhidos.reduce((s, x) => s + x.q * x.i.valorUnitario, 0))
    const liquido = r2(escolhidos.reduce((s, x) => s + x.q * x.i.liquidoUnitario, 0))
    // Mesma conta que a nota faz (bruto - desconto), para as formas fecharem com o total no centavo
    const valor = r2(bruto - r2(bruto - liquido))
    // Formas: consome os pagamentos na ordem em que entraram
    let resto = valor
    const pagamentos: NotaFiadoMontada['pagamentos'] = []
    for (const c of credito) {
      if (resto <= 0) break
      const v = r2(Math.min(c.livre, resto))
      if (v > 0) pagamentos.push({ ref: c.ref, forma: c.forma, valor: v })
      resto = r2(resto - v)
    }
    // Arredondamento (centavo): o último pagamento fecha a conta
    if (resto > 0 && resto <= 0.02 && pagamentos.length) pagamentos[pagamentos.length - 1].valor = r2(pagamentos[pagamentos.length - 1].valor + resto)
    nota = {
      itens: escolhidos.map((x) => ({ chave: x.i.chave, descricao: x.i.descricao, quantidade: x.q, valorUnitario: x.i.valorUnitario, productId: x.i.productId })),
      desconto: r2(bruto - liquido),
      valor,
      pagamentos,
    }
  }

  // Sugestões: quanto falta pagar para fechar os próximos itens (unidade a unidade), descontada a sobra
  const proximos: number[] = []
  let acumulado = 0
  for (const x of restantes) {
    const unidades = inteiro(x.falta) ? Array(Math.round(x.falta)).fill(x.i.liquidoUnitario) : x.falta > 1e-9 ? [x.falta * x.i.liquidoUnitario] : []
    for (const u of unidades) {
      if (proximos.length >= 3) break
      acumulado = r2(acumulado + u)
      const precisa = r2(acumulado - saldo)
      if (precisa > 0 && !proximos.includes(precisa)) proximos.push(precisa)
    }
  }
  const pendentes = restantes.filter((x) => x.falta > 1e-9)
    .map((x) => ({ descricao: x.i.descricao, quantidade: r2(x.falta), valor: r2(x.falta * x.i.liquidoUnitario) }))

  return { nota, sobra: saldo, proximos, pendentes }
}

/**
 * Nota do fiado NA VENDA (loja marcou "Fiado (crediário)" na nota automática): o ICMS nasce na saída da mercadoria,
 * então sai uma nota só com TODAS as peças que ainda não têm nota, no valor todo. Formas: o que já foi pago de peças
 * (entrada), na ordem, e o resto como 'fiado' (vai para a SEFAZ como Pagamento posterior, tPag 91 — IT 2024.002).
 * Depois dela os pagamentos do fiado não geram nota: cada um é informado nessa nota pelo evento de conciliação
 * financeira (ECONF), ver recebimentosDoCrediario.
 */
export function montarNotaFiadoVenda(p: {
  fiadoId: string
  itens: ItemFiadoNota[]
  pagamentos: PagamentoFiadoNota[]
  notas: NotaFiadoFeita[]
}): NotaFiadoMontada | null {
  const totalPecas = r2(p.itens.reduce((s, i) => s + i.quantidade * i.liquidoUnitario, 0))
  const usado = new Map<string, number>()
  const jaNotado = new Map<string, number>()
  for (const n of p.notas) {
    for (const x of n.pagamentos) usado.set(x.ref, r2((usado.get(x.ref) ?? 0) + x.valor))
    for (const x of n.itens) jaNotado.set(x.chave, (jaNotado.get(x.chave) ?? 0) + x.quantidade)
  }
  const escolhidos = p.itens
    .map((i) => ({ i, q: r2(Math.max(i.quantidade - (jaNotado.get(i.chave) ?? 0), 0)) }))
    .filter((x) => x.q > 1e-9 && x.i.liquidoUnitario > 0)
  if (!escolhidos.length) return null
  const bruto = r2(escolhidos.reduce((s, x) => s + x.q * x.i.valorUnitario, 0))
  const liquido = r2(escolhidos.reduce((s, x) => s + x.q * x.i.liquidoUnitario, 0))
  const valor = r2(bruto - r2(bruto - liquido))
  // Entrada já paga (parte de peças, todas as formas), na ordem; o que falta é o crediário
  let resto = valor
  const pagamentos: NotaFiadoMontada['pagamentos'] = []
  for (const c of parteDePecas(p.pagamentos, totalPecas)) {
    if (resto <= 0) break
    const v = r2(Math.min(Math.max(r2(c.pecas - (usado.get(c.ref) ?? 0)), 0), resto))
    if (v > 0) pagamentos.push({ ref: c.ref, forma: c.forma, valor: v })
    resto = r2(resto - v)
  }
  if (resto > 0) pagamentos.push({ ref: `fiado:${p.fiadoId}`, forma: 'fiado', valor: resto })
  return {
    itens: escolhidos.map((x) => ({ chave: x.i.chave, descricao: x.i.descricao, quantidade: x.q, valorUnitario: x.i.valorUnitario, productId: x.i.productId })),
    desconto: r2(bruto - liquido),
    valor,
    pagamentos,
  }
}

/**
 * Recebimentos do fiado a informar (ECONF) na nota da venda, que levou o resto como Pagamento posterior.
 * Só a parte de PEÇAS de cada pagamento (a mão de obra não está nesta nota), na ordem de entrada, sem passar do
 * valor que ficou para depois. Pagamento que já entrou na própria nota (entrada) ou que já foi informado fica de fora.
 */
export function recebimentosDoCrediario(p: {
  itens: ItemFiadoNota[]
  pagamentos: PagamentoFiadoNota[]
  notaVenda: { pagamentos: { ref: string; forma: string; valor: number }[] }
  informados: { ref: string; valor: number }[]
}): { ref: string; forma: string; valor: number; quando: string }[] {
  const posterior = r2(p.notaVenda.pagamentos.filter((x) => x.forma === 'fiado').reduce((s, x) => s + (Number(x.valor) || 0), 0))
  let falta = r2(posterior - p.informados.reduce((s, x) => s + (Number(x.valor) || 0), 0))
  if (falta <= 0) return []
  const naNota = new Map<string, number>()
  for (const x of p.notaVenda.pagamentos) naNota.set(x.ref, r2((naNota.get(x.ref) ?? 0) + (Number(x.valor) || 0)))
  const jaInformado = new Set(p.informados.map((x) => x.ref))
  const totalPecas = r2(p.itens.reduce((s, i) => s + i.quantidade * i.liquidoUnitario, 0))
  const saida: { ref: string; forma: string; valor: number; quando: string }[] = []
  for (const c of parteDePecas(p.pagamentos, totalPecas)) {
    if (falta <= 0) break
    if (jaInformado.has(c.ref)) continue
    const v = r2(Math.min(Math.max(r2(c.pecas - (naNota.get(c.ref) ?? 0)), 0), falta))
    if (v > 0) saida.push({ ref: c.ref, forma: c.forma, valor: v, quando: c.quando })
    falta = r2(falta - v)
  }
  return saida
}

/** Desconto da venda/OS espalhado nos itens de peça pelo peso de cada um: preço líquido por unidade. */
export function liquidoPorUnidade(valorUnitario: number, descontoTotal: number, brutoTotal: number): number {
  if (!(brutoTotal > 0) || !(descontoTotal > 0)) return valorUnitario
  return valorUnitario * (1 - Math.min(descontoTotal / brutoTotal, 1))
}
