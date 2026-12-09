import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { sendWhatsAppText, normalizeBrPhone, type StoreWhatsAppConfig } from '../_shared/whatsapp.ts'
import { logAiUsage, checkAiBudget } from '../_shared/aiUsage.ts'

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)
const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY') || ''

const AI_MODEL = 'claude-haiku-5-5'

/** Texto da loja com {{nome}} e {{empresa}} trocados (mesma regra de src/lib/birthdayService.ts) */
function montarMensagem(template: string, nome: string, empresa: string): string {
  const primeiro = (nome || '').trim().split(/\s+/)[0] || ''
  return template
    .replace(/\s*\{\{nome\}\}/g, primeiro ? `, ${primeiro}` : '')
    .replace(/\{\{empresa\}\}/g, empresa)
}

/** Primeiro "N%" do texto da loja. null = a mensagem não oferece desconto (não grava desconto). */
function descontoDoTexto(texto: string): number | null {
  const m = texto.match(/(\d{1,2}(?:[.,]\d+)?)\s*%/)
  return m ? Number(m[1].replace(',', '.')) : null
}

/** "Válido por N dias" → N (padrão 7) */
function validadeDoTexto(texto: string): number {
  const m = texto.match(/(\d{1,3})\s*dias?/i)
  const n = m ? Number(m[1]) : 7
  return n >= 1 && n <= 90 ? n : 7
}

const numerosDe = (t: string): string[] => [...(t.match(/\d+(?:[.,]\d+)?/g) || [])]

/**
 * A IA só deixa a mensagem mais pessoal. Trava no código: todo número da mensagem da loja tem que
 * continuar lá, e a IA não pode trazer número novo (desconto, prazo, preço) que não veio dos dados.
 * Se quebrar a trava, vai a mensagem da loja sem mudança.
 */
function iaRespeitouNumeros(base: string, contexto: string, saida: string): boolean {
  const saidaNums = numerosDe(saida)
  const permitidos = new Set([...numerosDe(base), ...numerosDe(contexto)])
  return numerosDe(base).every((n) => saidaNums.includes(n)) && saidaNums.every((n) => permitidos.has(n))
}

async function personalizarMensagem(
  storeId: string,
  base: string,
  companyName: string,
  nomeCliente: string,
  veiculos: string[],
): Promise<string> {
  if (!ANTHROPIC_API_KEY) return base

  const budget = await checkAiBudget(supabase, storeId, 'aniversario')
  if (!budget.allowed) {
    console.log(`⏭️ Loja ${storeId} ${budget.desligada ? 'desligou o aniversário personalizado' : 'sem orçamento de IA'} — usando a mensagem da loja sem personalizar`)
    return base
  }

  const contexto = veiculos.length > 0 ? `Veículo(s) do cliente cadastrado(s) na loja: ${veiculos.join(', ')}` : ''

  const prompt = `Você escreve mensagens de WhatsApp em nome da loja ${companyName}.
Deixe a mensagem de aniversário abaixo um pouco mais pessoal para o cliente ${nomeCliente.split(' ')[0]}.

MENSAGEM DA LOJA:
${base}

DADOS DO CLIENTE:
${contexto || 'nenhum'}

REGRAS:
- Mantenha EXATAMENTE o desconto, o prazo, as condições e todos os números da mensagem da loja
- NÃO acrescente desconto, brinde, prazo, preço, serviço ou qualquer informação que não esteja na mensagem ou nos dados acima
- Só cite o veículo se ele estiver em DADOS DO CLIENTE
- Use formatação WhatsApp (*negrito*) — NUNCA **duplo asterisco**
- Máximo 10 linhas
- Retorne APENAS a mensagem final, sem explicações`

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      // Haiku 5.5 pensa por padrão; o pensamento conta no max_tokens
      body: JSON.stringify({
        model: AI_MODEL,
        max_tokens: 2048,
        messages: [{ role: 'user', content: prompt }],
      }),
    })
    if (!res.ok) throw new Error(`Claude API error: ${res.status}`)
    const data = await res.json()
    await logAiUsage(supabase, storeId, 'send-birthday-messages', {
      model: AI_MODEL,
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
    })
    const saida = ((data.content || []) as { type: string; text?: string }[])
      .filter((b) => b.type === 'text' && b.text)
      .map((b) => b.text!.trim())
      .join('\n\n')
      .replace(/\*\*/g, '*')
    if (!saida) return base
    if (!iaRespeitouNumeros(base, contexto, saida)) {
      console.warn('⚠️ IA mudou ou inventou número na mensagem de aniversário — mandando a mensagem da loja')
      return base
    }
    return saida
  } catch (e) {
    console.error('Erro Claude:', e)
    return base
  }
}

// Loja "dona" da instância global compartilhada (legado, pré multi-tenant).
const LEGACY_DEFAULT_STORE_ID = '9fd27114-97d1-48cd-ad09-1b057fa9c185'

