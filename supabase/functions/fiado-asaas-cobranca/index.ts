/**
 * fiado-asaas-cobranca
 * Cria uma cobrança Asaas (PIX, Boleto ou Cartão, à vista ou parcelado) para um fiado,
 * armazena o payment_id e invoice_url na tabela fiados.
 * Loja com duas contas (serviço x peças): fiado com os dois vira DUAS cobranças (fiados.asaas_cobrancas).
 * `valor` opcional = quanto o cliente quer pagar agora (padrão: o saldo todo).
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { chaveAsaas, contaDoFiado, type ContaAsaas } from '../_shared/asaasConta.ts'
import { baseDoFiado, dividirCobranca, MINIMO_ASAAS, temDuasContas } from '../_shared/asaasDivisao.ts'
import { criarCobrancas, NOME_CONTA } from '../_shared/asaasCobrar.ts'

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

    const balance = Math.max(
      (fiado.original_amount || 0) + (fiado.interest_accrued || 0) - (fiado.amount_paid || 0),
      0
    )
    if (balance <= 0) return json({ error: 'Fiado já quitado' }, 400)
    const pedido = body.valor != null && Number(body.valor) > 0 ? Math.min(Number(body.valor), balance) : balance

    // Uma conta só: tudo nela. Duas contas (serviço x peças): o dinheiro de uma nunca cai na outra.
    let partes: { conta: ContaAsaas; valor: number }[]
    const avisos: string[] = []
    if (temDuasContas(settings)) {
      const d = dividirCobranca(await baseDoFiado(sb, fiado.id, fiado), pedido)
      partes = (['servicos', 'pecas'] as ContaAsaas[]).map((c) => ({ conta: c, valor: d[c] })).filter((x) => x.valor > 0.004)
      for (const x of partes.filter((x) => x.valor < MINIMO_ASAAS)) {
        avisos.push(`R$ ${x.valor.toFixed(2)} de ${NOME_CONTA[x.conta]} fica para receber na loja: o Asaas não aceita cobrança abaixo de R$ ${MINIMO_ASAAS},00.`)
      }
      partes = partes.filter((x) => x.valor >= MINIMO_ASAAS)
      if (!partes.length) return json({ error: avisos[0] ?? 'Sem saldo para cobrar' }, 400)
    } else {
      const conta = contaDoFiado(fiado.origin_type)
      if (!chaveAsaas(settings, conta)) return json({ error: 'API Key do Asaas não configurada. Vá em Configurações → Cobrança online.' }, 400)
      partes = [{ conta, valor: pedido }]
    }

    const todayStr = new Date().toISOString().split('T')[0]
    const dueDate = (fiado.due_date || '') > todayStr
      ? fiado.due_date
      : new Date(Date.now() + 3 * 86400000).toISOString().split('T')[0]

    const parcelas = billing_type === 'CREDIT_CARD' ? installment_count : 1
    if (parcelas > 1 && partes.some((x) => x.valor / parcelas < 5)) return json({ error: 'Cada parcela precisa ser de pelo menos R$ 5,00.' }, 400)

    const r = await criarCobrancas({
      settings: settings ?? {},
      partes,
      cliente: { nome: fiado.client_name, telefone: fiado.client_phone || '', cpf: fiado.client_cpf || null, referencia: `fiado-${fiado.id.slice(0, 8)}` },
      billingType: billing_type,
      dueDate,
      parcelas,
      repassarJuros: repassar_juros && parcelas > 1,
      descricao: `Fiado ${fiado.client_name} - ${settings?.company_name || 'Loja'}`,
      externalReference: `fiado-${fiado.id}`,
    })
    avisos.push(...r.avisos)
    const cobrancas = r.cobrancas
    if (!cobrancas.length) return json({ error: avisos.join(' ') || 'Não consegui gerar a cobrança.' }, 500)

    await sb.from('fiados').update({
      asaas_payment_id: cobrancas[0].charge_id,
      asaas_payment_url: cobrancas[0].invoice_url,
      asaas_cobrancas: cobrancas.map((c) => ({ conta: c.conta, valor: c.valor, charge_id: c.charge_id, invoice_url: c.invoice_url })),
      updated_at: new Date().toISOString(),
    }).eq('id', fiado_id)

    const total = parseFloat(cobrancas.reduce((s, c) => s + c.valor, 0).toFixed(2))
    return json({
      ok: true,
      charge_id: cobrancas[0].charge_id,
      invoice_url: cobrancas[0].invoice_url,
      bank_slip_url: cobrancas[0].bank_slip_url,
      value: total,
      parcelas,
      due_date: cobrancas[0].due_date,
      status: cobrancas[0].status,
      billing_type,
      cobrancas,
      avisos,
    })

  } catch (err) {
    console.error('fiado-asaas-cobranca error:', err)
    return json({ error: err instanceof Error ? err.message : String(err) }, 500)
  }
})
