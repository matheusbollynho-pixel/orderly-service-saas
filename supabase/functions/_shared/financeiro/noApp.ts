// Resumos guardados no app (Início › Financeiro) e o aviso sem valores que vai no WhatsApp da loja.
// O celular da loja é usado pela equipe: o aviso não pode ter nenhum número da loja.
import { periodoDoResumo } from './mensagem.ts'
import { mesAnterior } from '../contabilResultado.ts'

export type TipoResumo = 'diario' | 'semanal' | 'mensal'
export type ComoAvisar = 'aviso' | 'completo' | 'nao'

export const COMO_AVISAR: { id: ComoAvisar; nome: string }[] = [
  { id: 'aviso', nome: 'Só avisar que chegou, sem valores (recomendado)' },
  { id: 'completo', nome: 'Mandar o resumo completo, com os valores' },
  { id: 'nao', nome: 'Não avisar no WhatsApp' },
]
export const comoAvisar = (v: unknown): ComoAvisar => (v === 'completo' || v === 'nao' ? v : 'aviso')

const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`

/** Período que o resumo cobre: dia = hoje; semana = a passada; mês = o passado. */
export function periodoDoTipo(tipo: TipoResumo, hoje: string): { ini: string; fim: string; nome: string } {
  if (tipo === 'mensal') return mesAnterior(hoje)
  if (tipo === 'semanal') return { ...periodoDoResumo('semanal', hoje), nome: '' }
  return { ini: hoje, fim: hoje, nome: '' }
}

export function tituloResumo(tipo: TipoResumo, p: { ini: string; fim: string; nome: string }): string {
  if (tipo === 'mensal') return `Resultado de ${p.nome}`
  if (tipo === 'semanal') return `Semana de ${ddmm(p.ini)} a ${ddmm(p.fim)}`
  return `Fechamento do dia ${ddmm(p.ini)}`
}

/** Aviso do WhatsApp: diz só que o resumo chegou e onde ver. Nenhum valor. */
export function avisoSemValores(tipo: TipoResumo, p: { ini: string; fim: string; nome: string }, loja: string): string {
  const oque = tipo === 'mensal' ? `o resultado de ${p.nome} está pronto`
    : tipo === 'semanal' ? `o resumo da semana de ${ddmm(p.ini)} a ${ddmm(p.fim)} está pronto`
    : `o fechamento do dia ${ddmm(p.ini)} está pronto`
  return `📊 *${loja}*: ${oque}.\nVeja no app: Início › Financeiro.`
}
