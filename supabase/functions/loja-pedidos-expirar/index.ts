// Cron (de hora em hora): pedido do site com pagamento online e sem pagar há mais de 24 h é cancelado.
// Apaga a cobrança no Asaas antes (se já foi paga, não mexe: o aviso do Asaas finaliza a venda).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { chaveAsaas } from '../_shared/asaasConta.ts'
import { apagarCobrancaPedido, type CobrancaPedido } from '../_shared/lojaCobranca.ts'

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
const HORAS = 24

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })
  // Só o cron chama (segredo enviado por public.cron_http, lido do Vault)
  const segredo = Deno.env.get('CRON_SECRET')
  if (!segredo || req.headers.get('x-cron-secret') !== segredo) {
    return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })
  }
  const limite = new Date(Date.now() - HORAS * 3600_000).toISOString()
  const { data: pedidos, error } = await admin.from('loja_pedidos')
    .select('id, numero, store_id, cobranca')
    .eq('status', 'novo').not('cobranca', 'is', null).lt('created_at', limite).limit(50)
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 })

  const chaves = new Map<string, string>()
  const resultado: Record<string, string> = {}
  for (const p of pedidos ?? []) {
    if (!chaves.has(p.store_id)) {
      const { data: s } = await admin.from('store_settings').select('asaas_api_key, asaas_api_key_servicos').eq('id', p.store_id).maybeSingle()
      chaves.set(p.store_id, chaveAsaas(s, 'pecas'))
    }
    const chave = chaves.get(p.store_id)!
    const r = chave ? await apagarCobrancaPedido(chave, p.cobranca as CobrancaPedido) : 'erro'
    if (r === 'apagada') {
      const { data: ok } = await admin.rpc('loja_pedido_cancelar_servidor', {
        p_pedido_id: p.id, p_motivo: `Pagamento não feito em ${HORAS} h (cancelado automaticamente)`,
      })
      resultado[`#${p.numero}`] = ok ? 'cancelado' : 'não cancelado'
    } else {
      resultado[`#${p.numero}`] = r
    }
  }
  console.log('loja-pedidos-expirar', JSON.stringify(resultado))
  return new Response(JSON.stringify({ ok: true, resultado }), { headers: { 'Content-Type': 'application/json' } })
})
