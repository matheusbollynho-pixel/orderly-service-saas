// OS → itens da nota de VENDA (NFC-e / NF-e): só as PEÇAS. Mão de obra vai na nota de serviço (NFS-e), à parte.
// Sem nada de Deno: testado no vitest.

export interface MaterialOs { descricao: string | null; quantidade: string | number | null; valor: number | string | null; is_service: boolean | null; product_id: string | null }
export interface PagamentoOs { method: string | null; amount: number | string | null; discount_amount: number | string | null }

const r2 = (v: number) => Math.round(v * 100) / 100

/** Descrição como a loja conferiu (espaços juntados). A memória do banco normaliza o resto (acento, maiúscula). */
export const descricaoLimpa = (t: unknown) => String(t ?? '').replace(/\s+/g, ' ').trim()

/**
 * Linhas digitadas à mão (sem produto) que a loja marcou: 'servico' passa a contar como serviço (is_service) e
 * 'fora' sai da lista. Produto do estoque não muda. `tipos`: descrição limpa → tipo.
 */
export function aplicarTipos<T extends { product_id?: string | null; is_service?: boolean | null }>(
  linhas: T[], tipos: Map<string, string>, desc: (l: T) => unknown,
): T[] {
  if (!tipos.size) return linhas
  const tipo = (l: T) => (l.product_id ? undefined : tipos.get(descricaoLimpa(desc(l))))
  return linhas.filter((l) => tipo(l) !== 'fora').map((l) => (tipo(l) === 'servico' ? { ...l, is_service: true } : l))
}

/** "2", "1,5", "2 un", "0.5 lt" → número (texto livre da OS). */
export function qtdDoTexto(t: string | number | null | undefined): number {
  if (typeof t === 'number') return t
  const m = String(t ?? '').trim().replace(',', '.').match(/^-?(?:\d+(?:\.\d*)?|\.\d+)/)
  return m ? Number(m[0]) : 0
}

/**
 * Peças da OS e a parte do desconto que cabe a elas (o desconto da OS é dividido entre peças e serviço
 * pelo peso de cada um — mesma regra do relatório de notas de serviço).
 */
export function pecasDaOs(materiais: MaterialOs[], pagamentos: PagamentoOs[]) {
  const linhas = materiais.map((m) => ({ m, qtd: qtdDoTexto(m.quantidade), unit: Number(m.valor) || 0 }))
    .filter((x) => x.qtd > 0 && x.unit > 0)
  const total = r2(linhas.reduce((s, x) => s + x.qtd * x.unit, 0))
  const pecas = linhas.filter((x) => !x.m.is_service)
  const brutoPecas = r2(pecas.reduce((s, x) => s + x.qtd * x.unit, 0))
  const desconto = r2(pagamentos.reduce((s, p) => s + (Number(p.discount_amount) || 0), 0))
  const descontoPecas = total > 0 ? Math.min(r2(desconto * (brutoPecas / total)), brutoPecas) : 0
  // O pagamento é da OS inteira (peças + serviço): a nota das peças leva cada forma na mesma proporção do que o
  // cliente pagou (ex.: 2/3 no cartão e 1/3 no PIX), para a nota mostrar as formas reais. Forma principal primeiro;
  // a sobra do arredondamento fica nela, para a soma fechar centavo a centavo com o valor das peças.
  const pagas = pagamentos.filter((p) => Number(p.amount) > 0)
    .sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0))
    .map((p) => ({ forma: p.method || 'dinheiro', valor: Number(p.amount) || 0 }))
  const valorPecas = r2(brutoPecas - descontoPecas)
  const somaPaga = pagas.reduce((s, p) => s + p.valor, 0)
  let formas = pagas
  if (pagas.length > 1 && valorPecas > 0 && somaPaga > 0) {
    const partes = pagas.map((p) => ({ forma: p.forma, valor: r2(valorPecas * p.valor / somaPaga) }))
    partes[0].valor = r2(valorPecas - partes.slice(1).reduce((s, p) => s + p.valor, 0))
    formas = partes.filter((p) => p.valor > 0)
  }
  return {
    linhas: pecas.map((x) => ({ description: String(x.m.descricao ?? '').trim() || 'PEÇA', quantity: x.qtd, unit_price: x.unit, product_id: x.m.product_id })),
    brutoPecas,
    descontoPecas,
    formas,
    temServico: linhas.some((x) => x.m.is_service),
  }
}

/**
 * Serviços (mão de obra) da OS para a nota de SERVIÇO (NFS-e), com a parte do desconto que cabe a eles.
 * Mesma divisão de pecasDaOs: o desconto da OS vai para peças e serviço pelo peso de cada um.
 */
export function servicosDaOs(materiais: MaterialOs[], pagamentos: PagamentoOs[]) {
  const linhas = materiais.map((m) => ({ m, qtd: qtdDoTexto(m.quantidade), unit: Number(m.valor) || 0 }))
    .filter((x) => x.qtd > 0 && x.unit > 0)
  const total = r2(linhas.reduce((s, x) => s + x.qtd * x.unit, 0))
  const servicos = linhas.filter((x) => !!x.m.is_service)
  const brutoServicos = r2(servicos.reduce((s, x) => s + x.qtd * x.unit, 0))
  const desconto = r2(pagamentos.reduce((s, p) => s + (Number(p.discount_amount) || 0), 0))
  // Arredonda a parte das peças primeiro (como em pecasDaOs) e o serviço fica com o resto: as duas notas somam o desconto todo
  const brutoPecas = r2(total - brutoServicos)
  const descontoPecas = total > 0 ? Math.min(r2(desconto * (brutoPecas / total)), brutoPecas) : 0
  const descontoServicos = Math.min(Math.max(r2(desconto - descontoPecas), 0), brutoServicos)
  return {
    linhas: servicos.map((x) => ({ descricao: String(x.m.descricao ?? '').trim() || 'SERVIÇO', quantidade: x.qtd, valorUnitario: x.unit })),
    brutoServicos,
    descontoServicos,
    valor: r2(brutoServicos - descontoServicos),
  }
}
