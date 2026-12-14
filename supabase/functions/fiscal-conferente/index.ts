// Conferente fiscal (IA). Duas tarefas, as duas só com dado que veio do banco ou da SEFAZ:
//  - { modo: 'ncm_produtos', produto_ids?: string[] }: confere se o NCM de cada produto combina com o nome dele
//    (o código existe, mas é de outra coisa: "TANQUE" com código de pneu). Grava o resultado em fiscal_ncm_ia;
//    o produto NÃO muda: o aviso aparece no "Revisar NCM" e na venda, e o dono decide. Sem produto_ids = os
//    próximos produtos da loja ainda não conferidos (lote).
//  - { modo: 'explicar_rejeicao', nota_id }: explica a recusa da SEFAZ. Código conhecido = texto fixo
//    (_shared/fiscal/conferente.ts); senão a IA explica a partir da mensagem da SEFAZ e dos dados da nota.
// POST com o login do usuário.
import Anthropic from 'npm:@anthropic-ai/sdk@1.8.0'
import { zodOutputFormat } from 'npm:@anthropic-ai/sdk@1.8.0/helpers/zod'
import { z } from 'npm:zod@4.6.7'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { checkAiBudget, logAiUsage } from '../_shared/aiUsage.ts'
import { codigoRejeicao, explicarConhecida } from '../_shared/fiscal/conferente.ts'

const URL = Deno.env.get('SUPABASE_URL')!
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!
const MODELO = 'claude-haiku-5-5'
const LOTE = 40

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

// ------------------------------------------------------------------ NCM x nome do produto
const RespNcm = z.object({
  itens: z.array(z.object({
    i: z.number().int(),
    resultado: z.enum(['combina', 'nao_combina', 'nao_sei']),
    motivo: z.string(),
    ncm_sugerido: z.string(),
  })),
})

const INSTRUCOES_NCM = `Você confere o NCM (código fiscal) dos produtos de uma loja brasileira, para a nota fiscal.
Para cada produto você recebe o nome cadastrado, o NCM atual e a descrição OFICIAL desse NCM (tabela NCM/TIPI).
Diga se o NCM combina com o produto:
- "combina": o produto é do tipo que a descrição oficial cobre. Descrição genérica que cobre o produto também combina
  (ex.: "Partes e acessórios de motocicletas" cobre quase toda peça de moto sem posição própria; "Outros" dentro de um grupo certo combina).
- "nao_combina": o nome deixa claro que o produto é OUTRA coisa (ex.: "TANQUE LANDER" com o NCM de pneus; "ÓLEO 20W50" com o de parafusos).
- "nao_sei": o nome é vago, é só marca/código, ou você não tem certeza. "nao_sei" é aceitável: só marque "nao_combina" com certeza.
Regras:
- Use só o nome do produto e a descrição oficial recebida. Não invente característica que não está escrita.
- Não reprove por detalhe que o nome não diz (material, potência, modelo): na dúvida, "combina" ou "nao_sei".
- ncm_sugerido: só quando "nao_combina" E você tem certeza do código certo (8 dígitos da tabela NCM vigente); senão "".
- motivo: no máximo 15 palavras, em português, dizendo o que o produto é e por que combina ou não
  (ex.: "tanque de combustível de moto; o código é de pneus").
Responda um item por "i" recebido.`

interface Pendente { product_id: string; nome: string; ncm: string; ncm_descricao: string; faltam: number }

