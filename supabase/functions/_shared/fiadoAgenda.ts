/**
 * Próxima data de cobrança do fiado — calculada no CÓDIGO (antes uma IA fazia a conta de data
 * e as duas funções usavam regras diferentes). Usada por fiado-ia-agenda e fiado-cobranca-auto.
 *
 * Regras:
 *  - pagamento parcial nos últimos 5 dias → espera 7 dias
 *  - nível 4 com mais de 30 dias de atraso e sem pagamento há 30 dias → a cada 14 dias
 *  - senão, pelo nível que acabou de ser enviado: 1 → 3 dias, 2 → 4, 3 → 5, 4 → 7 (nada enviado ainda → 3)
 *  - nunca no domingo (passa para segunda)
 */

const DIA_MS = 24 * 60 * 60 * 1000

/** Data de hoje no horário de Brasília (UTC-3), como YYYY-MM-DD */
function hojeBrasil(agora: Date): string {
  return new Date(agora.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

function somaDias(dataIso: string, dias: number): string {
  return new Date(Date.parse(dataIso + 'T12:00:00Z') + dias * DIA_MS).toISOString().slice(0, 10)
}

export function proximaCobranca(o: {
  /** nível da última cobrança enviada (0 = nenhuma) */
  nivelEnviado: number
  diasAtraso: number
  /** data (YYYY-MM-DD ou ISO) do último pagamento parcial, ou null */
  ultimoPagamento: string | null
  agora?: Date
}): { quando: string; data: string; proximoNivel: number; motivo: string } {
  const hoje = hojeBrasil(o.agora ?? new Date())
  const nivel = Math.min(Math.max(Math.trunc(o.nivelEnviado) || 0, 0), 4)
  const diasDesdePagamento = o.ultimoPagamento
    ? Math.floor((Date.parse(hoje + 'T12:00:00Z') - Date.parse(o.ultimoPagamento.slice(0, 10) + 'T12:00:00Z')) / DIA_MS)
    : null

  let dias: number
  let motivo: string
  if (diasDesdePagamento !== null && diasDesdePagamento >= 0 && diasDesdePagamento <= 5) {
    dias = 7
    motivo = `pagamento parcial há ${diasDesdePagamento} dia(s): espera 7 dias`
  } else if (nivel >= 4 && o.diasAtraso > 30 && (diasDesdePagamento === null || diasDesdePagamento > 30)) {
    dias = 14
    motivo = 'nível 4, mais de 30 dias sem pagamento: a cada 14 dias'
  } else {
    dias = ({ 0: 3, 1: 3, 2: 4, 3: 5, 4: 7 } as Record<number, number>)[nivel]
    motivo = `nível ${nivel}: próxima em ${dias} dias`
  }

  let data = somaDias(hoje, dias)
  if (new Date(data + 'T12:00:00Z').getUTCDay() === 0) {
    data = somaDias(data, 1)
    motivo += ' (caiu no domingo, foi para segunda)'
  }
  // 08:00 UTC = 05:00 em Brasília, mesmo horário que já era usado
  return { quando: `${data}T08:00:00.000Z`, data, proximoNivel: Math.min(nivel + 1, 4), motivo }
}
