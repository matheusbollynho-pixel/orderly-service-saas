import { describe, expect, it } from 'vitest';
import { calcularResultado, mesAnterior, montarResultadoMensal, type DadosDre } from '../../supabase/functions/_shared/contabilResultado';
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

describe('mensagem do mês', () => {
  it('mês anterior, inclusive na virada do ano e em fevereiro', () => {
    expect(mesAnterior('2026-12-01')).toEqual({ ini: '2026-11-01', fim: '2026-11-30', nome: 'novembro' });
    expect(mesAnterior('2027-01-01')).toEqual({ ini: '2026-12-01', fim: '2026-12-31', nome: 'dezembro' });
    expect(mesAnterior('2028-03-01').fim).toBe('2028-02-29');
  });

  it('monta o texto com resultado, despesas, comparação e avisos', () => {
    const x = calcularResultado(dre);
    const ant = { ...x, resultado: 2000 };
    const msg = montarResultadoMensal(x, ant, 'BAMOTOS', mesAnterior('2026-12-01'))!;
    expect(msg).toContain('*Resultado de novembro · BAMOTOS*');
    expect(msg).toContain('*Vendeu:* R$ 15.323,56');
    expect(msg).toContain('*Custo das peças:* −R$ 4.220,00');
    expect(msg).toContain('*Despesas:* −R$ 7.940,90');
    expect(msg).toContain('• Sem categoria: R$ 4.210,50 (61 saídas)');
    expect(msg).toContain('*Resultado:* R$ 3.162,66 (21% do que vendeu)');
    expect(msg).toContain('Mês anterior: R$ 2.000,00 (+58%)');
    expect(msg).toContain('61 saídas sem categoria');
  });

  it('comparação com prejuízo sai em reais, não em %', () => {
    const x = calcularResultado(dre);
    const mes = mesAnterior('2026-12-01');
    const msg = (atual: number, antes: number) =>
      montarResultadoMensal({ ...x, resultado: atual }, { ...x, resultado: antes }, 'L', mes)!;
    expect(msg(-1091.82, -1680.31)).toContain('Mês anterior: −R$ 1.680,31 (melhorou R$ 588,49)');
    expect(msg(-500, 1000)).toContain('Mês anterior: R$ 1.000,00 (piorou R$ 1.500,00)');
    expect(msg(300, -200)).toContain('(melhorou R$ 500,00)');
    expect(msg(1000, 1000)).toContain('(igual)');
  });

  it('mês sem nada não manda mensagem', () => {
    const vazio = calcularResultado({ ...dre, categorias: [], retiradas: 0, pecas: null,
      resumo: { ...dre.resumo, os: { qtd: 0, total: 0, desconto: 0, a_receber: 0 }, caixa: { entradas: 0, saidas: 0, retiradas: 0 } } });
    expect(montarResultadoMensal(vazio, null, 'Loja', mesAnterior('2026-12-01'))).toBeNull();
  });
});
