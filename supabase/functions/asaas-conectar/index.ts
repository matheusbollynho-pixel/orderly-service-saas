// Conectar as contas Asaas da loja (dono ou admin, com login do SpeedSeekOS).
//  { acao: 'status' }                                  -> o que está conectado (nome/CNPJ de cada conta)
//  { acao: 'salvar', conta: 'pecas'|'servicos', chave } -> confere a chave no Asaas, grava e cria/atualiza o
//      webhook da conta (endereço ?loja=&conta= + token próprio). Chave vazia = desconecta aquela conta.
//  { acao: 'notificar_cliente', ligar }                 -> liga/desliga as notificações pagas do Asaas ao cliente
// A chave nunca volta para a tela; o token do webhook ninguém vê (só o hash fica no banco).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { sha256Hex, type ContaAsaas } from '../_shared/asaasConta.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const admin = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
const ASAAS_URL = 'https://api.asaas.com/v3'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

const COLUNA: Record<ContaAsaas, 'asaas_api_key' | 'asaas_api_key_servicos'> = {
  pecas: 'asaas_api_key', servicos: 'asaas_api_key_servicos',
}

async function asaas(chave: string, metodo: string, caminho: string, corpo?: unknown) {
  const r = await fetch(`${ASAAS_URL}${caminho}`, {
    method: metodo,
    headers: { access_token: chave, 'Content-Type': 'application/json', 'User-Agent': 'SpeedSeekOS' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  })
  const d = await r.json().catch(() => ({}))
  return { ok: r.ok, status: r.status, d }
}

const erroAsaas = (d: { errors?: { description?: string }[] }) => d?.errors?.[0]?.description ?? 'erro desconhecido'

async function status(loja: string) {
  const { data: s } = await admin.from('store_settings').select('asaas_api_key, asaas_api_key_servicos, asaas_notificar_cliente').eq('id', loja).maybeSingle()
  const { data: regs } = await admin.from('asaas_webhook_lojas').select('conta, conta_nome, conta_doc, atualizado_em').eq('store_id', loja)
  const conta = (c: ContaAsaas) => {
    const r = (regs ?? []).find((x) => x.conta === c)
    return { tem_chave: !!(s?.[COLUNA[c]] ?? '').trim(), webhook: !!r, nome: r?.conta_nome ?? null, doc: r?.conta_doc ?? null, em: r?.atualizado_em ?? null }
  }
  return { pecas: conta('pecas'), servicos: conta('servicos'), notificar_cliente: s?.asaas_notificar_cliente === true }
}

async function salvar(loja: string, conta: ContaAsaas, chaveBruta: string) {
  const chave = chaveBruta.trim()
  if (!chave) {
    await admin.from('store_settings').update({ [COLUNA[conta]]: null }).eq('id', loja)
    await admin.from('asaas_webhook_lojas').delete().eq('store_id', loja).eq('conta', conta)
    return { ok: true, desconectada: true, ...(await status(loja)) }
  }
  if (!/^\$?aact_/.test(chave)) return { error: 'Essa não parece uma chave de API do Asaas (começa com $aact_).' }
  if (/^\$?aact_hmlg/.test(chave)) return { error: 'Essa é uma chave do Asaas de TESTE (sandbox). Use a chave da conta de produção.' }

  // 1) A chave funciona? De quem é a conta?
  const info = await asaas(chave, 'GET', '/myAccount/commercialInfo/')
  if (info.status === 401) return { error: 'O Asaas recusou essa chave. Confira se copiou inteira e se ela está ativa.' }
  if (!info.ok) return { error: `Asaas: ${erroAsaas(info.d)}` }
  const nome: string | null = info.d.companyName || info.d.name || null
  const doc: string | null = info.d.cpfCnpj || null
  const email: string | null = info.d.email || null
  if (!email) return { error: 'A conta do Asaas está sem e-mail cadastrado; complete o cadastro no Asaas e tente de novo.' }

  // A outra conta da loja é a mesma? (duas chaves da mesma conta = pagamento contado em dobro)
  const outra: ContaAsaas = conta === 'pecas' ? 'servicos' : 'pecas'
  const { data: regOutra } = await admin.from('asaas_webhook_lojas').select('conta_doc').eq('store_id', loja).eq('conta', outra).maybeSingle()
  if (doc && regOutra?.conta_doc && regOutra.conta_doc === doc) {
    return { error: `Essa chave é da mesma conta Asaas já ligada em ${outra === 'pecas' ? 'peças' : 'serviços'} (${nome ?? doc}). Se a loja usa uma conta só, deixe a de serviços vazia.` }
  }

  // 2) Webhook desta conta: cria ou atualiza o que já aponta para nós, com token novo
  const url = `${SUPABASE_URL}/functions/v1/asaas-webhook?loja=${loja}&conta=${conta}`
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  const dados = {
    name: `SpeedSeekOS (${conta === 'pecas' ? 'peças' : 'serviços'})`,
    url, email, enabled: true, interrupted: false, apiVersion: 3,
    authToken: token, sendType: 'SEQUENTIALLY', events: ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'],
  }
  const lista = await asaas(chave, 'GET', '/webhooks?limit=100')
  if (!lista.ok) return { error: `Não consegui ler os webhooks no Asaas: ${erroAsaas(lista.d)}` }
  const existente = (lista.d.data ?? []).find((w: { url?: string }) => w.url === url)
  const w = existente
    ? await asaas(chave, 'PUT', `/webhooks/${existente.id}`, { ...dados, email: undefined })
    : await asaas(chave, 'POST', '/webhooks', dados)
  if (!w.ok) return { error: `Não consegui configurar o aviso de pagamento no Asaas: ${erroAsaas(w.d)}` }

  // 3) Só agora grava a chave e o hash do token
  const { error: e1 } = await admin.from('store_settings').update({ [COLUNA[conta]]: chave }).eq('id', loja)
  if (e1) return { error: 'Não consegui salvar a chave. Tente de novo.' }
  const { error: e2 } = await admin.from('asaas_webhook_lojas').upsert({
    store_id: loja, conta, token_hash: await sha256Hex(token), asaas_webhook_id: w.d.id ?? existente?.id ?? null,
    conta_nome: nome, conta_doc: doc, atualizado_em: new Date().toISOString(),
  })
  if (e2) return { error: 'Chave salva, mas não consegui registrar o aviso de pagamento. Tente salvar de novo.' }
  return { ok: true, ...(await status(loja)) }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  try {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!jwt) return json({ error: 'Não autorizado' }, 401)
    const { data: u } = await admin.auth.getUser(jwt)
    if (!u?.user) return json({ error: 'Não autorizado' }, 401)
    const comoUsuario = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false },
    })
    const { data: loja } = await comoUsuario.rpc('get_my_store_id')
    if (!loja) return json({ error: 'Usuário sem loja' }, 403)
    const { data: membro } = await admin.from('store_members').select('role')
      .eq('user_id', u.user.id).eq('store_id', loja).eq('active', true).maybeSingle()
    // Só o dono (role 'owner'). Todo colaborador convidado entra como 'admin', então 'admin' NÃO pode entrar aqui.
    if (membro?.role !== 'owner') return json({ error: 'Só o dono da loja mexe nas contas do Asaas.' }, 403)

    const p = await req.json().catch(() => ({}))
    if (p.acao === 'status') return json(await status(loja))
    if (p.acao === 'notificar_cliente') {
      // Liga/desliga as notificações pagas do Asaas para os clientes das próximas cobranças
      const { error } = await admin.from('store_settings').update({ asaas_notificar_cliente: p.ligar === true }).eq('id', loja)
      if (error) return json({ error: 'Não consegui salvar. Tente de novo.' }, 500)
      return json(await status(loja))
    }
    if (p.acao === 'salvar') {
      if (p.conta !== 'pecas' && p.conta !== 'servicos') return json({ error: 'Conta inválida' }, 400)
      const r = await salvar(loja, p.conta, String(p.chave ?? ''))
      return json(r, 'error' in r ? 400 : 200)
    }
    return json({ error: 'Ação inválida' }, 400)
  } catch (e) {
    console.error('asaas-conectar', e instanceof Error ? e.message : 'erro')
    return json({ error: 'Erro ao falar com o Asaas. Tente de novo.' }, 500)
  }
})
