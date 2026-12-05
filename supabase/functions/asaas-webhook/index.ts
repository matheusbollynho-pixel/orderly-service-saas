import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { parteDaVenda } from '../_shared/jurosParcelamento.ts'
import { sha256Hex } from '../_shared/asaasConta.ts'

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

const ASAAS_API_KEY = Deno.env.get('ASAAS_API_KEY')!
const ASAAS_WEBHOOK_TOKEN = Deno.env.get('ASAAS_WEBHOOK_TOKEN')!
const ASAAS_API_URL = 'https://api.asaas.com/v3'
const UAZAPI_BASE_URL = Deno.env.get('UAZAPI_BASE_URL') || 'https://bandara.uazapi.com'
const UAZAPI_INSTANCE_TOKEN = Deno.env.get('UAZAPI_INSTANCE_TOKEN') || ''
const DONO_PHONE = Deno.env.get('DONO_PHONE') || '75988388629'

async function notifyDono(msg: string) {
  if (!DONO_PHONE || !UAZAPI_INSTANCE_TOKEN) return
  try {
    await fetch(`${UAZAPI_BASE_URL}/send/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'token': UAZAPI_INSTANCE_TOKEN },
      body: JSON.stringify({ number: DONO_PHONE, text: msg }),
    })
  } catch { /* silencioso */ }
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, asaas-access-token',
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

function mapBillingType(billingType: string): string {
  if (billingType === 'PIX') return 'pix'
  if (billingType === 'BOLETO') return 'outro'
  if (billingType === 'CREDIT_CARD') return 'cartao'
  return 'outro'
}

function toISODate(): string {
  return new Date().toISOString().split('T')[0]
}

// Hoje em Brasília (UTC-3) como YYYY-MM-DD
function hojeBRT(): string {
  return new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString().split('T')[0]
}

// Próximo vencimento = 1 mês depois do vencimento atual; se já venceu (ou é a
// 1ª vez), 1 mês a partir de hoje. Antes era sempre "próximo dia 10": quem
// pagava dia 8 vencia de novo dia 10 e quem pagava adiantado perdia os dias.
async function proximoVencimento(storeId: string | null): Promise<string> {
  const hoje = hojeBRT()
  let base = hoje
  if (storeId) {
    const { data } = await supabase
      .from('saas_subscriptions')
      .select('due_date')
      .eq('store_id', storeId)
      .eq('status', 'active')
      .order('due_date', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (data?.due_date && data.due_date > hoje) base = data.due_date
  }
  const [y, m, d] = base.split('-').map(Number)
  const alvo = new Date(Date.UTC(y, m, 1)) // 1º dia do mês seguinte
  const ultimoDia = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate()
  alvo.setUTCDate(Math.min(d, ultimoDia)) // 31/01 → 28/02
  return alvo.toISOString().split('T')[0]
}

function planFromRef(ref: string): string | null {
  if (!ref) return null
  const r = ref.toLowerCase()
  if (r.includes('basico') || r.includes('básico') || r.includes('basic')) return 'basic'
  if (r.includes('profissional') || r.includes('pro')) return 'pro'
  if (r.includes('premium')) return 'premium'
  if (r.includes('enterprise')) return 'enterprise'
  return null
}

// Extrai store_id do externalReference — formato: speedseek_{plan}_{store_id}
function storeIdFromRef(ref: string): string | null {
  if (!ref) return null
  // UUID tem 36 chars: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
  const uuidMatch = ref.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  return uuidMatch ? uuidMatch[0] : null
}

function planFromValue(value: number): string {
  if (value <= 90) return 'basic'
  if (value <= 160) return 'pro'
  if (value <= 250) return 'premium'
  return 'enterprise'
}

// ── Buscar dados do cliente no Asaas ─────────────────────────────────────────
async function fetchAsaasCustomer(customerId: string) {
  const res = await fetch(`${ASAAS_API_URL}/customers/${customerId}`, {
    headers: { 'access_token': ASAAS_API_KEY },
  })
  if (!res.ok) return null
  return await res.json()
}

// ── Provisionar novo cliente SaaS ─────────────────────────────────────────────
async function provisionarCliente(payment: Record<string, unknown>) {
  const asaasPaymentId = payment.id as string
  const asaasCustomerId = payment.customer as string
  const valor = parseFloat(String(payment.value || '0'))
  const externalRef = (payment.externalReference as string) || ''
  const subscriptionId = (payment.subscription as string) || null

  // Determina o plano
  const plan = planFromRef(externalRef) || planFromValue(valor)

  console.log(`Provisionando: asaas_payment=${asaasPaymentId} customer=${asaasCustomerId} plan=${plan} valor=${valor}`)

  // O Asaas manda PAYMENT_CONFIRMED e depois PAYMENT_RECEIVED do mesmo
  // pagamento (e reenvia se falhar): registra uma vez só.
  if (asaasPaymentId) {
    const { data: jaTem } = await supabase
      .from('saas_subscriptions')
      .select('id')
      .eq('asaas_payment_id', asaasPaymentId)
      .maybeSingle()
    if (jaTem) return { skipped: true, reason: 'Pagamento já registrado', asaas_payment_id: asaasPaymentId }
  }

  // Prioridade 1: store_id embutido no externalReference (pagamentos gerados pelo sistema)
  const refStoreId = storeIdFromRef(externalRef)
  let existingStore: { id: string; owner_email: string; company_name?: string } | null = null

  if (refStoreId) {
    const { data } = await supabase
      .from('store_settings')
      .select('id, owner_email, company_name')
      .eq('id', refStoreId)
      .maybeSingle()
    existingStore = data ?? null
    if (existingStore) console.log(`Store identificada via externalRef: ${refStoreId}`)
  }

  // Prioridade 2: asaas_customer_id (pagamentos via links do Asaas)
  if (!existingStore) {
    const { data } = await supabase
      .from('store_settings')
      .select('id, owner_email, company_name')
      .eq('asaas_customer_id', asaasCustomerId)
      .maybeSingle()
    existingStore = data ?? null
    if (existingStore) console.log(`Store identificada via asaas_customer_id: ${asaasCustomerId}`)
  }

  // Buscar dados do cliente no Asaas antecipadamente (usado para identificação e fallbacks)
  const customer = (payment._customer as Record<string, unknown>) || (asaasCustomerId ? await fetchAsaasCustomer(asaasCustomerId) : null)

  // Prioridade 3: vincular por e-mail caso a cobrança tenha vindo sem externalReference e sem asaas_customer_id salvo
  if (!existingStore && customer?.email) {
    const custEmail = String(customer.email).trim().toLowerCase()
    const { data } = await supabase
      .from('store_settings')
      .select('id, owner_email, company_name')
      .ilike('owner_email', custEmail)
      .maybeSingle()
    if (data) {
      existingStore = data
      console.log(`Store identificada via email do cliente Asaas: ${custEmail}`)
      if (asaasCustomerId) {
        await supabase.from('store_settings').update({ asaas_customer_id: asaasCustomerId }).eq('id', data.id)
      }
    }
  }

  if (existingStore) {
    // Cliente já existe — atualiza plano e registra renovação
    console.log(`Cliente já existe (${existingStore.id}) — registrando renovação`)
    const vencimento = await proximoVencimento(existingStore.id)

    // 1. PRIMEIRO LIBERA A LOJA (A prioridade do cliente é ter o acesso ativo!)
    const { error: lojaErr } = await supabase.from('store_settings')
      .update({ plan, active: true, updated_at: new Date().toISOString() })
      .eq('id', existingStore.id)
    if (lojaErr) throw new Error(`Erro ao liberar loja: ${lojaErr.message}`)

    // 2. REGISTRA A ASSINATURA COM FALLBACKS SEGUROS (Impede erro de NOT NULL no banco)
    const safeEmail = existingStore.owner_email || (customer?.email as string) || 'sem-email@speedseekos.com.br'
    const safeName = existingStore.company_name || safeEmail || 'Cliente SpeedSeek OS'

    const { error: subErr } = await supabase.from('saas_subscriptions').insert({
      store_id: existingStore.id,
      asaas_payment_id: asaasPaymentId,
      asaas_customer_id: asaasCustomerId,
      plan,
      status: 'active',
      owner_email: safeEmail,
      owner_name: safeName,
      amount: valor,
      paid_at: new Date().toISOString(),
      due_date: vencimento,
    })
    // 23505 = os dois avisos do Asaas chegaram juntos; o outro já registrou
    if (subErr?.code === '23505') return { skipped: true, reason: 'Pagamento já registrado' }
    if (subErr) {
      // Loja já está liberada com sucesso; apenas loga o aviso para não travar o webhook
      console.error(`Aviso ao registrar pagamento em saas_subscriptions: ${subErr.message}`)
    }

    const planLabel: Record<string, string> = { basic: 'Básico', pro: 'Profissional', premium: 'Premium' }
    await notifyDono(`💰 *Pagamento recebido!*\n🏪 ${safeName}\n📧 ${safeEmail}\n💼 Plano: ${planLabel[plan] || plan}\n💵 R$ ${valor.toFixed(2)}\n📅 Próximo vencimento: ${vencimento}`)
    return { ok: true, action: 'renovacao', store_id: existingStore.id, plan }
  }

  // Cliente novo só nasce de link de assinatura (referência com nome do plano).
  // Cobrança avulsa sem referência criada à mão no Asaas criava loja e mandava
  // convite pro e-mail de quem pagou.
  if (!planFromRef(externalRef)) {
    await notifyDono(`*Pagamento no Asaas sem loja identificada*
Pagamento ${asaasPaymentId} de R$ ${valor.toFixed(2)} (cliente Asaas ${asaasCustomerId}). Nenhuma loja liberada, confira no painel.`)
    return { skipped: true, reason: 'Pagamento sem referência de plano e sem loja vinculada' }
  }

  // Cliente novo — validação segura dos dados retornados do Asaas
  if (!customer) {
    console.error(`Cliente Asaas não encontrado: ${asaasCustomerId}`)
    await notifyDono(`*Pagamento Asaas não provisionado*\nPagamento ${asaasPaymentId} recebido, mas cliente ${asaasCustomerId} não foi encontrado na API do Asaas.`)
    return { skipped: true, reason: `Cliente Asaas ${asaasCustomerId} não encontrado na API` }
  }

  const ownerEmail = (customer.email as string) || ''
  const ownerName = ((customer.company || customer.name) as string) || 'Cliente'
  const ownerPhone = ((customer.mobilePhone || customer.phone || '') as string)
  const companyName = ((customer.company || customer.name) as string) || 'Oficina'

  if (!ownerEmail) {
    console.error(`Cliente ${asaasCustomerId} não tem email cadastrado no Asaas`)
    await notifyDono(`*Pagamento Asaas sem e-mail*\nPagamento ${asaasPaymentId} de ${ownerName} recebido, mas não há e-mail cadastrado para criar o acesso.`)
    return { skipped: true, reason: `Cliente ${asaasCustomerId} não tem email cadastrado no Asaas` }
  }

  console.log(`Novo cliente: ${ownerName} <${ownerEmail}> plano=${plan}`)

  // Criar store em store_settings
  const subdomain = ownerEmail.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '') + Date.now().toString().slice(-4)

  const { data: newStore, error: storeErr } = await supabase
    .from('store_settings')
    .insert({
      company_name: companyName,
      owner_email: ownerEmail,
      store_phone: ownerPhone,
      subdomain,
      plan,
      active: true,
      onboarded: false,
      asaas_customer_id: asaasCustomerId,
    })
    .select('id')
    .single()

  if (storeErr || !newStore) {
    throw new Error(`Erro ao criar store: ${storeErr?.message}`)
  }

  const storeId = newStore.id
  console.log(`Store criada: ${storeId}`)

  // Criar usuário no Supabase Auth e enviar convite
  const { data: inviteData, error: inviteErr } = await supabase.auth.admin.inviteUserByEmail(ownerEmail, {
    data: { store_id: storeId, plan, company_name: companyName },
    redirectTo: `https://app.speedseekos.com.br/`,
  })

  if (inviteErr) {
    console.error(`Erro ao convidar usuário: ${inviteErr.message}`)
    // Não lança erro — store já foi criada, pode reenviar depois
  } else {
    const userId = inviteData?.user?.id
    console.log(`Usuário convidado: ${userId}`)

    if (userId) {
      // Criar store_member
      const { error: memberErr } = await supabase.from('store_members').insert({
        store_id: storeId,
        user_id: userId,
        role: 'owner',
        active: true,
        email: ownerEmail,
      })
      if (memberErr) console.error(`Erro ao criar store_member: ${memberErr.message}`)
    }
  }

  // Registrar na saas_subscriptions com fallbacks seguros
  await supabase.from('saas_subscriptions').insert({
    store_id: storeId,
    asaas_payment_id: asaasPaymentId,
    asaas_customer_id: asaasCustomerId,
    plan,
    status: 'active',
    owner_name: ownerName || companyName || 'Cliente',
    owner_email: ownerEmail || 'sem-email@speedseekos.com.br',
    owner_phone: ownerPhone,
    company_name: companyName,
    amount: valor,
    paid_at: new Date().toISOString(),
    due_date: await proximoVencimento(null),
  })

  // Notificar dono via WhatsApp
  const planLabel: Record<string, string> = { basic: 'Básico', pro: 'Profissional', premium: 'Premium' }
  await notifyDono(`🎉 *Novo cliente SpeedSeek OS!*\n\n👤 ${ownerName}\n📧 ${ownerEmail}\n📱 ${ownerPhone}\n🏪 ${companyName}\n💼 Plano: ${planLabel[plan] || plan}\n💰 R$ ${valor.toFixed(2)}\n\n⚙️ Configure o WhatsApp e IA para este cliente.`)

  return { ok: true, action: 'novo_cliente', store_id: storeId, plan, email: ownerEmail }
}