async function conferirNcmProdutos(loja: string, ids: string[] | null) {
  const { data: pend, error } = await admin.rpc('fiscal_ncm_ia_pendentes', { p_store_id: loja, p_limite: LOTE, p_ids: ids })
  if (error) throw new Error(`Não consegui ler os produtos: ${error.message}`)
  const lista = (pend ?? []) as Pendente[]
  const total = lista.length ? Number(lista[0].faltam) : 0
  if (!lista.length) return resp({ conferidos: 0, nao_combina: 0, faltam: 0, ia: 'nao_precisou' })

  const orcamento = await checkAiBudget(admin, loja, 'fiscal')
  if (orcamento.desligada) return resp({ conferidos: 0, nao_combina: 0, faltam: total, ia: 'desligada' })
  if (!orcamento.allowed) return resp({ conferidos: 0, nao_combina: 0, faltam: total, ia: orcamento.budgetBrl > 0 ? 'sem_limite' : 'sem_plano' })

  const { data: cfg } = await admin.from('store_settings').select('ia_ramo, ia_o_que_vende').eq('id', loja).single()
  const dados = {
    loja: { ramo: cfg?.ia_ramo ?? null, o_que_vende: cfg?.ia_o_que_vende ?? null },
    produtos: lista.map((p, i) => ({ i, nome: p.nome.slice(0, 160), ncm: p.ncm, descricao_oficial: p.ncm_descricao.slice(-220) })),
  }
  let r
  try {
    r = await claude.messages.parse({
      model: MODELO,
      max_tokens: 8000,
      output_config: { format: zodOutputFormat(RespNcm), effort: 'low' },
      system: INSTRUCOES_NCM,
      messages: [{ role: 'user', content: `DADOS (JSON):\n${JSON.stringify(dados)}` }],
    })
  } catch (e) {
    console.error('fiscal-conferente ncm: erro da IA', e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : e)
    return resp({ conferidos: 0, nao_combina: 0, faltam: total, ia: 'falhou' })
  }
  await logAiUsage(admin, loja, 'fiscal-conferente', { model: MODELO, inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens })
  if (r.stop_reason === 'refusal' || r.stop_reason === 'max_tokens' || !r.parsed_output) {
    console.error('fiscal-conferente ncm: sem resposta utilizável', r.stop_reason)
    return resp({ conferidos: 0, nao_combina: 0, faltam: total, ia: 'falhou' })
  }

  // Sugestão só vale se o código existe na tabela oficial e é diferente do atual
  const sugeridos = [...new Set(r.parsed_output.itens.map((x) => x.ncm_sugerido.replace(/\D/g, '')).filter((n) => n.length === 8))]
  const { data: of } = sugeridos.length ? await admin.from('ncm_oficial').select('codigo').in('codigo', sugeridos) : { data: [] }
  const existe = new Set(((of ?? []) as { codigo: string }[]).map((o) => o.codigo))

  const linhas = r.parsed_output.itens.flatMap((x) => {
    const p = lista[x.i]
    if (!p) return []
    const sug = x.ncm_sugerido.replace(/\D/g, '')
    return [{
      product_id: p.product_id, ncm: p.ncm, store_id: loja, resultado: x.resultado,
      motivo: x.motivo.trim().slice(0, 160) || null,
      ncm_sugerido: x.resultado === 'nao_combina' && existe.has(sug) && sug !== p.ncm ? sug : null,
      checado_em: new Date().toISOString(),
    }]
  })
  if (linhas.length) {
    const { error: e2 } = await admin.from('fiscal_ncm_ia').upsert(linhas, { onConflict: 'product_id,ncm' })
    if (e2) throw new Error(`Não gravou a conferência: ${e2.message}`)
  }
  return resp({
    conferidos: linhas.length,
    nao_combina: linhas.filter((l) => l.resultado === 'nao_combina').length,
    faltam: Math.max(0, total - linhas.length),
    ia: 'ok',
  })
}

// ------------------------------------------------------------------ recusa da SEFAZ
const RespRejeicao = z.object({
  o_que_aconteceu: z.string(),
  o_que_fazer: z.string(),
  certeza: z.enum(['alta', 'baixa']),
})

