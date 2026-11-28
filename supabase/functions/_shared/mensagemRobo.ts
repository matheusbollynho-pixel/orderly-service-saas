// Mensagem que vem de outro robô (resposta automática de outra empresa, aviso de canal não
// monitorado...). O Max não responde, senão os dois robôs ficam conversando entre si.
// Sem nada de Deno: roda no servidor e nos testes.

const PADRAO_MSG_AUTOMATICA = new RegExp([
  'mensagem\\s+autom[aá]tica',
  'resposta\\s+autom[aá]tica',
  'n[aã]o\\s+responda\\s+(a\\s+)?(esta|essa)\\s+mensagem',
  'n[uú]mero\\s+n[aã]o\\s+monitorado',
  // "fora do horário de atendimento/funcionamento/expediente", "fora do nosso horário de..."
  'fora\\s+do\\s+(nosso\\s+)?hor[aá]rio\\s+(de\\s+)?(atendimento|funcionamento|expediente|comercial)',
  'nosso\\s+atendimento\\s+est[aá]\\s+fora',
  'sua\\s+mensagem\\s+foi\\s+recebida',
  'em\\s+breve\\s+(retornaremos|responderemos|entraremos\\s+em\\s+contato)',
  'canal\\s+(é\\s+|e\\s+)?autom[aá]tico',
  'n[aã]o\\s+(é\\s+|e\\s+)?interativo',
  'this\\s+is\\s+an\\s+automated\\s+(message|reply)',
  'automated\\s+reply',
  'away\\s+message',
  // robôs de banco/financeira que entram no WhatsApp da loja
  'este\\s+n[uú]mero\\s+(é\\s+|e\\s+)?oficial',
  'usado\\s+exclusivamente\\s+para',
  'digite\\s+o\\s+seu\\s+(cpf|cnpj)',
].join('|'), 'i');

export function pareceMensagemAutomatica(texto: string | null | undefined): boolean {
  return PADRAO_MSG_AUTOMATICA.test(texto ?? '');
}

const normaliza = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** O mesmo texto longo chegando de novo, igualzinho, é robô (gente escreve diferente da segunda vez).
 *  Só conta texto com 40+ letras: "oi", "ok", "bom dia" repetidos são de gente. */
export function repeticaoDeRobo(texto: string | null | undefined, historico: { role: string; text: string }[] | null | undefined): boolean {
  const t = normaliza(texto ?? '');
  if (t.length < 40) return false;
  return (historico ?? []).filter((h) => h.role === 'user').slice(-4).some((h) => normaliza(h.text ?? '') === t);
}
