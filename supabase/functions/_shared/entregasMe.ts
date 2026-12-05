// Etiquetas entregues do Melhor Envio → pedido do site entregue. Sem nada de Deno, para testar no vitest.
// GET /api/v2/me/orders?status=delivered devolve páginas { data: [ { id, protocol, tracking, self_tracking, status, delivered_at, ... } ] }.
// Leitura tolerante: o pedido do site guarda em "rastreio" o que a equipe digitou (código dos Correios, da Jadlog
// ou o protocolo ORD-... do Melhor Envio); qualquer um deles casa.

export interface EtiquetaEntregue { codigos: string[]; entregueEm: string }

/** Código sem espaço/traço e em maiúsculas (a equipe digita "aa 123 456 789 br"). */
export const normalizarCodigo = (s: unknown) => String(s ?? '').replace(/[^0-9a-z]/gi, '').toUpperCase()

/** Data do Melhor Envio ("2026-12-05 14:33:19", horário de Brasília sem fuso) → ISO com fuso. */
export function dataMe(s: unknown): string | null {
  const t = String(s ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}/.test(t)) return null
  const iso = t.replace(' ', 'T')
  return /(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso.length === 10 ? `${iso}T12:00:00` : iso}-03:00`
}

/** Lê uma página da lista de etiquetas e devolve só as entregues, com todos os códigos que podem casar. */
export function etiquetasEntregues(pagina: unknown): EtiquetaEntregue[] {
  const lista = Array.isArray(pagina) ? pagina : Array.isArray((pagina as { data?: unknown })?.data) ? (pagina as { data: unknown[] }).data : []
  const out: EtiquetaEntregue[] = []
  for (const o of lista as Record<string, unknown>[]) {
    if (String(o?.status ?? '').toLowerCase() !== 'delivered') continue
    const entregueEm = dataMe(o.delivered_at)
    if (!entregueEm) continue
    const codigos = [o.tracking, o.self_tracking, o.protocol, o.id].map(normalizarCodigo).filter((c) => c.length >= 6)
    if (codigos.length) out.push({ codigos, entregueEm })
  }
  return out
}