// ── Estorno de mensalidade ─────────────────────────────────────────────────────
async function estornarAssinatura(payment: Record<string, unknown>, event: string) {
  const asaasPaymentId = (payment?.id as string) || ''
  if (!asaasPaymentId) return { skipped: true, reason: 'Sem id de pagamento' }

  const { data: sub } = await supabase
    .from('saas_subscriptions')
    .select('id, store_id, status, owner_email')
    .eq('asaas_payment_id', asaasPaymentId)
    .maybeSingle()
  // Não é mensalidade (pode ser OS/fiado/balcão) — não mexe
  if (!sub) return { skipped: true, reason: 'Estorno sem assinatura vinculada', event }
  if (sub.status === 'cancelled') return { skipped: true, reason: 'Já estornado' }

  const { error } = await supabase.from('saas_subscriptions').update({ status: 'cancelled' }).eq('id', sub.id)
  if (error) throw new Error(`Erro ao marcar estorno: ${error.message}`)

  // Só bloqueia se esse era o pagamento que mantinha a loja liberada
  const { data: ultima } = await supabase
    .from('saas_subscriptions')
    .select('id')
    .eq('store_id', sub.store_id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const bloqueou = ultima?.id === sub.id
  if (bloqueou) {
    const { error: lojaErr } = await supabase.from('store_settings').update({ active: false }).eq('id', sub.store_id)
    if (lojaErr) throw new Error(`Erro ao bloquear loja: ${lojaErr.message}`)
  }

  const motivo = event === 'PAYMENT_REFUNDED' ? 'Estorno' : 'Chargeback'
  await notifyDono(`*${motivo} de mensalidade*\nLoja: ${sub.owner_email}\nPagamento ${asaasPaymentId}\n${bloqueou ? 'Loja BLOQUEADA.' : 'Loja segue liberada (tem pagamento mais novo).'}`)
  return { ok: true, action: 'estorno', store_id: sub.store_id, bloqueou }
}

// ── Nota de Balcão ─────────────────────────────────────────────────────────
async function finalizarBalcao(orderId: string, valor: number, metodo: string, asaasPaymentId: string, conta: string | null = null) {
  const { data: order, error: fetchErr } = await supabase
    .from('balcao_orders')
    .select('*, balcao_items(*)')
    .eq('id', orderId)
    .maybeSingle()

  if (fetchErr) throw fetchErr
  if (!order) return { skipped: true, reason: 'Nota de balcão não encontrada' }
  if (order.status === 'finalizada') return { skipped: true, reason: 'Nota já finalizada' }
  // Venda cancelada (ex.: pedido do site cancelado) e o cliente pagou depois: não finaliza nem baixa estoque;
  // o dinheiro precisa ser devolvido pelo Asaas
  if (order.status === 'cancelada') {
    console.error('asaas-webhook: pagamento de venda CANCELADA', orderId, asaasPaymentId, valor)
    await notifyDono(`⚠️ Pagamento Asaas ${asaasPaymentId} (R$ ${valor.toFixed(2)}) caiu numa venda CANCELADA (${orderId.slice(0, 8)}). Devolver o dinheiro ao cliente.`)
    return { skipped: true, reason: 'Venda cancelada: devolver o pagamento' }
  }

  const { data: existingCf } = await supabase
    .from('cash_flow')
    .select('id')
    .eq('balcao_order_id', orderId)
    .ilike('notes', `%${asaasPaymentId}%`)
    .maybeSingle()

  if (existingCf) return { skipped: true, reason: 'Pagamento Asaas já registrado' }

  const items: { type: string; product_id: string | null; quantity: number; unit_price: number; description: string }[]
    = order.balcao_items ?? []

  const subtotal = items.reduce((s, i) => s + i.unit_price * i.quantity, 0)
  const calculado = order.discount_pct > 0
    ? subtotal * (1 - order.discount_pct / 100)
    : subtotal
  // O % de desconto é gravado com 2 casas: em venda grande o recalculado passa centavos do total real
  // (pedido do site com desconto Pix + frete) e a venda ficava "parcial". O total gravado é a referência.
  const effectiveTotal = Number(order.total) > 0 ? Math.min(calculado, Number(order.total)) : calculado

  const manualPayments: { method: string; amount: number }[] =
    Array.isArray(order.payment_methods) ? order.payment_methods : []
  const totalManual = manualPayments.reduce((s, p) => s + (p.amount || 0), 0)

  const { data: cfPrev } = await supabase
    .from('cash_flow')
    .select('amount')
    .eq('balcao_order_id', orderId)
  const totalCfPrev = (cfPrev || []).reduce((s: number, r: { amount: number }) => s + (r.amount || 0), 0)

  const totalPaidAfter = totalManual + totalCfPrev + valor

  const itemsSummary = items.map(i => `${i.quantity}x ${i.description}`).join(', ')
  const description = `Nota Balcão${order.client_name ? ` - ${order.client_name}` : ''}: ${itemsSummary}`

  const { error: cfErr } = await supabase.from('cash_flow').insert({
    store_id: order.store_id,
    type: 'entrada',
    amount: valor,
    description,
    category: 'venda_balcao',
    payment_method: metodo,
    date: toISODate(),
    notes: `Pago via Asaas (${asaasPaymentId})`,
    balcao_order_id: orderId,
    asaas_conta: conta, // conta Asaas da loja (serviços/peças) — divide as próximas cobranças
  })
  if (cfErr) throw cfErr

  // Folga de 1 centavo por pagamento: no cartão parcelado cada parcela chega separada e arredondada
  const folga = 0.01 * Math.max(1, (cfPrev?.length ?? 0) + 1)
  if (totalPaidAfter < effectiveTotal - folga) {
    return { ok: true, order_id: orderId, amount: valor, method: metodo, status: 'parcial' }
  }

  let firstMovId: string | null = null
  for (const item of items) {
    if (item.type === 'estoque' && item.product_id) {
      const { data: mov, error: movErr } = await supabase
        .from('inventory_movements')
        .insert({
          store_id: order.store_id,
          product_id: item.product_id,
          type: 'saida_balcao',
          quantity: item.quantity,
          unit_price: item.unit_price,
          notes: `Nota Balcão #${orderId.slice(0, 8)} (Asaas)`,
          balcao_order_id: orderId,
        })
        .select()
        .single()
      if (movErr) throw movErr
      if (!firstMovId) firstMovId = mov.id
    }
  }

  if (firstMovId) {
    await supabase.from('cash_flow')
      .update({ inventory_movement_id: firstMovId })
      .eq('balcao_order_id', orderId)
      .is('inventory_movement_id', null)
      .limit(1)
  }

  // Forma de pagamento da venda = o que foi lançado à mão + cada parte paga pelo Asaas.
  // Sem isso a venda ficava com o padrão "dinheiro" (relatórios e a NFC-e saíam como dinheiro num Pix).
  const { data: pagosAsaas } = await supabase
    .from('cash_flow')
    .select('amount, payment_method')
    .eq('balcao_order_id', orderId)
    .eq('type', 'entrada')
    .ilike('notes', 'Pago via Asaas%')
  const doBalcao = (m: string) => (m === 'cartao' ? 'cartao_credito' : m)
  const formas = [
    ...manualPayments,
    ...(pagosAsaas || []).map((r: { amount: number; payment_method: string }) => ({ method: doBalcao(r.payment_method), amount: Number(r.amount) })),
  ]
  const principal = [...formas].sort((a, b) => b.amount - a.amount)[0]?.method ?? doBalcao(metodo)

  await supabase.from('balcao_orders')
    .update({
      status: 'finalizada', finalized_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      payment_method: principal, payment_methods: formas,
    })
    .eq('id', orderId)

  return { ok: true, order_id: orderId, amount: valor, method: metodo, status: 'finalizada' }
}

// ── OS ─────────────────────────────────────────────────────────────────────
async function finalizarOS(orderId: string, valor: number, metodo: string, asaasPaymentId: string, conta: string | null = null) {
  const { data: order, error: fetchErr } = await supabase
    .from('service_orders')
    .select('id, status, client_name, equipment, store_id, problem_description')
    .eq('id', orderId)
    .maybeSingle()

  if (fetchErr) throw fetchErr
  if (!order) return { skipped: true, reason: 'OS não encontrada' }

  const { data: existing } = await supabase
    .from('payments')
    .select('id')
    .eq('order_id', orderId)
    .eq('reference', asaasPaymentId)
    .maybeSingle()

  if (existing) return { skipped: true, reason: 'Pagamento já registrado' }

  const { error: payErr } = await supabase.from('payments').insert({
    store_id: order.store_id,
    order_id: orderId,
    amount: valor,
    discount_amount: 0,
    method: metodo,
    reference: asaasPaymentId,
    notes: 'Pago via Asaas',
    asaas_conta: conta, // conta Asaas da loja (serviços/peças) — divide as próximas cobranças
  })
  if (payErr) throw payErr

  const { data: materials } = await supabase
    .from('materials')
    .select('valor, quantidade')
    .eq('order_id', orderId)

  const { data: payments } = await supabase
    .from('payments')
    .select('amount, discount_amount')
    .eq('order_id', orderId)

  const totalOS = (materials || []).reduce((s, m) => s + ((m.valor || 0) * (parseFloat(m.quantidade) || 0)), 0)
  const totalPaid = (payments || []).reduce((s, p) => s + (p.amount || 0) + (p.discount_amount || 0), 0)

  // Decisão 3 da v2: quitar só vira Entregue se a moto já está Pronta (concluida) ou se é Express.
  // Em serviço continua na oficina (a tela mostra o selo "Pago").
  const express = String(order.problem_description || '').toLowerCase().includes('cadastro express')
  if (totalPaid >= totalOS - 0.01 && totalOS > 0 && order.status !== 'concluida_entregue' && (order.status === 'concluida' || express)) {
    await supabase.from('service_orders')
      .update({ status: 'concluida_entregue', exit_date: new Date().toISOString() })
      .eq('id', orderId)
    return { ok: true, order_id: orderId, amount: valor, method: metodo, status: 'concluida_entregue' }
  }

  return { ok: true, order_id: orderId, amount: valor, method: metodo, status: totalPaid >= totalOS - 0.01 && totalOS > 0 ? 'pago_na_oficina' : 'parcial' }
}

// ── Fiado ───────────────────────────────────────────────────────────────────
async function finalizarFiado(fiadoId: string, valor: number, metodo: string, asaasPaymentId: string, conta: string | null = null) {
  const { data: fiado, error: fetchErr } = await supabase
    .from('fiados')
    .select('id, client_name, amount_paid, original_amount, interest_accrued, status, origin_type, origin_id, store_id')
    .eq('id', fiadoId)
    .maybeSingle()

  if (fetchErr) throw fetchErr
  if (!fiado) return { skipped: true, reason: 'Fiado não encontrado' }
  if (fiado.status === 'pago') return { skipped: true, reason: 'Fiado já quitado' }

  const { data: existing } = await supabase
    .from('fiado_payments')
    .select('id')
    .eq('fiado_id', fiadoId)
    .eq('notes', `Asaas ${asaasPaymentId}`)
    .maybeSingle()
  if (existing) return { skipped: true, reason: 'Pagamento Asaas já registrado' }

  await supabase.from('fiado_payments').insert({
    store_id: fiado.store_id,
    fiado_id: fiadoId,
    amount: valor,
    method: metodo,
    notes: `Asaas ${asaasPaymentId}`,
    received_by: 'Asaas',
    asaas_conta: conta, // conta Asaas da loja (serviços/peças) — divide as próximas cobranças
  })

  const newAmountPaid = (fiado.amount_paid || 0) + valor
  const totalOwed = (fiado.original_amount || 0) + (fiado.interest_accrued || 0)
  // Tolerância de centavos: parcelas com juros repassados somam a parte do fiado com arredondamento
  const newStatus = newAmountPaid >= totalOwed - 0.05 ? 'pago' : 'parcial'

  await supabase.from('fiados').update({
    amount_paid: newAmountPaid,
    status: newStatus,
    updated_at: new Date().toISOString(),
  }).eq('id', fiadoId)

  if (newStatus === 'pago' && fiado.origin_id && fiado.origin_type === 'balcao') {
    await supabase.from('balcao_orders').update({ status: 'finalizada' }).eq('id', fiado.origin_id)
  }

  await supabase.from('cash_flow').insert({
    store_id: fiado.store_id,
    type: 'entrada',
    description: `Fiado recebido - ${fiado.client_name || 'Cliente'}`,
    amount: valor,
    payment_method: metodo,
    date: toISODate(),
    notes: `Pago via Asaas (${asaasPaymentId})`,
  })

  // Nota fiscal do que este pagamento cobriu (só se a loja marcou a forma em Configurações › Nota fiscal)
  await emitirNotaDoFiado(fiado.store_id, fiadoId)

  return { ok: true, fiado_id: fiadoId, amount: valor, method: metodo, status: newStatus }
}

// Pede a NFC-e do fiado à função fiscal (chamada interna) sem segurar a resposta ao Asaas.
async function emitirNotaDoFiado(storeId: string | null, fiadoId: string) {
  if (!storeId) return
  const { data: cfg } = await supabase.from('store_settings').select('fiscal_ativo, fiscal_auto_formas').eq('id', storeId).maybeSingle()
  if (!cfg?.fiscal_ativo || !(Array.isArray(cfg.fiscal_auto_formas) && cfg.fiscal_auto_formas.length)) return
  const pedir = () => fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/fiscal`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ acao: 'emitir_nfce_fiado', fiado_id: fiadoId, store_id: storeId, auto: true }),
  }).then(async (r) => ({ status: r.status, texto: (await r.text()).slice(0, 300) }))
  const tarefa = (async () => {
    let r = await pedir()
    // Dois pagamentos juntos (serviço e peças): espera a outra nota terminar e tenta de novo
    if (/sendo montada/.test(r.texto)) { await new Promise((ok) => setTimeout(ok, 4000)); r = await pedir() }
    console.log('nota do fiado', fiadoId, r.status, r.texto)
  })().catch((e) => console.error('nota do fiado falhou', fiadoId, e))
  // @ts-ignore EdgeRuntime existe no runtime do Supabase
  EdgeRuntime.waitUntil(tarefa)
}

// ── Servidor ───────────────────────────────────────────────────────────────
// Pagamento vindo da conta Asaas de uma loja: só OS, venda do Balcão ou fiado DAQUELA loja.
async function pagamentoDaLoja(storeId: string, conta: string, event: string, payment: Record<string, unknown> | undefined) {
  if (!payment || !['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'].includes(event)) return { skipped: true, event }
  const ref = (payment.externalReference as string) || ''
  const valor = parteDaVenda(parseFloat(String(payment.value || '0')), payment.description as string | null)
  const metodo = mapBillingType((payment.billingType as string) || '')
  const pid = (payment.id as string) || ''
  console.log('asaas-webhook loja', storeId, 'event:', event, 'ref:', ref, 'id:', pid)

  if (ref.startsWith('fiado-')) {
    const fiadoId = ref.slice(6)
    const { data: f } = await supabase.from('fiados').select('id').eq('id', fiadoId).eq('store_id', storeId).maybeSingle()
    if (!f) return { skipped: true, reason: 'Fiado não é desta loja', ref }
    return await finalizarFiado(fiadoId, valor, metodo, pid, conta)
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref)) {
    // Cobrança criada direto no painel do Asaas (sem referência do sistema): não é com a gente
    return { skipped: true, reason: 'Cobrança sem referência do SpeedSeekOS', ref }
  }
  const { data: os } = await supabase.from('service_orders').select('id').eq('id', ref).eq('store_id', storeId).maybeSingle()
  if (os) return await finalizarOS(ref, valor, metodo, pid, conta)
  const { data: venda } = await supabase.from('balcao_orders').select('id').eq('id', ref).eq('store_id', storeId).maybeSingle()
  if (venda) return await finalizarBalcao(ref, valor, metodo, pid, conta)
  return { skipped: true, reason: 'Referência não é desta loja', ref }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    // Verificar token de autenticação do Asaas
    // Aceita também service_role key no Authorization header (para testes internos)
    const webhookToken = req.headers.get('asaas-access-token')
    const authHeader = req.headers.get('authorization') || ''
    const isServiceRole = authHeader === `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`

    // Conta Asaas de uma LOJA (webhook criado pelo asaas-conectar): ?loja=<id>&conta=pecas|servicos,
    // token só daquela conta. Só confirma OS/venda/fiado da própria loja; mensalidade nunca entra aqui.
    const params = new URL(req.url).searchParams
    const lojaParam = params.get('loja')
    if (lojaParam) {
      const conta = params.get('conta') ?? ''
      if (!/^[0-9a-f-]{36}$/i.test(lojaParam) || !['pecas', 'servicos'].includes(conta) || !webhookToken) {
        return json({ error: 'Unauthorized' }, 401)
      }
      const { data: reg } = await supabase.from('asaas_webhook_lojas').select('token_hash')
        .eq('store_id', lojaParam).eq('conta', conta).maybeSingle()
      if (!reg || reg.token_hash !== await sha256Hex(webhookToken)) {
        console.warn('Token de loja inválido', lojaParam, conta)
        return json({ error: 'Unauthorized' }, 401)
      }
      const body = await req.json()
      return json(await pagamentoDaLoja(lojaParam, conta, body?.event as string, body?.payment as Record<string, unknown>))
    }

    // Sem ASAAS_WEBHOOK_TOKEN configurado recusa tudo (antes aceitava qualquer
    // chamada — dava pra forjar PAYMENT_CONFIRMED e liberar loja de graça).
    const tokenOk = !!ASAAS_WEBHOOK_TOKEN && webhookToken === ASAAS_WEBHOOK_TOKEN
    if (!tokenOk && !isServiceRole) {
      console.warn('Token inválido')
      return json({ error: 'Unauthorized' }, 401)
    }

    const body = await req.json()
    const event = body?.event as string
    const payment = body?.payment as Record<string, unknown>

    console.log('asaas-webhook event:', event, 'ref:', payment?.externalReference, 'id:', payment?.id)

    // Estorno / chargeback de mensalidade: antes era ignorado e a loja seguia liberada
    if (['PAYMENT_REFUNDED', 'PAYMENT_CHARGEBACK_REQUESTED'].includes(event)) {
      return json(await estornarAssinatura(payment, event))
    }

    if (!['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'].includes(event)) {
      return json({ skipped: true, event })
    }

    const externalRef = (payment?.externalReference as string) || ''
    const valor = parseFloat(String(payment?.value || '0'))
    const metodo = mapBillingType((payment?.billingType as string) || '')
    const asaasPaymentId: string = (payment?.id as string) || ''

    // ── Detectar se é provisionamento SaaS ─────────────────────────────────
    // Referências de planos SaaS: "basico", "profissional", "premium" (e variações)
    // Referências internas de OS/Balcão/Fiado: UUIDs ou "fiado-{uuid}"
    const isSaasRef = planFromRef(externalRef) !== null
    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(externalRef)
    const isFiado = externalRef.startsWith('fiado-')

    if (!isUUID && !isFiado && (isSaasRef || !externalRef)) {
      // É pagamento de assinatura SaaS
      const result = await provisionarCliente(payment)
      return json(result)
    }

    // ── Pagamento interno (OS / Balcão / Fiado) ─────────────────────────────
    const orderId = externalRef
    // Juros do parcelamento repassados ao cliente: na OS/nota entra só a parte dela (o acréscimo cobre a taxa)
    const valorVenda = parteDaVenda(valor, payment?.description as string | null)

    if (isFiado) {
      const fiadoId = orderId.replace('fiado-', '')
      const result = await finalizarFiado(fiadoId, valorVenda, metodo, asaasPaymentId)
      return json(result)
    }

    // Tenta OS
    const { data: os } = await supabase
      .from('service_orders')
      .select('id')
      .eq('id', orderId)
      .maybeSingle()

    if (os) {
      const result = await finalizarOS(orderId, valorVenda, metodo, asaasPaymentId)
      return json(result)
    }

    // Tenta nota de balcão
    const { data: balcao } = await supabase
      .from('balcao_orders')
      .select('id')
      .eq('id', orderId)
      .maybeSingle()

    if (balcao) {
      const result = await finalizarBalcao(orderId, valorVenda, metodo, asaasPaymentId)
      return json(result)
    }

    return json({ skipped: true, reason: 'Referência não reconhecida', externalRef })

  } catch (err) {
    console.error('asaas-webhook error:', err)
    return json({ error: String(err) }, 500)
  }
})
