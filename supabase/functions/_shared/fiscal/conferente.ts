// Conferente fiscal: regras FIXAS (sem IA) do check-up da configuração e a explicação das recusas
// mais comuns da SEFAZ. A IA (função fiscal-conferente) só entra onde precisa ler texto: conferir se o NCM
// combina com o nome do produto e explicar recusa que não está na tabela abaixo.
// Toda regra aqui precisa ter base conferida (lei, manual da NF-e ou o próprio código do sistema).

export type NivelAviso = 'erro' | 'atencao' | 'info' | 'ok'
export type AcaoAviso = 'revisar_ncm' | 'conferir_ncm_ia' | 'certificado' | 'configuracao' | 'notas' | 'contador'
export interface Aviso {
  nivel: NivelAviso
  titulo: string
  detalhe?: string
  acao?: AcaoAviso
}

/** Alíquota geral (modal) do ICMS por UF. Só entra UF conferida na lei; UF fora da lista não é comparada. */
export const ICMS_MODAL_UF: Record<string, { aliquota: number; fonte: string }> = {
  BA: { aliquota: 20.5, fonte: 'Lei 14.629/2023 da Bahia, desde 07/02/2024' },
}

/** CSOSN que existem (Simples Nacional) */
const CSOSN_VALIDOS = ['101', '102', '103', '201', '202', '203', '300', '400', '500', '900']

