import { describe, expect, it } from 'vitest';
import { montarNotaFiado, parteDePecas, type ItemFiadoNota, type PagamentoFiadoNota } from '../../supabase/functions/_shared/fiscal/notaFiado';

const item = (chave: string, valor: number, quantidade = 1): ItemFiadoNota => ({
  chave, descricao: chave, quantidade, valorUnitario: valor, liquidoUnitario: valor, productId: null,
});
const pag = (ref: string, valor: number, forma = 'pix', conta: PagamentoFiadoNota['conta'] = null, quando = ref): PagamentoFiadoNota => ({
  ref, forma, valor, conta, quando,
});

describe('nota do fiado: itens inteiros que o dinheiro pago cobre', () => {
  const itens = [item('A', 40), item('B', 50)];

  it('pagou 60 de 90: nota do item que mais aproveita (50), sobra 10 de crédito', () => {
    const r = montarNotaFiado({ itens, pagamentos: [pag('p1', 60)], notas: [], formas: null });
    expect(r.nota?.itens.map((i) => i.chave)).toEqual(['B']);
    expect(r.nota?.valor).toBe(50);
    expect(r.nota?.pagamentos).toEqual([{ ref: 'p1', forma: 'pix', valor: 50 }]);
    expect(r.sobra).toBe(10);
    expect(r.proximos).toEqual([30]); // falta 30 para fechar o item de 40
  });

  it('pagou 40: nota do item de 40 certinho', () => {
    const r = montarNotaFiado({ itens, pagamentos: [pag('p1', 40)], notas: [], formas: null });
    expect(r.nota?.itens.map((i) => i.chave)).toEqual(['A']);
    expect(r.sobra).toBe(0);
  });

  it('depois pagou mais 30: crédito 20 + 30 = nota do item de 50 com as duas formas na ordem', () => {
    const notas = [{ itens: [{ chave: 'A', quantidade: 1 }], pagamentos: [{ ref: 'p1', valor: 40 }] }];
    const r = montarNotaFiado({ itens, pagamentos: [pag('p1', 60), pag('p2', 30, 'cartao_credito')], notas, formas: null });
    expect(r.nota?.itens.map((i) => i.chave)).toEqual(['B']);
    expect(r.nota?.pagamentos).toEqual([{ ref: 'p1', forma: 'pix', valor: 20 }, { ref: 'p2', forma: 'cartao_credito', valor: 30 }]);
    expect(r.sobra).toBe(0);
    expect(r.pendentes).toEqual([]);
  });

  it('pagou pouco (menos que qualquer item): sem nota, tudo vira crédito', () => {
    const r = montarNotaFiado({ itens, pagamentos: [pag('p1', 30)], notas: [], formas: null });
    expect(r.nota).toBeNull();
    expect(r.sobra).toBe(30);
    expect(r.proximos[0]).toBe(10);
  });

  it('quantidade inteira entra por unidade', () => {
    const r = montarNotaFiado({ itens: [item('filtro', 30, 3)], pagamentos: [pag('p1', 70)], notas: [], formas: null });
    expect(r.nota?.itens).toEqual([{ chave: 'filtro', descricao: 'filtro', quantidade: 2, valorUnitario: 30, productId: null }]);
    expect(r.sobra).toBe(10);
  });

  it('só o dinheiro das formas marcadas vira nota (dinheiro em espécie fica de fora)', () => {
    const r = montarNotaFiado({ itens, pagamentos: [pag('p1', 40, 'dinheiro'), pag('p2', 50, 'pix')], notas: [], formas: ['pix'] });
    expect(r.nota?.valor).toBe(90 - 40); // o Pix de 50 fecha o item de 50
    expect(r.nota?.itens.map((i) => i.chave)).toEqual(['B']);
    expect(r.nota?.pagamentos).toEqual([{ ref: 'p2', forma: 'pix', valor: 50 }]);
  });

  it('cartão antigo ("cartao") vale para quem marcou crédito', () => {
    const r = montarNotaFiado({ itens, pagamentos: [pag('p1', 40, 'cartao')], notas: [], formas: ['cartao_credito'] });
    expect(r.nota?.valor).toBe(40);
  });

  it('dinheiro que entrou na conta de serviços não vira nota de peças', () => {
    const r = montarNotaFiado({ itens, pagamentos: [pag('p1', 100, 'pix', 'servicos')], notas: [], formas: null });
    expect(r.nota).toBeNull();
    expect(r.sobra).toBe(0);
  });

  it('pago por fora além das peças (serviço/juros) não gera nota a mais', () => {
    const r = montarNotaFiado({ itens, pagamentos: [pag('p1', 150)], notas: [], formas: null });
    expect(r.nota?.valor).toBe(90);
    expect(r.sobra).toBe(0);
  });

  it('desconto da venda: nota com preço cheio e o desconto, valor = o que foi pago', () => {
    const comDesc: ItemFiadoNota[] = [{ ...item('A', 100), liquidoUnitario: 90 }];
    const r = montarNotaFiado({ itens: comDesc, pagamentos: [pag('p1', 90)], notas: [], formas: null });
    expect(r.nota?.desconto).toBe(10);
    expect(r.nota?.valor).toBe(90);
    expect(r.nota?.pagamentos[0].valor).toBe(90);
  });

  it('desconto que não fecha em centavo: as formas somam o total da nota', () => {
    const comDesc: ItemFiadoNota[] = [{ ...item('A', 10, 3), liquidoUnitario: 10 * (1 - 1 / 3) }];
    const r = montarNotaFiado({ itens: comDesc, pagamentos: [pag('p1', 20)], notas: [], formas: null });
    const soma = r.nota!.pagamentos.reduce((s, p) => s + p.valor, 0);
    expect(Math.abs(soma - r.nota!.valor)).toBeLessThan(0.005);
  });
});

describe('parte de peças de cada pagamento', () => {
  it('por fora abate primeiro das peças, na ordem em que entrou', () => {
    expect(parteDePecas([pag('a', 60, 'pix', null, '1'), pag('b', 60, 'pix', null, '2')], 90).map((x) => x.pecas)).toEqual([60, 30]);
  });
  it('Asaas de peças conta inteiro e ocupa o espaço das peças', () => {
    expect(parteDePecas([pag('a', 50, 'pix', 'pecas', '1'), pag('b', 60, 'dinheiro', null, '2')], 90).map((x) => x.pecas)).toEqual([50, 40]);
  });
});
