// Cotação de frete para o site da loja (público: o cliente cota antes de entrar na conta).
//  POST { store_id, cep, itens: [{ product_id, quantidade }] }
//   -> { opcoes: [{ cotacao_id, nome, empresa, valor, prazo_dias }], aviso? }
// Peso/medidas/preço vêm do cadastro (nunca do site). Cada opção fica gravada em loja_frete_cotacoes
// e o pedido só aceita o id de uma cotação válida (mesma loja, CEP, itens, dentro de 2 horas).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { tokenDaLoja, meFetch } from '../_shared/melhorEnvio.ts'

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SEM = (aviso: string) => json({ opcoes: [], aviso })
// Serviços do Melhor Envio oferecidos no site: 1 PAC, 2 SEDEX, 17 Mini Envios (Correios); 3 .Package, 4 .Com (Jadlog)
const SERVICOS_ME = '1,2,3,4,17'

type Item = { product_id: string; quantidade: number }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Método não suportado' }, 405)
  try {
    const body = await req.json().catch(() => ({}))
    const storeId = String(body.store_id ?? '')
    const cep = String(body.cep ?? '').replace(/\D/g, '')
    const brutos: unknown[] = Array.isArray(body.itens) ? body.itens : []
    if (!UUID.test(storeId) || cep.length !== 8) return json({ error: 'CEP inválido' }, 400)
    if (brutos.length < 1 || brutos.length > 40) return json({ error: 'Carrinho inválido' }, 400)
    const itens: Item[] = []
    for (const b of brutos as Record<string, unknown>[]) {
      const q = Number(b?.quantidade)
      if (!UUID.test(String(b?.product_id ?? '')) || !Number.isInteger(q) || q < 1 || q > 50) return json({ error: 'Carrinho inválido' }, 400)
      itens.push({ product_id: String(b.product_id).toLowerCase(), quantidade: q })
    }

    // Loja com envio nacional ligado (ligado + conta conectada + CEP de origem)?
    const { data: cfgs } = await admin.rpc('loja_online_config', { p_store_id: storeId })
    if (!cfgs?.[0]?.correios_ativo) return SEM('desligado')
    const { data: lc } = await admin.from('loja_config').select('origem_cep, correios_dias_extra').eq('store_id', storeId).single()
    if (!lc?.origem_cep) return SEM('desligado')

    const { data: chave } = await admin.rpc('loja_itens_chave', { p_itens: itens })
    if (!chave) return json({ error: 'Carrinho inválido' }, 400)

    // Mesma cotação feita há pouco (mesmo CEP e itens): reaproveita, não chama o Melhor Envio de novo
    const { data: recentes } = await admin.from('loja_frete_cotacoes')
      .select('id, nome, empresa, valor, prazo_dias')
      .eq('store_id', storeId).eq('cep', cep).eq('itens_chave', chave)
      .gt('created_at', new Date(Date.now() - 30 * 60_000).toISOString())
      .order('valor')
    if (recentes?.length) return json({ opcoes: recentes.map(({ id, ...o }) => ({ cotacao_id: id, ...o, valor: Number(o.valor) })) })

    // Catraca: cotação nova chama a API do Melhor Envio com a conta da loja. Robô trocando CEP sem parar
    // esgotaria o limite da conta e derrubaria o frete do site. Por IP (20/min) e por loja (300/h).
    // Estourou: responde "indisponível" (o site mostra "Não conseguimos calcular o frete agora").
    const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for')?.split(',')[0] || 'sem-ip').trim()
    const [{ data: okIp }, { data: okLoja }] = await Promise.all([
      admin.rpc('verificar_limite_taxa', { p_chave: `frete:ip:${ip}`, p_max: 20, p_janela_seg: 60 }),
      admin.rpc('verificar_limite_taxa', { p_chave: `frete:loja:${storeId}`, p_max: 300, p_janela_seg: 3600 }),
    ])
    if (okIp === false || okLoja === false) {
      console.warn('melhor-envio-frete limite', storeId, okIp === false ? 'ip' : 'loja')
      return SEM('indisponivel')
    }

    const ids = [...new Set(itens.map((i) => i.product_id))]
    const { data: prods } = await admin.from('inventory_products')
      .select('id, name, sale_price, promotional_price, site_peso_kg, site_altura_cm, site_largura_cm, site_comprimento_cm')
      .eq('store_id', storeId).eq('site_visivel', true).in('id', ids)
    if ((prods?.length ?? 0) !== ids.length) return json({ error: 'Um produto do carrinho não está mais disponível' }, 400)
    const porId = new Map(prods!.map((p) => [p.id, p]))
    const semMedida = prods!.filter((p) =>
      !(Number(p.site_peso_kg) > 0 && Number(p.site_altura_cm) > 0 && Number(p.site_largura_cm) > 0 && Number(p.site_comprimento_cm) > 0))
    if (semMedida.length) {
      console.warn('melhor-envio-frete sem medidas', storeId, semMedida.map((p) => p.id).join(','))
      return SEM('sem_medidas')
    }

    const produtos = itens.map((i) => {
      const p = porId.get(i.product_id)!
      const promo = Number(p.promotional_price) || 0, preco = Number(p.sale_price) || 0
      return {
        id: p.id,
        width: Number(p.site_largura_cm), height: Number(p.site_altura_cm), length: Number(p.site_comprimento_cm),
        weight: Number(p.site_peso_kg),
        insurance_value: Math.round((promo > 0 && promo < preco ? promo : preco) * 100) / 100,
        quantity: i.quantidade,
      }
    })
    const pedido = JSON.stringify({
      from: { postal_code: lc.origem_cep }, to: { postal_code: cep }, products: produtos,
      // Sem "services" a API só devolve Correios. Pede Correios (PAC, SEDEX, Mini Envios) e Jadlog (.Package, .Com):
      // as duas com agência para postar em Paulo Afonso (LATAM, Loggi, Azul, J&T não têm — conferido 05/12/2026)
      services: SERVICOS_ME,
      options: { receipt: false, own_hand: false },
    })

    let token = await tokenDaLoja(admin, storeId)
    if (!token) return SEM('sem_conta')
    let r = await meFetch(token, '/api/v2/me/shipment/calculate', { method: 'POST', body: pedido })
    if (r.status === 401) {               // token recusado: renova e tenta uma vez
      token = await tokenDaLoja(admin, storeId, true)
      if (!token) return SEM('sem_conta')
      r = await meFetch(token, '/api/v2/me/shipment/calculate', { method: 'POST', body: pedido })
    }
    const lista = await r.json().catch(() => null)
    if (!r.ok || !Array.isArray(lista)) {
      console.error('melhor-envio-frete cotacao', r.status, JSON.stringify(lista ?? {}).slice(0, 300))
      return SEM('indisponivel')
    }

    const extra = Number(lc.correios_dias_extra) || 0
    const linhas = lista
      .filter((s) => !s?.error && Number(s?.custom_price ?? s?.price) > 0)
      .map((s) => {
        const empresa = String(s.company?.name ?? '').trim()
        const prazo = Number(s.custom_delivery_time ?? s.delivery_time)
        return {
          store_id: storeId, cep, itens_chave: chave, servico_id: Number(s.id),
          nome: [empresa, String(s.name ?? '').trim()].filter(Boolean).join(' '),
          empresa: empresa || 'Transportadora',
          valor: Math.round(Number(s.custom_price ?? s.price) * 100) / 100,
          prazo_dias: Number.isFinite(prazo) && prazo > 0 ? prazo + extra : null,
        }
      })
      .sort((a, b) => a.valor - b.valor)
      .slice(0, 8)
    if (!linhas.length) return SEM('sem_servico')

    const { data: gravadas, error } = await admin.from('loja_frete_cotacoes').insert(linhas)
      .select('id, nome, empresa, valor, prazo_dias')
    if (error) { console.error('melhor-envio-frete gravar', error.message); return SEM('indisponivel') }
    return json({
      opcoes: gravadas!.map(({ id, ...o }) => ({ cotacao_id: id, ...o, valor: Number(o.valor) })).sort((a, b) => a.valor - b.valor),
    })
  } catch (e) {
    console.error('melhor-envio-frete', e)
    return SEM('indisponivel')
  }
})