const DELAY_ENTRE_ENVIOS_MS = 1500

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function processarLoja(store: { id: string; company_name: string; vehicle_type?: string | null; whatsapp_birthday_template: string | null; whatsapp_provider: string | null; whatsapp_instance_url: string | null; whatsapp_instance_token: string | null; whatsapp_bulk_paused?: boolean }) {
  if (store.whatsapp_bulk_paused) {
    console.log(`⏸️ Loja ${store.company_name} com envios em massa pausados manualmente — pulando`)
    return { store_id: store.id, enviados: 0 }
  }
  if (!store.whatsapp_instance_url && store.id !== LEGACY_DEFAULT_STORE_ID) {
    console.log(`⏭️ Loja ${store.company_name} sem WhatsApp configurado — pulando aniversários`)
    return { store_id: store.id, enviados: 0 }
  }

  const wppConfig: StoreWhatsAppConfig = {
    provider: store.whatsapp_provider || undefined,
    instance_url: store.whatsapp_instance_url || undefined,
    instance_token: store.whatsapp_instance_token || undefined,
  }
  const today = new Date()
  const month = String(today.getMonth() + 1).padStart(2, '0')
  const day = String(today.getDate()).padStart(2, '0')

  const company_name = (store.company_name || '').trim() || 'Minha loja'
  // Sem texto da loja: mensagem neutra, sem desconto (desconto só se a loja escrever no texto dela)
  const emoji = store.vehicle_type === 'carro' ? ' 🚗' : store.vehicle_type === 'moto' ? ' 🏍️' : ''
  const template = (store.whatsapp_birthday_template || '').trim() ||
    `🎉 *Feliz aniversário{{nome}}!* 🎂🥳\n\nA equipe da *{{empresa}}* deseja muitas conquistas e bons quilômetros pela frente!${emoji}\n\nUm abraço da *{{empresa}}*!`

  // Buscar OS desta loja com aniversariantes do dia
  const { data: orders, error } = await supabase
    .from('service_orders')
    .select('id, client_name, client_phone, client_birth_date')
    .eq('store_id', store.id)
    .not('client_birth_date', 'is', null)
    .not('client_phone', 'is', null)

  if (error || !orders?.length) return { store_id: store.id, enviados: 0 }

  const aniversariantes = orders.filter(o => {
    const [, bMonth, bDay] = o.client_birth_date.split('-')
    return bMonth === month && bDay === day
  })

  if (!aniversariantes.length) return { store_id: store.id, enviados: 0 }

  const vistos = new Set<string>()
  let enviados = 0

  for (const person of aniversariantes) {
    if (!person.client_phone || vistos.has(person.client_phone)) continue
    vistos.add(person.client_phone)

    try {
      // Buscar apelido e motos do cliente nesta loja
      const { data: cliente } = await supabase
        .from('clients')
        .select('apelido, id')
        .eq('store_id', store.id)
        .eq('phone', person.client_phone)
        .maybeSingle()

      let motos: string[] = []
      if (cliente?.id) {
        const { data: motorcycles } = await supabase
          .from('motorcycles')
          .select('brand, model, year')
          .eq('client_id', cliente.id)
          .limit(3)
        motos = (motorcycles || []).map(m => `${m.brand} ${m.model}${m.year ? ` ${m.year}` : ''}`)
      }

      const apelido = cliente?.apelido || person.client_name.split(' ')[0]
      const base = montarMensagem(template, apelido, company_name)
      const message = await personalizarMensagem(store.id, base, company_name, apelido, motos)
      // Desconto gravado = o que está escrito na mensagem da loja
      const desconto = descontoDoTexto(base)

      await sendWhatsAppText(normalizeBrPhone(person.client_phone), message, wppConfig, { storeId: store.id, feature: 'aniversario' })

      if (desconto) {
        const now = new Date()
        await supabase.from('birthday_discounts').insert({
          store_id: store.id,
          service_order_id: person.id,
          discount_percentage: desconto,
          starts_at: now.toISOString(),
          expires_at: new Date(now.getTime() + validadeDoTexto(base) * 24 * 60 * 60 * 1000).toISOString(),
          is_active: true,
          message_sent_at: now.toISOString(),
        })
      }

      enviados++
      console.log(`✅ [${company_name}] Aniversário enviado para ${person.client_name}`)
      await sleep(DELAY_ENTRE_ENVIOS_MS)
    } catch (e) {
      console.error(`❌ [${company_name}] Erro para ${person.client_name}:`, e)
    }
  }

  return { store_id: store.id, company: company_name, enviados }
}

Deno.serve(async (req) => {
  // Só o cron chama (segredo enviado por public.cron_http, lido do Vault)
  const segredo = Deno.env.get('CRON_SECRET')
  if (!segredo || req.headers.get('x-cron-secret') !== segredo) {
    return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })
  }
  try {
    console.log('🎂 Verificando aniversariantes por loja...')

    const { data: stores, error } = await supabase
      .from('store_settings')
      .select('id, company_name, vehicle_type, whatsapp_birthday_template, whatsapp_provider, whatsapp_instance_url, whatsapp_instance_token, whatsapp_bulk_paused')
      .eq('active', true)

    if (error) throw error

    const results = []
    for (const store of stores || []) {
      const result = await processarLoja(store)
      results.push(result)
    }

    const totalEnviados = results.reduce((s, r) => s + r.enviados, 0)
    console.log(`📊 Total: ${totalEnviados} mensagens enviadas em ${results.length} loja(s)`)

    return new Response(JSON.stringify({ success: true, lojas: results.length, enviados: totalEnviados }), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error) {
    console.error('❌ Erro geral:', error)
    return new Response(JSON.stringify({ success: false, error: error.message }), {
      headers: { 'Content-Type': 'application/json' },
      status: 500,
    })
  }
})