const INSTRUCOES_REJEICAO = `Você explica para o dono de uma loja por que a SEFAZ recusou uma nota fiscal (NFC-e/NF-e) e o que fazer.
Você recebe a mensagem da SEFAZ e os dados da nota (configuração fiscal da loja e itens com NCM, CSOSN/CST, CFOP, CEST).
Regras:
- Use só a mensagem da SEFAZ e os DADOS recebidos. Não invente lei, número de artigo, prazo, alíquota ou valor.
- Se a mensagem cita um item (nItem) ou campo, diga qual item/campo dos DADOS parece ser o problema.
- "o_que_aconteceu": 1 ou 2 frases simples, sem sigla sem explicar.
- "o_que_fazer": passos curtos que a loja consegue fazer no sistema (corrigir o cadastro do produto, do cliente ou a
  configuração fiscal, e depois "Corrigir e enviar de novo"). Se precisar de alguém de fora (suporte, contador, SEFAZ), diga isso.
- "certeza": "baixa" se a mensagem não deixa claro a causa; aí diga que não dá para ter certeza e sugira mandar para o suporte.
Português do Brasil, frases curtas.`

async function explicarRejeicao(loja: string, notaId: string) {
  const { data: nota } = await admin.from('notas_fiscais')
    .select('id, modelo, ambiente, status, motivo, numero, serie, balcao_order_id, order_id, origem')
    .eq('id', notaId).eq('store_id', loja).maybeSingle()
  if (!nota) return erro('Nota não encontrada.', 404)
  if (!nota.motivo) return erro('Esta nota não tem mensagem de recusa.')
  const fixa = explicarConhecida(nota.motivo)
  if (fixa) return resp({ ...fixa, fonte: 'tabela', codigo: codigoRejeicao(nota.motivo), mensagem: nota.motivo })
  // Erro nosso antes de enviar (ex.: "Sem NCM ...") já vem em português claro
  if (!codigoRejeicao(nota.motivo)) return resp({ o_que_aconteceu: nota.motivo, o_que_fazer: 'Corrija o que a mensagem pede e clique em "Corrigir e enviar de novo".', fonte: 'sistema', codigo: null, mensagem: nota.motivo })

  const orcamento = await checkAiBudget(admin, loja, 'fiscal')
  if (!orcamento.allowed) {
    return resp({ o_que_aconteceu: `A SEFAZ respondeu: ${nota.motivo}`, o_que_fazer: 'Este código não está na lista do conferente e a IA não está disponível agora. Mande a mensagem para o suporte.', fonte: 'sem_ia', codigo: codigoRejeicao(nota.motivo), mensagem: nota.motivo })
  }

  const { data: cfg } = await admin.from('store_settings')
    .select('fiscal_regime, fiscal_csosn_padrao, fiscal_cfop_padrao, fiscal_ncm_padrao, fiscal_icms_aliquota, fiscal_fcp_aliquota, fiscal_pis_aliquota, fiscal_cofins_aliquota')
    .eq('id', loja).single()
  // Itens da venda/OS com os dados fiscais do cadastro (o que foi na nota)
  let itens: Record<string, unknown>[] = []
  const linhas = nota.balcao_order_id
    ? (await admin.from('balcao_items').select('description, product_id, is_service').eq('order_id', nota.balcao_order_id).limit(40)).data
    : nota.order_id
      ? (await admin.from('materials').select('description:descricao, product_id, is_service').eq('order_id', nota.order_id).limit(40)).data
      : null
  if (linhas?.length) {
    const ids = [...new Set(linhas.map((l: { product_id: string | null }) => l.product_id).filter(Boolean))] as string[]
    const { data: prods } = ids.length
      ? await admin.from('inventory_products').select('id, ncm, cest, csosn, cfop, unit').eq('store_id', loja).in('id', ids)
      : { data: [] }
    const porId = new Map((prods ?? []).map((p: Record<string, unknown>) => [p.id as string, p]))
    itens = linhas.filter((l: { is_service?: boolean | null }) => !l.is_service).map((l: { description: string; product_id: string | null }, n: number) => {
      const p = l.product_id ? porId.get(l.product_id) as Record<string, unknown> | undefined : undefined
      return { nItem: n + 1, descricao: String(l.description ?? '').slice(0, 100), digitado_a_mao: !l.product_id, ncm: p?.ncm ?? null, cest: p?.cest ?? null, csosn_cst: p?.csosn ?? null, cfop: p?.cfop ?? null, unidade: p?.unit ?? null }
    })
  }
  const dados = {
    mensagem_sefaz: nota.motivo,
    nota: { modelo: nota.modelo === 'nfe' ? 'NF-e' : 'NFC-e', ambiente: nota.ambiente === 'producao' ? 'produção' : 'teste (homologação)', numero: nota.numero, serie: nota.serie },
    configuracao_da_loja: {
      regime: cfg?.fiscal_regime === 'normal' ? 'normal (Lucro Presumido/Real)' : 'Simples Nacional',
      csosn_padrao: cfg?.fiscal_csosn_padrao ?? null, cfop_padrao: cfg?.fiscal_cfop_padrao ?? null, ncm_padrao: cfg?.fiscal_ncm_padrao ?? null,
      icms_aliquota: cfg?.fiscal_icms_aliquota ?? null, fcp_aliquota: cfg?.fiscal_fcp_aliquota ?? null,
    },
    itens,
  }
  try {
    const r = await claude.messages.parse({
      model: MODELO,
      max_tokens: 2000,
      output_config: { format: zodOutputFormat(RespRejeicao), effort: 'low' },
      system: INSTRUCOES_REJEICAO,
      messages: [{ role: 'user', content: `DADOS (JSON):\n${JSON.stringify(dados)}` }],
    })
    await logAiUsage(admin, loja, 'fiscal-conferente', { model: MODELO, inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens })
    if (r.stop_reason === 'refusal' || r.stop_reason === 'max_tokens' || !r.parsed_output) throw new Error(`sem resposta (${r.stop_reason})`)
    const x = r.parsed_output
    return resp({ o_que_aconteceu: x.o_que_aconteceu.slice(0, 600), o_que_fazer: x.o_que_fazer.slice(0, 900), certeza: x.certeza, fonte: 'ia', codigo: codigoRejeicao(nota.motivo), mensagem: nota.motivo })
  } catch (e) {
    console.error('fiscal-conferente rejeicao:', e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : e)
    return resp({ o_que_aconteceu: `A SEFAZ respondeu: ${nota.motivo}`, o_que_fazer: 'Não consegui explicar agora. Tente de novo em instantes ou mande a mensagem para o suporte.', fonte: 'sem_ia', codigo: codigoRejeicao(nota.motivo), mensagem: nota.motivo })
  }
}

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
    const { data: pode } = await comoUsuario.rpc('pode_acao', { acao: 'balcao' })
    if (pode !== true) return erro('Sem permissão de Balcão.', 403)

    const corpo = await req.json().catch(() => null) as { modo?: string; produto_ids?: unknown; nota_id?: unknown } | null
    if (corpo?.modo === 'ncm_produtos') {
      const ids = Array.isArray(corpo.produto_ids)
        ? [...new Set(corpo.produto_ids.map(String).filter((s) => /^[0-9a-f-]{36}$/i.test(s)))].slice(0, 100)
        : null
      if (ids && !ids.length) return resp({ conferidos: 0, nao_combina: 0, faltam: 0, ia: 'nao_precisou' })
      return await conferirNcmProdutos(loja as string, ids)
    }
    if (corpo?.modo === 'explicar_rejeicao') {
      const id = String(corpo.nota_id ?? '')
      if (!/^[0-9a-f-]{36}$/i.test(id)) return erro('Nota inválida.')
      return await explicarRejeicao(loja as string, id)
    }
    return erro('Modo desconhecido.')
  } catch (e) {
    console.error('fiscal-conferente:', e)
    return erro('Não consegui conferir agora. Tente de novo.', 500)
  }
})
