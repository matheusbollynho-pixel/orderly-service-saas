// Notas fiscais: emitir / atualizar / cancelar NFC-e (balcão). Só o servidor tem as chaves do fornecedor.
// Ações (POST JSON):
//   { acao: 'emitir_nfce', balcao_order_id | order_id | cash_flow_id, cpf?, auto? }
//     auto = nota automática no ato do pagamento: só sai se a forma de pagamento estiver marcada na loja;
//     o que não dá para emitir (OS em serviço, já tem nota, forma não marcada) volta como { pulou } sem erro
//   { acao: 'atualizar', nota_id }
//   { acao: 'cancelar', nota_id, motivo }   (mín. 15 caracteres; quem pode estornar)
//   { acao: 'emitir_nfce_fiado', fiado_id, auto?, forma? }  nota do que o fiado já pagou (auto = só formas marcadas na loja);
//     se o fiado já teve nota NA VENDA, informa os recebimentos novos nela (ECONF) em vez de emitir nota
//   { acao: 'emitir_nfce_fiado', fiado_id, venda: true, auto? }  nota NA VENDA fiado: todas as peças, resto em crediário
//     (auto: só se a loja marcou 'fiado' na nota automática)
//   { acao: 'resumo_nota_fiado', fiado_id }         o que já tem nota, crédito e quanto falta para fechar itens
//   Chamada interna (aviso de pagamento do Asaas): chave de serviço + store_id no corpo, só emitir_nfce_fiado.
// A loja é sempre a do usuário logado; módulo fiscal precisa estar ligado na loja.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { strToU8, zipSync } from 'https://esm.sh/fflate@0.8.2'
import { aplicarTipos, descricaoLimpa, pecasDaOs, qtdDoTexto, servicosDaOs } from '../_shared/fiscal/os.ts'
import { liquidoPorUnidade, montarNotaFiado, montarNotaFiadoVenda, recebimentosDoCrediario, type ItemFiadoNota, type NotaFiadoFeita, type PagamentoFiadoNota } from '../_shared/fiscal/notaFiado.ts'
import { checkupFiscal } from '../_shared/fiscal/conferente.ts'
import { agoraBrasilia, autorizadosXml, documentoValido, itemComSt, montarConciliacao, montarNfce, montarNfe, montarNfse, spedy, type ConfigNfse, type Destinatario, type ItemVenda, type PadroesFiscais, type Ambiente, type RetornoNota } from '../_shared/fiscal/spedy.ts'
import { lerXmlNota, montarDevolucao, somarDevolvidos, type NotaLida } from '../_shared/fiscal/devolucao.ts'

const URL = Deno.env.get('SUPABASE_URL')!
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!
const cors = {
  'Access-Control-Allow-Origin': Deno.env.get('CORS_ALLOWED_ORIGIN') ?? '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, apikey, x-client-info',
}
const resp = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json', ...cors } })
const erro = (msg: string, status = 400) => resp({ error: msg }, status)

// Item digitado à mão (sem produto) que a loja ainda não conferiu: a nota não sai com dado chutado.
// O app recebe a lista em "conferir" e abre a conferência (fiscal-sugerir-itens + fiscal_itens_avulsos_conferir).
class FaltaConferir extends Error {
  constructor(public descricoes: string[]) {
    super(`Confira os dados fiscais (NCM) ${descricoes.length === 1 ? 'do item digitado à mão' : `dos ${descricoes.length} itens digitados à mão`}: ${descricoes.slice(0, 5).join(', ')}${descricoes.length > 5 ? '…' : ''}.`)
  }
}
const erroConferir = (e: FaltaConferir) => resp({ error: e.message, conferir: e.descricoes }, 400)

const admin = createClient(URL, SERVICE, { auth: { autoRefreshToken: false, persistSession: false } })