const pct = (n: number) => `${String(Number(n.toFixed(2))).replace('.', ',')}%`
const digitos = (s: unknown) => String(s ?? '').replace(/\D/g, '')
// Data no fuso de Brasília (data sem hora vira meio-dia, para não voltar um dia)
const dataBR = (d: Date) => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
const lerData = (s: string) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00-03:00` : s)

export interface DadosCheckup {
  uf: string | null
  ambiente: 'sandbox' | 'producao'
  regime: 'simples' | 'normal'
  csosnPadrao: string | null
  cfopPadrao: string | null
  ncmPadrao: string | null
  /** NCM padrão existe na tabela oficial? (null = sem NCM padrão) */
  ncmPadraoExiste: boolean | null
  ncmPadraoDescricao: string | null
  icmsAliquota: number | null
  fcpAliquota: number | null
  pisCofinsCst: number | null
  pisAliquota: number | null
  cofinsAliquota: number | null
  temContador: boolean
  emissor: { existe: boolean; certificadoValidade: string | null; certificadoConferidoEm: string | null }
  produtos: { semNcm: number; naoExiste: number; capituloEstranho: number; iaNaoCombina: number; faltaIa: number; stSemCest: number }
  notasRecusadas: { numero: number | null; serie: string | null; modelo: string; motivo: string | null }[]
  hoje?: Date
}

export function checkupFiscal(d: DadosCheckup): Aviso[] {
  const av: Aviso[] = []
  const hoje = d.hoje ?? new Date()

  // --- Emissor e certificado
  if (!d.emissor.existe) {
    av.push({ nivel: 'erro', titulo: `Nenhum CNPJ emissor ligado no ambiente de ${d.ambiente === 'producao' ? 'produção' : 'teste'}`, detalhe: 'Sem emissor a nota não sai. Fale com o suporte para ligar o CNPJ da loja.' })
  } else {
    const val = d.emissor.certificadoValidade ? lerData(d.emissor.certificadoValidade) : null
    if (!val || Number.isNaN(val.getTime())) {
      av.push({ nivel: 'atencao', titulo: 'Validade do certificado digital não conferida', detalhe: 'Abra "Certificado digital" para o sistema ler a validade do certificado A1.', acao: 'certificado' })
    } else {
      const dias = Math.floor((val.getTime() - hoje.getTime()) / 86_400_000)
      if (dias < 0) av.push({ nivel: 'erro', titulo: 'Certificado digital vencido', detalhe: `Venceu em ${dataBR(val)}. Sem certificado válido nenhuma nota sai. Renove e envie o novo .pfx.`, acao: 'certificado' })
      else if (dias <= 30) av.push({ nivel: 'atencao', titulo: `Certificado digital vence em ${dias} dia${dias === 1 ? '' : 's'}`, detalhe: `Vence em ${dataBR(val)}. Renove antes para não parar as notas.`, acao: 'certificado' })
      else av.push({ nivel: 'ok', titulo: `Certificado digital válido até ${dataBR(val)}` })
    }
  }
  if (d.ambiente === 'sandbox') av.push({ nivel: 'info', titulo: 'Ambiente de teste', detalhe: 'As notas saem em homologação, sem valor fiscal. Para valer, o suporte troca para produção.' })

  // --- Regime e impostos
  const csosn = digitos(d.csosnPadrao)
  const cfop = digitos(d.cfopPadrao)
  if (d.regime === 'simples') {
    if (!CSOSN_VALIDOS.includes(csosn)) {
      av.push({ nivel: 'erro', titulo: `CSOSN padrão "${d.csosnPadrao ?? ''}" não existe`, detalhe: `No Simples Nacional o CSOSN é um destes: ${CSOSN_VALIDOS.join(', ')}.`, acao: 'configuracao' })
    } else if (['201', '202', '203'].includes(csosn)) {
      av.push({ nivel: 'erro', titulo: `CSOSN padrão ${csosn} (ICMS ST cobrado na venda)`, detalhe: 'Esse CSOSN exige os valores de ST, que o sistema não calcula. Quem revende com ST já pago na compra usa 500.', acao: 'configuracao' })
    }
    if (d.icmsAliquota) av.push({ nivel: 'info', titulo: 'Alíquota de ICMS preenchida no Simples', detalhe: 'No Simples Nacional a nota não destaca ICMS; esse campo só é usado no regime normal.' })
  } else {
    const uf = (d.uf ?? '').toUpperCase()
    const modal = ICMS_MODAL_UF[uf]
    if (!d.icmsAliquota) {
      av.push({ nivel: 'erro', titulo: 'Regime normal sem alíquota de ICMS', detalhe: modal ? `A alíquota geral de ICMS da ${uf} é ${pct(modal.aliquota)} (${modal.fonte}).` : 'Preencha a alíquota de ICMS da loja.', acao: 'configuracao' })
    } else if (modal && Math.abs(d.icmsAliquota - modal.aliquota) > 0.001) {
      av.push({
        nivel: 'atencao', titulo: `ICMS ${pct(d.icmsAliquota)}, mas a alíquota geral da ${uf} é ${pct(modal.aliquota)}`,
        detalhe: `${modal.fonte}. Produto com alíquota própria na lei pode ser diferente; para venda comum, confira com quem cuida do fiscal antes de emitir.`,
        acao: 'configuracao',
      })
    } else if (modal) {
      av.push({ nivel: 'ok', titulo: `ICMS ${pct(d.icmsAliquota)}, igual à alíquota geral da ${uf}` })
    }
    const pis = Number(d.pisAliquota ?? 0), cof = Number(d.cofinsAliquota ?? 0)
    if (Math.abs(pis - 0.65) < 0.001 && Math.abs(cof - 3) < 0.001) av.push({ nivel: 'ok', titulo: 'PIS 0,65% e COFINS 3%: Lucro Presumido (cumulativo)' })
    else if (Math.abs(pis - 1.65) < 0.001 && Math.abs(cof - 7.6) < 0.001) av.push({ nivel: 'ok', titulo: 'PIS 1,65% e COFINS 7,6%: Lucro Real (não cumulativo)' })
    else av.push({ nivel: 'atencao', titulo: `PIS ${pct(pis)} e COFINS ${pct(cof)}`, detalhe: 'Não é a combinação comum (Lucro Presumido: 0,65% e 3%; Lucro Real: 1,65% e 7,6%). Confira com quem cuida do fiscal.', acao: 'configuracao' })
    if (d.fcpAliquota && d.fcpAliquota > 0) {
      av.push({
        nivel: 'atencao', titulo: `FCP de ${pct(d.fcpAliquota)} em todos os itens`,
        detalhe: 'O FCP (fundo de pobreza) só vale para os produtos que a lei do estado lista. Com FCP em tudo a SEFAZ pode recusar a nota ("874 - Percentual de FCP inválido"). Deixe vazio se a loja não vende esses produtos.',
        acao: 'configuracao',
      })
    }
  }
  // CFOP x CSOSN (venda dentro do estado)
  if (csosn === '500' && cfop && cfop !== '5405') {
    av.push({ nivel: 'atencao', titulo: `CSOSN padrão 500 com CFOP ${cfop}`, detalhe: 'CSOSN 500 é mercadoria com ICMS ST já pago na compra; a venda dela costuma sair com CFOP 5405.', acao: 'configuracao' })
  }
  if (cfop === '5405' && csosn && csosn !== '500' && d.regime === 'simples') {
    av.push({ nivel: 'atencao', titulo: `CFOP padrão 5405 com CSOSN ${csosn}`, detalhe: 'CFOP 5405 é venda de mercadoria com ST já pago; no Simples ela costuma sair com CSOSN 500.', acao: 'configuracao' })
  }
  if (cfop.startsWith('6')) {
    av.push({ nivel: 'atencao', titulo: `CFOP padrão ${cfop} é de venda para outro estado`, detalhe: 'NFC-e é sempre dentro do estado (CFOP 5xxx). Para outro estado o sistema troca sozinho na NF-e.', acao: 'configuracao' })
  }

  // --- NCM padrão
  if (d.ncmPadrao) {
    if (d.ncmPadraoExiste === false) av.push({ nivel: 'erro', titulo: `NCM padrão ${d.ncmPadrao} não existe na tabela oficial`, detalhe: 'A SEFAZ recusa NCM inexistente. Troque ou apague o NCM padrão.', acao: 'configuracao' })
    else av.push({ nivel: 'info', titulo: `Produto sem NCM sai com o padrão ${d.ncmPadrao}`, detalhe: `${d.ncmPadraoDescricao ? `${d.ncmPadraoDescricao.split(' › ').slice(-2).join(' › ')}. ` : ''}Serve para não travar a venda, mas o certo é cada produto ter o NCM dele.` })
  }

  // --- Produtos
  const p = d.produtos
  const comProblema = p.semNcm + p.naoExiste + p.capituloEstranho + p.iaNaoCombina
  if (comProblema > 0) {
    const partes = [
      p.semNcm && `${p.semNcm} sem NCM`, p.naoExiste && `${p.naoExiste} com código que não existe`,
      p.capituloEstranho && `${p.capituloEstranho} com código de animal/alimento`, p.iaNaoCombina && `${p.iaNaoCombina} em que o conferente achou que o código não combina`,
    ].filter(Boolean)
    av.push({ nivel: p.naoExiste > 0 ? 'erro' : 'atencao', titulo: `${comProblema} produto${comProblema > 1 ? 's' : ''} com NCM a conferir`, detalhe: `${partes.join(', ')}.${p.naoExiste ? ' NCM que não existe a SEFAZ recusa.' : ''}`, acao: 'revisar_ncm' })
  } else av.push({ nivel: 'ok', titulo: 'NCM dos produtos sem problema conhecido' })
  if (p.faltaIa > 0) av.push({ nivel: 'info', titulo: `${p.faltaIa} produto${p.faltaIa > 1 ? 's' : ''} ainda não conferido${p.faltaIa > 1 ? 's' : ''} pelo conferente`, detalhe: 'O conferente lê o nome de cada produto e avisa quando o NCM parece ser de outra coisa (ex.: tanque com código de pneu). Cada produto é conferido uma vez.', acao: 'conferir_ncm_ia' })
  if (p.stSemCest > 0) av.push({ nivel: 'atencao', titulo: `${p.stSemCest} produto${p.stSemCest > 1 ? 's' : ''} com ST sem CEST`, detalhe: 'Produto vendido com ICMS ST precisa do CEST na nota; sem ele a SEFAZ recusa (rejeição 806) e o sistema trava antes de enviar. Preencha o CEST no cadastro do produto (vem da tabela oficial pelo NCM).' })

  // --- Notas recusadas
  if (d.notasRecusadas.length) {
    const lista = d.notasRecusadas.slice(0, 5).map((n) => `${n.modelo === 'nfe' ? 'NF-e' : 'NFC-e'}${n.numero ? ` nº ${n.numero}` : ''}: ${(n.motivo ?? 'sem motivo').slice(0, 90)}`)
    av.push({ nivel: 'atencao', titulo: `${d.notasRecusadas.length} nota${d.notasRecusadas.length > 1 ? 's' : ''} recusada${d.notasRecusadas.length > 1 ? 's' : ''} nos últimos 30 dias, sem nota nova depois`, detalhe: `${lista.join(' · ')}${d.notasRecusadas.length > 5 ? ' …' : ''}. Abra a venda e use "Entender o erro".`, acao: 'notas' })
  }
  if (!d.temContador) av.push({ nivel: 'info', titulo: 'Sem contador cadastrado', detalhe: 'Cadastre o CPF/CNPJ do contador para ele baixar os XMLs direto na SEFAZ e ter acesso às notas.', acao: 'contador' })

  const ordem: Record<NivelAviso, number> = { erro: 0, atencao: 1, info: 2, ok: 3 }
  return av.sort((a, b) => ordem[a.nivel] - ordem[b.nivel])
}

// --------------------------------------------------------------- recusas da SEFAZ
// Só códigos conhecidos (manual da NF-e/NFC-e e casos que já aconteceram no sistema). O resto a IA explica
// a partir da própria mensagem da SEFAZ.
export interface Explicacao { o_que_aconteceu: string; o_que_fazer: string }

export const REJEICOES: Record<string, Explicacao> = {
  '204': { o_que_aconteceu: 'A SEFAZ já tem uma nota com este mesmo número e série (duplicidade).', o_que_fazer: 'Clique em "Consultar na SEFAZ": se a nota anterior foi autorizada, ela é a que vale. Se o número foi usado por outro sistema da loja, use outra série neste sistema.' },
  '539': { o_que_aconteceu: 'O número desta nota já foi usado em outra nota (com chave diferente) na mesma série.', o_que_fazer: 'Acontece quando outro sistema da loja usa a mesma série. Este sistema precisa de uma série só dele: fale com o suporte para trocar a série.' },
  '225': { o_que_aconteceu: 'A nota foi montada com algum campo em formato que a SEFAZ não aceita.', o_que_fazer: 'Não é erro do cadastro comum. Mande a venda para o suporte conferir.' },
  '209': { o_que_aconteceu: 'A Inscrição Estadual da loja (emitente) está inválida na SEFAZ.', o_que_fazer: 'Confira a IE da loja no cadastro da SEFAZ e no suporte (ela vai no cadastro do emissor).' },
  '233': { o_que_aconteceu: 'A Inscrição Estadual do cliente não está cadastrada na SEFAZ.', o_que_fazer: 'Confira a IE no cadastro do cliente. Se ele não tem IE, marque como "não contribuinte" e emita de novo.' },
  '301': { o_que_aconteceu: 'Uso denegado: a SEFAZ aponta irregularidade no cadastro fiscal da loja.', o_que_fazer: 'Nota denegada não pode ser cancelada nem reaproveitada. Veja a situação da Inscrição Estadual da loja com quem cuida do fiscal antes de emitir de novo.' },
  '302': { o_que_aconteceu: 'Uso denegado: a SEFAZ aponta irregularidade no cadastro fiscal do cliente.', o_que_fazer: 'Nota denegada não pode ser cancelada nem reaproveitada. Confirme a situação do cliente antes de emitir outra nota para ele.' },
  '462': { o_que_aconteceu: 'O código CSC (ID) que está na configuração da nota não está cadastrado na SEFAZ para este ambiente.', o_que_fazer: 'O CSC é gerado no portal da SEFAZ e é diferente para teste (homologação) e produção. Gere/consulte o CSC certo e passe para o suporte cadastrar. Depois clique em "Corrigir e enviar de novo".' },
  '463': { o_que_aconteceu: 'O código CSC configurado não bate com o ID do CSC na SEFAZ.', o_que_fazer: 'O código e o ID do CSC precisam ser do mesmo par gerado no portal da SEFAZ (e do mesmo ambiente). Confira e passe para o suporte.' },
  '704': { o_que_aconteceu: 'A NFC-e chegou na SEFAZ com o horário de emissão atrasado.', o_que_fazer: 'Clique em "Corrigir e enviar de novo": ela vai como nota nova, com o horário de agora. O número recusado fica para inutilizar.' },
  '717': { o_que_aconteceu: 'NFC-e só serve para venda presencial (ou entrega em domicílio); a SEFAZ recusou como venda não presencial.', o_que_fazer: 'Venda pela internet com envio sai em NF-e. Use "Emitir NF-e" na venda.' },
  '778': { o_que_aconteceu: 'Algum item foi com um NCM que não existe na tabela oficial.', o_que_fazer: 'Corrija o NCM do produto (Estoque › Revisar NCM) e clique em "Corrigir e enviar de novo".' },
  '806': { o_que_aconteceu: 'Item com ICMS ST foi sem o CEST.', o_que_fazer: 'Preencha o CEST no cadastro do produto (ele vem da tabela oficial pelo NCM) e envie de novo.' },
  '874': { o_que_aconteceu: 'A nota foi com um percentual de FCP (fundo de pobreza) que a SEFAZ não aceita para esses itens.', o_que_fazer: 'O FCP só vale para alguns produtos. Apague o FCP padrão em Configurações › Nota fiscal se a loja não vende esses produtos, e envie de novo.' },
  '999': { o_que_aconteceu: 'Erro interno da SEFAZ, sem relação com os dados da nota.', o_que_fazer: 'Espere alguns minutos e clique em "Corrigir e enviar de novo".' },
}

/** Código de 3 dígitos no começo da mensagem da SEFAZ ("462 - Rejeicao: ...") */
export const codigoRejeicao = (motivo: string | null | undefined) => (String(motivo ?? '').trim().match(/^(\d{3})\b/)?.[1] ?? null)

export function explicarConhecida(motivo: string | null | undefined): Explicacao | null {
  const c = codigoRejeicao(motivo)
  return c ? REJEICOES[c] ?? null : null
}
