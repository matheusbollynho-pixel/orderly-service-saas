// Resumo financeiro no WhatsApp do dono. O cron chama de hora em hora e cada loja recebe na hora que escolheu
// (Brasília; padrão 20h para o dia e 8h para semana/mês — ver horaDeMandar).
// "Quando fechar o caixa": o gatilho do fechamento chama { tipo: 'diario', loja } na hora; reserva às 23h.
//   { tipo: 'diario' }  → o dia de hoje (hora: financeiro_hora_diario)
//   { tipo: 'semanal' } → segunda: a semana passada, segunda a domingo (hora: financeiro_hora_manha)
//   { tipo: 'mensal' }  → dia 1º: o resultado do mês passado (vendas − custo − despesas, Relatórios › Resultado) (hora: financeiro_hora_manha)
// O resumo fica guardado no app (financeiro_resumos, Início › Financeiro). No WhatsApp da loja — celular que a
// equipe usa — vai por padrão só um aviso sem valores (store_settings.financeiro_whatsapp: aviso | completo | nao).
// Um resumo por loja e período, marcado antes de enviar (cron repetido não duplica). Sem movimento = nada.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { sendWhatsAppText, normalizeBrPhone, type StoreWhatsAppConfig } from '../_shared/whatsapp.ts'
import { hojeLoja, horaDeMandar, horaDoResumoDia, horaLoja, montarResumoFinanceiro, periodoDoResumo, type DadosFinanceiro } from '../_shared/financeiro/mensagem.ts'
import { calcularResultado, mesAnterior, montarResultadoMensal, type DadosDre } from '../_shared/contabilResultado.ts'
import { avisoSemValores, comoAvisar, periodoDoTipo, tituloResumo } from '../_shared/financeiro/noApp.ts'

const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
// Loja "dona" da instância global compartilhada (legado, pré multi-tenant)
const LEGACY_DEFAULT_STORE_ID = '9fd27114-97d1-48cd-ad09-1b057fa9c185'
const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface Loja {
  id: string
  company_name: string | null
  boleto_notify_phone_1: string | null
  whatsapp_provider: string | null
  whatsapp_instance_url: string | null
  whatsapp_instance_token: string | null
  financeiro_resumo_diario: boolean | null
  financeiro_resumo_semanal: boolean | null
  financeiro_diario_enviado_em: string | null
  financeiro_semanal_enviado_em: string | null
  financeiro_resumo_mensal: boolean | null
  financeiro_mensal_enviado_em: string | null
  financeiro_hora_diario: number | null
  financeiro_hora_manha: number | null
  financeiro_resumo_no_fechamento: boolean | null
  financeiro_whatsapp: string | null
}

type Tipo = 'diario' | 'semanal' | 'mensal'
const LIGA: Record<Tipo, keyof Loja> = { diario: 'financeiro_resumo_diario', semanal: 'financeiro_resumo_semanal', mensal: 'financeiro_resumo_mensal' }
const MARCA: Record<Tipo, keyof Loja> = { diario: 'financeiro_diario_enviado_em', semanal: 'financeiro_semanal_enviado_em', mensal: 'financeiro_mensal_enviado_em' }

/** Resultado do mês passado (e o do mês anterior a ele, para comparar). undefined = erro no cálculo */
async function mensagemMensal(loja: Loja, hoje: string): Promise<string | null | undefined> {
  const mes = mesAnterior(hoje)
  const antes = mesAnterior(mes.ini)
  const [atual, ant] = await Promise.all([
    supabase.rpc('_contabil_dre_calc', { p_store_id: loja.id, p_ini: mes.ini, p_fim: mes.fim }),
    supabase.rpc('_contabil_dre_calc', { p_store_id: loja.id, p_ini: antes.ini, p_fim: antes.fim }),
  ])
  if (atual.error || !atual.data) { console.error(`financeiro-resumo: erro no resultado ${loja.id}`, atual.error); return undefined }
  return montarResultadoMensal(
    calcularResultado(atual.data as DadosDre),
    ant.data ? calcularResultado(ant.data as DadosDre) : null,
    loja.company_name || 'Minha loja', mes)
}

