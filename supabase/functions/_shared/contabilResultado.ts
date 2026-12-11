// Conta do resultado do período (Relatórios › Resultado e o chat "Pergunte ao financeiro").
// Os números vêm prontos da função contabil_dre do banco; aqui só se monta a conta, igual nos dois lugares.
// Sem nada de Deno: roda no servidor e no app.
import { devolvido, lancadoAMao, vendeu, type ResumoBase } from './financeiro/mensagem.ts'
import { CATEGORIAS_CONTABIL, categoriaContabil } from './contabilCategorias.ts'

type Num = number | string | null | undefined
const n = (v: Num) => Number(v) || 0
const r2 = (v: number) => Math.round(v * 100) / 100

export interface DadosDre {
  resumo: ResumoBase
  categorias: { cat: string; valor: Num; qtd: Num; valor_contas: Num; qtd_contas: Num }[]
  retiradas: Num
  pecas: { faturamento: Num; custo: Num; sem_custo_produtos: Num; sem_custo_valor: Num } | null
}

export interface LinhaDespesa { id: string; nome: string; valor: number; qtd: number; qtdContas: number }

export function calcularResultado(d: DadosDre) {
  const r = d.resumo
  const porCat = new Map(d.categorias.map((c) => [c.cat, c]))
  const linha = (id: string): LinhaDespesa => {
    const c = porCat.get(id)
    return { id, nome: categoriaContabil(id)?.nome ?? 'Sem categoria', valor: r2(n(c?.valor)), qtd: n(c?.qtd), qtdContas: n(c?.qtd_contas) }
  }

  const receita = r2(vendeu(r))
  const custoEstoque = r2(n(d.pecas?.custo))
  const pecasCompradas = linha('pecas_servico')
  const bruto = r2(receita - custoEstoque - pecasCompradas.valor)
  const despesas = CATEGORIAS_CONTABIL.filter((c) => c.grupo === 'despesa').map((c) => linha(c.id))
    .filter((l) => l.valor > 0).sort((a, b) => b.valor - a.valor)
  const semCategoria = linha('sem_categoria')
  const totalDespesas = r2(despesas.reduce((s, l) => s + l.valor, 0) + semCategoria.valor)
  const resultado = r2(bruto - totalDespesas)
  const fora = [
    { id: 'retiradas', nome: 'Retiradas da gaveta', valor: r2(n(d.retiradas)) },
    { ...linha('retirada_dono') },
    { ...linha('estoque') },
  ].filter((f) => f.valor > 0)

  return {
    vendas: {
      osQtd: n(r.os.qtd), os: r2(n(r.os.total) - n(r.os.desconto)),
      notasQtd: n(r.notas.qtd), notas: r2(n(r.notas.total)),
      devolucoesQtd: n(r.devolucoes?.qtd), devolucoes: r2(devolvido(r)),
      lancadoAMao: lancadoAMao(r),
    },
    receita,
    custoEstoque,
    pecasSemCusto: { produtos: n(d.pecas?.sem_custo_produtos), valorVenda: r2(n(d.pecas?.sem_custo_valor)) },
    pecasCompradas,
    bruto,
    despesas,
    semCategoria,
    totalDespesas,
    resultado,
    margemPct: receita > 0.005 ? Math.round((resultado / receita) * 100) : null,
    fora,
  }
}

export type Resultado = ReturnType<typeof calcularResultado>

// ------------------------------------------------------------------ mensagem do mês no WhatsApp do dono
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const brlMsg = (v: number) => {
  const [i, c] = Math.abs(v).toFixed(2).split('.')
  return `${v < 0 ? '−' : ''}R$ ${i.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${c}`
}
const dataMsg = (iso: string) => { const [, m, d] = iso.split('-'); return `${d}/${m}` }

