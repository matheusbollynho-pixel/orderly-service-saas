// Conectar a conta Melhor Envio da loja (OAuth2).
//  POST (com login do SpeedSeekOS)  { store_id, voltar_para } -> { url }  — endereço da tela "Autorizar" do Melhor Envio
//  GET  ?code=...&state=...          — o Melhor Envio volta aqui; troca o código pelo token e devolve a pessoa ao app
//  POST com x-cron-secret            — manutenção diária (renova tokens, limpa cotações vencidas)
// O token fica em melhor_envio_contas (só o servidor lê).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { ME_URL, ME_CALLBACK, ME_ESCOPOS, ME_CLIENT_ID, pedirToken, expiraEm, meFetch, tokenDaLoja } from '../_shared/melhorEnvio.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const admin = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function pagina(msg: string, status = 400) {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Melhor Envio</title><body style="font-family:system-ui;padding:32px;max-width:480px;margin:auto">
<h2>Melhor Envio</h2><p>${msg}</p><p><a href="https://app.speedseekos.com.br">Voltar ao SpeedSeekOS</a></p></body>`
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

async function iniciar(req: Request) {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  if (!jwt) return json({ error: 'Não autorizado' }, 401)
  if (!ME_CLIENT_ID) return json({ error: 'Melhor Envio não configurado no servidor' }, 500)
  const body = await req.json().catch(() => ({}))
  const storeId = String(body.store_id ?? '')
  const voltar = String(body.voltar_para ?? '')
  if (!UUID.test(storeId)) return json({ error: 'Loja inválida' }, 400)
  const comoUsuario = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false },
  })
  // A função do banco confere se a pessoa é da loja e pode mexer na entrega do site, e valida o endereço de volta
  const { data: state, error } = await comoUsuario.rpc('melhor_envio_iniciar', { p_store_id: storeId, p_voltar_para: voltar })
  if (error || !state) return json({ error: error?.message ?? 'Não consegui iniciar' }, 403)
  const u = new URL(`${ME_URL}/oauth/authorize`)
  u.searchParams.set('client_id', ME_CLIENT_ID)
  u.searchParams.set('redirect_uri', ME_CALLBACK)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('state', String(state))
  u.searchParams.set('scope', ME_ESCOPOS)
  return json({ url: u.toString() })
}

async function retorno(url: URL) {
  const state = url.searchParams.get('state') ?? ''
  const code = url.searchParams.get('code')
  if (!UUID.test(state)) return pagina('Link de autorização inválido.')
  // Uso único: apaga o state ao ler
  const { data: est } = await admin.from('melhor_envio_oauth_estados').delete().eq('state', state).select().maybeSingle()
  if (!est) return pagina('Este link de autorização já foi usado ou expirou. Volte ao SpeedSeekOS e clique em "Conectar" de novo.')
  const voltar = new URL(est.voltar_para)
  const ir = (status: string) => { voltar.searchParams.set('melhor_envio', status); return Response.redirect(voltar.toString(), 302) }
  if (Date.now() - new Date(est.created_at).getTime() > 15 * 60_000) return ir('expirou')
  if (url.searchParams.get('error') || !code) return ir('cancelado')

  const t = await pedirToken({ grant_type: 'authorization_code', redirect_uri: ME_CALLBACK, code })
  if (!t) return ir('erro')

  // Nome/e-mail da conta, só para mostrar na tela de quem é a conta conectada
  let nome: string | null = null, email: string | null = null
  const me = await meFetch(t.access_token, '/api/v2/me').catch(() => null)
  if (me?.ok) {
    const m = await me.json().catch(() => ({}))
    nome = [m.firstname, m.lastname].filter(Boolean).join(' ').trim() || null
    email = m.email ?? null
  }
  const agora = new Date().toISOString()
  const { error } = await admin.from('melhor_envio_contas').upsert({
    store_id: est.store_id, access_token: t.access_token, refresh_token: t.refresh_token, expires_at: expiraEm(t),
    conta_nome: nome, conta_email: email, conectado_por: est.user_id, conectado_em: agora, atualizado_em: agora,
    escopos: ME_ESCOPOS,
  })
  if (error) { console.error('melhor-envio salvar conta', error.message); return ir('erro') }
  return ir('conectado')
}

/**
 * Manutenção diária (cron public.cron_http, com x-cron-secret):
 * renova o token das lojas antes de vencer — sem isso, loja que passa 45 dias sem nenhuma cotação perde a conexão —
 * e apaga cotações vencidas e autorizações abandonadas.
 */
async function manutencao() {
  const limite = new Date(Date.now() + 10 * 86400_000).toISOString()
  const { data: contas } = await admin.from('melhor_envio_contas').select('store_id').lt('expires_at', limite)
  let renovadas = 0
  const falhas: string[] = []
  for (const c of contas ?? []) {
    if (await tokenDaLoja(admin, c.store_id, true)) renovadas++
    else falhas.push(c.store_id)
  }
  if (falhas.length) console.error('melhor-envio renovar falhou', falhas.join(','))
  await admin.from('loja_frete_cotacoes').delete().lt('expira_em', new Date(Date.now() - 86400_000).toISOString())
  await admin.from('melhor_envio_oauth_estados').delete().lt('created_at', new Date(Date.now() - 86400_000).toISOString())
  return json({ renovadas, falhas: falhas.length })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  try {
    const cron = req.headers.get('x-cron-secret')
    if (cron !== null) {
      const segredo = Deno.env.get('CRON_SECRET')
      if (!segredo || cron !== segredo) return json({ error: 'Não autorizado' }, 401)
      return await manutencao()
    }
    if (req.method === 'GET') return await retorno(new URL(req.url))
    if (req.method === 'POST') return await iniciar(req)
    return json({ error: 'Método não suportado' }, 405)
  } catch (e) {
    console.error('melhor-envio-oauth', e)
    return req.method === 'GET' ? pagina('Algo deu errado. Tente conectar de novo pelo SpeedSeekOS.', 500) : json({ error: 'Erro interno' }, 500)
  }
})
