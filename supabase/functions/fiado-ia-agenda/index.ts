/**
 * fiado-ia-agenda
 * Chamado após cada envio de cobrança (manual ou automático).
 * Decide quando enviar a próxima mensagem (next_reminder_at) pela regra fixa de _shared/fiadoAgenda.ts.
 * (Até 08/12/2026 uma IA fazia essa conta de data; agora é código: sem erro de data e sem custo.)
 * Segurança: verify_jwt = false no config, então a função confere sozinha quem chama —
 * membro ativo da loja do fiado (login) ou o próprio servidor (chave service role).
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { proximaCobranca } from '../_shared/fiadoAgenda.ts'

const sb = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const { fiado_id } = await req.json()
    if (!fiado_id) {
      return new Response(JSON.stringify({ error: 'fiado_id obrigatório' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    const { data: fiado, error } = await sb
      .from('fiados')
      .select('*, fiado_payments(*), fiado_messages(*)')
      .eq('id', fiado_id)
      .single()

    if (error || !fiado) {
      return new Response(JSON.stringify({ error: 'Fiado não encontrado' }), { status: 404, headers: { ...CORS, 'Content-Type': 'application/json' } })
    }

    // Quem chama: o servidor (service role) ou alguém logado que é membro ativo da loja deste fiado
    const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
    if (jwt !== Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) {
      const { data: u } = jwt ? await sb.auth.getUser(jwt) : { data: null }
      if (!u?.user) {
        return new Response(JSON.stringify({ error: 'Não autorizado' }), { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
      const { data: membro } = await sb.from('store_members').select('id')
        .eq('user_id', u.user.id).eq('store_id', fiado.store_id).eq('active', true).maybeSingle()
      if (!membro) {
        return new Response(JSON.stringify({ error: 'Fiado não encontrado' }), { status: 404, headers: { ...CORS, 'Content-Type': 'application/json' } })
      }
    }

    const daysOverdue = Math.max(0, Math.floor(
      (Date.now() - new Date(fiado.due_date + 'T00:00:00').getTime()) / (1000 * 60 * 60 * 24)
    ))
    const lastLevel = fiado.last_reminder_level || 0
    const payments = (fiado.fiado_payments || []) as { paid_at: string }[]
    const lastPaymentDate = payments.length > 0
      ? [...payments].sort((a, b) => b.paid_at.localeCompare(a.paid_at))[0].paid_at
      : null

    const prox = proximaCobranca({ nivelEnviado: lastLevel, diasAtraso: daysOverdue, ultimoPagamento: lastPaymentDate })
    const scheduled = new Date(prox.quando)
    const nextLevel = prox.proximoNivel
    const reason = prox.motivo

    await sb.from('fiados').update({
      next_reminder_at: scheduled.toISOString(),
      updated_at: new Date().toISOString(),
    }).eq('id', fiado_id)

    console.log(`📅 Próxima cobrança de ${fiado.client_name} para ${scheduled.toISOString().split('T')[0]} — nível ${nextLevel}: ${reason}`)

    return new Response(JSON.stringify({
      ok: true,
      next_reminder_at: scheduled.toISOString(),
      next_level: nextLevel,
      reason,
    }), { headers: { ...CORS, 'Content-Type': 'application/json' } })

  } catch (err) {
    console.error('fiado-ia-agenda error:', err)
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  }
})
