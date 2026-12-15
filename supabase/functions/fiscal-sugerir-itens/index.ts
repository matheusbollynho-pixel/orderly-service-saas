// Nota fiscal › "Conferir dados fiscais": sugere os dados fiscais dos itens DIGITADOS À MÃO (sem produto no estoque).
// Ordem de onde vem cada campo (nada é gravado aqui; quem vende confere e grava com fiscal_itens_avulsos_conferir):
//  - já conferido antes pela loja (memória) → usa como está;
//  - NCM e unidade: o que OUTRAS LOJAS conferiram (fiscal_outras_lojas: 2+ lojas concordando, só NCM e unidade, sem
//    texto de outra loja); se não, a IA escolhe, com o NCM dos produtos PARECIDOS da loja (fiscal_parecidos) só como
//    pista: o estoque pode ter código errado. Parecido vale direto só quando a IA não roda (desligada, sem limite, falhou).
//    A IA só serve se o código existir na tabela NCM oficial; descrição vaga = "nao_sei" (fica para escolher à mão).
//    A IA responde em 2 etapas: 1ª sugere o código; 2ª escolhe só entre os códigos oficiais das posições sugeridas
//    (e da posição do parecido), lendo o texto oficial (de memória errava: pneu de moto saía como pneu de ônibus).
//    Item que a 2ª etapa não confirma fica sem NCM.
//  - CEST: tabela oficial do Convênio ICMS 142/18 pelo NCM (sem IA). Ter CEST não quer dizer que tem ST.
//  - CSOSN, CFOP e origem: o padrão da loja (como ela já emite). A IA não decide regra de imposto.
// POST { descricoes: string[] } com o login do usuário.
import Anthropic from 'npm:@anthropic-ai/sdk@1.8.0'
import { zodOutputFormat } from 'npm:@anthropic-ai/sdk@1.8.0/helpers/zod'
import { z } from 'npm:zod@4.6.7'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { checkAiBudget, logAiUsage } from '../_shared/aiUsage.ts'

const URL = Deno.env.get('SUPABASE_URL')!
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!
const MODELO = 'claude-haiku-5-5'
const MAX_ITENS = 40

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

const UNIDADES = ['UN', 'PC', 'JG', 'KT', 'PAR', 'CJ', 'CX', 'L', 'ML', 'KG', 'G', 'M'] as const

const Resposta = z.object({
  itens: z.array(z.object({
    i: z.number().int(),
    ncm: z.string(),
    unidade: z.enum(UNIDADES),
    motivo: z.string(),
    opcoes: z.array(z.string()),
  })),
})

