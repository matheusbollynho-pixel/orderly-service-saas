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