async function processarLoja(loja: Loja, tipo: Tipo, hoje: string, hora: number, noFechamento = false): Promise<'enviado' | 'guardado' | 'nada' | 'pulado' | 'fora_da_hora'> {
  const ligado = loja[LIGA[tipo]]
  const marca = MARCA[tipo]
  if (!ligado) return 'pulado'
  if (noFechamento) {
    // Chamado pelo fechamento do caixa: só vale para quem escolheu "quando fechar o caixa"
    if (tipo !== 'diario' || !loja.financeiro_resumo_no_fechamento) return 'pulado'
  } else if (!horaDeMandar(tipo, hoje, hora, tipo === 'diario' ? horaDoResumoDia(loja) : loja.financeiro_hora_manha)) return 'fora_da_hora'
  if (loja[marca] === hoje) return 'pulado'
  const avisar = comoAvisar(loja.financeiro_whatsapp)
  const podeWhats = avisar !== 'nao' && !!loja.boleto_notify_phone_1 && (!!loja.whatsapp_instance_url || loja.id === LEGACY_DEFAULT_STORE_ID)

  let msg: string | null
  if (tipo === 'mensal') {
    const m = await mensagemMensal(loja, hoje)
    if (m === undefined) return 'pulado'
    msg = m
  } else {
    const p = periodoDoResumo(tipo, hoje)
    const { data, error } = await supabase.rpc('financeiro_resumo', { p_store_id: loja.id, p_ini: p.ini, p_fim: p.fim })
    if (error || !data) { console.error(`financeiro-resumo: erro calculando ${loja.id}`, error); return 'pulado' }
    msg = montarResumoFinanceiro(data as DadosFinanceiro, loja.company_name || 'Minha loja', tipo)
  }

  if (!msg) {
    await supabase.from('store_settings').update({ [marca]: hoje }).eq('id', loja.id)
    return 'nada'
  }
  // Guarda no app primeiro (upsert: rodar de novo só atualiza). Se falhar, não marca: a próxima rodada tenta de novo.
  const per = periodoDoTipo(tipo, hoje)
  const { error: errGuardar } = await supabase.from('financeiro_resumos').upsert({
    store_id: loja.id, tipo, periodo_ini: per.ini, periodo_fim: per.fim, titulo: tituloResumo(tipo, per), texto: msg,
  }, { onConflict: 'store_id,tipo,periodo_ini' })
  if (errGuardar) { console.error(`financeiro-resumo: erro guardando ${loja.id}`, errGuardar); return 'pulado' }
  // Marca antes de enviar: se o cron rodar de novo, não duplica
  await supabase.from('store_settings').update({ [marca]: hoje }).eq('id', loja.id)
  if (!podeWhats) return 'guardado'
  const texto = avisar === 'completo' ? msg : avisoSemValores(tipo, per, loja.company_name || 'Minha loja')
  const wpp: StoreWhatsAppConfig = {
    provider: loja.whatsapp_provider || undefined,
    instance_url: loja.whatsapp_instance_url || undefined,
    instance_token: loja.whatsapp_instance_token || undefined,
  }
  await sendWhatsAppText(normalizeBrPhone(loja.boleto_notify_phone_1!), texto, wpp, { storeId: loja.id, feature: `financeiro_${tipo}` })
  return 'enviado'
}

Deno.serve(async (req) => {
  // Só o cron chama (segredo enviado por public.cron_http, lido do Vault)
  const segredo = Deno.env.get('CRON_SECRET')
  if (!segredo || req.headers.get('x-cron-secret') !== segredo) return json({ error: 'forbidden' }, 403)
  try {
    const corpo = await req.json().catch(() => ({})) as { tipo?: string; loja?: string }
    const tipo: Tipo | null = corpo.tipo === 'semanal' || corpo.tipo === 'diario' || corpo.tipo === 'mensal' ? corpo.tipo : null
    if (!tipo) return json({ error: 'tipo deve ser diario, semanal ou mensal' }, 400)
    const loja = typeof corpo.loja === 'string' && /^[0-9a-f-]{36}$/i.test(corpo.loja) ? corpo.loja : null
    if (corpo.loja !== undefined && (!loja || tipo !== 'diario')) return json({ error: 'loja só vale com tipo diario' }, 400)
    const hoje = hojeLoja()
    const hora = horaLoja()
    const { data: lojas, error } = await supabase
      .from('store_settings')
      .select('id, company_name, boleto_notify_phone_1, whatsapp_provider, whatsapp_instance_url, whatsapp_instance_token, financeiro_resumo_diario, financeiro_resumo_semanal, financeiro_diario_enviado_em, financeiro_semanal_enviado_em, financeiro_resumo_mensal, financeiro_mensal_enviado_em, financeiro_hora_diario, financeiro_hora_manha, financeiro_resumo_no_fechamento, financeiro_whatsapp')
      .eq('active', true)
      .eq(LIGA[tipo], true)
      .match(loja ? { id: loja } : {})
    if (error) throw error

    const resultado = { enviado: 0, guardado: 0, nada: 0, pulado: 0, fora_da_hora: 0 }
    for (const l of (lojas ?? []) as Loja[]) {
      const r = await processarLoja(l, tipo, hoje, hora, !!loja)
      resultado[r]++
      // Sem rajada: espaça entre lojas que receberam
      if (r === 'enviado') await sleep(3000 + Math.random() * 4000)
    }
    return json({ ok: true, tipo, hoje, hora, ...(loja ? { fechamento: true } : {}), ...resultado })
  } catch (err) {
    console.error('financeiro-resumo error:', err)
    return json({ error: String(err) }, 500)
  }
})
