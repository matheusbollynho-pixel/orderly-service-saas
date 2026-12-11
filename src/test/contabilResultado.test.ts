import { describe, expect, it } from 'vitest';
import { calcularResultado, type DadosDre } from '../../supabase/functions/_shared/contabilResultado';
import { resultadoParaIA } from '../../supabase/functions/_shared/financeiro/pergunta';

const dre: DadosDre = {
  resumo: {
    os: { qtd: 20, total: 7172.54, desconto: 443.31, a_receber: 0 },
    notas: { qtd: 0, total: 0, no_fiado: 0 },
    devolucoes: { qtd: 0, valor: 0, abatido_fiado: 0 },
    caixa: { entradas: 16367.15, saidas: 13765.47, retiradas: 0, entradas_os: 7722.82, entradas_notas: 0, entradas_fiado: 50, entradas_estorno: 0 },
    fiado_vencido: { qtd: 8, valor: 969.1 },
  },
  categorias: [
    { cat: 'sem_categoria', valor: 4210.5, qtd: 61, valor_contas: 0, qtd_contas: 0 },
    { cat: 'pecas_servico', valor: 3120, qtd: 22, valor_contas: 900, qtd_contas: 1 },
    { cat: 'pessoal', valor: 1540, qtd: 12, valor_contas: 0, qtd_contas: 0 },
    { cat: 'alimentacao', valor: 610.4, qtd: 30, valor_contas: 0, qtd_contas: 0 },
    { cat: 'transporte', valor: 380, qtd: 40, valor_contas: 0, qtd_contas: 0 },
    { cat: 'aluguel', valor: 1200, qtd: 1, valor_contas: 1200, qtd_contas: 1 },
    { cat: 'retirada_dono', valor: 70, qtd: 1, valor_contas: 0, qtd_contas: 0 },
  ],
  retiradas: 500,
  pecas: { faturamento: 1800, custo: 1100, sem_custo_produtos: 3, sem_custo_valor: 240 },
};

describe('calcularResultado', () => {
  it('vendas − custo − despesas, com o que é fora do resultado separado', () => {
    const x = calcularResultado(dre);
    expect(x.vendas.lancadoAMao).toBe(8594.33);
    expect(x.receita).toBe(15323.56);
    expect(x.bruto).toBe(11103.56);
    expect(x.totalDespesas).toBe(7940.9);
    expect(x.resultado).toBe(3162.66);
    expect(x.margemPct).toBe(21);
    expect(x.despesas.map((l) => l.id)).toEqual(['pessoal', 'aluguel', 'alimentacao', 'transporte']);
    expect(x.fora.map((f) => [f.id, f.valor])).toEqual([['retiradas', 500], ['retirada_dono', 70]]);
  });

  it('sem nada lançado dá zero e sem margem', () => {
    const vazio = calcularResultado({ ...dre, categorias: [], retiradas: 0, pecas: null,
      resumo: { ...dre.resumo, os: { qtd: 0, total: 0, desconto: 0, a_receber: 0 }, caixa: { entradas: 0, saidas: 0, retiradas: 0 } } });
    expect(vazio.resultado).toBe(0);
    expect(vazio.margemPct).toBeNull();
    expect(vazio.fora).toEqual([]);
  });

  it('o chat recebe os mesmos números da tela', () => {
    const ia = resultadoParaIA(calcularResultado(dre));
    expect(ia.resultado).toBe(3162.66);
    expect(ia.despesas_sem_categoria).toEqual({ quantidade: 61, valor: 4210.5 });
    expect(ia.despesas_por_tipo['Aluguel']).toBe(1200);
    expect(ia.fora_do_resultado['Retiradas da gaveta']).toBe(500);
  });
});
