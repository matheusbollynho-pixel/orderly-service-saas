import { describe, expect, it } from 'vitest';
import { conferirPagamento, textoConferencia } from '../lib/pagamentoOs';

describe('Pagamento da OS: valor cheio + desconto (hábito da loja)', () => {
  it('caso Junior: digitou R$658 cheio + R$158 de desconto → entra R$500 no caixa', () => {
    const c = conferirPagamento(658, 158, 1808);
    expect(c).toEqual({ noCaixa: 500, quita: 658, passou: false, descontoDemais: false });
    expect(textoConferencia(c, 158, 1808)).toMatch(/Entra no caixa: R\$\s?500,00 \(R\$\s?658,00 − desconto R\$\s?158,00\) · quita R\$\s?658,00 de R\$\s?1\.808,00/);
  });
  it('quitando a OS inteira com desconto: cheio = o que falta, caixa = falta − desconto', () => {
    expect(conferirPagamento(143, 3, 143)).toMatchObject({ noCaixa: 140, quita: 143, passou: false });
  });
  it('pagamento parcial sem desconto não avisa', () => {
    expect(conferirPagamento(90, 0, 193)).toMatchObject({ noCaixa: 90, passou: false });
  });
  it('valor cheio passou do que falta: avisa', () => {
    expect(conferirPagamento(250, 0, 204)).toMatchObject({ passou: true });
  });
  it('desconto igual ou maior que o valor: nada entra no caixa e avisa', () => {
    const c = conferirPagamento(50, 50, 100);
    expect(c).toMatchObject({ noCaixa: 0, descontoDemais: true });
    expect(textoConferencia(c, 50, 100)).toMatch(/não entra nada no caixa/);
  });
});
