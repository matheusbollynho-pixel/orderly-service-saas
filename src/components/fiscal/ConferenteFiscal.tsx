// Conferente fiscal: check-up da configuração (Configurações › Nota fiscal) e "Entender o erro" na nota recusada.
// As regras fixas ficam no servidor (supabase/functions/_shared/fiscal/conferente.ts); a IA só lê texto
// (NCM x nome do produto e recusa da SEFAZ fora da tabela). Nada aqui grava dado fiscal sozinho.
import { useState } from 'react';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ChevronRight, HelpCircle, Info, Loader2, ShieldCheck, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RevisarNcmDialog, BotaoConferirNcmIa } from '@/components/estoque/RevisarNcmDialog';
import { chamarFiscal, explicarRejeicao, type AvisoFiscal, type ExplicacaoRejeicao, type NivelAviso } from '@/lib/fiscal';

const ESTILO: Record<NivelAviso, { icone: typeof Info; cor: string; fundo: string }> = {
  erro: { icone: XCircle, cor: 'text-red-500', fundo: 'bg-red-500/10 border-red-500/30' },
  atencao: { icone: AlertTriangle, cor: 'text-amber-600', fundo: 'bg-amber-500/10 border-amber-500/30' },
  info: { icone: Info, cor: 'text-sky-600', fundo: 'bg-sky-500/5 border-sky-500/20' },
  ok: { icone: CheckCircle2, cor: 'text-emerald-600', fundo: 'bg-emerald-500/5 border-emerald-500/20' },
};

// Onde cada aviso se resolve: um bloco da própria tela Configurações › Nota fiscal (ConfigFiscal marca os ids).
const ALVO: Partial<Record<NonNullable<AvisoFiscal['acao']>, { id: string; foco?: boolean }>> = {
  certificado: { id: 'fiscal-certificado' },
  contador: { id: 'fiscal-contador', foco: true },
  configuracao: { id: 'fiscal-impostos' },
};
function irParaBloco(id: string, foco?: boolean) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.classList.add('ring-2', 'ring-primary');
  setTimeout(() => el.classList.remove('ring-2', 'ring-primary'), 2000);
  if (foco) el.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
}

