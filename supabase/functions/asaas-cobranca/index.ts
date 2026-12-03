import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { chaveAsaas, type ContaAsaas } from '../_shared/asaasConta.ts'
import { baseDaOS, baseDoBalcao, dividirCobranca, MINIMO_ASAAS, temDuasContas } from '../_shared/asaasDivisao.ts'
import { criarCobrancas, NOME_CONTA } from '../_shared/asaasCobrar.ts'

const AVISO_SERVICO_EM_ANDAMENTO = 'Serviço ainda não concluído: se for preciso incluir algo, o valor pode mudar.'

const supabase = createClient(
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
    // Login obrigatório: a loja vem do usuário logado, nunca do pedido (antes, qualquer um com o id criava cobrança).
    // Exceção: chamada interna do servidor (IA de atendimento), com a chave do servidor e o store_id no corpo.
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return json({ error: 'Não autorizado' }, 401)
    const interno = token === Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    const corpo = await req.json()
    let loja: string | null = null
    if (interno) {
      loja = /^[0-9a-f-]{36}$/i.test(String(corpo.store_id ?? '')) ? String(corpo.store_id) : null
      if (!loja) return json({ error: 'store_id obrigatorio' }, 400)
    } else {
      const { data: quem } = await supabase.auth.getUser(token)
      if (!quem?.user) return json({ error: 'Não autorizado' }, 401)
      const comoUsuario = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
      })
      const { data } = await comoUsuario.rpc('get_my_store_id')
      loja = (data as string | null) ?? null
      if (!loja) return json({ error: 'Usuário sem loja' }, 403)
    }

    const body = corpo
    const order_id: string = body.order_id
    const billing_type: string = body.billing_type ?? 'UNDEFINED'
    const due_days: number = body.due_days ?? 3
    const installment_count: number = body.installment_count ?? 1
    // Repassar ao cliente os juros do parcelamento (só cartão parcelado; % vem da tabela da loja, nunca da tela)
    const repassar_juros: boolean = body.repassar_juros === true
    const amount_override: number | null = body.amount != null ? Number(body.amount) : null
    const client_name_override: string | null = body.client_name ?? null
    const client_phone_override: string | null = body.client_phone ?? null
    const client_cpf_override: string | null = body.client_cpf ?? null

    if (!order_id) return json({ error: 'order_id obrigatorio' }, 400)

    // É uma OS da loja? Se não, é uma venda do balcão da loja (o botão do balcão manda o id da venda).
    // Antes só procurava OS: a cobrança do balcão sempre dava "OS nao encontrada".
    const { data: osDaLoja } = await supabase
      .from('service_orders').select('id').eq('id', order_id).eq('store_id', loja).maybeSingle()
    if (!osDaLoja) {
      const { data: vendaDaLoja } = await supabase
        .from('balcao_orders').select('id').eq('id', order_id).eq('store_id', loja).maybeSingle()
      if (!vendaDaLoja) return json({ error: 'OS ou venda nao encontrada' }, 404)
      if (!(amount_override != null && amount_override > 0)) return json({ error: 'Informe o valor da cobranca' }, 400)
    }

    const { data: settings } = await supabase
      .from('store_settings')
      .select('asaas_api_key, asaas_api_key_servicos, asaas_notificar_cliente, company_name, asaas_acrescimo_parcelas')
      .eq('id', loja)
      .maybeSingle()

    // Loja sem nenhuma chave não cobra (qual conta recebe cada parte é decidido mais abaixo)
    const apiKey = chaveAsaas(settings, osDaLoja ? 'servicos' : 'pecas')
    if (!apiKey) return json({ error: 'API Key do Asaas nao configurada. Va em Configuracoes -> Cobranca online.' }, 400)

    let clientName = client_name_override || 'Cliente'
    let clientPhone = client_phone_override || ''
    let cpf: string | null = client_cpf_override
    let pending = 0

    let servicoEmAndamento = false
    if (amount_override != null && amount_override > 0) {
      // Modo direto (Nota de Balcao)
      pending = amount_override
    } else if (amount_override == null) {
      // Modo OS: calcula da base de dados
      const { data: order } = await supabase
        .from('service_orders')
        .select('id, client_name, client_phone, client_id, client_cpf, status')
        .eq('id', order_id)
        .single()

      if (!order) return json({ error: 'OS nao encontrada' }, 404)
      // Moto ainda na oficina: o cliente fica sabendo que o valor pode mudar
      servicoEmAndamento = order.status === 'aberta' || order.status === 'em_andamento'

      clientName = order.client_name || 'Cliente'
      clientPhone = order.client_phone || ''
      // CPF direto na OS (campo client_cpf na service_orders)
      if (order.client_cpf) cpf = order.client_cpf

      const { data: materials } = await supabase
        .from('materials')
        .select('valor, quantidade')
        .eq('order_id', order_id)

      const { data: payments } = await supabase
        .from('payments')
        .select('amount, discount_amount')
        .eq('order_id', order_id)

      const totalOS = (materials || []).reduce((s: number, m: Record<string, unknown>) =>
        s + ((Number(m.valor) || 0) * (parseFloat(String(m.quantidade)) || 0)), 0)
      const totalPaid = (payments || []).reduce((s: number, p: Record<string, unknown>) =>
        s + (Number(p.amount) || 0) + (Number(p.discount_amount) || 0), 0)
      pending = Math.max(totalOS - totalPaid, 0)

      // Complementa com dados do cliente cadastrado
      if (order.client_id) {
        const { data: client } = await supabase
          .from('clients')
          .select('cpf, phone')
          .eq('id', order.client_id)
          .maybeSingle()
        if (!cpf && client?.cpf) cpf = client.cpf
        if (!clientPhone && client?.phone) clientPhone = client.phone
      }
    } else {
      return json({ error: 'Valor invalido ou zerado' }, 400)
    }

    if (pending <= 0) return json({ error: 'Sem saldo pendente' }, 400)

    // Quanto vai para cada conta. Loja com duas contas (serviço x peças): o dinheiro de uma nunca cai na outra,
    // então OS/venda com serviço e peça vira DUAS cobranças. Loja com uma conta: uma cobrança, como sempre.
    let partes: { conta: ContaAsaas; valor: number }[]
    const avisos: string[] = []
    if (temDuasContas(settings)) {
      const base = osDaLoja ? await baseDaOS(supabase, order_id) : await baseDoBalcao(supabase, order_id)
      if (base.totalServ + base.totalPecas <= 0) {
        return json({ error: 'Sem itens lançados: não dá para saber o que é serviço e o que é peça. Lance os itens antes de cobrar.' }, 400)
      }
      const d = dividirCobranca(base, pending)
      partes = (['servicos', 'pecas'] as ContaAsaas[]).map((c) => ({ conta: c, valor: d[c] })).filter((x) => x.valor > 0.004)
      for (const x of partes.filter((x) => x.valor < MINIMO_ASAAS)) {
        avisos.push(`R$ ${x.valor.toFixed(2)} de ${NOME_CONTA[x.conta]} fica para receber na loja: o Asaas não aceita cobrança abaixo de R$ ${MINIMO_ASAAS},00.`)
      }
      partes = partes.filter((x) => x.valor >= MINIMO_ASAAS)
      if (!partes.length) return json({ error: avisos[0] ?? 'Sem saldo pendente' }, 400)
    } else {
      partes = [{ conta: osDaLoja ? 'servicos' : 'pecas', valor: pending }]
    }

    const dueDate = new Date()
    dueDate.setDate(dueDate.getDate() + due_days)

    let descricao = `Nota #${order_id.slice(0, 8)} - ${settings?.company_name || 'Loja'}`
    if (servicoEmAndamento) descricao += ` · ${AVISO_SERVICO_EM_ANDAMENTO}`
    const r = await criarCobrancas({
      settings: settings ?? {},
      partes,
      cliente: { nome: clientName, telefone: clientPhone, cpf, referencia: order_id },
      billingType: billing_type,
      dueDate: dueDate.toISOString().split('T')[0],
      parcelas: installment_count,
      repassarJuros: repassar_juros,
      descricao,
      externalReference: order_id,
    })
    const cobrancas = r.cobrancas
    avisos.push(...r.avisos)
    if (!cobrancas.length) return json({ error: avisos.join(' ') || 'Não consegui gerar a cobrança.' }, 500)

    const primeira = cobrancas[0]
    return json({
      ok: true,
      // Campos de sempre (primeira cobrança) para telas antigas; `cobrancas` traz todas
      charge_id: primeira.charge_id,
      value: parseFloat(cobrancas.reduce((s, c) => s + c.valor, 0).toFixed(2)),
      due_date: primeira.due_date,
      invoice_url: primeira.invoice_url,
      bank_slip_url: primeira.bank_slip_url,
      pix_qr_code: primeira.pix_qr_code,
      status: primeira.status,
      cobrancas,
      avisos,
    })

  } catch (err) {
    console.error('asaas-cobranca error:', String(err))
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: msg }, 500)
  }
})
