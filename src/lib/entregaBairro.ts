// Entrega por bairro: mesma regra da função loja_taxa_bairro do banco (o site calcula no servidor;
// o Balcão calcula aqui a partir da tabela loja_bairros).

export type RegraBairro = 'taxa' | 'taxa_gratis' | 'minimo_gratis' | 'nao_entrega';

export interface Bairro {
  id: string;
  store_id: string;
  nome: string;
  regra: RegraBairro;
  taxa: number;
  valor_limite: number | null;
}

export const NOME_REGRA: Record<RegraBairro, string> = {
  taxa: 'Taxa fixa',
  taxa_gratis: 'Taxa, grátis a partir de',
  minimo_gratis: 'Grátis a partir de (abaixo não entrega)',
  nao_entrega: 'Não entrega',
};

/** Mesmo critério do banco (bairro_norm): sem acento, minúsculo, só letras/números. */
export const normBairro = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export type ResultadoBairro =
  | { entrega: true; valor: number }
  | { entrega: false; motivo: string };

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function taxaDoBairro(b: Bairro, subtotal: number): ResultadoBairro {
  switch (b.regra) {
    case 'nao_entrega':
      return { entrega: false, motivo: `Não entregamos no bairro ${b.nome}.` };
    case 'taxa':
      return { entrega: true, valor: b.taxa };
    case 'taxa_gratis':
      return { entrega: true, valor: subtotal >= (b.valor_limite ?? Infinity) ? 0 : b.taxa };
    case 'minimo_gratis':
      return subtotal >= (b.valor_limite ?? Infinity)
        ? { entrega: true, valor: 0 }
        : { entrega: false, motivo: `No bairro ${b.nome} a entrega é a partir de ${brl(b.valor_limite ?? 0)} em compras.` };
  }
}

/** Texto curto da regra para listas. */
export function resumoRegra(b: Pick<Bairro, 'regra' | 'taxa' | 'valor_limite'>): string {
  switch (b.regra) {
    case 'nao_entrega': return 'Não entrega';
    case 'taxa': return b.taxa > 0 ? brl(b.taxa) : 'Grátis';
    case 'taxa_gratis': return `${brl(b.taxa)} · grátis a partir de ${brl(b.valor_limite ?? 0)}`;
    case 'minimo_gratis': return `Grátis a partir de ${brl(b.valor_limite ?? 0)}`;
  }
}
