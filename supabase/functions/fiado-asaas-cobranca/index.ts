/**
 * fiado-asaas-cobranca
 * Cria uma cobrança Asaas (PIX, Boleto ou Cartão, à vista ou parcelado) para um fiado,
 * armazena o payment_id e invoice_url na tabela fiados.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { acrescimoParcela, marcaJuros, valorComJuros } from '../_shared/jurosParcelamento.ts'
import { chaveAsaas, contaDoFiado, silenciarClienteAsaas } from '../_shared/asaasConta.ts'

const sb = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

function onlyDigits(v: string) { return (v || '').replace(/\D/g, '') }

const ASAAS_URL = 'https://api.asaas.com/v3'

async function asaasRequest(apiKey: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${ASAAS_URL}${path}`, {
    method,
    headers: { 'access_token': apiKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data?.errors?.[0]?.description || JSON.stringify(data))
  return data
}

async function findOrCreateCustomer(apiKey: string, name: string, phone: string, cpf: string | null, externalRef: string) {
  const cpfClean = onlyDigits(cpf || '')
  const phoneClean = onlyDigits(phone || '')

  if (cpfClean.length === 11) {
    const found = await asaasRequest(apiKey, 'GET', `/customers?cpfCnpj=${cpfClean}&limit=1`).catch(() => null)
    if (found?.data?.length > 0) return found.data[0].id
  }

  if (externalRef) {
    const found = await asaasRequest(apiKey, 'GET', `/customers?externalReference=${externalRef}&limit=1`).catch(() => null)
    if (found?.data?.length > 0) {
      const c = found.data[0]
      if (cpfClean.length === 11 && !c.cpfCnpj) {
        await asaasRequest(apiKey, 'PUT', `/customers/${c.id}`, { cpfCnpj: cpfClean }).catch(() => null)
      }
      return c.id
    }
  }

  const payload: Record<string, string> = { name: name || 'Cliente', mobilePhone: phoneClean }
  if (cpfClean.length === 11) payload.cpfCnpj = cpfClean
  if (externalRef) payload.externalReference = externalRef

  const created = await asaasRequest(apiKey, 'POST', '/customers', payload)
  return created.id
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    // Robôs do servidor (cobrança automática do fiado, atendimento por IA) chamam com a chave interna;
    // o app chama com o login do usuário e só enxerga fiado da própria loja.
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return json({ error: 'Não autorizado' }, 401)
    const interno = token === Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    let loja: string | null = null
    if (!interno) {
      const { data: quem } = await sb.auth.getUser(token)
      if (!quem?.user) return json({ error: 'Não autorizado' }, 401)
      const comoUsuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
      })
      const { data } = await comoUsuario.rpc('get_my_store_id')
      if (!data) return json({ error: 'Usuário sem loja' }, 403)
      loja = data as string
    }

    const body = await req.json()
    const { fiado_id, billing_type = 'PIX' } = body
    if (!['PIX', 'BOLETO', 'CREDIT_CARD'].includes(billing_type)) return json({ error: 'Forma de cobrança inválida' }, 400)
    const installment_count = Math.min(Math.max(Math.trunc(Number(body.installment_count) || 1), 1), 12)
    // Repassar ao cliente os juros do parcelamento (só cartão parcelado; % vem da tabela da loja, nunca da tela)
    const repassar_juros = body.repassar_juros === true

    if (!fiado_id) return json({ error: 'fiado_id obrigatório' }, 400)

    const { data: fiado, error } = await sb
      .from('fiados')
      .select('*')
      .eq('id', fiado_id)
      .single()

    if (error || !fiado || (!interno && fiado.store_id !== loja)) return json({ error: 'Fiado não encontrado' }, 404)

    const { data: settings } = await sb
      .from('store_settings')
      .select('asaas_api_key, asaas_api_key_servicos, asaas_notificar_cliente, company_name, asaas_acrescimo_parcelas')
      .eq('id', fiado.store_id)
      .maybeSingle()

    // Fiado de OS cobra na conta de serviços (se a loja tiver); do Balcão/avulso, na principal
    const apiKey = chaveAsaas(settings, contaDoFiado(fiado.origin_type))
    if (!apiKey) return json({ error: 'API Key do Asaas não configurada. Vá em Configurações → Loja.' }, 400)

    const balance = Math.max(
      (fiado.original_amount || 0) + (fiado.interest_accrued || 0) - (fiado.amount_paid || 0),
      0
    )
    if (balance <= 0) return json({ error: 'Fiado já quitado' }, 400)

    const customerId = await findOrCreateCustomer(
      apiKey,
      fiado.client_name,
      fiado.client_phone || '',
      fiado.client_cpf || null,
      `fiado-${fiado.id.slice(0, 8)}`
    )
    // Sem notificação paga do Asaas (o link já vai pelo WhatsApp da loja), a menos que a loja ligue
    if (!settings?.asaas_notificar_cliente) await silenciarClienteAsaas(apiKey, customerId)

    const todayStr = new Date().toISOString().split('T')[0]
    const dueDate = (fiado.due_date || '') > todayStr
      ? fiado.due_date
      : new Date(Date.now() + 3 * 86400000).toISOString().split('T')[0]

    const parcelas = billing_type === 'CREDIT_CARD' ? installment_count : 1
    if (parcelas > 1 && balance / parcelas < 5) return json({ error: 'Cada parcela precisa ser de pelo menos R$ 5,00.' }, 400)

    // Juros repassados: soma o acréscimo da loja e marca o valor-base na descrição (o aviso de
    // pagamento registra no fiado só a parte dele)
    let valorCobrado = parseFloat(balance.toFixed(2))
    let descricao = `Fiado ${fiado.client_name} - ${settings?.company_name || 'Loja'}`
    if (repassar_juros && parcelas > 1) {
      const pct = acrescimoParcela(settings?.asaas_acrescimo_parcelas, parcelas)
      if (pct == null) return json({ error: `Configure o acréscimo de ${parcelas}x em Configurações > Cobrança online.` }, 400)
      valorCobrado = valorComJuros(balance, pct)
      descricao = `${descricao} · ${marcaJuros(balance, valorCobrado)}`
    }

    const payload: Record<string, unknown> = {
      customer: customerId,
      billingType: billing_type,
      value: valorCobrado,
      dueDate,
      description: descricao,
      externalReference: `fiado-${fiado.id}`,
      postalService: false,
      sendPaymentByPostalService: false,
    }
    if (parcelas > 1) {
      payload.installmentCount = parcelas
      payload.installmentValue = parseFloat((valorCobrado / parcelas).toFixed(2))
    }
    const charge = await asaasRequest(apiKey, 'POST', '/payments', payload)

    await sb.from('fiados').update({
      asaas_payment_id: charge.id,
      asaas_payment_url: charge.invoiceUrl,
      updated_at: new Date().toISOString(),
    }).eq('id', fiado_id)

    return json({
      ok: true,
      charge_id: charge.id,
      invoice_url: charge.invoiceUrl,
      bank_slip_url: charge.bankSlipUrl || null,
      value: valorCobrado,
      parcelas,
      due_date: charge.dueDate,
      status: charge.status,
      billing_type,
    })

  } catch (err) {
    console.error('fiado-asaas-cobranca error:', err)
    return json({ error: err instanceof Error ? err.message : String(err) }, 500)
  }
})
