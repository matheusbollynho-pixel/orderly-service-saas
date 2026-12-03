// Qual conta Asaas da loja recebe a cobrança.
// Lojas com duas contas: serviço (OS) numa, venda de peças (Balcão, site) na outra.
// Sem a chave de serviços, tudo vai para a principal (como sempre foi).
// Nunca cai na chave do SpeedSeek (ASAAS_API_KEY): essa é só da mensalidade.

export type ContaAsaas = 'pecas' | 'servicos'

export interface ChavesAsaas {
  asaas_api_key?: string | null
  asaas_api_key_servicos?: string | null
}

export function chaveAsaas(s: ChavesAsaas | null | undefined, conta: ContaAsaas): string {
  const principal = (s?.asaas_api_key ?? '').trim()
  if (conta === 'servicos') return (s?.asaas_api_key_servicos ?? '').trim() || principal
  return principal
}

/** Fiado: o que veio de OS é serviço; do Balcão ou avulso é peça. */
export const contaDoFiado = (originType: string | null | undefined): ContaAsaas => (originType === 'os' ? 'servicos' : 'pecas')

export async function sha256Hex(texto: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto))
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Desliga as notificações do Asaas para o cliente (e-mail/SMS/WhatsApp/voz do Asaas, cobradas por cobrança).
 * O SpeedSeekOS já manda o link pelo WhatsApp da loja. Cliente criado pela API nasce com notificação ligada,
 * e a notificação é agendada quando a cobrança é criada — por isso roda ANTES de criar a cobrança.
 * Falha aqui não impede a cobrança (só registra).
 */
export async function silenciarClienteAsaas(apiKey: string, customerId: string): Promise<void> {
  try {
    const r = await fetch(`https://api.asaas.com/v3/customers/${customerId}`, {
      method: 'PUT',
      headers: { access_token: apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ notificationDisabled: true }),
    })
    if (!r.ok) console.error('Asaas: não desligou notificações do cliente', r.status)
  } catch {
    console.error('Asaas: não desligou notificações do cliente (rede)')
  }
}
