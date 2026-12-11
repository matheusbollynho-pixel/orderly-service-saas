// Financeiro no app (Início › Financeiro e Relatórios › "Pergunte ao financeiro").
//  • Resumos: fechamento do dia, semana e resultado do mês que o robô guarda (financeiro_resumos).
//    O WhatsApp da loja recebe só um aviso sem valores; os números ficam aqui.
//  • Conversa: o dono pergunta em português e a IA responde só com os números do sistema.
//    Fica guardada (financeiro_conversa): cada pessoa vê só a sua e pode apagar.
// Só dono e quem tem permissão de Relatórios (o banco também confere).
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Send, Sparkles, Trash2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';
import { usePlanFeatures } from '@/hooks/usePlanFeatures';
import { useIasDaLoja } from '@/hooks/useIasDaLoja';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { TextoWhatsapp } from '@/components/TextoWhatsapp';

interface Fala { role: 'user' | 'assistant'; content: string; erro?: boolean }
interface Resumo { id: string; tipo: string; titulo: string; texto: string; created_at: string }
type Aba = 'resumos' | 'conversa';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const CHAVE = 'financeiro-app';

/** Resposta da IA: mostra **assim** como negrito (caso venha Markdown) e troca "- " no começo da linha por "• ". */
function TextoResposta({ texto }: { texto: string }) {
  const limpo = texto.replace(/^\s*[-*]\s+/gm, '• ').replace(/^#+\s*/gm, '');
  return <>{limpo.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') && p.length > 4
    ? <strong key={i}>{p.slice(2, -2)}</strong> : <span key={i}>{p}</span>))}</>;
}

const SUGESTOES = [
  'Quanto vendi esta semana?',
  'Qual foi o resultado deste mês?',
  'Com o que mais gastei este mês?',
  'Como estou comparado com o mês passado?',
  'O que precisa da minha atenção agora?',
];

const quando = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