const INSTRUCOES = `Você ajuda uma loja/oficina brasileira a preencher a nota fiscal (NFC-e/NF-e) de itens que foram digitados à mão, sem cadastro no estoque.
Para cada item, escolha o código NCM (8 dígitos, tabela NCM/TIPI vigente) e a unidade comercial.
Regras:
- Use só a descrição do item, o ramo da loja e a lista de NCM que a própria loja já usa. Não invente o que não está escrito.
- Prefira um NCM da lista da loja quando ele descreve o item. Se nenhum servir, use o código oficial que você tem certeza que é o desse item.
- Se não tiver certeza do código exato, responda "nao_sei". Errar NCM é problema fiscal; "nao_sei" é aceitável.
- opcoes: quando o item é claro mas pode cair em mais de um código (depende de material, tipo, se tem aditivo...), ponha em ncm o código mais comum para esse item e em opcoes os outros códigos possíveis (1 a 3); quem vende confere e escolhe. Com certeza de um código, ou descrição vaga: opcoes vazia [].
- Descrição vaga ou que pode ser coisas diferentes ("PEÇA", "KIT" sozinho, "DIVERSOS", "MATERIAL", "PRODUTO", só uma marca ou só um modelo de moto/carro): "nao_sei". Se a descrição diz de que é o kit ("kit transmissão", "kit relação"), ela não é vaga.
- Termos de oficina: "relação", "kit relação" e "kit transmissão" de moto são a mesma coisa = conjunto corrente + coroa + pinhão vendido junto, parte de motocicleta (8714.10.00). Óleo de motor (20W50, 10W30, 2T, 4T, de marca como Mobil, Shell, Motul, Lubrax) = óleo lubrificante acabado, com aditivos (2710.19.32); ponha 2710.19.31 (sem aditivos) em opcoes.
- Serviço (mão de obra, instalação, revisão, frete): "nao_sei" (serviço não vai na nota de mercadoria).
- Parte de moto que não tem posição própria na tabela costuma ser 8714.10.00 (partes e acessórios de motocicletas); parte de carro, 8708. Peça com posição própria (pneu, câmara, bateria, vela, lâmpada, óleo, rolamento, corrente, parafuso...) vai na posição dela.
- "loja.atende" diz se a loja trabalha só com motos, só com carros ou com os dois. Quando a descrição não diz o veículo e a loja é só de um tipo, a peça é desse tipo. Se a descrição diz outro veículo, vale a descrição.
- "sugestao_da_loja" é o NCM que produtos parecidos do estoque da loja usam. O estoque pode ter código errado (ex.: difusor de ar com código de cola): só use se o código descreve este item; se não descreve, ignore.
- unidade: UN (unidade), PC (peça), JG (jogo), KT (kit), PAR (par), CJ (conjunto), CX (caixa), L (litro), ML, KG, G, M (metro). Na dúvida, UN. Gasolina/óleo a granel: L.
- motivo: no máximo 12 palavras, em português, dizendo o que o item é (ex.: "pastilha de freio de moto: parte de motocicleta").
Responda um item por "i" recebido.`

// 2ª etapa: a 1ª resposta costuma acertar a posição (4 dígitos) e errar o subitem de memória (ex.: pneu de moto
// virou 4011.20.10, pneu de ônibus). Aqui a IA só escolhe dentro dos códigos OFICIAIS daquela posição, lendo o texto.
const Conferida = z.object({
  itens: z.array(z.object({
    i: z.number().int(),
    ncm: z.string(),
    opcoes: z.array(z.string()),
    motivo: z.string(),
  })),
})
const INSTRUCOES_CONFERIR = `Você confere o código NCM de itens digitados à mão numa loja/oficina brasileira.
Cada item traz a descrição e a lista de códigos OFICIAIS da tabela NCM (com o texto oficial de cada um).
Escolha na lista do item o código cujo texto oficial descreve aquele item. Leia o texto inteiro: tipo de veículo (moto, carro, ônibus/caminhão, bicicleta), material, uso, medida, com ou sem aditivo.
Regras:
- Só vale código que está na lista do próprio item. Não use código de memória.
- Código "Outros"/"Outras" (o resto da posição) vale quando o item é daquela posição e nenhum subitem específico da lista o descreve. Ex.: quebra-sol de carro é acessório de carroçaria e não tem subitem próprio = "Outras partes e acessórios de carroçarias › Outros". Não responda "nao_sei" só porque o texto oficial não cita o nome do item.
- Subitem específico só quando o texto dele descreve o item (ex.: "Portas" dos veículos de 8701.10... é de trator/caminhão, não de carro; "Para-choques" não é difusor de ar).
- Se o item não é de nenhuma posição da lista, ou a descrição não diz o necessário para escolher entre códigos específicos, responda "nao_sei".
- opcoes: outros códigos da mesma lista que também podem ser o item (0 a 3), quando depende de detalhe que a descrição não diz. Com certeza de um só: [].
- "loja_atende" diz se a loja trabalha só com motos, só com carros ou com os dois. Quando a descrição não diz o veículo e a loja é só de um tipo, use esse tipo. Se a descrição diz outro veículo, vale a descrição.
- motivo: no máximo 12 palavras, em português, dizendo o que o item é.
Responda um item por "i" recebido.`