/** Mês fechado anterior a hoje ('AAAA-MM-DD'): do dia 1 ao último dia. */
export function mesAnterior(hoje: string): { ini: string; fim: string; nome: string } {
  const [a, m] = hoje.split('-').map(Number)
  const ano = m === 1 ? a - 1 : a, mes = m === 1 ? 12 : m - 1
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate()
  const mm = String(mes).padStart(2, '0')
  return { ini: `${ano}-${mm}-01`, fim: `${ano}-${mm}-${String(ultimo).padStart(2, '0')}`, nome: MESES[mes - 1] }
}

/** Texto do resultado do mês. null quando o mês não teve venda nem despesa (não manda mensagem vazia). */
export function montarResultadoMensal(x: Resultado, anterior: Resultado | null, loja: string, mes: { ini: string; fim: string; nome: string }): string | null {
  const custo = r2(x.custoEstoque + x.pecasCompradas.valor)
  if (Math.abs(x.receita) < 0.005 && Math.abs(custo) < 0.005 && Math.abs(x.totalDespesas) < 0.005) return null

  const L: string[] = [`📊 *Resultado de ${mes.nome} · ${loja}*`, `${dataMsg(mes.ini)} a ${dataMsg(mes.fim)}`, '']
  L.push(`*Vendeu:* ${brlMsg(x.receita)}`)
  if (custo >= 0.01) L.push(`*Custo das peças:* ${brlMsg(-custo)}`)
  if (x.totalDespesas >= 0.01) {
    L.push(`*Despesas:* ${brlMsg(-x.totalDespesas)}`)
    for (const l of x.despesas.slice(0, 6)) L.push(`• ${l.nome}: ${brlMsg(l.valor)}`)
    const resto = x.despesas.slice(6).reduce((s, l) => s + l.valor, 0)
    if (resto >= 0.01) L.push(`• Outros tipos: ${brlMsg(resto)}`)
    if (x.semCategoria.valor >= 0.01) L.push(`• Sem categoria: ${brlMsg(x.semCategoria.valor)} (${x.semCategoria.qtd} saída${x.semCategoria.qtd === 1 ? '' : 's'})`)
  }
  let linhaRes = `*Resultado:* ${brlMsg(x.resultado)}`
  if (x.margemPct !== null && x.resultado > 0) linhaRes += ` (${x.margemPct}% do que vendeu)`
  L.push('', linhaRes)
  if (anterior && Math.abs(anterior.resultado) >= 0.01) {
    const dif = r2(x.resultado - anterior.resultado)
    let comp: string
    if (Math.abs(dif) < 0.01) comp = 'igual'
    else if (x.resultado > 0 && anterior.resultado > 0) {
      // Dois meses com sobra: % faz sentido
      const p = Math.round((dif / anterior.resultado) * 100)
      comp = p === 0 ? 'quase igual' : `${p > 0 ? '+' : '−'}${Math.abs(p)}%`
    } else {
      // Prejuízo em algum dos meses: % com base negativa confunde, mostra em reais
      comp = `${dif > 0 ? 'melhorou' : 'piorou'} ${brlMsg(Math.abs(dif))}`
    }
    L.push(`Mês anterior: ${brlMsg(anterior.resultado)} (${comp})`)
  }

  const fora = x.fora.map((f) => `${f.nome.toLowerCase()} ${brlMsg(f.valor)}`)
  if (fora.length) L.push('', `_Fora do resultado (não é gasto da loja): ${fora.join('; ')}._`)
  if (x.semCategoria.qtd > 0) L.push('', `⚠️ ${x.semCategoria.qtd} saída${x.semCategoria.qtd === 1 ? '' : 's'} sem categoria: classifique em Relatórios › Resultado para saber com o que gastou.`)
  if (x.pecasSemCusto.produtos > 0) L.push(`⚠️ ${x.pecasSemCusto.produtos} produto${x.pecasSemCusto.produtos === 1 ? '' : 's'} vendido${x.pecasSemCusto.produtos === 1 ? '' : 's'} sem custo no cadastro: o custo deles não entrou.`)
  L.push('', '_Conta feita com o que foi lançado no sistema. Não substitui o contador._', 'Detalhes: Relatórios › Resultado')
  return L.join('\n')
}
