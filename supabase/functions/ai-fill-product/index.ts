import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { logAiUsage, checkAiBudget } from '../_shared/aiUsage.ts'

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-client-info, apikey',
  'Content-Type': 'application/json',
}

const AI_MODEL = 'claude-haiku-5-5'

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: CORS_HEADERS })
}

const supabaseAdmin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

async function resolveStoreId(req: Request): Promise<string | null> {
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return null
  const token = authHeader.replace('Bearer ', '')
  const { data: userData } = await supabaseAdmin.auth.getUser(token)
  if (!userData?.user) return null
  const { data: member } = await supabaseAdmin
    .from('store_members')
    .select('store_id')
    .eq('user_id', userData.user.id)
    .eq('active', true)
    .maybeSingle()
  return member?.store_id ?? null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY')
  if (!ANTHROPIC_API_KEY) return json({ error: 'ANTHROPIC_API_KEY não configurada' }, 500)

  const storeId = await resolveStoreId(req)

  let description: string
  try {
    const body = await req.json()
    description = body.description?.trim()
    if (!description) return json({ error: 'description é obrigatório' }, 400)
  } catch {
    return json({ error: 'JSON inválido' }, 400)
  }

  const budget = await checkAiBudget(supabaseAdmin, storeId, 'produto')
  if (budget.desligada) return json({ error: 'Esta IA está desligada na loja. Para usar, ligue em Configurações › IAs.' }, 403)
  if (!budget.allowed) {
    return json({ error: `Limite de IA do plano atingido este mês (R$ ${budget.spentBrl.toFixed(2)} de R$ ${budget.budgetBrl.toFixed(2)}).` }, 402)
  }

  // Contexto real da loja (nada fixo de "oficina de motos"): tipo de veículo, ramo e categorias que ela já usa
  let lojaInfo = ''
  let categoriasLoja: string[] = []
  if (storeId) {
    const { data: loja } = await supabaseAdmin.from('store_settings').select('vehicle_type, ia_ramo').eq('id', storeId).maybeSingle()
    const atende = ({ moto: 'motos', carro: 'carros', ambos: 'carros e motos' } as Record<string, string>)[loja?.vehicle_type ?? ''] ?? ''
    lojaInfo = [loja?.ia_ramo ? `Ramo da loja: ${loja.ia_ramo}` : '', atende ? `Atende: ${atende}` : ''].filter(Boolean).join('\n')
    const { data: cats } = await supabaseAdmin.from('inventory_products').select('category').eq('store_id', storeId).not('category', 'is', null).limit(1000)
    categoriasLoja = [...new Set((cats || []).map((c: { category: string }) => (c.category || '').trim()).filter(Boolean))].slice(0, 40)
  }

  const prompt = `Você ajuda a cadastrar produtos no estoque de uma loja brasileira (peças, acessórios e produtos automotivos).
${lojaInfo ? lojaInfo + '\n' : ''}
Descrição digitada pelo lojista: "${description}"

REGRA PRINCIPAL: NÃO INVENTE. Preencha um campo só se a informação estiver na descrição ou for dedução direta e certa dela.
Na dúvida, null. O lojista confere tudo antes de salvar; um campo vazio é melhor que um dado errado.

Retorne APENAS um JSON válido (sem markdown, sem explicação) com estes campos:
{
  "name": "nome limpo e padronizado, só com o que está na descrição (ex: 'Pastilha de Freio Dianteira - Honda CG 160')",
  "category": "categoria geral do produto${categoriasLoja.length ? ' — prefira uma destas, que a loja já usa: ' + categoriasLoja.join(', ') : ' (ex: freio, motor, suspensão, elétrica, filtro, lubrificação, pneu, acessório, limpeza)'}",
  "subcategory": "tipo do produto (ex: pastilha, vela, filtro de ar, tapete, shampoo) — se der para saber pelo nome",
  "brand": "marca do produto, SÓ se escrita na descrição",
  "part_type": "original | paralela | usada | remanufaturada | null — veja a regra abaixo",
  "moto_brand": "marca do veículo, SÓ se escrita na descrição ou dedução certa do modelo (CG → Honda, Fazer → Yamaha)",
  "moto_model": "modelo do veículo, SÓ se escrito na descrição",
  "moto_year": "ano ou faixa, SÓ se escrito na descrição",
  "moto_displacement": "cilindrada, SÓ se escrita ou se o modelo está nesta lista: CG 125 = 125cc; CG 150/Titan 150/Fan 150/Factor 150 = 150cc; CG 160/Titan 160/Fan 160/Bros 160 = 162cc; Fazer 250/Lander 250 = 249cc; CB 300/XRE 300 = 300cc",
  "moto_version": "versão (ex: ESDI, Start, Fan), SÓ se escrita",
  "compatibility": "compatibilidade, SÓ se escrita na descrição",
  "dimensions": "medidas, SÓ se escritas na descrição (pneu: no formato 90/90-18)",
  "color": "cor, SÓ se escrita",
  "material": "material, SÓ se escrito na descrição",
  "side": "dianteiro | traseiro | direito | esquerdo | ambos | null — SÓ se escrito",
  "unit": "un | par | jogo | kit | m | l — pelo tipo do produto (par para pastilhas/lonas; l para óleo/fluido vendido por litro; jogo/kit para conjunto); na dúvida, un",
  "notes": "null, a não ser que a descrição traga uma observação técnica — nesse caso copie ela"
}

Regra do part_type (só use se a marca ESTIVER na descrição):
- palavras "original" ou "genuína", ou peça com marca da montadora (Honda, Yamaha, Suzuki...) → "original"
- "paralela", "genérica", "similar", "compatível", "universal" → "paralela"
- "usada", "seminova" → "usada"; "remanufaturada", "recondicionada" → "remanufaturada"
- sem essas palavras → null (não deduza só pela marca)

NUNCA preencha: preço, custo, código do fabricante, fornecedor, NCM, CEST, intervalo de troca.
Retorne SOMENTE o JSON.`

  const CAMPOS = ['name', 'category', 'subcategory', 'brand', 'part_type', 'moto_brand', 'moto_model', 'moto_year',
    'moto_displacement', 'moto_version', 'compatibility', 'dimensions', 'color', 'material', 'side', 'unit', 'notes']

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: AI_MODEL,
        // Haiku 5.5 pensa por padrão; o pensamento conta no max_tokens
        max_tokens: 4096,
        messages: [{ role: 'user', content: prompt }],
      }),
    })

    if (!response.ok) {
      const err = await response.text()
      console.error('Anthropic error:', err)
      return json({ error: 'Erro ao chamar Claude API' }, 502)
    }

    const result = await response.json()

    await logAiUsage(supabaseAdmin, storeId, 'ai-fill-product', {
      model: AI_MODEL,
      inputTokens: result.usage?.input_tokens ?? 0,
      outputTokens: result.usage?.output_tokens ?? 0,
    })

    // Junta os blocos de texto (com o Haiku 5.5 o primeiro bloco pode ser o pensamento)
    const text = ((result.content || []) as { type: string; text?: string }[])
      .filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n')

    let fields: Record<string, unknown>
    try {
      const clean = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim()
      const bruto = JSON.parse(clean.slice(clean.indexOf('{'), clean.lastIndexOf('}') + 1))
      // Só os campos combinados; descarta vazio e "null" escrito como texto
      fields = {}
      for (const k of CAMPOS) {
        const v = bruto?.[k]
        if (typeof v === 'string' && v.trim() && !/^(null|n\/a|-)$/i.test(v.trim())) fields[k] = v.trim()
      }
    } catch {
      console.error('Falha ao parsear JSON da IA:', text)
      return json({ error: 'IA retornou formato inválido', raw: text }, 502)
    }

    return json({ fields })
  } catch (err) {
    console.error('Erro interno:', err)
    return json({ error: 'Erro interno' }, 500)
  }
})
