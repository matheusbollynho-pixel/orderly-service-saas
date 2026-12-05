// Site cobra sozinho: o cliente logado pede para pagar o pedido (Pix ou cartão) e recebe o Pix / link do Asaas.
// SEGURANÇA: o valor vem SEMPRE do pedido gravado no banco (preço calculado no servidor por loja_pedido_criar),
// nunca do navegador. Só o dono do pedido gera a cobrança. Cai na conta de PEÇAS (venda de produto + frete).
// Quando o cliente paga, o asaas-webhook finaliza a venda do Balcão (estoque + caixa) e o pedido vira "pago".
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { chaveAsaas } from '../_shared/asaasConta.ts'
import { asaasRequest, criarCobrancas } from '../_shared/asaasCobrar.ts'
import { acrescimoParcela, valorComJuros } from '../_shared/jurosParcelamento.ts'
import { apagarCobrancaPedido, type CobrancaPedido } from '../_shared/lojaCobranca.ts'
import { MINIMO_ASAAS } from '../_shared/asaasDivisao.ts'

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Data de hoje + n dias no horário de Brasília (o Asaas usa a data local)
function venceEm(dias: number) {
  const d = new Date(Date.now() - 3 * 3600_000 + dias * 86400_000)
  return d.toISOString().slice(0, 10)
}

