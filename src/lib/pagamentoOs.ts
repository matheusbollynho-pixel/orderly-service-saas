// Pagamento da OS. A equipe digita o VALOR CHEIO (sem tirar o desconto) e o desconto à parte — é o
// hábito da loja. O sistema grava como recebido "cheio − desconto" (é o que entra no caixa) e o desconto
// separado. No banco, payments.amount continua sendo o que o cliente PAGOU (relatórios e caixa contam assim).
// Antes (26–28/11) o campo era "Valor recebido" e quem digitava cheio fazia o caixa receber sem o desconto.

const r2 = (v: number) => Math.round(v * 100) / 100;

export interface ConferenciaPagamento {
  /** entra no caixa = recebido gravado (cheio − desconto) */
  noCaixa: number;
  /** quanto da OS esse pagamento quita (o valor cheio digitado) */
  quita: number;
  /** o valor cheio passou do que faltava? */
  passou: boolean;
  /** desconto maior ou igual ao valor: não sobra nada para entrar no caixa */
  descontoDemais: boolean;
}

export function conferirPagamento(valorCheio: number, desconto: number, falta: number): ConferenciaPagamento {
  const v = r2(Math.max(valorCheio || 0, 0));
  const d = r2(Math.max(desconto || 0, 0));
  const f = r2(Math.max(falta || 0, 0));
  return {
    noCaixa: r2(Math.max(v - d, 0)),
    quita: v,
    passou: v > f + 0.009,
    descontoDemais: d > 0 && d >= v - 0.009,
  };
}

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Linha curta para mostrar embaixo do formulário */
export function textoConferencia(c: ConferenciaPagamento, desconto: number, falta: number): string {
  if (!c.quita) return '';
  if (c.descontoDemais) return `O desconto (${brl(desconto)}) é igual ou maior que o valor: não entra nada no caixa.`;
  return desconto > 0
    ? `Entra no caixa: ${brl(c.noCaixa)} (${brl(c.quita)} − desconto ${brl(desconto)}) · quita ${brl(c.quita)} de ${brl(falta)}`
    : `Entra no caixa: ${brl(c.noCaixa)} de ${brl(falta)} que falta`;
}
