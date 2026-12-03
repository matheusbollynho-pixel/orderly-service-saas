// Resposta da função asaas-cobranca: loja com duas contas (serviço x peças) pode gerar DUAS cobranças.
export interface CobrancaAsaas { conta: 'servicos' | 'pecas'; valor: number; invoice_url: string | null; bank_slip_url?: string | null }
export interface RespostaCobranca { invoice_url?: string | null; bank_slip_url?: string | null; value?: number; cobrancas?: CobrancaAsaas[]; avisos?: string[] }

const NOME = { servicos: 'Serviço', pecas: 'Peças' } as const;
const brl = (v: number) => `R$ ${v.toFixed(2).replace('.', ',')}`;

/** Links da cobrança, com rótulo quando são dois. */
export function linksDaCobranca(r: RespostaCobranca | null | undefined): { rotulo: string | null; valor: number | null; url: string }[] {
  if (!r) return [];
  const lista = (r.cobrancas ?? []).filter((c) => c.invoice_url || c.bank_slip_url);
  if (lista.length > 1) return lista.map((c) => ({ rotulo: NOME[c.conta], valor: c.valor, url: (c.invoice_url || c.bank_slip_url)! }));
  const url = r.invoice_url || r.bank_slip_url || lista[0]?.invoice_url || '';
  return url ? [{ rotulo: null, valor: r.value ?? null, url }] : [];
}

/** Texto para copiar/mandar: um link puro, ou "Serviço (R$ X): link" + "Peças (R$ Y): link". */
export function textoDosLinks(r: RespostaCobranca | null | undefined): string {
  const l = linksDaCobranca(r);
  if (l.length <= 1) return l[0]?.url ?? '';
  return l.map((x) => `*${x.rotulo}* (${brl(x.valor ?? 0)}): ${x.url}`).join('\n') + '\n\n_São dois pagamentos: o serviço e as peças são recebidos em contas separadas._';
}
