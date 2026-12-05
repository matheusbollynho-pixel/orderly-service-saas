// Cron (a cada 3 horas): pedido do site enviado pelos Correios/transportadora cuja etiqueta o Melhor Envio diz
// que foi ENTREGUE vira "concluído" sozinho, com a data real da entrega (conta os 7 dias de arrependimento).
// Casa pelo código que a equipe digitou em "rastreio" (Correios, Jadlog ou protocolo ORD-... do Melhor Envio).
// Se a venda do pedido ainda não foi finalizada no Balcão, só grava a data (concluir sem venda deixaria o caixa errado).
// Loja conectada antes da permissão de ler etiquetas (escopo orders-read) é pulada: precisa reconectar o Melhor Envio.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { meFetch, tokenDaLoja } from '../_shared/melhorEnvio.ts'
import { etiquetasEntregues, normalizarCodigo } from '../_shared/entregasMe.ts'

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
const PAGINAS = 5   // etiquetas entregues mais recentes (cada página ~ 20 a 100)

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })
  const segredo = Deno.env.get('CRON_SECRET')
  if (!segredo || req.headers.get('x-cron-secret') !== segredo) {
    return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })
  }
  const { data: pedidos, error } = await admin.from('loja_pedidos')
    .select('id, numero, store_id, rastreio, balcao_order_id, entregue_em')
    .eq('status', 'enviado').eq('entrega_tipo', 'correios').not('rastreio', 'is', null).limit(500)
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 })

  const porLoja = new Map<string, typeof pedidos>()
  for (const p of pedidos ?? []) {
    if (!normalizarCodigo(p.rastreio)) continue
    porLoja.set(p.store_id, [...(porLoja.get(p.store_id) ?? []), p])
  }
  const resultado: Record<string, string> = {}
  for (const [loja, lista] of porLoja) {
    const { data: conta } = await admin.from('melhor_envio_contas').select('escopos').eq('store_id', loja).maybeSingle()
    if (!conta) { resultado[loja] = 'sem Melhor Envio'; continue }
    if (!String(conta.escopos ?? '').includes('orders-read')) { resultado[loja] = 'reconectar o Melhor Envio'; continue }
    const token = await tokenDaLoja(admin, loja)
    if (!token) { resultado[loja] = 'token vencido'; continue }

    const entregues = new Map<string, string>()   // código → quando entregou
    for (let pg = 1; pg <= PAGINAS; pg++) {
      const r = await meFetch(token, `/api/v2/me/orders?status=delivered&page=${pg}`).catch(() => null)
      if (!r || r.status === 204) break
      if (!r.ok) { console.error('entregas ME', loja, r.status, (await r.text().catch(() => '')).slice(0, 200)); break }
      const corpo = await r.json().catch(() => null)
      for (const e of etiquetasEntregues(corpo)) for (const c of e.codigos) entregues.set(c, e.entregueEm)
      const ultima = Number((corpo as { last_page?: number })?.last_page ?? pg)
      if (pg >= ultima) break
    }

    for (const p of lista) {
      const quando = entregues.get(normalizarCodigo(p.rastreio))
      if (!quando) continue
      let vendaOk = false
      if (p.balcao_order_id) {
        const { data: v } = await admin.from('balcao_orders').select('status').eq('id', p.balcao_order_id).maybeSingle()
        vendaOk = v?.status === 'finalizada' || v?.status === 'fiado'
      }
      const { error: e } = await admin.from('loja_pedidos')
        .update({ ...(vendaOk ? { status: 'concluido' } : {}), entregue_em: quando, updated_at: new Date().toISOString() })
        .eq('id', p.id).eq('status', 'enviado')
      resultado[`#${p.numero}`] = e ? `erro: ${e.message}` : vendaOk ? 'entregue e concluído' : 'entregue (venda não finalizada: só a data)'
    }
  }
  return new Response(JSON.stringify({ ok: true, pedidos: (pedidos ?? []).length, resultado }), { headers: { 'Content-Type': 'application/json' } })
})