/** Configurações › Nota fiscal: check-up da configuração, do emissor, dos produtos e das notas recusadas. */
export function CheckupFiscal() {
  const [avisos, setAvisos] = useState<AvisoFiscal[] | null>(null);
  const [quando, setQuando] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [revisarAberto, setRevisarAberto] = useState(false);
  const navigate = useNavigate();
  // Clique no aviso leva para onde se resolve. Sem destino (ex.: ambiente de teste, que só o suporte troca) fica só o texto.
  const resolver = (a: AvisoFiscal): (() => void) | null => {
    if (a.acao === 'revisar_ncm') return () => setRevisarAberto(true);
    if (a.acao === 'notas') return () => navigate('/?tela=notas-fiscais&filtro=problema');
    const alvo = a.acao ? ALVO[a.acao] : undefined;
    return alvo ? () => irParaBloco(alvo.id, alvo.foco) : null;
  };
  const fazer = async () => {
    setCarregando(true);
    try {
      const r = await chamarFiscal<{ avisos: AvisoFiscal[]; conferido_em: string }>({ acao: 'checkup' });
      setAvisos(r.avisos); setQuando(r.conferido_em);
    } catch (e) { toast.error((e as Error).message); }
    finally { setCarregando(false); }
  };
  const erros = avisos?.filter((a) => a.nivel === 'erro').length ?? 0;
  const atencao = avisos?.filter((a) => a.nivel === 'atencao').length ?? 0;

  return (
    <div className="rounded-lg border border-border p-3 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold flex items-center gap-1.5"><ShieldCheck className="h-4 w-4" /> Check-up fiscal</p>
          <p className="text-xs text-muted-foreground">Confere regime, alíquotas, emissor, certificado, NCM dos produtos e notas recusadas. Só lê: não muda nada.</p>
        </div>
        <Button type="button" size="sm" onClick={fazer} disabled={carregando} className="shrink-0">
          {carregando ? <Loader2 className="h-4 w-4 animate-spin" /> : avisos ? 'Conferir de novo' : 'Fazer check-up'}
        </Button>
      </div>
      {avisos && (
        <>
          <p className={`text-xs font-medium ${erros ? 'text-red-500' : atencao ? 'text-amber-600' : 'text-emerald-600'}`}>
            {erros ? `${erros} problema${erros > 1 ? 's' : ''} que trava${erros > 1 ? 'm' : ''} a nota` : atencao ? `${atencao} ponto${atencao > 1 ? 's' : ''} para conferir` : 'Tudo certo no que dá para conferir.'}
            {quando && <span className="text-muted-foreground font-normal"> · {new Date(quando).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>}
          </p>
          <ul className="space-y-1.5">
            {avisos.map((a, i) => {
              const E = ESTILO[a.nivel];
              const ir = resolver(a);
              const conteudo = (
                <>
                  <p className={`font-medium flex items-start gap-1.5 ${E.cor}`}>
                    <E.icone className="h-3.5 w-3.5 mt-0.5 shrink-0" /><span className="flex-1">{a.titulo}</span>
                    {ir && <span className="flex items-center shrink-0 text-[11px] font-semibold">Resolver<ChevronRight className="h-3.5 w-3.5" /></span>}
                  </p>
                  {a.detalhe && <p className="text-muted-foreground mt-0.5 ml-5">{a.detalhe}</p>}
                </>
              );
              return (
                <li key={i} className={`rounded-md border text-xs ${E.fundo}`}>
                  {ir ? (
                    <button type="button" onClick={ir} className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      {conteudo}
                    </button>
                  ) : <div className="px-2.5 py-1.5">{conteudo}</div>}
                  {a.acao === 'conferir_ncm_ia' && <div className="px-2.5 pb-1.5 ml-5"><BotaoConferirNcmIa compacto /></div>}
                </li>
              );
            })}
          </ul>
          <p className="text-[10px] text-muted-foreground">
            O check-up usa regra conferida (lei, manual da nota fiscal e a tabela oficial de NCM). Alíquota e regime são decisão da loja:
            na dúvida, confirme com quem cuida do fiscal.
          </p>
        </>
      )}
      <RevisarNcmDialog open={revisarAberto} onClose={() => setRevisarAberto(false)} />
    </div>
  );
}

/** Nota recusada: explica em português o que a SEFAZ disse e o que fazer. */
export function EntenderErroNota({ notaId }: { notaId: string }) {
  const [exp, setExp] = useState<ExplicacaoRejeicao | null>(null);
  const [carregando, setCarregando] = useState(false);
  const pedir = async () => {
    setCarregando(true);
    try { setExp(await explicarRejeicao(notaId)); } catch (e) { toast.error((e as Error).message); }
    finally { setCarregando(false); }
  };
  if (!exp) {
    return (
      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-[11px] gap-1" disabled={carregando} onClick={pedir}>
        {carregando ? <Loader2 className="h-3 w-3 animate-spin" /> : <HelpCircle className="h-3 w-3" />} Entender o erro
      </Button>
    );
  }
  return (
    <div className="rounded-md border border-border bg-background px-2.5 py-2 text-xs space-y-1">
      <p><span className="font-semibold">O que aconteceu: </span>{exp.o_que_aconteceu}</p>
      <p><span className="font-semibold">O que fazer: </span>{exp.o_que_fazer}</p>
      <p className="text-[10px] text-muted-foreground">
        {exp.fonte === 'tabela' ? `Recusa ${exp.codigo} conhecida pelo conferente.`
          : exp.fonte === 'ia' ? `Explicado pela IA a partir da mensagem da SEFAZ${exp.certeza === 'baixa' ? ' (sem certeza: confirme com o suporte)' : ''}.`
            : exp.fonte === 'sistema' ? 'Aviso do próprio sistema, antes de enviar para a SEFAZ.' : 'Sem explicação automática.'}
      </p>
    </div>
  );
}
