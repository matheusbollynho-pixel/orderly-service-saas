// Relatórios › Resultado › "Classificar saídas": devolve as saídas do caixa do período que ainda não têm
// categoria de despesa, cada uma com uma sugestão. A sugestão vem primeiro do que a própria loja já
// classificou (descrição parecida, feito no banco); o resto vai para a IA, que só escolhe da lista fixa
// e responde "nao_sei" quando a descrição não deixa claro. Nada é gravado aqui: o dono confirma na tela
// e o app grava com contabil_classificar.
// POST { ini: 'AAAA-MM-DD', fim: 'AAAA-MM-DD' } com o login do usuário.
import Anthropic from 'npm:@anthropic-ai/sdk@1.8.0'
import { zodOutputFormat } from 'npm:@anthropic-ai/sdk@1.8.0/helpers/zod'
import { z } from 'npm:zod@4.6.7'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { checkAiBudget, logAiUsage } from '../_shared/aiUsage.ts'
import { CATEGORIAS_CONTABIL, IDS_CATEGORIA_CONTABIL } from '../_shared/contabilCategorias.ts'

const URL = Deno.env.get('SUPABASE_URL')!
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!
const MODELO = 'claude-haiku-5-5'
const MAX_PARA_IA = 150
const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('CORS_ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, x-client-info',
}
const resp = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json', ...cors } })
const erro = (msg: string, status = 400) => resp({ error: msg }, status)

const admin = createClient(URL, SERVICE, { auth: { autoRefreshToken: false, persistSession: false } })
const claude = new Anthropic() // lê ANTHROPIC_API_KEY dos segredos da função

interface Pendente {
  id: string; data: string; descricao: string | null; valor: number; categoria_app: string | null
  sugestao: string | null; exemplo: string | null; origem: string | null
}

const Resposta = z.object({
  itens: z.array(z.object({
    i: z.number().int(),
    cat: z.enum([...IDS_CATEGORIA_CONTABIL, 'nao_sei'] as [string, ...string[]]),
  })),
})

