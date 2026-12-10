// Categorias de despesa das saídas do caixa (cash_flow.categoria_contabil). Usado pelo app
// (Relatórios › Resultado) e pela IA que sugere a categoria (contabil-classificar).
// A lista do banco (check em 20261210001_contabil_dre.sql) tem que ser igual a esta.

export type CategoriaContabil =
  | 'pecas_servico' | 'estoque' | 'pessoal' | 'aluguel' | 'contas' | 'alimentacao' | 'transporte'
  | 'manutencao' | 'marketing' | 'impostos' | 'taxas' | 'outras' | 'retirada_dono'

/** Onde entra no resultado: custo do que foi vendido, despesa da loja, ou fora do resultado */
export type GrupoContabil = 'custo' | 'despesa' | 'fora'

export interface CategoriaInfo {
  id: CategoriaContabil
  nome: string
  grupo: GrupoContabil
  /** Exemplos curtos (tela e instrução da IA) */
  exemplos: string
}

export const CATEGORIAS_CONTABIL: CategoriaInfo[] = [
  { id: 'pecas_servico', nome: 'Peças e insumos comprados para serviço ou venda', grupo: 'custo', exemplos: 'peça comprada no fornecedor para a moto do cliente, óleo, graxa, estopa' },
  { id: 'pessoal', nome: 'Funcionários (salário, vale, comissão paga)', grupo: 'despesa', exemplos: 'vale, pagamento de funcionário, diária, comissão' },
  { id: 'aluguel', nome: 'Aluguel', grupo: 'despesa', exemplos: 'aluguel do ponto, condomínio' },
  { id: 'contas', nome: 'Luz, água, internet e telefone', grupo: 'despesa', exemplos: 'energia, conta de água, internet, celular' },
  { id: 'alimentacao', nome: 'Alimentação', grupo: 'despesa', exemplos: 'almoço, lanche, café, água, marmita' },
  { id: 'transporte', nome: 'Transporte e combustível', grupo: 'despesa', exemplos: 'Uber, gasolina, frete, mototáxi' },
  { id: 'manutencao', nome: 'Ferramentas, manutenção e limpeza', grupo: 'despesa', exemplos: 'ferramenta, conserto da loja, material de limpeza' },
  { id: 'marketing', nome: 'Propaganda', grupo: 'despesa', exemplos: 'impulsionar post, panfleto, faixa' },
  { id: 'impostos', nome: 'Impostos e taxas do governo', grupo: 'despesa', exemplos: 'DAS, alvará, IPTU' },
  { id: 'taxas', nome: 'Taxas de banco e maquininha', grupo: 'despesa', exemplos: 'tarifa bancária, taxa da maquininha' },
  { id: 'outras', nome: 'Outras despesas da loja', grupo: 'despesa', exemplos: 'papelaria, farmácia da loja, outras' },
  { id: 'estoque', nome: 'Compra para o estoque', grupo: 'fora', exemplos: 'mercadoria que entrou no estoque do sistema (o custo conta quando ela for vendida)' },
  { id: 'retirada_dono', nome: 'Gasto pessoal do dono (não é da loja)', grupo: 'fora', exemplos: 'conta de casa, cabelo, compra pessoal paga com dinheiro do caixa' },
]

export const IDS_CATEGORIA_CONTABIL = CATEGORIAS_CONTABIL.map((c) => c.id) as [CategoriaContabil, ...CategoriaContabil[]]

export const categoriaContabil = (id: string | null | undefined) => CATEGORIAS_CONTABIL.find((c) => c.id === id)