// Grava o que o fornecedor devolveu na nossa nota
async function salvarRetorno(notaId: string, r: RetornoNota) {
  // Nota já cancelada não perde o horário/protocolo de autorização (a Spedy devolve a autorização original)
  await admin.from('notas_fiscais').update({
    fornecedor_nota_id: r.idFornecedor, status: r.status, numero: r.numero, serie: r.serie, chave: r.chave,
    ...(r.status !== 'cancelada' ? { protocolo: r.protocolo, autorizada_em: r.autorizadaEm } : {}),
    motivo: r.motivo, updated_at: new Date().toISOString(),
  }).eq('id', notaId)
  // Cancelamento confirmado na consulta: grava quando (só da primeira vez)
  if (r.status === 'cancelada') {
    await admin.from('notas_fiscais').update({ cancelada_em: new Date().toISOString() }).eq('id', notaId).is('cancelada_em', null)
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (req.method !== 'POST') return erro('Método não permitido', 405)
  try {
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return erro('Não autorizado', 401)
    // Chamada interna (aviso de pagamento do Asaas): chave de serviço + loja no corpo. Só emite nota de fiado.
    const interno = !!SERVICE && token === SERVICE
    const p = await req.json().catch(() => null) as Record<string, string> | null
    if (!p?.acao) return erro('Ação não informada')
    let u: { user: { id: string; email?: string | null } }
    if (interno) {
      if (p.acao !== 'emitir_nfce_fiado' || !p.store_id) return erro('Não autorizado', 401)
      u = { user: { id: '', email: null } }
    } else {
      const { data } = await admin.auth.getUser(token)
      if (!data?.user) return erro('Não autorizado', 401)
      u = { user: data.user }
    }
    // Cliente com o login do usuário: a loja e as permissões vêm do banco, nunca do pedido
    const comoUsuario = createClient(URL, ANON, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } })

    const { data: minhaLoja } = interno ? { data: p.store_id } : await comoUsuario.rpc('get_my_store_id')
    let loja = minhaLoja as string | null
    // Contador: escolhe a loja (store_id), mas só vale se o dono dela liberou o acesso. Só baixa XMLs.
    let comoContador = false
    if (p.store_id && p.store_id !== loja) {
      const { data: acesso } = await admin.from('contador_acessos').select('id')
        .eq('user_id', u.user.id).eq('store_id', p.store_id).eq('ativo', true).maybeSingle()
      if (!acesso) return erro('Você não tem acesso às notas desta loja.', 403)
      loja = p.store_id
      comoContador = true
      if (p.acao !== 'xmls_periodo') return erro('O acesso de contador só permite consultar e baixar as notas.', 403)
    }
    if (!loja) return erro('Usuário sem loja', 403)

    const { data: cfg } = await admin.from('store_settings')
      .select('fiscal_ativo, fiscal_ambiente, fiscal_ncm_padrao, fiscal_cfop_padrao, fiscal_csosn_padrao, fiscal_origem_padrao, fiscal_regime, fiscal_icms_aliquota, fiscal_pis_cofins_cst, fiscal_pis_aliquota, fiscal_cofins_aliquota, fiscal_fcp_aliquota, fiscal_contador_doc, fiscal_auto_formas')
      .eq('id', loja).single()
    if (!cfg?.fiscal_ativo) return erro('O módulo de nota fiscal não está ativo nesta loja.', 403)
    const amb = cfg.fiscal_ambiente as Ambiente

    // Chave da Spedy do emissor: a da empresa PRINCIPAL da conta (manda em todas) vem só do segredo da função;
    // as demais vêm do Vault (criptografadas), lidas por função que só o servidor executa.
    const chaveDoEmissor = async (emissorId: string) => {
      const { data: em } = await admin.from('fiscal_emissores').select('ambiente, usa_chave_principal').eq('id', emissorId).single()
      if (em?.usa_chave_principal) {
        const k = Deno.env.get(em.ambiente === 'producao' ? 'SPEDY_OWNER_KEY_PRODUCAO' : 'SPEDY_OWNER_KEY_SANDBOX')
        if (!k) throw new Error('Chave principal do emissor não configurada no servidor. Fale com o suporte.')
        return k
      }
      const { data: chave } = await admin.rpc('fiscal_ler_chave', { p_emissor: emissorId })
      if (!chave) throw new Error('Emissor sem chave cadastrada. Fale com o suporte.')
      return chave as string
    }

    // ---------------------------------------------------------------- partes comuns NFC-e / NF-e
    const padroes = (): PadroesFiscais => ({
      ncm: cfg.fiscal_ncm_padrao, cfop: cfg.fiscal_cfop_padrao, csosn: cfg.fiscal_csosn_padrao,
      origem: cfg.fiscal_origem_padrao, pisCofinsCst: 49,
      regime: cfg.fiscal_regime === 'normal' ? 'normal' : 'simples',
      icmsAliquota: cfg.fiscal_icms_aliquota != null ? Number(cfg.fiscal_icms_aliquota) : null,
      pisCofinsCstNormal: Number(cfg.fiscal_pis_cofins_cst ?? 1),
      pisAliquota: Number(cfg.fiscal_pis_aliquota ?? 0.65),
      cofinsAliquota: Number(cfg.fiscal_cofins_aliquota ?? 3),
      fcpAliquota: cfg.fiscal_fcp_aliquota != null ? Number(cfg.fiscal_fcp_aliquota) : null,
    })
    // Itens com os dados fiscais do cadastro do produto. Item digitado à mão (sem produto) usa o que a loja
    // conferiu para aquela descrição (fiscal_itens_avulsos); se nunca foi conferido, a nota não sai (FaltaConferir).
    // A "Taxa de entrega" do pedido do site é exceção: na NF-e ela vira frete e sai da lista de itens.
    // Linha digitada à mão que a loja marcou como serviço ou "não entra na nota" (fiscal_itens_tipo):
    // 'servico' conta como serviço (vai para a NFS-e se a loja emite NFS-e; na NFC-e nunca); 'fora' sai das duas notas.
    // Roda ANTES de separar peças e serviço, para o desconto e as formas de pagamento serem divididos certo.
    const descrDe = descricaoLimpa
    // Descrição que a loja nunca conferiu: encaixa pela família aprovada pelo dono (fiscal_familias), marcada para revisão.
    // Se falhar, segue sem encaixe (a nota pede a conferência, como antes).
    const encaixar = async (descricoes: string[]) => {
      if (!descricoes.length) return
      const { error } = await admin.rpc('fiscal_encaixar', { p_descricoes: descricoes, p_store_id: loja })
      if (error) console.error('fiscal_encaixar', error.message)
    }
    const tiposDigitados = async (descricoes: unknown[]) => {
      const tipos = new Map<string, string>()
      const soltas = [...new Set(descricoes.map(descrDe).filter(Boolean))]
      if (!soltas.length) return tipos
      await encaixar(soltas)
      const { data, error } = await admin.rpc('fiscal_itens_tipo_ler', { p_descricoes: soltas, p_store_id: loja })
      if (error) throw new Error(`Não consegui ler quais itens digitados à mão são serviço: ${error.message}`)
      for (const x of (data ?? []) as { descricao: string; tipo: string }[]) tipos.set(x.descricao, x.tipo)
      return tipos
    }
    const separarDigitados = async <T extends { product_id: string | null; is_service?: boolean | null }>(linhas: T[], desc: (l: T) => unknown): Promise<T[]> =>
      aplicarTipos(linhas, await tiposDigitados(linhas.filter((l) => !l.product_id).map(desc)), desc)
    const itensComFiscal = async (linhas: { description: string; quantity: number; unit_price: number; product_id: string | null }[]): Promise<ItemVenda[]> => {
      const ids = [...new Set(linhas.map((i) => i.product_id).filter(Boolean))] as string[]
      const { data: prods } = ids.length
        ? await admin.from('inventory_products').select('id, code, barcode, unit, ncm, cest, cfop, csosn, origem_fiscal, pis_cofins_cst').eq('store_id', loja).in('id', ids)
        : { data: [] }
      const porId = new Map((prods ?? []).map((x: Record<string, unknown>) => [x.id as string, x]))
      const descr = (i: { description: string }) => String(i.description ?? '').replace(/\s+/g, ' ').trim()
      const avulsas = [...new Set(linhas.filter((i) => !i.product_id && !/^taxa de entrega/i.test(descr(i))).map(descr).filter(Boolean))]
      const conferidos = new Map<string, Record<string, unknown>>()
      if (avulsas.length) {
        await encaixar(avulsas)
        const { data: mem, error: memErr } = await admin.rpc('fiscal_itens_avulsos_ler', { p_descricoes: avulsas, p_store_id: loja })
        if (memErr) throw new Error(`Não consegui ler os dados fiscais dos itens digitados à mão: ${memErr.message}`)
        for (const m of (mem ?? []) as Record<string, unknown>[]) conferidos.set(String(m.descricao), m)
        const falta = avulsas.filter((d) => !conferidos.has(d))
        if (falta.length) throw new FaltaConferir(falta)
      }
      const itens = linhas.map((i) => {
        const pr = (i.product_id ? porId.get(i.product_id) : null) as Record<string, unknown> | null
        const av = i.product_id ? null : conferidos.get(descr(i)) ?? null
        if (av) {
          return {
            codigo: '', descricao: descr(i) || 'ITEM', quantidade: Number(i.quantity), valorUnitario: Number(i.unit_price),
            unidade: String(av.unidade), ncm: String(av.ncm), cfop: String(av.cfop), csosn: String(av.csosn),
            origem: Number(av.origem), gtin: null, cest: (av.cest as string) ?? null, pisCofinsCst: null,
          }
        }
        return {
          codigo: String(pr?.code ?? ''), descricao: String(i.description ?? '').trim() || 'ITEM', quantidade: Number(i.quantity), valorUnitario: Number(i.unit_price),
          unidade: String(pr?.unit ?? 'UN'), ncm: (pr?.ncm as string) ?? null, cfop: (pr?.cfop as string) ?? null,
          csosn: (pr?.csosn as string) ?? null, origem: pr?.origem_fiscal != null ? Number(pr.origem_fiscal) : null,
          gtin: (pr?.barcode as string) ?? null, cest: (pr?.cest as string) ?? null,
          pisCofinsCst: pr?.pis_cofins_cst != null ? Number(pr.pis_cofins_cst) : null,
        }
      })
      // NCM que não existe na tabela oficial: a SEFAZ recusa (778) e o número se perde. Trava antes de enviar.
      // (Sem NCM nenhum quem trava é a montagem da nota, com a mensagem de "Sem NCM". 00000000 fica de fora:
      // a revisão de NCM já avisa e não muda o que a loja emite hoje.)
      const ncmDe = (it: ItemVenda) => String(it.ncm || cfg.fiscal_ncm_padrao || '').replace(/\D/g, '')
      const confere = (n: string) => n.length === 8 && !/^0+$/.test(n)
      const usados = [...new Set(itens.map(ncmDe).filter(confere))]
      if (usados.length) {
        const { data: of, error: ofErr } = await admin.from('ncm_oficial').select('codigo').in('codigo', usados)
        if (!ofErr) {
          const existe = new Set(((of ?? []) as { codigo: string }[]).map((o) => o.codigo))
          const ruins = itens.filter((it) => { const n = ncmDe(it); return confere(n) && !existe.has(n) })
          if (ruins.length) {
            throw new Error(`NCM que não existe na tabela oficial (a SEFAZ recusa, rejeição 778): ${ruins.map((it) => `${it.descricao} (${ncmDe(it)})`).join(', ')}. Corrija em Estoque › Revisar NCM.`)
          }
        }
      }
      return itens
    }
    // NFS-e autorizada pelo sistema preenche o nº na OS (o relatório "Notas de serviço" já mostra como emitida);
    // cancelada, tira de novo (só se foi o sistema que marcou aquele número)
    const NFSE_POR = 'Sistema (NFS-e)'
    const marcarNfseNaOs = async (notaId: string) => {
      const { data: n } = await admin.from('notas_fiscais').select('modelo, order_id, status, numero, ambiente').eq('id', notaId).single()
      // Nota de teste (sandbox) não vale: não marca a OS como "NFS-e emitida" no relatório
      if (n?.modelo !== 'nfse' || !n.order_id || !n.numero || n.ambiente !== 'producao') return
      if (n.status === 'autorizada') {
        await admin.from('service_orders').update({ nfse_numero: String(n.numero), nfse_emitida_em: new Date().toISOString(), nfse_por: NFSE_POR })
          .eq('id', n.order_id).eq('store_id', loja).is('nfse_numero', null)
      } else if (n.status === 'cancelada') {
        await admin.from('service_orders').update({ nfse_numero: null, nfse_emitida_em: null, nfse_por: null })
          .eq('id', n.order_id).eq('store_id', loja).eq('nfse_numero', String(n.numero)).eq('nfse_por', NFSE_POR)
      }
    }
    const formasDaVenda = (venda:{ payment_methods: unknown; payment_method: string | null }) =>
      Array.isArray(venda.payment_methods) && venda.payment_methods.length
        ? (venda.payment_methods as { method: string; amount: number }[]).map((x) => ({ forma: x.method, valor: Number(x.amount) || 0 }))
        : [{ forma: venda.payment_method ?? 'dinheiro', valor: 0 }]
    const MORTAS = ['rejeitada', 'denegada', 'cancelada', 'erro', 'inutilizada']
    // Forma gravada no pagamento → códigos de Configurações › Nota automática (antigos: 'cartao', 'credito', 'debito')
    const formaMarcada = (forma: string, marcadas: string[]) => {
      const s = (forma || '').toLowerCase()
      const cods = /credito|crédito/.test(s) ? ['cartao_credito'] : /debito|débito/.test(s) ? ['cartao_debito']
        : /^cart(a|ã)o$/.test(s) ? ['cartao_credito', 'cartao_debito'] : [s]
      return cods.some((x) => x !== 'fiado' && marcadas.includes(x)) // fiado tem nota própria (emitir_nfce_fiado)
    }
    // Nota de mercadoria (peças). A NFS-e (mão de obra) da mesma OS é outra nota e não trava estas.
    const DE_PRODUTO = ['nfce', 'nfe']
    // NF-e recusada é reenviada com o MESMO id (a Spedy mantém número e chave: não pula número). Não serve quando a
    // recusa é do próprio número/chave: 204/539 = duplicidade (o número já é de outra nota, ex.: emitida por outro
    // sistema) e 502 = chave não bate (série/número mudou na Spedy). Aí reenviar igual repete o erro: vai nota nova.
    const podeReaproveitar = (n: { status: string; motivo?: string | null }) =>
      (n.status === 'rejeitada' || n.status === 'erro') && !/^\s*(204|502|539)\b/.test(n.motivo ?? '')

    // De onde vêm os itens da nota: venda do balcão ou OS (só as peças). Devolve texto = erro para o usuário.
    type Fonte = {
      coluna: 'balcao_order_id' | 'order_id' | 'cash_flow_id'; id: string; origem: 'balcao' | 'os' | 'site' | 'caixa'; nome: string
      itens: ItemVenda[]; desconto: number; formas: { forma: string; valor: number }[]; cpf: string | null; online: boolean
      /** Vai nas informações complementares da nota, ex.: "Venda #0283" (OS não tem número curto) */
      ref: string | null
      /** OS: quanto ainda falta pagar e se já foi entregue (a automática só emite OS entregue e quitada) */
      falta?: number
      entregue?: boolean
    }
    const num = (v: unknown) => Number(v) || 0
    const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100
    const foiProFiado = async (tipo: 'os' | 'balcao', id: string) => {
      const { data } = await admin.from('fiados').select('id').eq('origin_type', tipo).eq('origin_id', id).eq('store_id', loja).limit(1)
      return !!data?.length
    }
    // Pedido do site com entrega ou envio pelos Correios não pode ir em NFC-e (é só venda presencial): vai em NF-e
    const entregaDoSite = async (balcaoId: string): Promise<string | null> => {
      const { data } = await admin.from('loja_pedidos').select('entrega_tipo').eq('balcao_order_id', balcaoId).eq('store_id', loja).limit(1)
      const tipo = data?.[0]?.entrega_tipo as string | undefined
      if (tipo === 'local' || tipo === 'correios') {
        return `Pedido do site com ${tipo === 'correios' ? 'envio pelos Correios' : 'entrega no endereço'}: NFC-e só vale para venda presencial ou retirada na loja. Use "Faturar pedido" em Pedidos do site (sai NF-e com o endereço do cliente).`
      }
      return null
    }
    // Cidade (código IBGE) pelo CEP: ViaCEP; se falhar, a lista do IBGE da UF pelo nome da cidade (BrasilAPI)
    const cidadeDoCep = async (cep: string, ufPedido: string, cidadePedido: string): Promise<{ ibge: string; nome: string; uf: string } | null> => {
      if (cep.length === 8) {
        try {
          const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: AbortSignal.timeout(6000) })
          const j = await r.json() as { ibge?: string; localidade?: string; uf?: string; erro?: unknown }
          if (!j.erro && /^\d{7}$/.test(String(j.ibge ?? ''))) return { ibge: String(j.ibge), nome: String(j.localidade), uf: String(j.uf).toUpperCase() }
        } catch { /* tenta a outra */ }
      }
      const uf = ufPedido.trim().toUpperCase()
      if (uf.length !== 2 || !cidadePedido.trim()) return null
      try {
        const sem = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().trim()
        const r = await fetch(`https://brasilapi.com.br/api/ibge/municipios/v1/${uf}`, { signal: AbortSignal.timeout(6000) })
        const lista = await r.json() as { nome: string; codigo_ibge: string }[]
        const m = Array.isArray(lista) ? lista.find((x) => sem(x.nome) === sem(cidadePedido)) : null
        return m ? { ibge: String(m.codigo_ibge), nome: cidadePedido.trim(), uf } : null
      } catch { return null }
    }
    const carregarFonte = async (balcaoId?: string | null, osId?: string | null, caixaId?: string | null): Promise<Fonte | string> => {
      if (caixaId) {
        // Venda lançada direto no caixa (Nova transação, entrada). Só lançamento manual: o que veio de OS,
        // venda, encomenda ou pagamento já tem a nota pela origem.
        const { data: c } = await admin.from('cash_flow')
          .select('id, type, amount, description, payment_method, venda_online, order_id, balcao_order_id, encomenda_id, payment_id, material_id, material_compra_id, estorno_de, estornado_em, inventory_movement_id')
          .eq('id', caixaId).eq('store_id', loja).maybeSingle()
        if (!c) return 'Lançamento do caixa não encontrado.'
        if (c.type !== 'entrada' || c.estorno_de || c.estornado_em) return 'Só dá para emitir nota de entrada do caixa que não foi estornada.'
        if (c.order_id || c.balcao_order_id || c.encomenda_id || c.payment_id || c.material_id || c.material_compra_id) return 'Este lançamento veio de uma OS, venda ou encomenda: a nota sai por lá.'
        if (!(num(c.amount) > 0)) return 'Lançamento sem valor.'
        // Item do estoque: produto e quantidade vêm do movimento de estoque (NCM do cadastro). Digitado à mão: 1 item com o valor todo.
        let linha: { description: string; quantity: number; unit_price: number; product_id: string | null } = { description: String(c.description ?? '').trim(), quantity: 1, unit_price: num(c.amount), product_id: null }
        if (c.inventory_movement_id) {
          const { data: mv } = await admin.from('inventory_movements').select('product_id, quantity, unit_price')
            .eq('id', c.inventory_movement_id).eq('store_id', loja).maybeSingle()
          const q = num(mv?.quantity)
          if (mv?.product_id && q > 0 && Math.abs(r2(q * num(mv.unit_price)) - r2(num(c.amount))) < 0.01) {
            linha = { description: linha.description, quantity: q, unit_price: num(mv.unit_price), product_id: mv.product_id }
          } else if (mv?.product_id) {
            linha = { ...linha, product_id: mv.product_id }
          }
        }
        if (!linha.product_id) {
          const tipo = (await tiposDigitados([linha.description])).get(descrDe(linha.description))
          if (tipo === 'servico') return 'Este lançamento é serviço (mão de obra): não sai NFC-e.'
          if (tipo === 'fora') return 'Este lançamento foi marcado como "não entra na nota".'
        }
        return {
          coluna: 'cash_flow_id', id: c.id, origem: 'caixa', nome: 'venda do caixa', itens: await itensComFiscal([linha]), desconto: 0,
          formas: [{ forma: c.payment_method || 'dinheiro', valor: num(c.amount) }], cpf: null, online: !!c.venda_online, ref: null,
        }
      }
      if (osId) {
        const { data: os } = await admin.from('service_orders')
          .select('id, status, client_cpf, materials(descricao, quantidade, valor, is_service, product_id), payments(method, amount, discount_amount)')
          .eq('id', osId).eq('store_id', loja).maybeSingle()
        if (!os) return 'OS não encontrada.'
        if (!['concluida', 'concluida_entregue'].includes(os.status)) return 'Só dá para emitir nota de OS pronta ou entregue.'
        if (await foiProFiado('os', os.id)) return 'Esta OS foi para o fiado: a nota sai a cada pagamento do fiado (tela Fiados).'
        const pc = pecasDaOs(await separarDigitados(os.materials ?? [], (m) => m.descricao), os.payments ?? [])
        if (!pc.linhas.length) return 'Esta OS não tem peças com valor. A mão de obra vai na nota de serviço (NFS-e).'
        const totalOs = (os.materials ?? []).reduce((s: number, m: { valor: number | null; quantidade: string | number | null }) => s + num(m.valor) * qtdDoTexto(m.quantidade), 0)
        const quitado = (os.payments ?? []).reduce((s: number, x: { amount: number | null; discount_amount: number | null }) => s + num(x.amount) + num(x.discount_amount), 0)
        return {
          falta: r2(totalOs - quitado), entregue: os.status === 'concluida_entregue',
          coluna: 'order_id', id: os.id, origem: 'os', nome: 'OS', itens: await itensComFiscal(pc.linhas), desconto: pc.descontoPecas,
          formas: pc.formas.length ? pc.formas : [{ forma: 'dinheiro', valor: 0 }], cpf: os.client_cpf ?? null, online: false, ref: null,
        }
      }
      const { data: venda } = await admin.from('balcao_orders')
        .select('id, numero, status, discount_amount, payment_method, payment_methods, client_cpf, venda_online, balcao_items(description, quantity, unit_price, product_id, is_service)')
        .eq('id', balcaoId).eq('store_id', loja).maybeSingle()
      if (!venda) return 'Venda não encontrada.'
      if (venda.status !== 'finalizada') return 'Só dá para emitir nota de venda finalizada.'
      if (await foiProFiado('balcao', venda.id)) return 'Esta venda foi para o fiado: a nota sai a cada pagamento do fiado (tela Fiados).'
      // Item marcado como serviço não vai na NFC-e (nota de mercadoria); o desconto da venda é dividido pelo peso
      const todos = await separarDigitados((venda.balcao_items ?? []) as { description: string; quantity: number; unit_price: number; product_id: string | null; is_service?: boolean | null }[], (i) => i.description)
      const produtos = todos.filter((i) => !i.is_service)
      if (!produtos.length) return 'Esta venda só tem serviço: não sai NFC-e (mercadoria).'
      const brutoTudo = todos.reduce((s, i) => s + num(i.quantity) * num(i.unit_price), 0)
      const brutoProd = produtos.reduce((s, i) => s + num(i.quantity) * num(i.unit_price), 0)
      const descVenda = num(venda.discount_amount)
      return {
        coluna: 'balcao_order_id', id: venda.id, origem: venda.venda_online ? 'site' : 'balcao', nome: 'venda',
        itens: await itensComFiscal(produtos), desconto: produtos.length === todos.length || !(brutoTudo > 0) ? descVenda : r2(descVenda * (brutoProd / brutoTudo)),
        formas: formasDaVenda(venda), cpf: venda.client_cpf ?? null, online: !!venda.venda_online,
        ref: venda.numero != null ? `Venda #${String(venda.numero).padStart(4, '0')}` : null,
      }
    }

    // ---------------------------------------------------------------- faturar pedido do site
    // { acao:'faturar_pedido_site', pedido_id }. Depois que a venda do pedido foi finalizada no Balcão:
    // retirada na loja → NFC-e (presencial); entrega/Correios → NF-e com o endereço e o CPF do pedido, frete
    // em vFrete e XML/PDF no e-mail do cliente (Spedy). Cai nas ações emitir_nfce / emitir_nfe abaixo.
    if (p.acao === 'faturar_pedido_site') {
      const { data: ped } = await admin.from('loja_pedidos')
        .select('id, numero, status, entrega_tipo, entrega_endereco, cliente_nome, cliente_cpf, cliente_email, cliente_telefone, frete, balcao_order_id')
        .eq('id', String(p.pedido_id ?? '')).eq('store_id', loja).maybeSingle()
      if (!ped) return erro('Pedido não encontrado.', 404)
      if (ped.status === 'cancelado') return erro('Pedido cancelado não é faturado.')
      if (!ped.balcao_order_id) return erro('Abra o pedido no Balcão e finalize a venda antes de faturar.')
      const q = p as unknown as Record<string, unknown>
      const cpf = String(ped.cliente_cpf ?? '').replace(/\D/g, '')
      if (ped.entrega_tipo === 'retirada') {
        q.acao = 'emitir_nfce'
        q.balcao_order_id = ped.balcao_order_id
        q.cpf = cpf.length === 11 || cpf.length === 14 ? cpf : null
      } else {
        const e = (ped.entrega_endereco ?? {}) as Record<string, string | null>
        if (cpf.length !== 11 && cpf.length !== 14) return erro('O pedido não tem CPF do cliente, e a NF-e de entrega precisa dele. Peça ao cliente e use "NF-e" na venda do Balcão.')
        const cep = String(e.cep ?? '').replace(/\D/g, '')
        const cidade = await cidadeDoCep(cep, String(e.uf ?? ''), String(e.cidade ?? ''))
        if (!cidade) return erro(`Não achei a cidade pelo CEP ${cep || '(vazio)'} do pedido. Use "NF-e" na venda do Balcão e preencha à mão.`)
        q.acao = 'emitir_nfe'
        q.balcao_order_id = ped.balcao_order_id
        q.consumidor_final = true as unknown as string
        q.destinatario = {
          documento: cpf, nome: String(ped.cliente_nome ?? '').trim(), ie: null, ieIndicador: 'nao_contribuinte',
          email: ped.cliente_email || null, telefone: String(ped.cliente_telefone ?? '').replace(/\D/g, '') || null,
          logradouro: String(e.logradouro ?? '').trim(), numero: String(e.numero ?? '').trim() || 'S/N', complemento: e.complemento || null,
          bairro: String(e.bairro ?? '').trim(), cep, cidade: cidade.nome, uf: cidade.uf, cidadeIbge: cidade.ibge,
        }
        q.frete = Number(ped.frete) || 0
        q.com_entrega = true
        q.enviar_email = !!ped.cliente_email
        q.observacao = `Pedido #${ped.numero} do site - ${ped.entrega_tipo === 'correios' ? 'envio pelos Correios/transportadora' : 'entrega no endereco'}.`
      }
    }

    // ---------------------------------------------------------------- emitir NFC-e de uma venda do balcão
    if (p.acao === 'emitir_nfce') {
      // Automática: a regra é da loja (Configurações › Nota automática), então vale para quem registrou o pagamento
      // mesmo sem permissão de Balcão. Manual continua exigindo a permissão.
      const autoNfce = String(p.auto) === 'true'
      const pulou = (motivo: string) => resp({ nota: null, pulou: motivo })
      if (!autoNfce) {
        const { data: podeVender } = await comoUsuario.rpc('pode_acao', { acao: 'balcao' })
        if (podeVender !== true) return erro('Sem permissão de Balcão para emitir nota.', 403)
      }
      const { data: emissor } = await admin.from('fiscal_emissores').select('id, uf')
        .eq('store_id', loja).eq('papel', 'vendas').eq('ambiente', amb).eq('ativo', true).maybeSingle()
      if (!emissor) return erro('Nenhum CNPJ de vendas configurado para emitir nota nesta loja.')
      const fonte = await carregarFonte(p.balcao_order_id, p.order_id, p.cash_flow_id)
      if (typeof fonte === 'string') return autoNfce ? pulou(fonte) : erro(fonte)
      if (autoNfce) {
        const marcadas = (Array.isArray(cfg.fiscal_auto_formas) ? cfg.fiscal_auto_formas : []) as string[]
        if (!fonte.formas.some((f) => num(f.valor) > 0 && formaMarcada(f.forma, marcadas))) return pulou('Forma de pagamento não marcada para nota automática.')
        if (fonte.origem === 'os' && !fonte.entregue) return pulou('OS ainda não foi entregue.')
        if (fonte.origem === 'os' && (fonte.falta ?? 0) > 0.009) return pulou('OS ainda não está quitada.')
      }
      if (fonte.online && fonte.origem !== 'caixa') {
        const bloqueio = await entregaDoSite(fonte.id)
        if (bloqueio) return erro(bloqueio)
      }

      // Já tem nota viva desta venda/OS/lançamento? (na automática não é erro: só não faz de novo)
      const { data: anteriores } = await admin.from('notas_fiscais').select('id, status, modelo')
        .eq(fonte.coluna, fonte.id).order('created_at', { ascending: false })
      const viva = (anteriores ?? []).find((n) => DE_PRODUTO.includes(n.modelo) && !MORTAS.includes(n.status))
      if (viva && autoNfce) return pulou('Já tem nota.')
      if (viva) return erro(viva.status === 'autorizada' ? `Esta ${fonte.nome} já tem ${viva.modelo === 'nfe' ? 'NF-e' : 'nota'} autorizada.` : `Esta ${fonte.nome} já tem nota em processamento.`)
      // Tentativa que deu ERRO no envio (Spedy pode ou não ter recebido): reenvia com o MESMO id, sem risco de nota duplicada.
      // Nota REJEITADA pela SEFAZ não é reaproveitada: a Spedy mantém o horário antigo e a SEFAZ recusa NFC-e atrasada (704).
      // Então vira nota nova (próximo número); o número da rejeitada fica para inutilizar.
      const rejeitada = (anteriores ?? []).find((n) => n.status === 'erro' && n.modelo === 'nfce')


      // Registro antes de enviar (o id dele é o identificador no fornecedor = sem nota duplicada)
      let notaId = rejeitada?.id as string | undefined
      if (!notaId) {
        const { data: nova, error } = await admin.from('notas_fiscais').insert({
          store_id: loja, emissor_id: emissor.id, modelo: 'nfce', origem: fonte.origem,
          [fonte.coluna]: fonte.id, ambiente: amb, status: 'processando', created_by: u.user.id,
          cpf_cnpj_cliente: (p.cpf || fonte.cpf || '').replace(/\D/g, '') || null,
        }).select('id').single()
        if (error?.code === '23505' && autoNfce) return pulou('Já tem nota.')
        if (error) return erro(error.code === '23505' ? `Esta ${fonte.nome} já tem nota em processamento.` : error.message)
        notaId = nova.id
      } else {
        await admin.from('notas_fiscais').update({
          status: 'processando', motivo: null, updated_at: new Date().toISOString(),
          cpf_cnpj_cliente: (p.cpf || fonte.cpf || '').replace(/\D/g, '') || null,
        }).eq('id', notaId)
      }

      let corpo
      try {
        corpo = montarNfce({
          idIntegracao: notaId!, itens: fonte.itens, desconto: fonte.desconto, pagamentos: fonte.formas,
          cpf: p.cpf || fonte.cpf, online: fonte.online, emitidaEm: agoraBrasilia(),
          autorizadosXml: autorizadosXml(cfg.fiscal_contador_doc, emissor.uf), observacao: fonte.ref,
        }, padroes())
      } catch (e) {
        await admin.from('notas_fiscais').update({ status: 'erro', motivo: String((e as Error).message) }).eq('id', notaId)
        return erro((e as Error).message)
      }
      const valor = corpo.total.invoiceAmount
      await admin.from('notas_fiscais').update({ valor }).eq('id', notaId)
      try {
        const r = await spedy.emitirNfce(amb, await chaveDoEmissor(emissor.id), corpo)
        await salvarRetorno(notaId!, r)
        return resp({ nota_id: notaId, ...r })
      } catch (e) {
        await admin.from('notas_fiscais').update({ status: 'erro', motivo: String((e as Error).message).slice(0, 500) }).eq('id', notaId)
        return erro((e as Error).message, 502)
      }
    }

    // ---------------------------------------------------------------- NFC-e do FIADO (sai quando o dinheiro entra)
    // Cada pagamento do fiado libera crédito de peças; a nota leva os itens que cabem inteiros nesse crédito e as
    // formas que pagaram (na ordem em que entraram). O que sobra fica de crédito. Serviço e juros não entram.
    if (p.acao === 'emitir_nfce_fiado' || p.acao === 'resumo_nota_fiado') {
      if (!interno) {
        const { data: podeVender } = await comoUsuario.rpc('pode_acao', { acao: 'balcao' })
        if (podeVender !== true) return erro('Sem permissão de Balcão para emitir nota.', 403)
      }
      const { data: fiado } = await admin.from('fiados').select('id, origin_type, origin_id, items, client_cpf, created_at')
        .eq('id', String(p.fiado_id ?? '')).eq('store_id', loja).maybeSingle()
      if (!fiado) return erro('Fiado não encontrado.')
      // Automática (depois de um pagamento): fiado que não dá nota só é pulado, sem erro na tela
      const auto = String(p.auto) === 'true'
      const naVenda = String(p.venda) === 'true'
      const semNota = (msg: string) => auto ? resp({ nota: null, pulou: msg }) : erro(msg)

      // Itens de peça do fiado (com o desconto da venda/OS) e todo dinheiro que entrou para ele
      const itens: ItemFiadoNota[] = []
      const pagamentos: PagamentoFiadoNota[] = []
      let online = false
      if ((fiado.origin_type === 'balcao' || fiado.origin_type === 'os') && fiado.origin_id) {
        // Fiado antigo cuja venda/OS já teve nota normal: não declara de novo
        const { data: jaTem } = await admin.from('notas_fiscais').select('id, status').in('modelo', DE_PRODUTO)
          .eq(fiado.origin_type === 'os' ? 'order_id' : 'balcao_order_id', fiado.origin_id)
        if ((jaTem ?? []).some((n) => !MORTAS.includes(n.status))) {
          return semNota(`Esta ${fiado.origin_type === 'os' ? 'OS' : 'venda'} já tem nota fiscal emitida: os pagamentos do fiado não geram outra.`)
        }
      }
      if (fiado.origin_type === 'balcao' && fiado.origin_id) {
        const { data: v } = await admin.from('balcao_orders')
          .select('id, discount_amount, payment_methods, venda_online, created_at, balcao_items(id, description, quantity, unit_price, product_id, is_service)')
          .eq('id', fiado.origin_id).eq('store_id', loja).maybeSingle()
        if (!v) return erro('Venda do fiado não encontrada.')
        const linhas = await separarDigitados((v.balcao_items ?? []) as { id: string; description: string | null; quantity: number; unit_price: number; product_id: string | null; is_service: boolean | null }[], (i) => i.description)
        const bruto = linhas.reduce((s, i) => s + num(i.quantity) * num(i.unit_price), 0)
        for (const i of linhas) {
          if (i.is_service || !(num(i.quantity) > 0) || !(num(i.unit_price) > 0)) continue
          itens.push({ chave: i.id, descricao: String(i.description ?? '').trim() || 'ITEM', quantidade: num(i.quantity), valorUnitario: num(i.unit_price),
            liquidoUnitario: liquidoPorUnidade(num(i.unit_price), num(v.discount_amount), bruto), productId: i.product_id })
        }
        // Pago na hora da venda (antes de ir para o fiado)
        const antes = (Array.isArray(v.payment_methods) ? v.payment_methods : []) as { method?: string; amount?: number }[]
        antes.forEach((x, k) => {
          if (num(x.amount) > 0 && x.method && x.method !== 'fiado') pagamentos.push({ ref: `venda:${v.id}:${k}`, forma: x.method, valor: num(x.amount), conta: null, quando: String(v.created_at) })
        })
        online = !!v.venda_online
        if (online) {
          const bloqueio = await entregaDoSite(v.id)
          if (bloqueio) return semNota(bloqueio)
        }
      } else if (fiado.origin_type === 'os' && fiado.origin_id) {
        const { data: os } = await admin.from('service_orders')
          .select('id, materials(id, descricao, quantidade, valor, is_service, product_id), payments(id, method, amount, discount_amount, created_at, asaas_conta)')
          .eq('id', fiado.origin_id).eq('store_id', loja).maybeSingle()
        if (!os) return erro('OS do fiado não encontrada.')
        const mats = await separarDigitados((os.materials ?? []) as { id: string; descricao: string | null; quantidade: string | number | null; valor: number | null; is_service: boolean | null; product_id: string | null }[], (m) => m.descricao)
        const pags = (os.payments ?? []) as { id: string; method: string | null; amount: number | null; discount_amount: number | null; created_at: string; asaas_conta: 'pecas' | 'servicos' | null }[]
        const bruto = mats.reduce((s, m) => s + Math.max(qtdDoTexto(m.quantidade), 0) * Math.max(num(m.valor), 0), 0)
        const desconto = pags.reduce((s, x) => s + num(x.discount_amount), 0)
        for (const m of mats) {
          const q = qtdDoTexto(m.quantidade)
          if (m.is_service || !(q > 0) || !(num(m.valor) > 0)) continue
          itens.push({ chave: m.id, descricao: String(m.descricao ?? '').trim() || 'PEÇA', quantidade: q, valorUnitario: num(m.valor),
            liquidoUnitario: liquidoPorUnidade(num(m.valor), desconto, bruto), productId: m.product_id })
        }
        // Pago na OS antes de ir para o fiado (o que veio depois é o próprio fiado, que está em fiado_payments)
        const criadoFiado = new Date(fiado.created_at).getTime()
        for (const x of pags) {
          if (num(x.amount) > 0 && new Date(x.created_at).getTime() < criadoFiado) {
            pagamentos.push({ ref: `os:${x.id}`, forma: x.method || 'dinheiro', valor: num(x.amount), conta: x.asaas_conta ?? null, quando: x.created_at })
          }
        }
      } else {
        // Fiado avulso: só o que é produto do estoque (texto solto, como "saldo anterior", não vira nota)
        const lista = (Array.isArray(fiado.items) ? fiado.items : []) as { desc?: string; qty?: number; value?: number; inventory_product_id?: string; servico?: boolean }[]
        lista.forEach((i, k) => {
          if (!i.inventory_product_id || i.servico || !(num(i.value) > 0)) return
          itens.push({ chave: `item:${k}`, descricao: String(i.desc ?? '').trim() || 'ITEM', quantidade: num(i.qty) || 1, valorUnitario: num(i.value),
            liquidoUnitario: num(i.value), productId: i.inventory_product_id })
        })
      }
      if (!itens.length) {
        return semNota(fiado.origin_type === 'os' ? 'Esta OS não tem peças com valor: não sai NFC-e (a mão de obra vai na nota de serviço).'
          : fiado.origin_type === 'balcao' ? 'Esta venda só tem serviço: não sai NFC-e.'
          : 'Este fiado não tem produto do estoque: não sai NFC-e.')
      }
      const { data: recebidos } = await admin.from('fiado_payments').select('id, amount, method, asaas_conta, paid_at').eq('fiado_id', fiado.id)
      for (const x of recebidos ?? []) {
        if (num(x.amount) > 0 && x.method !== 'fiado') pagamentos.push({ ref: x.id, forma: x.method || 'dinheiro', valor: num(x.amount), conta: x.asaas_conta ?? null, quando: String(x.paid_at ?? '') })
      }

      type NotaDoFiado = { id: string; status: string; numero: number | null; valor: number | null; created_at: string; fiado_desconto: number | null
        emissor_id: string | null; fornecedor_nota_id: string | null; ambiente: string
        fiado_itens: { chave: string; descricao: string; quantidade: number; valor_unitario: number; product_id: string | null }[] | null
        fiado_pagamentos: { ref: string; forma: string; valor: number }[] | null }
      const lerNotas = async () => {
        const { data } = await admin.from('notas_fiscais').select('id, status, numero, valor, created_at, fiado_itens, fiado_desconto, fiado_pagamentos, emissor_id, fornecedor_nota_id, ambiente')
          .eq('fiado_id', fiado.id).order('created_at')
        return (data ?? []) as NotaDoFiado[]
      }
      // O que conta como já declarado: toda nota que não morreu (a que deu erro no envio vai ser reenviada igual)
      const feitas = (ns: NotaDoFiado[]): NotaFiadoFeita[] => ns.filter((n) => !['rejeitada', 'denegada', 'cancelada', 'inutilizada'].includes(n.status))
        .map((n) => ({
          itens: (n.fiado_itens ?? []).map((i) => ({ chave: i.chave, quantidade: Number(i.quantidade) || 0 })),
          pagamentos: (n.fiado_pagamentos ?? []).map((x) => ({ ref: x.ref, valor: Number(x.valor) || 0 })),
        }))
      const marcadas = (Array.isArray(cfg.fiscal_auto_formas) ? cfg.fiscal_auto_formas : []) as string[]

      // Nota que saiu NA VENDA com o resto como Pagamento posterior (os recebimentos depois vão nela como ECONF)
      const notaDaVenda = (ns: NotaDoFiado[]) => ns.find((n) => !MORTAS.includes(n.status) && (n.fiado_pagamentos ?? []).some((x) => x.forma === 'fiado'))
      const EVENTO_VIVO = ['enviando', 'processando', 'registrado']
      type Evento = { id: string; ref: string; forma: string; valor: number; status: string; motivo: string | null; created_at: string; fornecedor_evento_id: string | null }
      // ECONFs já mandados nessa nota; os que ficaram "processando" são conferidos na Spedy (rejeitado volta a ser enviado)
      const eventosDaNota = async (nv: NotaDoFiado) => {
        const ler = async () => ((await admin.from('notas_fiscais_eventos').select('id, ref, forma, valor, status, motivo, created_at, fornecedor_evento_id')
          .eq('nota_id', nv.id).order('created_at')).data ?? []) as Evento[]
        const lista = await ler()
        const abertos = lista.filter((e) => e.status === 'processando' && e.fornecedor_evento_id)
        if (!abertos.length || !nv.emissor_id || !nv.fornecedor_nota_id) return lista
        const naSpedy = await spedy.eventosNfce(nv.ambiente as Ambiente, await chaveDoEmissor(nv.emissor_id), nv.fornecedor_nota_id).catch(() => [])
        let mudou = false
        for (const e of abertos) {
          const s = naSpedy.find((x) => x.idFornecedor === e.fornecedor_evento_id)
          if (s && s.status !== 'processando') {
            mudou = true
            await admin.from('notas_fiscais_eventos').update({ status: s.status, protocolo: s.protocolo, motivo: s.motivo, updated_at: new Date().toISOString() }).eq('id', e.id)
          }
        }
        return mudou ? await ler() : lista
      }

      if (p.acao === 'resumo_nota_fiado') {
        const notas = await lerNotas()
        const r = montarNotaFiado({ itens, pagamentos, notas: feitas(notas), formas: null })
        const nv = notaDaVenda(notas)
        let conciliacao = null
        if (nv) {
          const lista = await eventosDaNota(nv)
          const falta = recebimentosDoCrediario({
            itens, pagamentos, notaVenda: { pagamentos: nv.fiado_pagamentos ?? [] },
            informados: lista.filter((e) => EVENTO_VIVO.includes(e.status)).map((e) => ({ ref: e.ref, valor: Number(e.valor) || 0 })),
          })
          conciliacao = {
            nota_venda_id: nv.id, nota_autorizada: nv.status === 'autorizada',
            posterior: r2((nv.fiado_pagamentos ?? []).filter((x) => x.forma === 'fiado').reduce((s, x) => s + (Number(x.valor) || 0), 0)),
            eventos: lista.map((e) => ({ forma: e.forma, valor: Number(e.valor) || 0, status: e.status, motivo: e.motivo, created_at: e.created_at })),
            a_informar: r2(falta.reduce((s, x) => s + x.valor, 0)),
          }
        }
        return resp({
          prevista: r.nota ? { valor: r.nota.valor, itens: r.nota.itens.map((i) => ({ descricao: i.descricao, quantidade: i.quantidade })) } : null,
          sobra: r.sobra, proximos: r.proximos, pendentes: r.pendentes, formas_auto: marcadas, conciliacao,
          notas: notas.filter((n) => n.status !== 'montando').map((n) => ({ id: n.id, status: n.status, numero: n.numero, valor: n.valor, created_at: n.created_at })),
        })
      }

      // Fiado que já teve nota NA VENDA (resto como Pagamento posterior, tPag 91): cada recebimento depois vai para a
      // SEFAZ como conciliação financeira (ECONF) nessa mesma nota. Não é nota nova e não tem imposto. Vale para
      // qualquer forma (a nota da venda já declarou que o pagamento viria depois).
      if (!naVenda) {
        const notaVenda = notaDaVenda(await lerNotas())
        if (notaVenda) {
          const sem = (msg: string) => resp({ nota: null, pulou: msg, nota_venda_id: notaVenda.id })
          if (notaVenda.status !== 'autorizada' || !notaVenda.fornecedor_nota_id || !notaVenda.emissor_id) {
            return sem('A nota da venda ainda não foi autorizada: o recebimento é informado à SEFAZ depois que ela for.')
          }
          const ambNota = notaVenda.ambiente as Ambiente
          const idNota = notaVenda.fornecedor_nota_id
          const chaveNota = await chaveDoEmissor(notaVenda.emissor_id)
          const eventos = await eventosDaNota(notaVenda)
          const novos = recebimentosDoCrediario({
            itens, pagamentos, notaVenda: { pagamentos: notaVenda.fiado_pagamentos ?? [] },
            informados: eventos.filter((e) => EVENTO_VIVO.includes(e.status)).map((e) => ({ ref: e.ref, valor: Number(e.valor) || 0 })),
          })
          if (!novos.length) return sem('Nenhum recebimento novo do fiado para informar na nota da venda.')
          const enviados: { valor: number; forma: string; status: string; motivo: string | null }[] = []
          for (const x of novos) {
            const { data: ev, error } = await admin.from('notas_fiscais_eventos').insert({
              store_id: loja, nota_id: notaVenda.id, ref: x.ref, forma: x.forma, valor: x.valor, pago_em: x.quando || null,
            }).select('id').single()
            if (error) { if (error.code === '23505') continue; return erro(error.message) }
            try {
              const r = await spedy.eventoNfce(ambNota, chaveNota, idNota, montarConciliacao([x]))
              await admin.from('notas_fiscais_eventos').update({
                status: r.status, fornecedor_evento_id: r.idFornecedor, protocolo: r.protocolo, motivo: r.motivo, updated_at: new Date().toISOString(),
              }).eq('id', ev.id)
              enviados.push({ valor: x.valor, forma: x.forma, status: r.status, motivo: r.motivo })
            } catch (e) {
              const motivo = String((e as Error).message).slice(0, 500)
              await admin.from('notas_fiscais_eventos').update({ status: 'erro', motivo, updated_at: new Date().toISOString() }).eq('id', ev.id)
              enviados.push({ valor: x.valor, forma: x.forma, status: 'erro', motivo })
            }
          }
          return resp({ nota: null, nota_venda_id: notaVenda.id, conciliacao: enviados })
        }
      }

      if (auto && !marcadas.length) return resp({ nota: null, pulou: 'Nenhuma forma de pagamento marcada para nota automática.' })
      // Pagamento lançado no app manda a forma: se ela não está marcada, não sai nota (o ECONF acima vale para todas)
      if (auto && p.forma && !formaMarcada(String(p.forma), marcadas)) return resp({ nota: null, pulou: 'Forma de pagamento não marcada para nota automática.' })
      if (auto && naVenda && !marcadas.includes('fiado')) return resp({ nota: null, pulou: 'Fiado não está marcado na nota automática.' })
      const { data: emissor } = await admin.from('fiscal_emissores').select('id, uf')
        .eq('store_id', loja).eq('papel', 'vendas').eq('ambiente', amb).eq('ativo', true).maybeSingle()
      if (!emissor) return erro('Nenhum CNPJ de vendas configurado para emitir nota nesta loja.')
      const cpf = String(fiado.client_cpf ?? '').replace(/\D/g, '')
      const cpfNota = cpf.length === 11 || cpf.length === 14 ? cpf : null

      let notas = await lerNotas()
      let notaId: string
      let conteudo: { itens: NonNullable<NotaDoFiado['fiado_itens']>; desconto: number; pagamentos: NonNullable<NotaDoFiado['fiado_pagamentos']> }
      let extra: Record<string, unknown> = {}
      // Envio que deu ERRO (a Spedy pode ou não ter recebido): reenvia a MESMA nota, com o mesmo id e conteúdo
      const reenviar = notas.find((n) => n.status === 'erro' && n.fiado_itens?.length)
      if (reenviar) {
        notaId = reenviar.id
        conteudo = { itens: reenviar.fiado_itens!, desconto: Number(reenviar.fiado_desconto) || 0, pagamentos: reenviar.fiado_pagamentos ?? [] }
        await admin.from('notas_fiscais').update({ status: 'processando', motivo: null, updated_at: new Date().toISOString() }).eq('id', notaId)
        extra = { reenviada: true }
      } else {
        // Uma montagem por vez neste fiado (trava esquecida há mais de 2 min é descartada)
        await admin.from('notas_fiscais').delete().eq('fiado_id', fiado.id).eq('status', 'montando')
          .lt('created_at', new Date(Date.now() - 120_000).toISOString())
        const { data: nova, error } = await admin.from('notas_fiscais').insert({
          store_id: loja, emissor_id: emissor.id, modelo: 'nfce', origem: 'fiado', fiado_id: fiado.id, ambiente: amb,
          status: 'montando', created_by: u.user.id || null, cpf_cnpj_cliente: cpfNota,
        }).select('id').single()
        if (error) return erro(error.code === '23505' ? 'Outra nota deste fiado está sendo montada agora. Tente de novo em instantes.' : error.message)
        notaId = nova.id
        notas = await lerNotas()
        const anteriores = feitas(notas.filter((n) => n.id !== notaId))
        const r = naVenda
          ? { nota: montarNotaFiadoVenda({ fiadoId: fiado.id, itens, pagamentos, notas: anteriores }), sobra: 0, proximos: [] as number[], pendentes: [] as { descricao: string; quantidade: number; valor: number }[] }
          : montarNotaFiado({ itens, pagamentos, notas: anteriores, formas: auto ? marcadas : null })
        if (!r.nota) {
          await admin.from('notas_fiscais').delete().eq('id', notaId)
          // Todas as peças já têm nota (ex.: saiu a nota na venda fiado): o pagamento não gera outra
          if (naVenda || !r.pendentes.length) return resp({ nota: null, pulou: 'Todas as peças deste fiado já têm nota.' })
          return resp({ nota: null, sobra: r.sobra, proximos: r.proximos, pendentes: r.pendentes })
        }
        conteudo = {
          itens: r.nota.itens.map((i) => ({ chave: i.chave, descricao: i.descricao, quantidade: i.quantidade, valor_unitario: i.valorUnitario, product_id: i.productId })),
          desconto: r.nota.desconto, pagamentos: r.nota.pagamentos,
        }
        await admin.from('notas_fiscais').update({
          fiado_itens: conteudo.itens, fiado_desconto: conteudo.desconto, fiado_pagamentos: conteudo.pagamentos,
          status: 'processando', valor: r.nota.valor, updated_at: new Date().toISOString(),
        }).eq('id', notaId)
        extra = { sobra: r.sobra, proximos: r.proximos }
      }

      let corpo
      try {
        const itensNota = await itensComFiscal(conteudo.itens.map((i) => ({ description: i.descricao, quantity: Number(i.quantidade), unit_price: Number(i.valor_unitario), product_id: i.product_id ?? null })))
        corpo = montarNfce({
          idIntegracao: notaId, itens: itensNota, desconto: conteudo.desconto,
          pagamentos: conteudo.pagamentos.map((x) => ({ forma: x.forma, valor: Number(x.valor) || 0 })),
          cpf: cpfNota, online, emitidaEm: agoraBrasilia(), autorizadosXml: autorizadosXml(cfg.fiscal_contador_doc, emissor.uf),
        }, padroes())
      } catch (e) {
        // Nada foi enviado: a nota nova sai do caminho (o crédito volta) e o erro aparece para corrigir o cadastro
        if (reenviar) await admin.from('notas_fiscais').update({ status: 'erro', motivo: String((e as Error).message) }).eq('id', notaId)
        else await admin.from('notas_fiscais').delete().eq('id', notaId)
        return e instanceof FaltaConferir ? erroConferir(e) : erro((e as Error).message)
      }
      await admin.from('notas_fiscais').update({ valor: corpo.total.invoiceAmount }).eq('id', notaId)
      try {
        const r = await spedy.emitirNfce(amb, await chaveDoEmissor(emissor.id), corpo)
        await salvarRetorno(notaId, r)
        return resp({ nota_id: notaId, valor: corpo.total.invoiceAmount, ...r, ...extra })
      } catch (e) {
        await admin.from('notas_fiscais').update({ status: 'erro', motivo: String((e as Error).message).slice(0, 500) }).eq('id', notaId)
        return erro((e as Error).message, 502)
      }
    }

    // ---------------------------------------------------------------- emitir NF-e (cliente com CNPJ): de uma venda ou avulsa
    // Corpo: { acao:'emitir_nfe', destinatario:{...}, balcao_order_id? , itens?:[{descricao,quantidade,valor_unitario,product_id?}],
    //          forma?, desconto?, consumidor_final?, observacao? }
    if (p.acao === 'emitir_nfe') {
      const q = p as unknown as {
        destinatario?: Destinatario; balcao_order_id?: string; order_id?: string; itens?: { descricao: string; quantidade: number; valor_unitario: number; product_id?: string | null }[]
        forma?: string; desconto?: number; consumidor_final?: boolean; observacao?: string
        frete?: number; com_entrega?: boolean; enviar_email?: boolean
      }
      const { data: podeVender } = await comoUsuario.rpc('pode_acao', { acao: 'balcao' })
      if (podeVender !== true) return erro('Sem permissão de Balcão para emitir nota.', 403)
      if (!q.destinatario) return erro('Informe os dados do cliente (destinatário).')
      const { data: emissor } = await admin.from('fiscal_emissores').select('id, uf, fornecedor_empresa_id')
        .eq('store_id', loja).eq('papel', 'vendas').eq('ambiente', amb).eq('ativo', true).maybeSingle()
      if (!emissor) return erro('Nenhum CNPJ de vendas configurado para emitir nota nesta loja.')
      const chave = await chaveDoEmissor(emissor.id)
      // UF da loja: guardada no emissor; se não tiver, pergunta à Spedy uma vez e guarda
      let ufEmitente = String(emissor.uf ?? '')
      if (ufEmitente.length !== 2) {
        ufEmitente = (await spedy.ufDaEmpresa(amb, chave, emissor.fornecedor_empresa_id).catch(() => '')) || ''
        if (ufEmitente) await admin.from('fiscal_emissores').update({ uf: ufEmitente }).eq('id', emissor.id)
      }

      let itens: ItemVenda[]
      let desconto = 0
      let pagamentos: { forma: string; valor: number }[]
      let reaproveitar: string | undefined
      let fonte: Fonte | null = null
      if (q.balcao_order_id || q.order_id) {
        const f = await carregarFonte(q.balcao_order_id, q.order_id)
        if (typeof f === 'string') return erro(f)
        fonte = f
        const { data: anteriores } = await admin.from('notas_fiscais').select('id, status, modelo, motivo')
          .eq(f.coluna, f.id).order('created_at', { ascending: false })
        const viva = (anteriores ?? []).find((n) => DE_PRODUTO.includes(n.modelo) && !MORTAS.includes(n.status))
        if (viva) return erro(viva.modelo === 'nfce' ? `Esta ${f.nome} já tem NFC-e (cupom). Cancele o cupom antes de emitir a NF-e.` : `Esta ${f.nome} já tem NF-e.`)
        // NF-e rejeitada pode ser corrigida com o MESMO id (a SEFAZ aceita NF-e com data de até 30 dias): não pula número
        // (só a tentativa mais recente: se ela não serve, vai nota nova em vez de ressuscitar uma mais antiga)
        const ultimaNfe = (anteriores ?? []).find((n) => n.modelo === 'nfe')
        reaproveitar = ultimaNfe && podeReaproveitar(ultimaNfe) ? ultimaNfe.id : undefined
        itens = f.itens
        desconto = f.desconto
        pagamentos = f.formas
        // Pedido do site: a "Taxa de entrega" entrou como item avulso na venda; na NF-e ela é frete (vFrete), não mercadoria
        const frete = r2(Number(q.frete) || 0)
        if (frete > 0) {
          const k = itens.findLastIndex((i) => !i.codigo && /^taxa de entrega/i.test(i.descricao) && Math.abs(r2(i.quantidade * i.valorUnitario) - frete) < 0.01)
          if (k < 0) return erro('Não achei a taxa de entrega na venda do Balcão para lançar como frete. Confira a venda.')
          itens = itens.filter((_, j) => j !== k)
          if (!itens.length) return erro('A venda só tem a taxa de entrega.')
        }
      } else {
        const lista = Array.isArray(q.itens) ? q.itens : []
        if (!lista.length || lista.length > 100) return erro('Informe de 1 a 100 itens.')
        if (lista.some((i) => !(Number(i.quantidade) > 0) || !(Number(i.valor_unitario) >= 0))) return erro('Quantidade e valor dos itens precisam ser números válidos.')
        itens = await itensComFiscal(lista.map((i) => ({ description: i.descricao, quantity: Number(i.quantidade), unit_price: Number(i.valor_unitario), product_id: i.product_id ?? null })))
        desconto = Math.max(0, Number(q.desconto) || 0)
        pagamentos = [{ forma: q.forma || 'transferencia', valor: 0 }]
      }

      const doc = String(q.destinatario.documento ?? '').replace(/\D/g, '')
      let notaId = reaproveitar
      if (!notaId) {
        const { data: nova, error } = await admin.from('notas_fiscais').insert({
          store_id: loja, emissor_id: emissor.id, modelo: 'nfe', origem: fonte ? (fonte.origem === 'site' ? 'balcao' : fonte.origem) : 'manual',
          ...(fonte ? { [fonte.coluna]: fonte.id } : {}), ambiente: amb, status: 'processando', created_by: u.user.id,
          cpf_cnpj_cliente: doc || null, destinatario_nome: String(q.destinatario.nome ?? '').slice(0, 120) || null,
        }).select('id').single()
        if (error) return erro(error.code === '23505' ? 'Esta venda já tem nota em processamento.' : error.message)
        notaId = nova.id
      } else {
        await admin.from('notas_fiscais').update({ status: 'processando', motivo: null, cpf_cnpj_cliente: doc || null, destinatario_nome: String(q.destinatario.nome ?? '').slice(0, 120) || null, updated_at: new Date().toISOString() }).eq('id', notaId)
      }
      let corpo
      try {
        corpo = montarNfe({
          idIntegracao: notaId!, itens, desconto, pagamentos, emitidaEm: agoraBrasilia(),
          destinatario: q.destinatario, ufEmitente, consumidorFinal: q.consumidor_final,
          observacao: [fonte?.ref, q.observacao].filter(Boolean).join(' - ') || null,
          autorizadosXml: autorizadosXml(cfg.fiscal_contador_doc, ufEmitente), online: !!fonte?.online,
          ...(fonte && q.frete ? { frete: r2(Number(q.frete) || 0) } : {}),
          ...(q.com_entrega ? { comEntrega: true } : {}), ...(q.enviar_email ? { enviarEmail: true } : {}),
        }, padroes())
      } catch (e) {
        await admin.from('notas_fiscais').update({ status: 'erro', motivo: String((e as Error).message) }).eq('id', notaId)
        return erro((e as Error).message)
      }
      await admin.from('notas_fiscais').update({ valor: corpo.total.invoiceAmount }).eq('id', notaId)
      try {
        const r = await spedy.emitirNfe(amb, chave, corpo)
        await salvarRetorno(notaId!, r)
        return resp({ nota_id: notaId, ...r })
      } catch (e) {
        await admin.from('notas_fiscais').update({ status: 'erro', motivo: String((e as Error).message).slice(0, 500) }).eq('id', notaId)
        return erro((e as Error).message, 502)
      }
    }

    // ---------------------------------------------------------------- NFS-e (nota de SERVIÇO) da OS: só a mão de obra
    // { acao:'emitir_nfse', order_id, cpf? }. As peças vão na NFC-e/NF-e; as duas notas dividem o desconto da OS.
    // Códigos do serviço (LC 116, municipal, CNAE, NBS, ISS) vêm da configuração da loja: copiados de uma NFS-e já emitida.
    // { acao:'nfse_municipio' }: o que a prefeitura da loja exige para NFS-e (provedor, códigos usados) e como a NFS-e
    // está configurada na Spedy para o CNPJ. Serve para qualquer loja: nada aqui é fixo de uma cidade.
    if (p.acao === 'nfse_municipio') {
      const { data: emissores } = await admin.from('fiscal_emissores').select('id, papel, cnpj, fornecedor_empresa_id')
        .eq('store_id', loja).eq('ambiente', amb).eq('ativo', true).in('papel', ['servicos', 'vendas'])
      const emissor = (emissores ?? []).find((e) => e.papel === 'servicos') ?? (emissores ?? []).find((e) => e.papel === 'vendas')
      if (!emissor) return erro('Nenhum CNPJ configurado para emitir nota nesta loja.')
      const chave = await chaveDoEmissor(emissor.id)
      // Cadastro da empresa na Spedy. A chave do CNPJ emite, mas pode não ter permissão de ler o cadastro: aí a cidade
      // e os CNAEs vêm da consulta pública do CNPJ (BrasilAPI) e o regime, da configuração fiscal da loja.
      const cnaeFmt = (c: unknown) => String(c ?? '').replace(/\D/g, '').replace(/^(\d{4})(\d)(\d{2})$/, '$1-$2/$3')
      const empresa = await spedy.empresaNfse(amb, chave, emissor.fornecedor_empresa_id).catch(async () => {
        const doc = String(emissor.cnpj ?? '').replace(/\D/g, '')
        if (doc.length !== 14) return null
        try {
          const r = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${doc}`, { signal: AbortSignal.timeout(10000) })
          if (!r.ok) return null
          const j = await r.json() as { codigo_municipio_ibge?: number; municipio?: string; uf?: string; cnae_fiscal?: number; cnaes_secundarios?: { codigo?: number }[] }
          return {
            cidadeIbge: String(j.codigo_municipio_ibge ?? ''), cidade: j.municipio ?? null, uf: j.uf ?? null, regime: null as string | null,
            cnaes: [
              ...(j.cnae_fiscal ? [{ codigo: cnaeFmt(j.cnae_fiscal), principal: true }] : []),
              ...(j.cnaes_secundarios ?? []).filter((c) => c.codigo).map((c) => ({ codigo: cnaeFmt(c.codigo), principal: false })),
            ],
          }
        } catch { return null }
      })
      if (!empresa) return erro('Não consegui descobrir a cidade do CNPJ da loja. Tente de novo em alguns minutos.')
      if (empresa.cidadeIbge.length !== 7) return erro('Não achei o código IBGE da cidade do CNPJ da loja. Fale com o suporte.')
      const [municipio, config] = await Promise.all([
        spedy.municipioNfse(amb, empresa.cidadeIbge),
        spedy.configNfseEmpresa(amb, chave, emissor.fornecedor_empresa_id).catch(() => null),
      ])
      const regime = empresa.regime ?? (cfg.fiscal_regime === 'normal' ? 'regimeNormal' : 'simplesNacional')
      type Provedor = { name?: string; issueType?: string; taxRegimes?: string[]; options?: Record<string, unknown> }
      const provs = (municipio?.providers ?? []) as Provedor[]
      const prov = provs.find((x) => (x.taxRegimes ?? []).includes(regime)) ?? null
      const o = prov?.options ?? {}
      return resp({
        cidade: empresa.cidade, uf: empresa.uf, ibge: empresa.cidadeIbge, regime, integrado: !!municipio,
        cnaes_da_empresa: empresa.cnaes,
        provedor: prov ? {
          nome: prov.name ?? null, metodo: prov.issueType ?? null,
          pede: { lc116: !!o.federalServiceCode, municipal: !!o.cityServiceCode, cnae: !!o.cnaeCode, nbs: !!o.nbsCode, nacional: !!o.nationalTaxationCode },
        } : null,
        // Como está na Spedy (método de emissão, série e próximo número da DPS/RPS). Sem credenciais.
        spedy: config,
        metodo_certo: !prov || !config?.metodo || config.metodo === prov.issueType,
      })
    }

    if (p.acao === 'emitir_nfse') {
      const { data: podeVender } = await comoUsuario.rpc('pode_acao', { acao: 'balcao' })
      if (podeVender !== true) return erro('Sem permissão de Balcão para emitir nota.', 403)
      if (!p.order_id) return erro('Informe a OS.')
      const { data: cn, error: cnErr } = await admin.from('store_settings')
        .select('fiscal_nfse_ativo, fiscal_nfse_item_lc116, fiscal_nfse_cod_municipal, fiscal_nfse_cnae, fiscal_nfse_nbs, fiscal_nfse_cod_nacional, fiscal_nfse_aliquota_iss, fiscal_nfse_tributacao, fiscal_nfse_ind_op')
        .eq('id', loja).single()
      if (cnErr || !cn?.fiscal_nfse_ativo) return erro('A nota de serviço (NFS-e) não está ligada nesta loja.', 403)
      const confNfse: ConfigNfse = {
        itemLc116: cn.fiscal_nfse_item_lc116, codigoMunicipal: cn.fiscal_nfse_cod_municipal, cnae: cn.fiscal_nfse_cnae,
        nbs: cn.fiscal_nfse_nbs, codigoNacional: cn.fiscal_nfse_cod_nacional,
        aliquotaIss: cn.fiscal_nfse_aliquota_iss != null ? Number(cn.fiscal_nfse_aliquota_iss) : null, tributacao: cn.fiscal_nfse_tributacao,
        indOp: cn.fiscal_nfse_ind_op,
      }
      // CNPJ de serviços, se a loja tiver um à parte; senão o mesmo das vendas
      const { data: emissores } = await admin.from('fiscal_emissores').select('id, papel')
        .eq('store_id', loja).eq('ambiente', amb).eq('ativo', true).in('papel', ['servicos', 'vendas'])
      const emissor = (emissores ?? []).find((e) => e.papel === 'servicos') ?? (emissores ?? []).find((e) => e.papel === 'vendas')
      if (!emissor) return erro('Nenhum CNPJ configurado para emitir nota nesta loja.')

      const { data: os } = await admin.from('service_orders')
        .select('id, status, client_cpf, client_name, equipment, nfse_numero, nfse_por, materials(descricao, quantidade, valor, is_service, product_id), payments(method, amount, discount_amount)')
        .eq('id', String(p.order_id)).eq('store_id', loja).maybeSingle()
      if (!os) return erro('OS não encontrada.')
      if (!['concluida', 'concluida_entregue'].includes(os.status)) return erro('Só dá para emitir nota de OS pronta ou entregue.')
      // OS no fiado também emite: o ISS é devido na prestação do serviço (não no pagamento) e a NFS-e não leva forma de
      // pagamento. A nota do fiado (NFC-e) só leva as peças, então não duplica a mão de obra.
      const sv = servicosDaOs(await separarDigitados(os.materials ?? [], (m) => m.descricao), os.payments ?? [])
      if (!sv.linhas.length) return erro('Esta OS não tem serviço (mão de obra) com valor: não sai NFS-e.')

      const { data: anteriores } = await admin.from('notas_fiscais').select('id, status')
        .eq('order_id', os.id).eq('modelo', 'nfse').order('created_at', { ascending: false })
      const viva = (anteriores ?? []).find((n) => !MORTAS.includes(n.status))
      if (viva) return erro(viva.status === 'autorizada' ? 'Esta OS já tem NFS-e autorizada.' : 'Esta OS já tem NFS-e em processamento.')
      // NFS-e marcada à mão (Relatórios › Notas de serviço): não emite outra por cima
      if (os.nfse_numero && !(anteriores ?? []).length) {
        return erro(`Esta OS já tem a NFS-e nº ${os.nfse_numero} marcada à mão (Relatórios › Notas de serviço). Se ela não vale, desmarque lá antes.`)
      }
      // Envio que deu ERRO (a Spedy pode ou não ter recebido): reenvia com o MESMO id, sem nota duplicada
      const reenviar = (anteriores ?? []).find((n) => n.status === 'erro')
      const doc = String(p.cpf || os.client_cpf || '').replace(/\D/g, '')
      // A prefeitura recusa NFS-e sem tomador (Paulo Afonso: E013): não envia sem CPF/CNPJ válido
      if (!documentoValido(doc)) return erro('Digite um CPF ou CNPJ válido do cliente: a prefeitura não aceita nota de serviço sem ele.')
      let notaId = reenviar?.id as string | undefined
      if (!notaId) {
        const { data: nova, error } = await admin.from('notas_fiscais').insert({
          store_id: loja, emissor_id: emissor.id, modelo: 'nfse', origem: 'os', order_id: os.id, ambiente: amb,
          status: 'processando', created_by: u.user.id, cpf_cnpj_cliente: doc || null,
          destinatario_nome: String(os.client_name ?? '').slice(0, 120) || null,
        }).select('id').single()
        if (error) return erro(error.code === '23505' ? 'Esta OS já tem NFS-e em processamento.' : error.message)
        notaId = nova.id
      } else {
        await admin.from('notas_fiscais').update({ status: 'processando', motivo: null, cpf_cnpj_cliente: doc || null, updated_at: new Date().toISOString() }).eq('id', notaId)
      }
      let corpo
      try {
        const veiculo = String(os.equipment ?? '').replace(/__QR_WALKIN_PLACEHOLDER__/g, '').trim()
        corpo = montarNfse({
          idIntegracao: notaId!, linhas: sv.linhas, desconto: sv.descontoServicos,
          tomador: { documento: doc, nome: os.client_name },
          observacao: veiculo ? `Veículo: ${veiculo}` : null,
        }, confNfse)
      } catch (e) {
        await admin.from('notas_fiscais').update({ status: 'erro', motivo: String((e as Error).message) }).eq('id', notaId)
        return erro((e as Error).message)
      }
      // Valor da nota no sistema = o que o cliente pagou pelo serviço (com o desconto)
      await admin.from('notas_fiscais').update({ valor: corpo.total.netAmount }).eq('id', notaId)
      try {
        const r = await spedy.emitirNfse(amb, await chaveDoEmissor(emissor.id), corpo)
        await salvarRetorno(notaId!, r)
        await marcarNfseNaOs(notaId!)
        return resp({ nota_id: notaId, ...r })
      } catch (e) {
        await admin.from('notas_fiscais').update({ status: 'erro', motivo: String((e as Error).message).slice(0, 500) }).eq('id', notaId)
        return erro((e as Error).message, 502)
      }
    }

    // ---------------------------------------------------------------- acesso do contador (só o DONO libera / tira)
    // { acao:'contador_convidar', email } | { acao:'contador_remover', acesso_id }
    // O contador ganha login próprio (convite por e-mail) que só lê as notas desta loja; não entra na equipe.
    if (p.acao === 'contador_convidar' || p.acao === 'contador_remover') {
      const { data: membro } = await admin.from('store_members').select('role')
        .eq('user_id', u.user.id).eq('store_id', loja).eq('active', true).maybeSingle()
      if (membro?.role !== 'owner') return erro('Só o dono da loja libera ou tira o acesso do contador.', 403)

      if (p.acao === 'contador_remover') {
        const { data: tirado, error } = await admin.from('contador_acessos')
          .update({ ativo: false, removido_em: new Date().toISOString() })
          .eq('id', String(p.acesso_id ?? '')).eq('store_id', loja).select('id')
        if (error) return erro(error.message)
        if (!tirado?.length) return erro('Acesso não encontrado.', 404)
        return resp({ ok: true })
      }

      const email = String(p.email ?? '').trim().toLowerCase()
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return erro('Digite um e-mail válido.')
      if (email === (u.user.email ?? '').toLowerCase()) return erro('Esse é o seu próprio e-mail. Use o e-mail do contador.')
      const { data: lojaInfo } = await admin.from('store_settings').select('company_name').eq('id', loja).single()

      // Login novo: convite por e-mail (ele cria a senha). Já tem login (atende outra loja): só libera esta.
      let userId: string | undefined
      let convidou = false
      const { data: convite, error: convErr } = await admin.auth.admin.inviteUserByEmail(email, {
        data: { contador: true, company_name: lojaInfo?.company_name ?? null },
        redirectTo: 'https://app.speedseekos.com.br/',
      })
      if (!convErr && convite?.user) {
        userId = convite.user.id
        convidou = true
      } else {
        for (let pagina = 1; pagina <= 20 && !userId; pagina++) {
          const { data: lista } = await admin.auth.admin.listUsers({ page: pagina, perPage: 1000 })
          const usuarios = lista?.users ?? []
          userId = usuarios.find((x: { email?: string }) => (x.email ?? '').toLowerCase() === email)?.id
          if (usuarios.length < 1000) break
        }
        if (!userId) return erro(`Não consegui mandar o convite: ${convErr?.message ?? 'erro desconhecido'}`, 502)
      }

      const { data: daEquipe } = await admin.from('store_members').select('id')
        .eq('user_id', userId).eq('store_id', loja).eq('active', true).maybeSingle()
      if (daEquipe) return erro('Esse e-mail já é de alguém da equipe desta loja. Use o e-mail do contador.')

      const { error: gravErr } = await admin.from('contador_acessos').upsert({
        user_id: userId, store_id: loja, email, ativo: true, convidado_por: u.user.id, removido_em: null,
      }, { onConflict: 'user_id,store_id' })
      if (gravErr) return erro(gravErr.message)
      return resp({ ok: true, convidou })
    }

    // ---------------------------------------------------------------- XMLs do período para o contador (.zip)
    // Corpo: { acao:'xmls_periodo', de:'AAAA-MM-DD', ate:'AAAA-MM-DD' }. Autorizadas e canceladas + planilha resumo.
    if (p.acao === 'xmls_periodo') {
      if (!comoContador) {
        const { data: pode } = await comoUsuario.rpc('pode_acao', { acao: 'relatorios' })
        if (pode !== true) return erro('Sem permissão de Relatórios para baixar os XMLs.', 403)
      }
      const de = String(p.de ?? ''), ate = String(p.ate ?? '')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate) || ate < de) return erro('Período inválido.')
      const fim = new Date(`${ate}T00:00:00-03:00`); fim.setDate(fim.getDate() + 1)
      if ((fim.getTime() - new Date(`${de}T00:00:00-03:00`).getTime()) / 86_400_000 > 93) return erro('Escolha no máximo 3 meses por vez.')
      const { data: notas, error } = await admin.from('notas_fiscais')
        .select('id, modelo, ambiente, fornecedor_nota_id, status, numero, serie, chave, valor, cpf_cnpj_cliente, destinatario_nome, autorizada_em, cancelada_em, cancel_motivo, created_at')
        .eq('store_id', loja).in('status', ['autorizada', 'cancelada']).not('fornecedor_nota_id', 'is', null)
        .gte('created_at', `${de}T00:00:00-03:00`).lt('created_at', fim.toISOString()).order('created_at').limit(3000)
      if (error) return erro(error.message)
      const { data: inuts } = await admin.from('fiscal_inutilizacoes').select('modelo, serie, numero_de, numero_ate, motivo, status, protocolo, created_at')
        .eq('store_id', loja).gte('created_at', `${de}T00:00:00-03:00`).lt('created_at', fim.toISOString()).order('created_at')
      if (!(notas ?? []).length && !(inuts ?? []).length) return erro('Nenhuma nota autorizada ou cancelada nesse período.')

      const arquivos: Record<string, Uint8Array> = {}
      const falhas: string[] = []
      const lista = notas ?? []
      // Baixa 8 XMLs por vez direto do fornecedor (link público da nota)
      for (let i = 0; i < lista.length; i += 8) {
        await Promise.all(lista.slice(i, i + 8).map(async (n) => {
          try {
            const r = await fetch(spedy.urlXml(n.ambiente as Ambiente, n.modelo as 'nfce' | 'nfe' | 'nfse', n.fornecedor_nota_id!))
            if (!r.ok) throw new Error(String(r.status))
            const pasta = n.modelo === 'nfe' ? 'NF-e' : n.modelo === 'nfse' ? 'NFS-e' : 'NFC-e'
            arquivos[`${pasta}/${n.status === 'cancelada' ? 'canceladas/' : ''}${n.chave || `${n.modelo}-${n.serie}-${n.numero}`}.xml`] = new Uint8Array(await r.arrayBuffer())
          } catch { falhas.push(`${n.modelo} ${n.serie}-${n.numero}`) }
        }))
      }
      const csv = (linhas: (string | number | null | undefined)[][]) =>
        '\ufeff' + linhas.map((l) => l.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n')
      const dataBr = (s: string | null) => (s ? new Date(s).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '')
      arquivos['resumo-notas.csv'] = strToU8(csv([
        ['Modelo', 'Série', 'Número', 'Status', 'Emitida em', 'Autorizada em', 'Cancelada em', 'Motivo do cancelamento', 'Valor', 'Cliente', 'CPF/CNPJ', 'Chave de acesso'],
        ...lista.map((n) => [n.modelo === 'nfe' ? 'NF-e' : n.modelo === 'nfse' ? 'NFS-e' : 'NFC-e', n.serie, n.numero, n.status, dataBr(n.created_at), dataBr(n.autorizada_em), dataBr(n.cancelada_em), n.cancel_motivo,
          String(n.valor ?? '').replace('.', ','), n.destinatario_nome, n.cpf_cnpj_cliente, n.chave]),
      ]))
      if ((inuts ?? []).length) {
        arquivos['inutilizacoes.csv'] = strToU8(csv([
          ['Modelo', 'Série', 'De', 'Até', 'Status', 'Protocolo', 'Motivo', 'Pedido em'],
          ...(inuts ?? []).map((x) => [x.modelo === 'nfe' ? 'NF-e' : 'NFC-e', x.serie, x.numero_de, x.numero_ate, x.status, x.protocolo, x.motivo, dataBr(x.created_at)]),
        ]))
      }
      arquivos['LEIA-ME.txt'] = strToU8([
        `XMLs das notas fiscais de ${de.split('-').reverse().join('/')} a ${ate.split('-').reverse().join('/')}.`,
        'Pastas NFC-e, NF-e e NFS-e: XML autorizado de cada nota. Subpasta "canceladas": notas que foram canceladas depois (o evento de cancelamento está na SEFAZ; dados no resumo-notas.csv).',
        falhas.length ? `ATENÇÃO: não consegui baixar ${falhas.length} XML(s): ${falhas.join(', ')}. Baixe de novo mais tarde.` : 'Todos os XMLs foram baixados.',
      ].join('\r\n'))
      const zip = zipSync(arquivos, { level: 6 })
      let bin = ''
      for (let i = 0; i < zip.length; i += 0x8000) bin += String.fromCharCode(...zip.subarray(i, i + 0x8000))
      return resp({ nome: `notas-fiscais-${de}-a-${ate}.zip`, base64: btoa(bin), total: lista.length, falhas: falhas.length })
    }

    // ---------------------------------------------------------------- certificado A1 (só o DONO da loja)
    // Arquivo e senha vão direto para a Spedy: nada é gravado aqui nem aparece em registro de erro.
    if (p.acao === 'enviar_certificado' || p.acao === 'ver_certificado') {
      const { data: membro } = await admin.from('store_members').select('role')
        .eq('user_id', u.user.id).eq('store_id', loja).eq('active', true).maybeSingle()
      if (membro?.role !== 'owner') return erro('Só o dono da loja mexe no certificado digital.', 403)
      const { data: emissor } = await admin.from('fiscal_emissores').select('id, cnpj, fornecedor_empresa_id, usa_chave_principal')
        .eq('store_id', loja).eq('papel', p.papel === 'servicos' ? 'servicos' : 'vendas').eq('ambiente', amb).eq('ativo', true).maybeSingle()
      if (!emissor) return erro('Nenhum CNPJ configurado para emitir nesta loja. Fale com o suporte.')
      const chaveEmissor = await chaveDoEmissor(emissor.id)
      const chavePrincipal = Deno.env.get(amb === 'producao' ? 'SPEDY_OWNER_KEY_PRODUCAO' : 'SPEDY_OWNER_KEY_SANDBOX')

      if (p.acao === 'enviar_certificado') {
        const senha = String(p.senha ?? '')
        const b64 = String(p.arquivo_base64 ?? '').replace(/^data:[^,]*,/, '')
        if (!b64 || !senha) return erro('Escolha o arquivo do certificado (.pfx) e digite a senha.')
        let bytes: Uint8Array
        try { bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) } catch { return erro('Arquivo do certificado inválido.') }
        if (bytes.length < 500 || bytes.length > 50_000) return erro('Esse arquivo não parece um certificado A1 (.pfx).')
        const nome = /\.(pfx|p12)$/i.test(String(p.nome_arquivo ?? '')) ? String(p.nome_arquivo) : 'certificado.pfx'
        try {
          await spedy.enviarCertificado(amb, chaveEmissor, emissor.fornecedor_empresa_id, bytes, nome, senha)
        } catch (e) {
          // Chave de empresa secundária pode não ter permissão: tenta com a chave principal da conta (segredo do servidor)
          const st = (e as { status?: number }).status
          if ((st === 401 || st === 403) && chavePrincipal && !emissor.usa_chave_principal) {
            await spedy.enviarCertificado(amb, chavePrincipal, emissor.fornecedor_empresa_id, bytes, nome, senha)
          } else return erro((e as Error).message)
        }
      }

      const cert = await spedy.listarCertificados(amb, chaveEmissor, emissor.fornecedor_empresa_id)
        .catch(() => chavePrincipal ? spedy.listarCertificados(amb, chavePrincipal, emissor.fornecedor_empresa_id) : null)
      await admin.from('fiscal_emissores').update({
        certificado_validade: cert?.validade ?? null, certificado_titular: cert?.titular ?? null, certificado_conferido_em: new Date().toISOString(),
      }).eq('id', emissor.id)
      // Certificado de outro CNPJ? (o titular vem como "NOME:CNPJ")
      const outroCnpj = cert?.titular && !cert.titular.replace(/\D/g, '').includes(String(emissor.cnpj).replace(/\D/g, ''))
      return resp({ validade: cert?.validade ?? null, titular: cert?.titular ?? null, aviso: outroCnpj ? 'Atenção: o certificado não parece ser do CNPJ desta loja.' : null })
    }

    if (p.acao === 'inutilizar' || p.acao === 'consultar_inutilizacao') {
      // Inutilizar: só dono ou gerente (ação "inutilizar_nota", vem desmarcada). Consultar o andamento: quem pode estornar.
      const { data: pode } = p.acao === 'inutilizar'
        ? await comoUsuario.rpc('pode_acao_restrita', { acao: 'inutilizar_nota' })
        : await comoUsuario.rpc('pode_acao', { acao: 'estornar' })
      if (pode !== true) return erro('Sem permissão para inutilizar numeração. Peça ao dono ou gerente.', 403)
      if (p.acao === 'consultar_inutilizacao') {
        const { data: inu } = await admin.from('fiscal_inutilizacoes').select('id, emissor_id, ambiente, fornecedor_id, modelo, serie, numero_de, numero_ate')
          .eq('id', p.inutilizacao_id).eq('store_id', loja).maybeSingle()
        if (!inu?.fornecedor_id || !inu.emissor_id) return erro('Inutilização não encontrada.', 404)
        const r = await spedy.consultarInutilizacaoNfce(inu.ambiente as Ambiente, await chaveDoEmissor(inu.emissor_id), inu.fornecedor_id)
        if (r) await admin.from('fiscal_inutilizacoes').update({ status: r.status, protocolo: r.protocolo, retorno: r.motivo, updated_at: new Date().toISOString() }).eq('id', inu.id)
        // A SEFAZ pode responder só depois: aí é aqui que as notas recusadas desses números passam a "inutilizada"
        if (r?.status === 'inutilizada') {
          await admin.from('notas_fiscais').update({ status: 'inutilizada', updated_at: new Date().toISOString() })
            .eq('emissor_id', inu.emissor_id).eq('modelo', inu.modelo ?? 'nfce').eq('serie', String(inu.serie))
            .gte('numero', inu.numero_de).lte('numero', inu.numero_ate).in('status', ['rejeitada', 'erro'])
        }
        return resp({ inutilizacao_id: inu.id, status: r?.status ?? 'processando', motivo: r?.motivo ?? null })
      }
      const serie = Number(p.serie), de = Number(p.de), ate = Number(p.ate ?? p.de)
      const motivo = String(p.motivo ?? '').trim()
      if (!(serie >= 0) || !(de > 0) || !(ate >= de)) return erro('Informe a série e os números (de / até).')
      if (ate - de > 999) return erro('No máximo 1000 números por vez.')
      if (motivo.length < 15) return erro('Explique o motivo (mínimo 15 letras).')
      const { data: emissor } = await admin.from('fiscal_emissores').select('id')
        .eq('store_id', loja).eq('papel', 'vendas').eq('ambiente', amb).eq('ativo', true).maybeSingle()
      if (!emissor) return erro('Nenhum CNPJ de vendas configurado nesta loja.')
      // Nunca inutilizar número que já virou nota válida
      const { data: usados } = await admin.from('notas_fiscais').select('numero')
        .eq('emissor_id', emissor.id).eq('modelo', 'nfce').eq('serie', String(serie)).gte('numero', de).lte('numero', ate)
        .in('status', ['autorizada', 'cancelada', 'denegada', 'processando', 'contingencia'])
      if (usados?.length) return erro(`O número ${usados.map((u) => u.numero).join(', ')} já é de uma nota válida e não pode ser inutilizado.`)
      const { data: reg, error } = await admin.from('fiscal_inutilizacoes').insert({
        store_id: loja, emissor_id: emissor.id, modelo: 'nfce', ambiente: amb, serie: String(serie),
        numero_de: de, numero_ate: ate, motivo, created_by: u.user.id,
      }).select('id').single()
      if (error) return erro(error.message)
      try {
        const r = await spedy.inutilizarNfce(amb, await chaveDoEmissor(emissor.id), serie, de, ate, motivo)
        await admin.from('fiscal_inutilizacoes').update({ status: r.status, fornecedor_id: r.idFornecedor, protocolo: r.protocolo, retorno: r.motivo, updated_at: new Date().toISOString() }).eq('id', reg.id)
        if (r.status === 'inutilizada') {
          await admin.from('notas_fiscais').update({ status: 'inutilizada', updated_at: new Date().toISOString() })
            .eq('emissor_id', emissor.id).eq('modelo', 'nfce').eq('serie', String(serie)).gte('numero', de).lte('numero', ate).in('status', ['rejeitada', 'erro'])
        }
        return resp({ inutilizacao_id: reg.id, ...r })
      } catch (e) {
        await admin.from('fiscal_inutilizacoes').update({ status: 'rejeitada', retorno: String((e as Error).message).slice(0, 500) }).eq('id', reg.id)
        return erro((e as Error).message, 502)
      }
    }

    // ---------------------------------------------------------------- NF-e de DEVOLUÇÃO de venda (entrada)
    // { acao:'devolucao_dados', nota_id }  → itens da nota original (do XML autorizado), quanto já voltou e o cliente sugerido
    // { acao:'emitir_devolucao', nota_id, itens:[{n_item, quantidade}], destinatario:{...}, com_frete?, motivo? }
    // Prazo de cancelamento já passou (30 min NFC-e / 24 h NF-e): devolução (arrependimento, defeito) é nota de entrada.
    // Estoque e dinheiro voltam pelo "Devolver item" da venda; esta nota é só a parte fiscal.
    if (p.acao === 'devolucao_dados' || p.acao === 'emitir_devolucao') {
      const { data: pode } = await comoUsuario.rpc('pode_acao', { acao: 'estornar' })
      if (pode !== true) return erro('Sem permissão para devolução (precisa da permissão de estornar). Peça ao gerente.', 403)
      const { data: orig } = await admin.from('notas_fiscais')
        .select('id, modelo, origem, status, ambiente, fornecedor_nota_id, numero, serie, chave, balcao_order_id, cpf_cnpj_cliente, destinatario_nome')
        .eq('id', String(p.nota_id ?? '')).eq('store_id', loja).maybeSingle()
      if (!orig) return erro('Nota não encontrada.', 404)
      if (orig.origem === 'devolucao') return erro('Esta já é uma nota de devolução.')
      if (orig.status !== 'autorizada' || !orig.fornecedor_nota_id) return erro('Só dá para devolver itens de nota autorizada.')
      if (orig.modelo !== 'nfce' && orig.modelo !== 'nfe') return erro('Nota de serviço não tem devolução de mercadoria.')
      if (orig.ambiente !== amb) return erro('Essa nota é de outro ambiente (teste/produção).')
      const xr = await fetch(spedy.urlXml(amb, orig.modelo, orig.fornecedor_nota_id), { signal: AbortSignal.timeout(15000) }).catch(() => null)
      if (!xr?.ok) return erro('Não consegui baixar o XML da nota original agora. Tente de novo em alguns minutos.', 502)
      let lida: NotaLida
      try { lida = lerXmlNota(await xr.text()) } catch (e) { return erro((e as Error).message) }
      const { data: devs } = await admin.from('notas_fiscais').select('id, status, motivo, devolucao_itens')
        .eq('nota_origem_id', orig.id).eq('store_id', loja).order('created_at', { ascending: false })
      const vivas = (devs ?? []).filter((d) => !MORTAS.includes(d.status))
      const jaDevolvido = somarDevolvidos(vivas)

      if (p.acao === 'devolucao_dados') {
        // Cliente sugerido: o da NF-e; senão o do pedido do site; senão a ficha do cliente da venda
        type Sug = { documento: string; nome: string; logradouro: string; numero: string; complemento: string; bairro: string; cep: string; cidade: string; uf: string; email: string; telefone: string }
        const s: Sug = { documento: lida.docConsumidor ?? orig.cpf_cnpj_cliente ?? '', nome: orig.destinatario_nome ?? '', logradouro: '', numero: '', complemento: '', bairro: '', cep: '', cidade: '', uf: '', email: '', telefone: '' }
        const junta = (x: Partial<Record<keyof Sug, unknown>>) => {
          for (const k of Object.keys(s) as (keyof Sug)[]) if (!s[k] && x[k]) s[k] = String(x[k]).trim()
        }
        if (lida.dest) junta({ ...lida.dest, complemento: lida.dest.complemento ?? '', email: lida.dest.email ?? '' })
        if (orig.balcao_order_id) {
          const { data: ped } = await admin.from('loja_pedidos')
            .select('cliente_nome, cliente_cpf, cliente_email, cliente_telefone, entrega_endereco, loja_cliente_id, client_id')
            .eq('balcao_order_id', orig.balcao_order_id).eq('store_id', loja).limit(1).maybeSingle()
          const { data: venda } = await admin.from('balcao_orders').select('client_id, client_name, client_cpf, client_phone')
            .eq('id', orig.balcao_order_id).eq('store_id', loja).maybeSingle()
          if (ped) {
            const e = (ped.entrega_endereco ?? {}) as Record<string, unknown>
            junta({ documento: ped.cliente_cpf, nome: ped.cliente_nome, email: ped.cliente_email, telefone: ped.cliente_telefone,
              logradouro: e.logradouro, numero: e.numero, complemento: e.complemento, bairro: e.bairro, cep: e.cep, cidade: e.cidade, uf: e.uf })
            if (!s.logradouro && ped.loja_cliente_id) {
              const { data: end } = await admin.from('loja_enderecos').select('cep, logradouro, numero, complemento, bairro, cidade, uf')
                .eq('loja_cliente_id', ped.loja_cliente_id).order('principal', { ascending: false }).limit(1).maybeSingle()
              if (end) junta(end)
            }
          }
          const clienteId = ped?.client_id ?? venda?.client_id
          if (clienteId) {
            const { data: c } = await admin.from('clients').select('name, cpf, phone, email, logradouro, numero, complemento, bairro, cep, cidade, state')
              .eq('id', clienteId).eq('store_id', loja).maybeSingle()
            if (c) junta({ documento: c.cpf, nome: c.name, telefone: c.phone, email: c.email, logradouro: c.logradouro, numero: c.numero,
              complemento: c.complemento, bairro: c.bairro, cep: c.cep, cidade: c.cidade, uf: c.state })
          }
          if (venda) junta({ documento: venda.client_cpf, nome: venda.client_name, telefone: venda.client_phone })
        }
        s.documento = s.documento.replace(/\D/g, '')
        s.cep = s.cep.replace(/\D/g, '')
        s.uf = s.uf.toUpperCase().slice(0, 2)
        const emitida = lida.emitidaEm ? new Date(lida.emitidaEm) : null
        return resp({
          nota: { modelo: orig.modelo, numero: lida.numero, serie: lida.serie, chave: lida.chave, emitida_em: lida.emitidaEm, interestadual: lida.interestadual, uf_loja: lida.ufEmitente },
          dias: emitida && !Number.isNaN(emitida.getTime()) ? Math.floor((Date.now() - emitida.getTime()) / 86_400_000) : null,
          regime_ok: lida.crt === 1 || lida.crt === 4,
          itens: lida.itens.map((i) => ({
            n_item: i.nItem, codigo: i.codigo, descricao: i.descricao, unidade: i.unidade, quantidade: i.quantidade,
            ja_devolvido: jaDevolvido[i.nItem] ?? 0,
            // Valor por unidade já com o desconto da venda (é o que a nota de devolução vai dar por unidade)
            valor_unitario: i.quantidade > 0 ? r2((i.valorProdutos - i.desconto + i.outros) / i.quantidade) : 0,
            frete_unitario: i.quantidade > 0 ? r2(i.frete / i.quantidade) : 0,
          })),
          tem_frete: lida.itens.some((i) => i.frete > 0),
          destinatario: s,
          devolucoes: vivas.length,
        })
      }

      // ---- emitir
      const q = p as unknown as { itens?: { n_item: number; quantidade: number }[]; destinatario?: Record<string, string | null>; com_frete?: boolean; motivo?: string }
      const lista = (Array.isArray(q.itens) ? q.itens : []).map((i) => ({ nItem: Number(i.n_item), quantidade: Number(i.quantidade) }))
        .filter((i) => i.nItem > 0 && i.quantidade > 0)
      if (!lista.length) return erro('Escolha pelo menos um item e a quantidade que voltou.')
      const dd = q.destinatario ?? {}
      const cep = String(dd.cep ?? '').replace(/\D/g, '')
      const cidade = await cidadeDoCep(cep, String(dd.uf ?? ''), String(dd.cidade ?? ''))
      if (!cidade) return erro(`Não achei a cidade pelo CEP ${cep || '(vazio)'}. Confira o CEP, a cidade e a UF.`)
      const destinatario = {
        documento: String(dd.documento ?? '').replace(/\D/g, ''), nome: String(dd.nome ?? '').trim(),
        logradouro: String(dd.logradouro ?? '').trim(), numero: String(dd.numero ?? '').trim() || 'S/N', complemento: dd.complemento ? String(dd.complemento).trim() : null,
        bairro: String(dd.bairro ?? '').trim(), cep, cidade: cidade.nome, uf: cidade.uf, cidadeIbge: cidade.ibge,
        email: dd.email ? String(dd.email).trim() : null, telefone: dd.telefone ? String(dd.telefone) : null,
      }
      const { data: emissor } = await admin.from('fiscal_emissores').select('id, uf')
        .eq('store_id', loja).eq('papel', 'vendas').eq('ambiente', amb).eq('ativo', true).maybeSingle()
      if (!emissor) return erro('Nenhum CNPJ de vendas configurado para emitir nota nesta loja.')
      // Tentativa anterior recusada/com erro: corrige com o MESMO id (NF-e não pula número)
      const ultimaDev = (devs ?? []).find((d) => d.status === 'rejeitada' || d.status === 'erro')
      const reaproveitar = ultimaDev && podeReaproveitar(ultimaDev) ? ultimaDev.id as string : undefined
      const devolucaoItens = lista.map((i) => ({ n_item: i.nItem, quantidade: i.quantidade }))
      const comuns = {
        status: 'processando', motivo: null, cpf_cnpj_cliente: destinatario.documento || null,
        destinatario_nome: destinatario.nome.slice(0, 120) || null, devolucao_itens: devolucaoItens, updated_at: new Date().toISOString(),
      }
      let notaId = reaproveitar
      if (notaId) {
        await admin.from('notas_fiscais').update(comuns).eq('id', notaId)
      } else {
        const { data: nova, error } = await admin.from('notas_fiscais').insert({
          ...comuns, store_id: loja, emissor_id: emissor.id, modelo: 'nfe', origem: 'devolucao', ambiente: amb,
          nota_origem_id: orig.id, created_by: u.user.id,
        }).select('id').single()
        if (error) return erro(error.message)
        notaId = nova.id
      }
      let corpo
      try {
        corpo = montarDevolucao({
          idIntegracao: notaId!, emitidaEm: agoraBrasilia(), nota: lida, itens: lista, jaDevolvido, destinatario,
          comFrete: !!q.com_frete, motivo: q.motivo ? String(q.motivo).slice(0, 300) : null,
          autorizadosXml: autorizadosXml(cfg.fiscal_contador_doc, emissor.uf || lida.ufEmitente),
        })
      } catch (e) {
        await admin.from('notas_fiscais').update({ status: 'erro', motivo: String((e as Error).message) }).eq('id', notaId)
        return erro((e as Error).message)
      }
      await admin.from('notas_fiscais').update({ valor: corpo.total.invoiceAmount }).eq('id', notaId)
      try {
        const r = await spedy.emitirNfe(amb, await chaveDoEmissor(emissor.id), corpo)
        await salvarRetorno(notaId!, r)
        return resp({ nota_id: notaId, ...r })
      } catch (e) {
        await admin.from('notas_fiscais').update({ status: 'erro', motivo: String((e as Error).message).slice(0, 500) }).eq('id', notaId)
        return erro((e as Error).message, 502)
      }
    }

    // ---------------------------------------------------------------- check-up fiscal (só leitura)
    // { acao: 'checkup' }: configuração, emissor/certificado, produtos e notas recusadas. Regras em _shared/fiscal/conferente.ts
    if (p.acao === 'checkup') {
      const desde = new Date(Date.now() - 30 * 86_400_000).toISOString()
      const [{ data: emissor }, { data: revisao }, { data: pend }, { data: semCest }, { data: notas }, { data: ncmPad }] = await Promise.all([
        admin.from('fiscal_emissores').select('uf, certificado_validade, certificado_conferido_em')
          .eq('store_id', loja).eq('papel', 'vendas').eq('ambiente', amb).eq('ativo', true).maybeSingle(),
        comoUsuario.rpc('ncm_revisao', { p_store_id: loja }),
        admin.rpc('fiscal_ncm_ia_pendentes', { p_store_id: loja, p_limite: 1, p_ids: null }),
        admin.from('inventory_products').select('csosn, cfop').eq('store_id', loja).eq('active', true)
          .or('cest.is.null,cest.eq.').limit(20000),
        admin.from('notas_fiscais').select('id, modelo, status, numero, serie, motivo, balcao_order_id, order_id, created_at')
          .eq('store_id', loja).eq('ambiente', amb).gte('created_at', desde).order('created_at', { ascending: true }).limit(1000),
        cfg.fiscal_ncm_padrao
          ? admin.from('ncm_oficial').select('codigo, descricao_completa').eq('codigo', String(cfg.fiscal_ncm_padrao).replace(/\D/g, '')).maybeSingle()
          : Promise.resolve({ data: null }),
      ])
      const conta = (m: string) => ((revisao ?? []) as { motivo: string }[]).filter((r) => r.motivo === m).length
      const normal = cfg.fiscal_regime === 'normal'
      const stSemCest = ((semCest ?? []) as { csosn: string | null; cfop: string | null }[]).filter((x) => normal
        ? itemComSt(x.csosn, x.cfop)
        : String(x.csosn || cfg.fiscal_csosn_padrao || '').replace(/\D/g, '') === '500').length
      // Recusada/erro sem nota viva depois para a mesma venda/OS (manual: conta sempre)
      const lista = (notas ?? []) as { id: string; modelo: string; status: string; numero: number | null; serie: string | null; motivo: string | null; balcao_order_id: string | null; order_id: string | null; created_at: string }[]
      const recusadas = lista.filter((n) => ['rejeitada', 'erro'].includes(n.status) && !lista.some((m) => m.created_at > n.created_at
        && !['rejeitada', 'erro'].includes(m.status)
        && ((n.balcao_order_id && m.balcao_order_id === n.balcao_order_id) || (n.order_id && m.order_id === n.order_id))))
      const avisos = checkupFiscal({
        uf: emissor?.uf ?? null, ambiente: amb, regime: normal ? 'normal' : 'simples',
        csosnPadrao: cfg.fiscal_csosn_padrao, cfopPadrao: cfg.fiscal_cfop_padrao,
        ncmPadrao: cfg.fiscal_ncm_padrao ? String(cfg.fiscal_ncm_padrao).replace(/\D/g, '') : null,
        ncmPadraoExiste: cfg.fiscal_ncm_padrao ? !!ncmPad : null, ncmPadraoDescricao: (ncmPad as { descricao_completa?: string } | null)?.descricao_completa ?? null,
        icmsAliquota: cfg.fiscal_icms_aliquota != null ? Number(cfg.fiscal_icms_aliquota) : null,
        fcpAliquota: cfg.fiscal_fcp_aliquota != null ? Number(cfg.fiscal_fcp_aliquota) : null,
        pisCofinsCst: cfg.fiscal_pis_cofins_cst != null ? Number(cfg.fiscal_pis_cofins_cst) : null,
        pisAliquota: cfg.fiscal_pis_aliquota != null ? Number(cfg.fiscal_pis_aliquota) : null,
        cofinsAliquota: cfg.fiscal_cofins_aliquota != null ? Number(cfg.fiscal_cofins_aliquota) : null,
        temContador: !!cfg.fiscal_contador_doc,
        emissor: { existe: !!emissor, certificadoValidade: emissor?.certificado_validade ?? null, certificadoConferidoEm: emissor?.certificado_conferido_em ?? null },
        produtos: {
          semNcm: conta('sem_ncm'), naoExiste: conta('nao_existe'), capituloEstranho: conta('nao_combina'), iaNaoCombina: conta('ia_nao_combina'),
          faltaIa: Number(((pend ?? []) as { faltam: number }[])[0]?.faltam ?? 0), stSemCest,
        },
        notasRecusadas: recusadas.map((n) => ({ numero: n.numero, serie: n.serie, modelo: n.modelo, motivo: n.motivo })),
      })
      return resp({ avisos, ambiente: amb, conferido_em: new Date().toISOString() })
    }

    // ---------------------------------------------------------------- estorno no sistema → nota
    // { acao:'estorno_nota', origem:'balcao'|'balcao_item'|'caixa'|'os', id, motivo }. Chamado pelo app logo depois do
    // estorno (cancelar venda do balcão, estornar lançamento do caixa, estornar pagamento da OS, devolver item).
    // No prazo (NFC-e 30 min, NF-e 24 h, contados da autorização) a nota é CANCELADA. Fora do prazo, ou se voltou só
    // parte dos itens, não dá para cancelar: a nota fica marcada "precisa nota de devolução". Pagamento de OS estornado
    // fora do prazo só avisa (o estorno pode ser só para corrigir a forma de pagamento; a venda continua valendo).
    if (p.acao === 'estorno_nota') {
      const { data: pode } = await comoUsuario.rpc('pode_acao', { acao: 'estornar' })
      if (pode !== true) return erro('Sem permissão de estorno.', 403)
      const origem = String(p.origem ?? '')
      const refId = String(p.id ?? '')
      const coluna = origem === 'caixa' ? 'cash_flow_id' : origem === 'os' ? 'order_id' : (origem === 'balcao' || origem === 'balcao_item') ? 'balcao_order_id' : null
      if (!coluna || !refId) return erro('Informe de onde veio o estorno.')
      type NotaEstorno = { id: string; modelo: string; status: string; numero: number | null; emissor_id: string | null; fornecedor_nota_id: string | null; ambiente: string; autorizada_em: string | null; created_at: string }
      const campos = 'id, modelo, status, numero, emissor_id, fornecedor_nota_id, ambiente, autorizada_em, created_at'
      const { data: ns } = await admin.from('notas_fiscais').select(campos)
        .eq('store_id', loja).eq(coluna, refId).in('modelo', DE_PRODUTO).neq('origem', 'devolucao')
      // Venda/OS que foi para o fiado: a nota é do fiado (fiado_id), não da venda
      let doFiado: NotaEstorno[] = []
      if (origem !== 'caixa') {
        const { data: fs } = await admin.from('fiados').select('id').eq('store_id', loja)
          .eq('origin_type', origem === 'os' ? 'os' : 'balcao').eq('origin_id', refId)
        const ids = ((fs ?? []) as { id: string }[]).map((f) => f.id)
        if (ids.length) {
          const { data: nf } = await admin.from('notas_fiscais').select(campos)
            .eq('store_id', loja).in('fiado_id', ids).in('modelo', DE_PRODUTO).neq('origem', 'devolucao')
          doFiado = (nf ?? []) as NotaEstorno[]
        }
      }
      const vistas = new Set<string>()
      const vivas = [...((ns ?? []) as NotaEstorno[]), ...doFiado].filter((n) => !MORTAS.includes(n.status) && !vistas.has(n.id) && !!vistas.add(n.id))
      const justificativa = `Estorno da venda no sistema: ${String(p.motivo ?? '').replace(/\s+/g, ' ').trim() || 'venda desfeita'}`.slice(0, 255)
      const saida: { nota_id: string; numero: number | null; modelo: string; resultado: 'cancelada' | 'cancelando' | 'devolucao' | 'mantida'; motivo?: string }[] = []
      for (const n0 of vivas) {
        let n = n0
        const consultarFn = n.modelo === 'nfe' ? spedy.consultarNfe : spedy.consultarNfce
        const cancelarFn = n.modelo === 'nfe' ? spedy.cancelarNfe : spedy.cancelarNfce
        const podeFalar = !!(n.fornecedor_nota_id && n.emissor_id)
        // Ainda processando: confere na Spedy antes de decidir
        if (n.status !== 'autorizada' && podeFalar) {
          const r = await consultarFn(n.ambiente as Ambiente, await chaveDoEmissor(n.emissor_id!), n.fornecedor_nota_id!).catch(() => null)
          if (r) {
            await salvarRetorno(n.id, r)
            const { data: atual } = await admin.from('notas_fiscais').select('status, autorizada_em').eq('id', n.id).single()
            n = { ...n, status: atual?.status ?? n.status, autorizada_em: atual?.autorizada_em ?? n.autorizada_em }
          }
          if (MORTAS.includes(n.status)) continue
        }
        const prazoMs = (n.modelo === 'nfce' ? 30 : 24 * 60) * 60_000 - 60_000 // 1 min de folga para a SEFAZ
        const noPrazo = Date.now() - new Date(n.autorizada_em ?? n.created_at).getTime() < prazoMs
        if (origem !== 'balcao_item' && n.status === 'autorizada' && podeFalar && noPrazo) {
          try {
            const chave = await chaveDoEmissor(n.emissor_id!)
            await cancelarFn(n.ambiente as Ambiente, chave, n.fornecedor_nota_id!, justificativa)
            const r = await consultarFn(n.ambiente as Ambiente, chave, n.fornecedor_nota_id!).catch(() => null)
            const foi = r?.status === 'cancelada'
            await admin.from('notas_fiscais').update({
              status: foi ? 'cancelada' : 'processando', cancel_motivo: justificativa,
              cancelada_em: foi ? new Date().toISOString() : null, updated_at: new Date().toISOString(),
            }).eq('id', n.id)
            saida.push({ nota_id: n.id, numero: n.numero, modelo: n.modelo, resultado: foi ? 'cancelada' : 'cancelando' })
            continue
          } catch (e) {
            const motivo = `Não consegui cancelar a nota: ${String((e as Error).message).slice(0, 200)}. Cancele em Notas fiscais (prazo da NFC-e: 30 min).`
            await admin.from('notas_fiscais').update({ devolucao_pendente_em: new Date().toISOString(), devolucao_pendente_motivo: motivo }).eq('id', n.id)
            saida.push({ nota_id: n.id, numero: n.numero, modelo: n.modelo, resultado: 'devolucao', motivo })
            continue
          }
        }
        if (origem === 'os' && n.status === 'autorizada') {
          saida.push({ nota_id: n.id, numero: n.numero, modelo: n.modelo, resultado: 'mantida',
            motivo: 'Passou do prazo de cancelar: a nota continua valendo. Se a peça voltou, emita a nota de devolução em Notas fiscais.' })
          continue
        }
        const motivo = origem === 'balcao_item'
          ? 'Voltou parte dos itens: nota não se cancela pela metade, precisa da nota de devolução.'
          : n.status !== 'autorizada'
            ? 'A nota ainda não estava autorizada na hora do estorno: confira em Notas fiscais e cancele se ela autorizar.'
            : `Passou do prazo de cancelar (${n.modelo === 'nfce' ? '30 min' : '24 h'}): precisa da nota de devolução.`
        await admin.from('notas_fiscais').update({ devolucao_pendente_em: new Date().toISOString(), devolucao_pendente_motivo: motivo }).eq('id', n.id)
        saida.push({ nota_id: n.id, numero: n.numero, modelo: n.modelo, resultado: 'devolucao', motivo })
      }
      return resp({ notas: saida })
    }

    // ---------------------------------------------------------------- consultar / cancelar uma nota da loja
    const { data: nota } = await admin.from('notas_fiscais').select('id, modelo, emissor_id, fornecedor_nota_id, status, ambiente')
      .eq('id', p.nota_id).eq('store_id', loja).maybeSingle()
    if (!nota) return erro('Nota não encontrada.', 404)
    if (!nota.fornecedor_nota_id || !nota.emissor_id) return erro('Essa nota não chegou a ser enviada.')
    if (!['nfce', 'nfe', 'nfse'].includes(nota.modelo)) return erro('Tipo de nota ainda não suportado.')
    const ehNfe = nota.modelo === 'nfe'
    const consultar = nota.modelo === 'nfse' ? spedy.consultarNfse : ehNfe ? spedy.consultarNfe : spedy.consultarNfce
    const cancelarNoFornecedor = nota.modelo === 'nfse' ? spedy.cancelarNfse : ehNfe ? spedy.cancelarNfe : spedy.cancelarNfce
    const chave = await chaveDoEmissor(nota.emissor_id)

    if (p.acao === 'atualizar') {
      const r = await consultar(nota.ambiente as Ambiente, chave, nota.fornecedor_nota_id)
      await salvarRetorno(nota.id, r)
      await marcarNfseNaOs(nota.id)
      return resp({ nota_id: nota.id, ...r })
    }

    if (p.acao === 'cancelar') {
      const { data: pode } = await comoUsuario.rpc('pode_acao', { acao: 'estornar' })
      if (pode !== true) return erro('Sem permissão para cancelar nota. Peça ao gerente.', 403)
      const motivo = String(p.motivo ?? '').trim()
      if (motivo.length < 15) return erro('Explique o motivo do cancelamento (mínimo 15 letras).')
      if (nota.status !== 'autorizada') return erro('Só dá para cancelar nota autorizada.')
      await cancelarNoFornecedor(nota.ambiente as Ambiente, chave, nota.fornecedor_nota_id, motivo)
      const r = await consultar(nota.ambiente as Ambiente, chave, nota.fornecedor_nota_id).catch(() => null)
      await admin.from('notas_fiscais').update({
        // Spedy cancela em segundo plano: até a SEFAZ confirmar, fica "processando" (o botão Consultar aparece)
        status: r?.status === 'cancelada' ? 'cancelada' : 'processando',
        cancel_motivo: motivo, cancelada_em: r?.status === 'cancelada' ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      }).eq('id', nota.id)
      if (r?.status === 'cancelada') await marcarNfseNaOs(nota.id)
      return resp({ nota_id: nota.id, status: r?.status ?? 'processando' })
    }

    // Carta de correção (CC-e): só NF-e autorizada; não corrige valor, imposto, item, emitente nem destinatário
    if (p.acao === 'corrigir') {
      if (!ehNfe) return erro(nota.modelo === 'nfse' ? 'NFS-e não tem carta de correção: cancele e emita de novo.' : 'Carta de correção só existe para NF-e. NFC-e errada tem que ser cancelada.')
      if (nota.status !== 'autorizada') return erro('Só dá para corrigir NF-e autorizada.')
      const { data: podeVender } = await comoUsuario.rpc('pode_acao', { acao: 'balcao' })
      if (podeVender !== true) return erro('Sem permissão de Balcão.', 403)
      const texto = String(p.texto ?? '').replace(/\s+/g, ' ').trim()
      if (texto.length < 15 || texto.length > 1000) return erro('A correção precisa ter de 15 a 1000 letras.')
      const ret = await spedy.corrigirNfe(nota.ambiente as Ambiente, chave, nota.fornecedor_nota_id, texto)
      const protocolo = String((ret as { protocol?: string })?.protocol ?? '') || null
      const { data: atual } = await admin.from('notas_fiscais').select('cce_quantidade').eq('id', nota.id).single()
      await admin.from('notas_fiscais').update({
        cce_quantidade: Number(atual?.cce_quantidade ?? 0) + 1, cce_ultima: texto, cce_protocolo: protocolo,
        cce_em: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', nota.id)
      return resp({ nota_id: nota.id, ok: true, protocolo })
    }

    return erro('Ação desconhecida')
  } catch (e) {
    if (e instanceof FaltaConferir) return erroConferir(e)
    console.error('fiscal:', e)
    return erro(String((e as Error).message ?? e), 500)
  }
})
