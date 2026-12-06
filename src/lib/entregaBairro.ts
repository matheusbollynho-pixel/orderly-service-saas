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

// Mesmo critério do banco (bairro_norm, migração 20261206015): sem acento, minúsculo, só letras/números,
// romano isolado vira número, abreviações comuns por extenso e a palavra "bairro" ignorada.
const TROCAS: [string, string][] = [
  [' bairro ', ' '], [' jd ', ' jardim '], [' vl ', ' vila '], [' nsa sra ', ' nossa senhora '], [' n sra ', ' nossa senhora '],
  [' sto ', ' santo '], [' sta ', ' santa '],
  [' vi ', ' 6 '], [' iv ', ' 4 '], [' iii ', ' 3 '], [' ii ', ' 2 '], [' i ', ' 1 '], [' v ', ' 5 '],
];
export function normBairro(s: string): string {
  let t = ' ' + s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  for (const [a, b] of TROCAS) t = t.split(a).join(b);
  return t.replace(/ +/g, ' ').trim();
}

/** Bairro da tabela que corresponde ao nome (ex.: o que os Correios devolvem para o CEP). */
export const acharBairro = (lista: Bairro[], nome: string) => {
  const n = normBairro(nome);
  return n ? lista.find((b) => normBairro(b.nome) === n) ?? null : null;
};

/** Bairro e rua de um CEP (ViaCEP, o mesmo serviço que o site usa). */
export async function bairroDoCep(cep: string): Promise<{ bairro: string; rua: string; cidade: string } | null> {
  const d = cep.replace(/\D/g, '');
  if (d.length !== 8) return null;
  try {
    const j = await (await fetch(`https://viacep.com.br/ws/${d}/json/`)).json();
    if (j.erro) return null;
    return { bairro: j.bairro || '', rua: j.logradouro || '', cidade: j.localidade ? `${j.localidade}-${j.uf}` : '' };
  } catch {
    return null;
  }
}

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
