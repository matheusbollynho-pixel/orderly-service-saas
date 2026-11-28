// Repassar ao cliente os juros do parcelamento no cartão (Asaas). A API do Asaas não tem essa opção,
// então o sistema soma o acréscimo no valor da cobrança. A descrição leva uma marca com o valor-base
// para o aviso de pagamento registrar na OS/nota só a parte dela (o acréscimo cobre a taxa do Asaas).
// Sem nada de Deno: usado na função de cobrança, no aviso de pagamento, na tela e nos testes.

export type TabelaAcrescimo = Record<string, number | string | null | undefined>;

const r2 = (v: number) => Math.round(v * 100) / 100;

/** % de acréscimo da loja para N parcelas (null = não configurado). */
export function acrescimoParcela(tabela: TabelaAcrescimo | null | undefined, parcelas: number): number | null {
  const v = tabela?.[String(parcelas)];
  const n = v == null || v === '' ? NaN : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Valor que o cliente paga com o acréscimo (ex.: 1000 com 8% = 1080). */
export const valorComJuros = (base: number, pct: number) => r2(base * (1 + pct / 100));

/** Marca na descrição da cobrança. */
export const marcaJuros = (base: number, total: number) =>
  `juros do parcelamento repassado (base R$ ${r2(base).toFixed(2)} de R$ ${r2(total).toFixed(2)})`;

/** Lê a marca: a parte da OS/nota num pagamento (inteiro ou parcela). Sem marca = o valor todo. */
export function parteDaVenda(valorPago: number, descricao: string | null | undefined): number {
  const m = /base R\$ (\d+(?:\.\d+)?) de R\$ (\d+(?:\.\d+)?)/.exec(descricao ?? '');
  if (!m) return valorPago;
  const base = Number(m[1]), total = Number(m[2]);
  if (!(base > 0) || !(total > 0) || base > total) return valorPago;
  return r2(valorPago * (base / total));
}