interface Memoria { descricao: string; ncm: string; unidade: string; cest: string | null; csosn: string; cfop: string; origem: number }
interface Parecido { descricao: string; ncm: string; votos: number; parcela: number; exemplo: string; unidade: string }
interface OutraLoja { descricao: string; ncm: string; lojas: number; unidade: string }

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

    const corpo = await req.json().catch(() => null) as { descricoes?: unknown } | null
    const brutas = Array.isArray(corpo?.descricoes) ? corpo!.descricoes : []
    const vistos = new Set<string>()
    const descricoes = brutas.map((d) => String(d ?? '').replace(/\s+/g, ' ').trim().slice(0, 200))
      .filter((d) => { const k = d.toUpperCase(); if (!d || vistos.has(k)) return false; vistos.add(k); return true })
    if (!descricoes.length || descricoes.length > MAX_ITENS) return erro(`Informe de 1 a ${MAX_ITENS} itens.`)

    const [{ data: mem }, { data: cfg }] = await Promise.all([
      comoUsuario.rpc('fiscal_itens_avulsos_ler', { p_descricoes: descricoes }),
      admin.from('store_settings').select('company_name, ia_ramo, ia_o_que_vende, vehicle_type, fiscal_cfop_padrao, fiscal_csosn_padrao, fiscal_origem_padrao')
        .eq('id', loja).single(),
    ])
    const memoria = new Map(((mem ?? []) as Memoria[]).map((m) => [m.descricao, m]))
    const padrao = {
      csosn: String(cfg?.fiscal_csosn_padrao ?? '102'),
      cfop: String(cfg?.fiscal_cfop_padrao ?? '5102'),
      origem: Number(cfg?.fiscal_origem_padrao ?? 0),
    }
    // "A loja atende" (Configurações): só motos, só carros ou os dois. Pista para a IA quando a descrição não diz o veículo.
    const atende = ({ moto: 'só motos', carro: 'só carros', ambos: 'motos e carros' } as Record<string, string>)[String(cfg?.vehicle_type ?? '')] ?? null
    const faltam = descricoes.filter((d) => !memoria.has(d))

    // Produtos parecidos da loja: só PISTA para a IA e opção na tela. O estoque pode ter NCM errado (na Rei, difusor de
    // ar estava com código de cola e amortecedor de tampa com código de detergente): copiar direto espalhava o erro.
    const parecidos = new Map<string, Parecido>()
    if (faltam.length) {
      const { data: par } = await admin.rpc('fiscal_parecidos', { p_store_id: loja, p_descricoes: faltam })
      for (const p of (par ?? []) as Parecido[]) parecidos.set(p.descricao, p)
    }

    // O que outras lojas conferiram (gente conferiu, 2+ lojas concordando)
    const outras = new Map<string, OutraLoja>()
    if (faltam.length) {
      const { data: ol } = await admin.rpc('fiscal_outras_lojas', { p_store_id: loja, p_descricoes: faltam })
      for (const o of (ol ?? []) as OutraLoja[]) outras.set(o.descricao, o)
    }
    const paraIa = faltam.filter((d) => !outras.has(d))

    // IA: o que não tem memória nem conferência de outras lojas
    const daIa = new Map<string, { ncm: string; unidade: string; motivo: string; opcoes: string[] }>()
    let ia: 'ok' | 'nao_precisou' | 'desligada' | 'sem_limite' | 'sem_plano' | 'falhou' = 'nao_precisou'
    if (paraIa.length) {
      const orcamento = await checkAiBudget(admin, loja, 'fiscal')
      if (orcamento.desligada) ia = 'desligada'
      else if (!orcamento.allowed) ia = orcamento.budgetBrl > 0 ? 'sem_limite' : 'sem_plano'
      else {
        // NCM que a loja já usa no estoque (prática da loja), com a descrição oficial
        const { data: usados } = await admin.from('inventory_products').select('ncm').eq('store_id', loja).eq('active', true)
          .not('ncm', 'is', null).limit(5000)
        const conta = new Map<string, number>()
        for (const r of (usados ?? []) as { ncm: string }[]) {
          const n = String(r.ncm).replace(/\D/g, '')
          if (n.length === 8 && !/^0+$/.test(n)) conta.set(n, (conta.get(n) ?? 0) + 1)
        }
        const top = [...conta.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([n]) => n)
        const { data: ofTop } = top.length
          ? await admin.from('ncm_oficial').select('codigo, descricao_completa, capitulo').in('codigo', top)
          : { data: [] }
        const ncmDaLoja = ((ofTop ?? []) as { codigo: string; descricao_completa: string; capitulo: number }[])
          .filter((o) => !(o.capitulo >= 1 && o.capitulo <= 21))
          .map((o) => ({ ncm: o.codigo, descricao: o.descricao_completa.slice(-140) }))
        const dados = {
          loja: { nome: cfg?.company_name ?? null, ramo: cfg?.ia_ramo ?? null, o_que_vende: cfg?.ia_o_que_vende ?? null, atende: atende },
          ncm_que_a_loja_usa: ncmDaLoja,
          itens: paraIa.map((d, i) => ({ i, descricao: d, sugestao_da_loja: parecidos.get(d)?.ncm ?? null })),
        }
        try {
          const r = await claude.messages.parse({
            model: MODELO,
            max_tokens: 8000,
            output_config: { format: zodOutputFormat(Resposta), effort: 'low' },
            system: INSTRUCOES,
            messages: [{ role: 'user', content: `DADOS (JSON):\n${JSON.stringify(dados)}` }],
          })
          await logAiUsage(admin, loja, 'fiscal-sugerir-itens', { model: MODELO, inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens })
          if (r.stop_reason === 'refusal' || r.stop_reason === 'max_tokens' || !r.parsed_output) {
            console.error('fiscal-sugerir-itens: sem resposta utilizável', r.stop_reason)
            ia = 'falhou'
          } else {
            ia = 'ok'
            for (const x of r.parsed_output.itens) {
              const d = paraIa[x.i]
              if (d) daIa.set(d, {
                ncm: x.ncm.replace(/\D/g, ''), unidade: x.unidade, motivo: x.motivo.slice(0, 120),
                opcoes: [...new Set(x.opcoes.map((o) => o.replace(/\D/g, '')).filter((o) => o.length === 8))].slice(0, 4),
              })
            }
          }
        } catch (e) {
          console.error('fiscal-sugerir-itens: erro da IA', e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : e)
          ia = 'falhou'
        }
      }
    }

    // 2ª etapa: confere o subitem dentro dos códigos OFICIAIS da posição (4 dígitos) que a IA sugeriu.
    // Item que a conferência não confirma fica sem NCM da IA (a pessoa escolhe). Se a chamada falhar, fica a 1ª resposta.
    // Entra também a posição do produto parecido da loja: se o texto oficial descreve o item, a IA pode escolhê-lo.
    // Todo item da IA passa por aqui; sem lista de códigos oficiais = não confirmado (fica sem NCM, a pessoa escolhe).
    if (ia === 'ok' && daIa.size) {
      const posicoes = new Map<string, string[]>()
      for (const [d, a] of daIa) {
        const ps = [...new Set([a.ncm, ...a.opcoes, parecidos.get(d)?.ncm ?? ''].filter((n) => n.length === 8).map((n) => n.slice(0, 4)))].slice(0, 4)
        posicoes.set(d, ps)
      }
      const todas = [...new Set([...posicoes.values()].flat())]
      const porPosicao = new Map<string, { ncm: string; descricao: string }[]>()
      await Promise.all(todas.map(async (p) => {
        const { data } = await admin.from('ncm_oficial').select('codigo, descricao_completa').like('codigo', `${p}%`).order('codigo').limit(150)
        porPosicao.set(p, ((data ?? []) as { codigo: string; descricao_completa: string }[])
          .filter((o) => o.codigo.length === 8).map((o) => ({ ncm: o.codigo, descricao: o.descricao_completa.slice(-200) })))
      }))
      const lista = [...posicoes.entries()].map(([d, ps]) => ({ d, codigos: ps.flatMap((p) => porPosicao.get(p) ?? []) }))
      const respondidos = new Set<string>()
      // Lotes de 8 itens em paralelo: a lista oficial de cada item é grande (até 4 posições)
      const lotes: (typeof lista)[] = []
      const comCodigos = lista.filter((x) => x.codigos.length)
      for (let k = 0; k < comCodigos.length; k += 8) lotes.push(comCodigos.slice(k, k + 8))
      let falhouAlgum = false
      const conferirLote = async (lote: typeof lista) => {
        const pedir = () => claude.messages.parse({
          model: MODELO,
          max_tokens: 3000,
          output_config: { format: zodOutputFormat(Conferida), effort: 'low' },
          system: INSTRUCOES_CONFERIR,
          messages: [{ role: 'user', content: `DADOS (JSON):\n${JSON.stringify({ loja_atende: atende, itens: lote.map((x, i) => ({ i, descricao: x.d, codigos_oficiais: x.codigos })) })}` }],
        })
        // Uma nova tentativa (sobrecarga/limite de ritmo da API); depois disso o lote fica sem confirmação
        try { return await pedir() } catch { await new Promise((ok) => setTimeout(ok, 1500)); return await pedir() }
      }
      await Promise.all(lotes.map(async (lote) => {
        try {
          const r = await conferirLote(lote)
          await logAiUsage(admin, loja, 'fiscal-sugerir-itens', { model: MODELO, inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens })
          if (r.stop_reason === 'refusal' || r.stop_reason === 'max_tokens' || !r.parsed_output) {
            console.error('fiscal-sugerir-itens: conferência sem resposta utilizável', r.stop_reason)
            falhouAlgum = true
            return
          }
          for (const x of r.parsed_output.itens) {
            const item = lote[x.i]
            if (!item || respondidos.has(item.d)) continue
            respondidos.add(item.d)
            const validos = new Set(item.codigos.map((c) => c.ncm))
            const n = x.ncm.replace(/\D/g, '')
            const ok = validos.has(n)
            const antes = daIa.get(item.d)!
            daIa.set(item.d, {
              ncm: ok ? n : '', unidade: antes.unidade, motivo: ok ? x.motivo.slice(0, 120) : antes.motivo,
              opcoes: [...new Set(x.opcoes.map((o) => o.replace(/\D/g, '')).filter((o) => validos.has(o) && o !== n))].slice(0, 4),
            })
          }
        } catch (e) {
          falhouAlgum = true
          console.error('fiscal-sugerir-itens: erro na conferência', e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : e)
        }
      }))
      if (falhouAlgum) console.error('fiscal-sugerir-itens: parte da conferência falhou; esses itens ficam sem NCM da IA')
      // Não conferido (sem posição oficial, lote que falhou ou item sem resposta): não confirma o código de memória
      for (const x of lista) if (!respondidos.has(x.d)) daIa.set(x.d, { ...daIa.get(x.d)!, ncm: '', opcoes: [] })
    }

    // Só vale NCM que existe na tabela oficial
    const candidatos = new Set<string>()
    for (const d of faltam) {
      const a = daIa.get(d)?.ncm
      const p = parecidos.get(d)?.ncm
      if (a && a.length === 8) candidatos.add(a)
      if (p) candidatos.add(p)
      const o = outras.get(d)?.ncm
      if (o) candidatos.add(o)
      for (const o of daIa.get(d)?.opcoes ?? []) candidatos.add(o)
    }
    for (const m of memoria.values()) candidatos.add(m.ncm)
    const { data: oficiais } = candidatos.size
      ? await admin.from('ncm_oficial').select('codigo, descricao_completa').in('codigo', [...candidatos])
      : { data: [] }
    const descNcm = new Map(((oficiais ?? []) as { codigo: string; descricao_completa: string }[]).map((o) => [o.codigo, o.descricao_completa]))

    // Escolha final de NCM e unidade por item
    const escolha = new Map<string, { ncm: string | null; unidade: string; fonte: 'memoria' | 'parecido' | 'outras_lojas' | 'ia' | null; motivo: string | null }>()
    for (const d of descricoes) {
      const m = memoria.get(d)
      if (m) { escolha.set(d, { ncm: m.ncm, unidade: m.unidade, fonte: 'memoria', motivo: null }); continue }
      const p = parecidos.get(d)
      const a = daIa.get(d)
      const txtParecido = p ? `igual a "${p.exemplo.slice(0, 60)}" (${p.votos} produto${p.votos > 1 ? 's' : ''} parecido${p.votos > 1 ? 's' : ''} da loja)` : null
      const ol = outras.get(d)
      if (ol && descNcm.has(ol.ncm)) escolha.set(d, { ncm: ol.ncm, unidade: ol.unidade, fonte: 'outras_lojas', motivo: `${ol.lojas} lojas conferiram esse código para item parecido` })
      else if (a && descNcm.has(a.ncm)) escolha.set(d, { ncm: a.ncm, unidade: a.unidade, fonte: 'ia', motivo: a.motivo })
      // Parecido da loja só vale direto quando a IA não rodou (desligada, sem limite, falhou). Com a IA rodando e sem
      // código confirmado, ele aparece só como opção (ncm_opcoes) para a pessoa ler e escolher.
      else if (p && ia !== 'ok' && descNcm.has(p.ncm)) escolha.set(d, { ncm: p.ncm, unidade: p.unidade, fonte: 'parecido', motivo: txtParecido })
      else escolha.set(d, { ncm: null, unidade: a?.unidade ?? p?.unidade ?? 'UN', fonte: null, motivo: null })
    }

    // CEST pela tabela oficial (prefixo mais longo). Mais de um possível = a pessoa escolhe.
    const ncmsFinais = [...new Set([...escolha.values()].map((e) => e.ncm).filter(Boolean))] as string[]
    const cestPorNcm = new Map<string, { cest: string; descricao: string; ncm: string }[]>()
    await Promise.all(ncmsFinais.map(async (n) => {
      const { data } = await admin.rpc('cest_do_ncm', { p_ncm: n })
      cestPorNcm.set(n, (data ?? []) as { cest: string; descricao: string; ncm: string }[])
    }))

    const itens = descricoes.map((d) => {
      const e = escolha.get(d)!
      const m = memoria.get(d)
      const opcoes = e.ncm ? cestPorNcm.get(e.ncm) ?? [] : []
      // Outros códigos possíveis (IA em dúvida, parecido fraco), só os que existem na tabela oficial
      const possiveis = m ? [] : [...new Set([...(daIa.get(d)?.opcoes ?? []), daIa.get(d)?.ncm ?? '', parecidos.get(d)?.ncm ?? '', outras.get(d)?.ncm ?? ''])]
        .filter((n) => n && n !== e.ncm && descNcm.has(n)).slice(0, 4)
      const maisLongo = opcoes.length ? Math.max(...opcoes.map((o) => o.ncm.length)) : 0
      const melhores = [...new Set(opcoes.filter((o) => o.ncm.length === maisLongo).map((o) => o.cest))]
      return {
        descricao: d,
        conferido: !!m,
        ncm: e.ncm,
        ncm_descricao: e.ncm ? descNcm.get(e.ncm) ?? null : null,
        ncm_opcoes: possiveis.map((n) => ({ ncm: n, descricao: descNcm.get(n)!.slice(-160) })),
        fonte: e.fonte,
        motivo: e.motivo,
        unidade: e.unidade,
        cest: m ? m.cest : melhores.length === 1 ? melhores[0] : null,
        cest_opcoes: opcoes.slice(0, 20).map((o) => ({ cest: o.cest, descricao: o.descricao.slice(0, 160) })),
        csosn: m?.csosn ?? padrao.csosn,
        cfop: m?.cfop ?? padrao.cfop,
        origem: m?.origem ?? padrao.origem,
      }
    })
    return resp({ itens, ia })
  } catch (e) {
    console.error('fiscal-sugerir-itens:', e)
    return erro('Não consegui sugerir agora. Tente de novo.', 500)
  }
})
