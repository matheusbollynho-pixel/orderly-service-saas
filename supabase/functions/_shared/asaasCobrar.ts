// Cria as cobranças no Asaas (uma por conta): usado por OS/Balcão (asaas-cobranca) e fiado (fiado-asaas-cobranca).
// Loja com duas contas (serviço x peças): cada parte vai para a sua conta, nunca na outra.
import { acrescimoParcela, marcaJuros, valorComJuros } from './jurosParcelamento.ts'
import { chaveAsaas, silenciarClienteAsaas, type ChavesAsaas, type ContaAsaas } from './asaasConta.ts'

const ASAAS_URL = 'https://api.asaas.com/v3'
export const NOME_CONTA: Record<ContaAsaas, string> = { servicos: 'serviço', pecas: 'peças' }
const Maiuscula = (s: string) => s[0].toUpperCase() + s.slice(1)

export async function asaasRequest(apiKey: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${ASAAS_URL}${path}`, {
    method,
    headers: { access_token: apiKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data?.errors?.[0]?.description || JSON.stringify(data))
  return data
}

const digitos = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '')

/** Cliente na conta Asaas (cada conta tem os seus clientes): por CPF, depois pela referência, senão cria. */
export async function clienteAsaas(apiKey: string, name: string, phone: string, cpf: string | null, externalRef: string) {
  // 000.000.000-00 (ou qualquer número com todos os dígitos iguais) = cliente sem documento na OS: não vai para o Asaas
  const cpfClean = /^(\d)\1+$/.test(digitos(cpf)) ? '' : digitos(cpf)
  const phoneClean = digitos(phone)
  if (cpfClean.length === 11 || cpfClean.length === 14) {
    const found = await asaasRequest(apiKey, 'GET', `/customers?cpfCnpj=${cpfClean}&limit=1`).catch(() => null)
    if (found?.data?.length > 0) return found.data[0].id as string
  }
  if (externalRef) {
    const found = await asaasRequest(apiKey, 'GET', `/customers?externalReference=${encodeURIComponent(externalRef)}&limit=1`).catch(() => null)
    if (found?.data?.length > 0) {
      const c = found.data[0]
      if ((cpfClean.length === 11 || cpfClean.length === 14) && !c.cpfCnpj) {
        await asaasRequest(apiKey, 'PUT', `/customers/${c.id}`, { cpfCnpj: cpfClean }).catch(() => null)
      }
      return c.id as string
    }
  }
  const payload: Record<string, string> = { name: name || 'Cliente', mobilePhone: phoneClean }
  if (cpfClean.length === 11 || cpfClean.length === 14) payload.cpfCnpj = cpfClean
  if (externalRef) payload.externalReference = externalRef
  const created = await asaasRequest(apiKey, 'POST', '/customers', payload)
  return created.id as string
}

export interface CobrancaCriada {
  conta: ContaAsaas
  valor: number
  charge_id: string
  invoice_url: string | null
  bank_slip_url: string | null
  pix_qr_code: string | null
  pix_copia_cola: string | null
  status: string
  due_date: string
}

export interface PedidoCobrancas {
  settings: ChavesAsaas & { asaas_notificar_cliente?: boolean | null; asaas_acrescimo_parcelas?: unknown }
  partes: { conta: ContaAsaas; valor: number }[]
  cliente: { nome: string; telefone: string; cpf: string | null; referencia: string }
  billingType: string
  dueDate: string
  parcelas: number
  repassarJuros: boolean
  /** Descrição base (ex.: "Nota #abc - Loja"); com duas cobranças ganha "Serviço · " / "Peças · " na frente */
  descricao: string
  externalReference: string
}

/**
 * Cria uma cobrança por parte. Se uma falhar e outra sair, devolve a que saiu e o aviso da outra
 * (nunca joga o valor na outra conta). Pix: já traz o copia e cola.
 */
export async function criarCobrancas(p: PedidoCobrancas): Promise<{ cobrancas: CobrancaCriada[]; avisos: string[] }> {
  const cobrancas: CobrancaCriada[] = []
  const avisos: string[] = []
  const dividida = p.partes.length > 1
  for (const parte of p.partes) {
    const chave = chaveAsaas(p.settings, parte.conta)
    try {
      const customerId = await clienteAsaas(chave, p.cliente.nome, p.cliente.telefone, p.cliente.cpf, p.cliente.referencia)
      // Sem notificação paga do Asaas (o link já vai pelo WhatsApp da loja), a menos que a loja ligue
      if (!p.settings?.asaas_notificar_cliente) await silenciarClienteAsaas(chave, customerId)

      const base = parseFloat(parte.valor.toFixed(2))
      let valorCobrado = base
      let descricao = `${dividida ? `${Maiuscula(NOME_CONTA[parte.conta])} · ` : ''}${p.descricao}`
      const parcelado = p.billingType === 'CREDIT_CARD' && p.parcelas > 1
      if (parcelado && p.repassarJuros) {
        const pct = acrescimoParcela(p.settings?.asaas_acrescimo_parcelas as Record<string, number> | null, p.parcelas)
        if (pct == null) throw new Error(`Configure o acréscimo de ${p.parcelas}x em Configurações > Cobrança online.`)
        valorCobrado = valorComJuros(base, pct)
        descricao = `${descricao} · ${marcaJuros(base, valorCobrado)}`
      }
      const payload: Record<string, unknown> = {
        customer: customerId, billingType: p.billingType, value: valorCobrado, dueDate: p.dueDate,
        description: descricao, externalReference: p.externalReference, postalService: false, sendPaymentByPostalService: false,
      }
      if (parcelado) {
        payload.installmentCount = p.parcelas
        payload.installmentValue = parseFloat((valorCobrado / p.parcelas).toFixed(2))
      }
      const charge = await asaasRequest(chave, 'POST', '/payments', payload)
      let copiaCola: string | null = null
      if (p.billingType === 'PIX') {
        const qr = await asaasRequest(chave, 'GET', `/payments/${charge.id}/pixQrCode`).catch(() => null)
        copiaCola = qr?.payload ?? null
      }
      cobrancas.push({
        conta: parte.conta, valor: charge.value, charge_id: charge.id, invoice_url: charge.invoiceUrl ?? null,
        bank_slip_url: charge.bankSlipUrl || null, pix_qr_code: charge.pixQrCodeId || null, pix_copia_cola: copiaCola,
        status: charge.status, due_date: charge.dueDate,
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (!dividida) throw e
      avisos.push(`A cobrança de ${NOME_CONTA[parte.conta]} (R$ ${parte.valor.toFixed(2)}) não saiu: ${msg}`)
    }
  }
  return { cobrancas, avisos }
}