type Cobranca = { id: string; parcelamento_id?: string | null; forma: 'pix' | 'cartao'; parcelas: number; com_juros: boolean; valor: number; link: string | null; pix_copia_cola: string | null; criada_em: string }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Método não suportado' }, 405)
  try {
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    const { data: quem } = token ? await admin.auth.getUser(token) : { data: null }
    const user = quem?.user
    if (!user) return json({ error: 'Entre na sua conta para pagar.' }, 401)

    const body = await req.json().catch(() => ({}))
    const pedidoId = String(body.pedido_id ?? '')
    if (!UUID.test(pedidoId)) return json({ error: 'Pedido inválido' }, 400)

    const { data: p } = await admin.from('loja_pedidos')
      .select('id, store_id, numero, status, pagamento, total, cliente_nome, cliente_telefone, cliente_cpf, loja_cliente_id, cobranca, balcao_order_id, loja_clientes!inner(user_id)')
      .eq('id', pedidoId).maybeSingle()
    // Pedido de outra pessoa: responde igual a "não existe"
    const dono = (p as unknown as { loja_clientes?: { user_id: string } } | null)?.loja_clientes?.user_id === user.id

    // Cancelar (cliente dono do pedido ou equipe da loja): apaga a cobrança no Asaas ANTES de cancelar
    if (body.acao === 'cancelar') {
      const equipe = !!p && !dono && !!(await admin.from('store_members').select('id')
        .eq('user_id', user.id).eq('store_id', p.store_id).eq('active', true).maybeSingle()).data
      if (!p || (!dono && !equipe)) return json({ error: 'Pedido não encontrado' }, 404)
      if (p.status !== 'novo') return json({ error: dono ? 'Este pedido não pode mais ser cancelado pelo site. Fale com a loja.' : 'Só pedido novo é cancelado por aqui.' }, 409)
      if (p.cobranca) {
        const { data: s } = await admin.from('store_settings').select('asaas_api_key, asaas_api_key_servicos').eq('id', p.store_id).maybeSingle()
        const chave = chaveAsaas(s, 'pecas')
        const r = chave ? await apagarCobrancaPedido(chave, p.cobranca as CobrancaPedido) : 'erro'
        if (r === 'paga') return json({ error: 'O pagamento deste pedido já foi feito. Fale com a loja para cancelar e receber o dinheiro de volta.' }, 409)
        if (r === 'erro') return json({ error: 'Não consegui cancelar agora. Tente de novo em instantes.' }, 503)
      }
      const motivo = String(body.motivo ?? '').trim().slice(0, 300) || (dono ? 'Cancelado pelo cliente' : 'Cancelado pela loja')
      const { data: ok } = await admin.rpc('loja_pedido_cancelar_servidor', { p_pedido_id: p.id, p_motivo: motivo })
      return ok ? json({ ok: true, status: 'cancelado' }) : json({ error: 'Não consegui cancelar: o pedido mudou. Atualize a página.' }, 409)
    }

    if (!p || !dono) return json({ error: 'Pedido não encontrado' }, 404)
    if (p.status !== 'novo') return json({ status: p.status })
    if (p.pagamento !== 'pix' && p.pagamento !== 'cartao') return json({ error: 'Este pedido é pago na entrega/retirada.' }, 400)
    const forma = p.pagamento as 'pix' | 'cartao'
    const total = Number(p.total)
    if (!(total > 0)) return json({ error: 'Pedido sem valor' }, 400)
    if (total < MINIMO_ASAAS) return json({ error: `Pagamento online a partir de R$ ${MINIMO_ASAAS},00. Combine o pagamento com a loja no WhatsApp.` }, 400)

    const { data: settings } = await admin.from('store_settings')
      .select('asaas_api_key, asaas_api_key_servicos, asaas_notificar_cliente, company_name, asaas_acrescimo_parcelas')
      .eq('id', p.store_id).maybeSingle()
    const chave = chaveAsaas(settings, 'pecas')
    if (!chave) return json({ error: 'A loja ainda não ativou o pagamento online. Fale com a loja no WhatsApp.' }, 400)

    // Parcelas: o cliente escolhe; a regra (máximo e "sem juros até") é da loja e conferida aqui, nunca no navegador
    const { data: lc } = await admin.from('loja_config').select('cartao_parcelas_max, cartao_sem_juros_ate').eq('store_id', p.store_id).maybeSingle()
    const maxParc = Math.min(12, Math.max(1, Number(lc?.cartao_parcelas_max) || 1))
    const semJurosAte = Math.min(maxParc, Math.max(1, Number(lc?.cartao_sem_juros_ate) || 1))
    const parcelas = forma === 'cartao' ? Math.trunc(Number(body.parcelas) || 1) : 1
    if (parcelas < 1 || parcelas > maxParc) return json({ error: `Parcelamento em até ${maxParc}x.` }, 400)
    const comJuros = parcelas > semJurosAte
    const pctJuros = comJuros ? acrescimoParcela(settings?.asaas_acrescimo_parcelas as Record<string, number> | null, parcelas) : null
    if (comJuros && pctJuros == null) {
      return json({ error: `Parcelamento em ${parcelas}x indisponível. Escolha até ${semJurosAte}x.` }, 400)
    }

    const imagemPix = async (id: string) => {
      const qr = await asaasRequest(chave, 'GET', `/payments/${id}/pixQrCode`).catch(() => null)
      return { imagem: (qr?.encodedImage as string) ?? null, copiaCola: (qr?.payload as string) ?? null }
    }

    // Já tem cobrança: se ainda está em aberto e com o mesmo valor, reaproveita (cliente voltou para pagar).
    // Só se a venda do Balcão ainda existe: se a loja cancelou a venda (balcao_order_id volta a null), a cobrança
    // antiga aponta para uma venda morta; o pagamento não finalizaria nada. Aí apaga e gera outra.
    const atual = p.cobranca as Cobranca | null
    if (atual?.id && p.balcao_order_id && atual.forma === forma && (atual.parcelas ?? 1) === parcelas) {
      const c = await asaasRequest(chave, 'GET', `/payments/${atual.id}`).catch(() => null)
      if (c && ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(c.status)) return json({ status: 'pago' })
      if (c && c.status === 'PENDING' && (atual.com_juros || Math.abs(Number(atual.valor) - total) < 0.005)) {
        const pix = forma === 'pix' ? await imagemPix(atual.id) : { imagem: null, copiaCola: null }
        return json({ cobranca: { ...atual, pix_copia_cola: pix.copiaCola ?? atual.pix_copia_cola }, pix_imagem: pix.imagem })
      }
    }
    // Cobrança antiga que não serve mais: apaga no Asaas antes de criar outra (nunca duas em aberto para o mesmo pedido)
    if (atual?.id) {
      await asaasRequest(chave, 'DELETE', atual.parcelamento_id ? `/installments/${atual.parcelamento_id}` : `/payments/${atual.id}`).catch(() => null)
    }

    // Venda no Balcão com os itens do pedido (a cobrança aponta para ela; o webhook finaliza quando pagar)
    const { data: vendaId, error: eVenda } = await admin.rpc('loja_pedido_venda', { p_pedido_id: p.id })
    if (eVenda || !vendaId) {
      console.error('loja-pedido-pagar venda', eVenda?.message)
      return json({ error: 'Não consegui preparar o pagamento. Tente de novo.' }, 500)
    }
    // Confere o total da venda contra o do pedido (nunca cobra valor diferente do pedido)
    const { data: venda } = await admin.from('balcao_orders').select('total, status').eq('id', vendaId).single()
    if (!venda || venda.status !== 'aberta' || Math.abs(Number(venda.total) - total) > 0.005) {
      console.error('loja-pedido-pagar venda diferente do pedido', p.id, vendaId, venda?.status, venda?.total, total)
      return json({ error: 'O pedido precisa ser conferido pela loja. Fale com a gente no WhatsApp.' }, 409)
    }

    const r = await criarCobrancas({
      settings: settings ?? {},
      partes: [{ conta: 'pecas', valor: total }],
      cliente: { nome: p.cliente_nome, telefone: p.cliente_telefone ?? '', cpf: p.cliente_cpf, referencia: `site_${p.loja_cliente_id}` },
      billingType: forma === 'pix' ? 'PIX' : 'CREDIT_CARD',
      dueDate: venceEm(1),
      parcelas,
      repassarJuros: comJuros,
      descricao: `Pedido #${p.numero} - ${settings?.company_name || 'Loja'}`,
      externalReference: vendaId as string,
    })
    const c = r.cobrancas[0]
    if (!c) return json({ error: r.avisos[0] ?? 'Não consegui gerar a cobrança.' }, 500)

    // Parcelado: o Asaas devolve a 1ª parcela; guarda o id do parcelamento (para apagar tudo se o cliente trocar)
    const parcelamentoId = parcelas > 1
      ? ((await asaasRequest(chave, 'GET', `/payments/${c.charge_id}`).catch(() => null))?.installment as string | undefined) ?? null
      : null
    const cobranca: Cobranca = {
      id: c.charge_id, parcelamento_id: parcelamentoId, forma, parcelas, com_juros: comJuros,
      // valor TOTAL que o cliente paga (com o acréscimo, se tiver); calculado igual ao criarCobrancas
      valor: comJuros ? valorComJuros(total, pctJuros!) : total, link: c.invoice_url, pix_copia_cola: c.pix_copia_cola,
      criada_em: new Date().toISOString(),
    }
    await admin.from('loja_pedidos').update({ cobranca, updated_at: new Date().toISOString() }).eq('id', p.id)
    const pix = forma === 'pix' ? await imagemPix(c.charge_id) : { imagem: null, copiaCola: null }
    return json({ cobranca: { ...cobranca, pix_copia_cola: pix.copiaCola ?? cobranca.pix_copia_cola }, pix_imagem: pix.imagem })
  } catch (e) {
    console.error('loja-pedido-pagar', e instanceof Error ? e.message : String(e))
    return json({ error: 'Não consegui gerar o pagamento agora. Tente de novo em instantes.' }, 500)
  }
})