const INSTRUCOES = `Você separa as saídas de dinheiro do caixa de uma loja/oficina por tipo de despesa, para o resultado do mês.

Categorias possíveis (use só estes ids):
${CATEGORIAS_CONTABIL.map((c) => `- ${c.id}: ${c.nome} (ex.: ${c.exemplos})`).join('\n')}
- nao_sei: a descrição não deixa claro o que foi

Regras:
- Use só a descrição e os exemplos que a própria loja já classificou. Não invente o que não está escrito.
- O valor NÃO diz o que foi: nunca escolha a categoria pelo valor (ex.: R$ 7 não quer dizer mototáxi). A mesma descrição tem que ter a mesma resposta, qualquer que seja o valor.
- Só um nome de pessoa ou de empresa, com ou sem "SAIDA"/"RETIRADA" antes (ex.: "SAMUEL", "SAIDA MATHEUS", "SAIDA BANDARA"), sem dizer o que foi: nao_sei, a não ser que os exemplos da loja mostrem esse mesmo nome com uma categoria.
- "VALE" + nome, "PAGAMENTO" + nome de funcionário: pessoal. O nome da loja (campo loja.nome, ex.: "BANDARA") e o do dono não são funcionário.
- Descrição que cita uma peça ou serviço junto de "PAGAMENTO" ou de um nome (ex.: "PAGAMENTO EMBREAGEM BANDARA"): nao_sei (pode ser peça para cliente ou gasto do dono).
- Fornecedor de peças, "PEÇAS", óleo, insumo: pecas_servico, a não ser que a loja controle estoque e os exemplos mostrem que ela usa estoque para esse fornecedor.
- Estopa, graxa, limpa contato, desengripante, fita, abraçadeira e outros insumos usados no serviço: pecas_servico (não é limpeza da loja).
- Gasolina, óleo ou peça que cita modelo, cor ou placa de moto (ex.: "GASOLINA DA FAN 160 VERMELHA", "GASOLINA BIZ 100"): é compra para a moto de um cliente, pecas_servico. Gasolina sem citar moto: transporte.
- "DEVOLUCAO", "TROCO", "SAIDA", "SAIDA OFICINA" sem dizer o que foi, ou duas coisas juntas (ex.: "ALMOÇO E COMPRA DE FERRAMENTA"): nao_sei.
- Na dúvida entre duas categorias, nao_sei. O dono confirma tudo depois.
- Responda um item para cada saída, com o mesmo número "i".`

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (req.method !== 'POST') return erro('Método não permitido', 405)
  try {
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return erro('Não autorizado', 401)
    const { data: u } = await admin.auth.getUser(token)
    if (!u?.user) return erro('Não autorizado', 401)
    const comoUsuario = createClient(URL, ANON, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } })
    const { data: loja } = await comoUsuario.rpc('get_my_store_id')
    if (!loja) return erro('Usuário sem loja', 403)

    const corpo = await req.json().catch(() => null) as { ini?: unknown; fim?: unknown } | null
    const dataOk = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    if (!dataOk(corpo?.ini) || !dataOk(corpo?.fim)) return erro('Período inválido.')

    // Pendentes + sugestão do histórico, com a permissão do próprio usuário (Relatórios)
    const { data: pend, error: pendErr } = await comoUsuario.rpc('contabil_pendentes', { p_store_id: loja, p_ini: corpo!.ini, p_fim: corpo!.fim })
    if (pendErr) return erro(pendErr.message.includes('Sem acesso') ? 'Sem permissão de Relatórios.' : 'Não consegui buscar as saídas.', pendErr.message.includes('Sem acesso') ? 403 : 500)
    const itens = (pend ?? []) as Pendente[]
    const semSugestao = itens.filter((p) => !p.sugestao && (p.descricao ?? '').trim().length > 0).slice(0, MAX_PARA_IA)
    if (semSugestao.length === 0) return resp({ itens, ia: 'nao_precisou' })

    const orcamento = await checkAiBudget(admin, loja, 'contabilidade')
    if (orcamento.desligada) return resp({ itens, ia: 'desligada' })
    if (!orcamento.allowed) return resp({ itens, ia: orcamento.budgetBrl > 0 ? 'sem_limite' : 'sem_plano' })

    // Contexto da loja: o que ela já classificou (aprende com o dono) e se controla estoque
    const [{ data: exemplos }, { data: info }, { count: comCusto }] = await Promise.all([
      admin.from('cash_flow').select('description, categoria_contabil').eq('store_id', loja).eq('type', 'saida')
        .not('categoria_contabil', 'is', null).order('created_at', { ascending: false }).limit(300),
      admin.from('store_settings').select('company_name, ia_ramo, ia_o_que_vende').eq('id', loja).single(),
      admin.from('inventory_products').select('id', { count: 'exact', head: true }).eq('store_id', loja).eq('active', true).gt('cost_price', 0),
    ])
    const vistos = new Set<string>()
    const exemplosUnicos = ((exemplos ?? []) as { description: string | null; categoria_contabil: string }[])
      .filter((e) => { const k = (e.description ?? '').trim().toUpperCase(); if (!k || vistos.has(k)) return false; vistos.add(k); return true })
      .slice(0, 60)
      .map((e) => ({ descricao: e.description, cat: e.categoria_contabil }))

    const dados = {
      loja: { nome: info?.company_name ?? null, ramo: info?.ia_ramo ?? null, o_que_vende: info?.ia_o_que_vende ?? null,
              controla_estoque: (comCusto ?? 0) >= 20 },
      ja_classificadas_pela_loja: exemplosUnicos,
      saidas: semSugestao.map((p, i) => ({ i, descricao: (p.descricao ?? '').slice(0, 120), valor: Number(p.valor), destino_no_app: p.categoria_app })),
    }

    const r = await claude.messages.parse({
      model: MODELO,
      max_tokens: 8000, // o raciocínio também conta neste limite
      output_config: { format: zodOutputFormat(Resposta), effort: 'low' },
      system: INSTRUCOES,
      messages: [{ role: 'user', content: `DADOS (JSON):\n${JSON.stringify(dados)}` }],
    })
    await logAiUsage(admin, loja, 'contabil-classificar', {
      model: MODELO,
      inputTokens: r.usage.input_tokens,
      outputTokens: r.usage.output_tokens,
    })
    if (r.stop_reason === 'refusal' || r.stop_reason === 'max_tokens' || !r.parsed_output) {
      console.error('contabil-classificar: sem resposta utilizável', r.stop_reason)
      return resp({ itens, ia: 'falhou' })
    }

    const porIndice = new Map(r.parsed_output.itens.map((x) => [x.i, x.cat]))
    const idsIa = new Map(semSugestao.map((p, i) => [p.id, porIndice.get(i)]))
    const final = itens.map((p) => {
      const cat = idsIa.get(p.id)
      return cat && cat !== 'nao_sei' ? { ...p, sugestao: cat, origem: 'ia' } : p
    })
    return resp({ itens: final, ia: 'ok' })
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return erro('A IA está ocupada agora. Tente de novo em 1 minuto.', 429)
    if (e instanceof Anthropic.APIError) {
      console.error('contabil-classificar: erro da IA', e.status, e.message)
      return erro('A IA não respondeu agora. Tente de novo em instantes.', 502)
    }
    console.error('contabil-classificar:', e)
    return erro('Não consegui sugerir agora. Tente de novo.', 500)
  }
})
