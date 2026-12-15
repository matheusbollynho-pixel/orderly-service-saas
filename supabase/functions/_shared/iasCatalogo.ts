// Catálogo das IAs das lojas (Configurações › IAs). Usado pelo app e pelas funções do servidor.
// store_settings.ia_desligadas guarda os ids DESLIGADOS (vazio = tudo ligado).
// O atendimento no WhatsApp usa o campo antigo ai_enabled (não entra em ia_desligadas).

export type IaId = 'atendimento' | 'aniversario' | 'financeiro' | 'contabilidade' | 'produto' | 'cotacao' | 'fiscal'

export type CategoriaIa = 'Atendimento' | 'Financeiro' | 'Estoque e compras'

export interface IaCatalogo {
  id: IaId
  nome: string
  categoria: CategoriaIa
  /** O que ela faz pela loja (texto do cartão) */
  oQueFaz: string
  /** O que acontece quando a loja desliga */
  desligada: string
  /** Onde a loja usa no app (vazio = roda sozinha) */
  onde?: string
  /** Nomes em ai_usage_log que contam como uso desta IA */
  funcoes: string[]
  /** false = não tem cartão na Central (a chave fica em outra tela). Padrão: aparece */
  naCentral?: boolean
}

export const IAS: IaCatalogo[] = [
  {
    id: 'atendimento', nome: 'Atendente no WhatsApp 24h', categoria: 'Atendimento',
    oQueFaz: 'Responde os clientes no WhatsApp a qualquer hora: tira dúvidas, consulta o estoque e agenda serviço.',
    desligada: 'As mensagens chegam no WhatsApp da loja e ninguém responde automático.',
    funcoes: ['ia-atendimento', 'ai-notes-assistant'],
  },
  {
    id: 'aniversario', nome: 'Aniversário personalizado', categoria: 'Atendimento',
    oQueFaz: 'Deixa a mensagem de aniversário da loja mais pessoal (nome, veículo), sem mudar desconto nem prazo.',
    desligada: 'A mensagem de aniversário vai com o texto da loja, igual para todos.',
    onde: 'Pós-venda',
    funcoes: ['send-birthday-messages'],
    // A chave fica em Configurações › Mensagens › Aniversário, junto do texto (é o mesmo envio)
    naCentral: false,
  },
  {
    id: 'financeiro', nome: 'Pergunte ao financeiro', categoria: 'Financeiro',
    oQueFaz: 'Responde perguntas sobre o caixa e as vendas da loja, tipo "quanto vendi semana passada?".',
    desligada: 'O botão "Pergunte ao financeiro" some dos Relatórios.',
    onde: 'Relatórios',
    funcoes: ['financeiro-perguntar'],
  },
  {
    id: 'contabilidade', nome: 'IA de contabilidade', categoria: 'Financeiro',
    oQueFaz: 'Separa as saídas do caixa por tipo de despesa (aluguel, funcionários, peças...) e monta o resultado do mês. Você confirma cada uma.',
    desligada: 'O resultado do mês continua, mas a categoria de cada saída é escolhida à mão.',
    onde: 'Relatórios › Resultado',
    funcoes: ['contabil-classificar'],
  },
  {
    id: 'fiscal', nome: 'Conferente fiscal', categoria: 'Financeiro',
    oQueFaz: 'Na nota fiscal: sugere o NCM do item digitado à mão, confere se o NCM de cada produto combina com o nome dele (ex.: tanque com código de pneu) explica em português quando a SEFAZ recusa uma nota e sugere os códigos da nota de serviço (NFS-e) pela tabela oficial. Nada muda sem você confirmar.',
    desligada: 'O item à mão continua precisando de conferência (sugestão só pelos produtos parecidos da loja), o NCM dos produtos não é conferido pela IA e a recusa da SEFAZ só é explicada quando o código é conhecido. O check-up fiscal continua.',
    onde: 'Nota fiscal · Estoque › Revisar NCM · Configurações › Nota de serviço',
    funcoes: ['fiscal-sugerir-itens', 'fiscal-conferente', 'fiscal-sugerir-nfse'],
  },
  {
    id: 'produto', nome: 'Preencher produto com IA', categoria: 'Estoque e compras',
    oQueFaz: 'Lê a descrição da peça e preenche os campos do cadastro. Nunca inventa preço, fornecedor ou NCM.',
    desligada: 'O cadastro de produto fica só manual.',
    onde: 'Estoque › Novo produto',
    funcoes: ['ai-fill-product'],
  },
  {
    id: 'cotacao', nome: 'Ler resposta de cotação', categoria: 'Estoque e compras',
    oQueFaz: 'Lê a resposta que o fornecedor mandou e separa o preço de cada peça.',
    desligada: 'O preço da cotação é digitado à mão.',
    onde: 'Cotação',
    funcoes: ['cotacao-ler-resposta'],
  },
]

export const CATEGORIAS_IA: CategoriaIa[] = ['Atendimento', 'Financeiro', 'Estoque e compras']

/** A loja deixou esta IA ligada? (o atendimento usa ai_enabled) */
export function iaLigada(
  loja: { ia_desligadas?: string[] | null; ai_enabled?: boolean | null } | null | undefined,
  id: IaId,
): boolean {
  if (id === 'atendimento') return loja?.ai_enabled ?? true
  return !(loja?.ia_desligadas ?? []).includes(id)
}