async function perguntar(pergunta: string, historico: Fala[]): Promise<string> {
  const { data, error } = await supabase.functions.invoke('financeiro-perguntar', {
    body: { pergunta, historico: historico.filter((f) => !f.erro).slice(-10).map(({ role, content }) => ({ role, content })) },
  });
  if (error) {
    let msg = 'Não consegui responder agora. Tente de novo.';
    try { const j = await (error as { context?: Response }).context?.json(); if (j?.error) msg = j.error; } catch { /* mantém */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return String(data?.resposta ?? '');
}

/** Quantos resumos chegaram depois da última vez que a pessoa abriu a aba Resumos. */
function useNaoVistos(ativo: boolean) {
  const { storeId } = useStore();
  return useQuery({
    queryKey: [CHAVE, 'nao-vistos', storeId],
    enabled: ativo && !!storeId,
    staleTime: 60_000,
    queryFn: async () => {
      const { data: v } = await db.from('financeiro_visto').select('visto_em').maybeSingle();
      let q = db.from('financeiro_resumos').select('id', { count: 'exact', head: true }).eq('store_id', storeId);
      if (v?.visto_em) q = q.gt('created_at', v.visto_em);
      const { count, error } = await q;
      if (error) return 0;
      return count ?? 0;
    },
  });
}

export function PergunteFinanceiro({ className, rotulo = 'pergunte' }: { className?: string; rotulo?: 'pergunte' | 'financeiro' } = {}) {
  const { storeId } = useStore();
  const { canAccess } = usePlanFeatures();
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [aba, setAba] = useState<Aba>(rotulo === 'financeiro' ? 'resumos' : 'conversa');
  const [pendentes, setPendentes] = useState<Fala[]>([]);
  const [texto, setTexto] = useState('');
  const [pensando, setPensando] = useState(false);
  const [abertoId, setAbertoId] = useState<string | null>(null);
  const fim = useRef<HTMLDivElement>(null);
  const liberado = canAccess('ia-atendimento');
  // Loja desligou esta IA em Configurações › IAs: a conversa some (os resumos continuam)
  const iaLigada = useIasDaLoja().ligada('financeiro');
  const temConversa = !liberado || iaLigada;

  const naoVistos = useNaoVistos(rotulo === 'financeiro');

  const resumos = useQuery({
    queryKey: [CHAVE, 'resumos', storeId],
    enabled: aberto && aba === 'resumos' && !!storeId,
    queryFn: async () => {
      const { data, error } = await db.from('financeiro_resumos')
        .select('id, tipo, titulo, texto, created_at').eq('store_id', storeId).order('created_at', { ascending: false }).limit(60);
      if (error) throw error;
      return (data ?? []) as Resumo[];
    },
  });

  const conversa = useQuery({
    queryKey: [CHAVE, 'conversa', storeId],
    enabled: aberto && aba === 'conversa' && liberado && !!storeId,
    queryFn: async () => {
      const { data, error } = await db.from('financeiro_conversa')
        .select('role, content, created_at').eq('store_id', storeId).order('created_at', { ascending: false }).limit(40);
      if (error) throw error;
      return ((data ?? []) as Fala[]).reverse();
    },
  });

  const falas = [...(conversa.data ?? []), ...pendentes];

  // Abriu os resumos: marca como visto (some o número do atalho)
  useEffect(() => {
    if (!aberto || aba !== 'resumos' || !storeId) return;
    (async () => {
      await db.from('financeiro_visto').upsert({ store_id: storeId, visto_em: new Date().toISOString() }, { onConflict: 'user_id' });
      qc.invalidateQueries({ queryKey: [CHAVE, 'nao-vistos', storeId] });
    })();
  }, [aberto, aba, storeId, qc]);

  useEffect(() => { if (resumos.data?.length && !abertoId) setAbertoId(resumos.data[0].id); }, [resumos.data, abertoId]);
  useEffect(() => { if (aba === 'conversa') fim.current?.scrollIntoView({ behavior: 'smooth' }); }, [falas.length, pensando, aba]);

  const enviar = async (p: string) => {
    const pergunta = p.trim();
    if (pergunta.length < 3 || pensando) return;
    const antes = falas;
    setPendentes((x) => [...x, { role: 'user', content: pergunta }]);
    setTexto('');
    setPensando(true);
    try {
      await perguntar(pergunta, antes);
      await conversa.refetch();
      setPendentes((x) => x.filter((f) => f.erro));
    } catch (e) {
      setPendentes((x) => [...x, { role: 'assistant', content: (e as Error).message, erro: true }]);
    } finally {
      setPensando(false);
    }
  };

  const apagarConversa = async () => {
    if (!window.confirm('Apagar a sua conversa com o financeiro? Os resumos não são apagados.')) return;
    await db.from('financeiro_conversa').delete().eq('store_id', storeId);
    setPendentes([]);
    await conversa.refetch();
  };

  const qtdNovos = naoVistos.data ?? 0;
  const abrir = () => { setAba(rotulo === 'financeiro' ? 'resumos' : (temConversa ? 'conversa' : 'resumos')); setAberto(true); };

  return (
    <>
      <Button variant="outline" size="sm" className={cn('h-10 gap-2', className)} onClick={abrir}>
        <Sparkles className="h-4 w-4" /> {rotulo === 'financeiro' ? 'Financeiro' : 'Pergunte ao financeiro'}
        {rotulo === 'financeiro' && qtdNovos > 0 && (
          <span className="ml-1 rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">{qtdNovos}</span>
        )}
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle className="flex items-center gap-2"><Sparkles className="h-4 w-4" /> Financeiro</DialogTitle></DialogHeader>
          <div className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1">
            {(['resumos', 'conversa'] as Aba[]).filter((a) => a === 'resumos' || temConversa).map((a) => (
              <button key={a} type="button" onClick={() => setAba(a)}
                className={cn('h-9 rounded text-sm font-medium', aba === a ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground')}>
                {a === 'resumos' ? 'Resumos' : 'Conversa'}
              </button>
            ))}
          </div>

          {aba === 'resumos' ? (
            <div className="max-h-[60vh] min-h-[8rem] space-y-2 overflow-y-auto pr-1">
              {resumos.isLoading && <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Carregando...</div>}
              {resumos.isError && <p className="text-sm text-red-500">Não consegui carregar os resumos. Tente de novo.</p>}
              {resumos.data && !resumos.data.length && (
                <p className="text-sm text-muted-foreground">
                  Nenhum resumo ainda. Para receber aqui o fechamento do dia, o resumo da semana e o resultado do mês,
                  ligue em Caixa › Contas a pagar › Alertas no WhatsApp.
                </p>
              )}
              {resumos.data?.map((r) => (
                <div key={r.id} className="rounded-md border border-border">
                  <button type="button" onClick={() => setAbertoId(abertoId === r.id ? null : r.id)}
                    className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left">
                    <span className="text-sm font-medium">{r.titulo}</span>
                    <span className="text-xs text-muted-foreground">{quando(r.created_at)}</span>
                  </button>
                  {abertoId === r.id && (
                    <pre className="whitespace-pre-wrap break-words border-t border-border px-3 py-2 font-sans text-sm"><TextoWhatsapp texto={r.texto} /></pre>
                  )}
                </div>
              ))}
            </div>
          ) : !liberado ? (
            <p className="text-sm text-muted-foreground">
              A IA do financeiro é do plano Premium. Ela responde em português perguntas como "quanto vendi esta semana?"
              usando os números do seu caixa, vendas e contas.
            </p>
          ) : (
            <div className="space-y-3">
              <div className="max-h-[55vh] min-h-[8rem] space-y-2 overflow-y-auto pr-1">
                {conversa.isLoading && <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Carregando...</div>}
                {!conversa.isLoading && !falas.length && (
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">Responde só com os números do sistema (hoje, ontem, esta semana, semana passada, este mês e o mês passado).</p>
                    <div className="flex flex-wrap gap-2">
                      {SUGESTOES.map((s) => (
                        <button key={s} type="button" onClick={() => enviar(s)}
                          className="rounded-full border border-border px-3 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {falas.map((f, i) => (
                  <div key={i} className={f.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
                    <div className={`max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${
                      f.role === 'user' ? 'bg-primary text-primary-foreground' : f.erro ? 'bg-red-500/10 text-red-500' : 'bg-muted text-foreground'}`}>
                      {f.role === 'assistant' && !f.erro ? <TextoResposta texto={f.content} /> : f.content}
                    </div>
                  </div>
                ))}
                {pensando && <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Calculando...</div>}
                <div ref={fim} />
              </div>
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); enviar(texto); }}>
                <input value={texto} onChange={(e) => setTexto(e.target.value)} maxLength={500} placeholder="Ex.: quanto entrou no pix este mês?"
                  className="h-10 flex-1 rounded-md border border-input bg-transparent px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" />
                <Button type="submit" size="icon" className="h-10 w-10" disabled={pensando || texto.trim().length < 3}>
                  <Send className="h-4 w-4" />
                </Button>
              </form>
              <div className="flex items-start justify-between gap-2">
                <p className="text-[11px] text-muted-foreground">Responde só com o que foi lançado no sistema. Resultado (vendas − custos − despesas) sai por mês; imposto e balanço são com o contador. Só você vê esta conversa.</p>
                {!!conversa.data?.length && (
                  <button type="button" onClick={apagarConversa} className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground hover:text-red-500">
                    <Trash2 className="h-3 w-3" /> Apagar
                  </button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
