// Melhor Envio — peças comuns das edge functions (app "SpeedSeekOS", um app para todas as lojas).
// Documentação: https://docs.melhorenvio.com.br (OAuth2: token 30 dias, refresh 45 dias; User-Agent obrigatório).
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'

export const ME_URL = 'https://melhorenvio.com.br'
export const ME_UA = 'SpeedSeekOS (suporte@speedseekos.com.br)'
export const ME_CALLBACK = 'https://xqndblstrblqleraepzs.supabase.co/functions/v1/melhor-envio-oauth'
// Cotar + ler as etiquetas e o rastreio (para concluir sozinho o pedido do site quando a etiqueta é entregue).
// Compra/geração/impressão de etiqueta pedem nova autorização quando forem feitas.
export const ME_ESCOPOS = 'users-read shipping-calculate shipping-companies orders-read shipping-tracking'

export const ME_CLIENT_ID = Deno.env.get('MELHOR_ENVIO_CLIENT_ID') ?? ''
const ME_CLIENT_SECRET = Deno.env.get('MELHOR_ENVIO_CLIENT_SECRET') ?? ''

type Tokens = { access_token: string; refresh_token: string; expires_in?: number }

/** Pede token ao Melhor Envio (código da autorização ou renovação). */
export async function pedirToken(corpo: Record<string, unknown>): Promise<Tokens | null> {
  const r = await fetch(`${ME_URL}/oauth/token`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': ME_UA },
    body: JSON.stringify({ ...corpo, client_id: Number(ME_CLIENT_ID), client_secret: ME_CLIENT_SECRET }),
  })
  const t = await r.json().catch(() => null)
  if (!r.ok || !t?.access_token || !t?.refresh_token) {
    console.error('melhor-envio token', r.status, JSON.stringify(t ?? {}).slice(0, 300))
    return null
  }
  return t as Tokens
}

export const expiraEm = (t: Tokens) => new Date(Date.now() + (Number(t.expires_in) || 2592000) * 1000).toISOString()

/**
 * Token válido da loja. Renova sozinho quando faltam menos de 3 dias (ou quando `forcar`).
 * Devolve null se a loja não conectou ou se a renovação falhou e o token antigo já venceu.
 */
export async function tokenDaLoja(admin: SupabaseClient, storeId: string, forcar = false): Promise<string | null> {
  const { data: c } = await admin.from('melhor_envio_contas')
    .select('access_token, refresh_token, expires_at').eq('store_id', storeId).maybeSingle()
  if (!c) return null
  const resta = new Date(c.expires_at).getTime() - Date.now()
  if (!forcar && resta > 3 * 86400_000) return c.access_token
  const t = await pedirToken({ grant_type: 'refresh_token', refresh_token: c.refresh_token })
  if (!t) return !forcar && resta > 0 ? c.access_token : null
  await admin.from('melhor_envio_contas').update({
    access_token: t.access_token, refresh_token: t.refresh_token, expires_at: expiraEm(t), atualizado_em: new Date().toISOString(),
  }).eq('store_id', storeId)
  return t.access_token
}

/** Chamada à API em nome da loja (com o User-Agent obrigatório). */
export function meFetch(token: string, caminho: string, init: RequestInit = {}) {
  return fetch(`${ME_URL}${caminho}`, {
    ...init,
    headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': ME_UA,
      Authorization: `Bearer ${token}`, ...(init.headers ?? {}),
    },
  })
}
