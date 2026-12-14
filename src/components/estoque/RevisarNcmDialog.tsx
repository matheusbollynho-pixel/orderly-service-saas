import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Check, Loader2, Search, Sparkles, X } from 'lucide-react';
import { MSG_IA, conferirNcmComIa } from '@/lib/fiscal';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

/**
 * Estoque › Revisar NCM. Produtos sem NCM, com código que não existe, ou com código de
 * animal/alimento (capítulos 01 a 21). A sugestão vem dos produtos PARECIDOS da própria loja
 * (função ncm_revisao); nada é inventado e nada é gravado sem o dono clicar.
 */

export interface LinhaRevisaoNcm {
  product_id: string;
  nome: string;
  ncm_atual: string | null;
  ncm_atual_descricao: string | null;
  motivo: 'sem_ncm' | 'nao_existe' | 'nao_combina' | 'ia_nao_combina';
  sugestao: string | null;
  sugestao_descricao: string | null;
  /** Votos dos parecidos da loja (null = a sugestão veio do conferente) */
  votos: number | null;
  exemplo: string | null;
  forte: boolean;
  /** Conferente (IA): o que o produto é e por que o código não combina */
  ia_motivo?: string | null;
}

export const CHAVE_NCM_REVISAO = 'ncm-revisao';

export function useNcmRevisao(ativo: boolean) {
  const { storeId } = useStore();
  return useQuery({
    queryKey: [CHAVE_NCM_REVISAO, storeId],
    enabled: ativo && !!storeId,
    staleTime: 60_000,
    queryFn: async (): Promise<LinhaRevisaoNcm[]> => {
      const { data, error } = await db.rpc('ncm_revisao', { p_store_id: storeId });
      if (error) throw error;
      return (data ?? []) as LinhaRevisaoNcm[];
    },
  });
}

export const formatarNcm = (c: string | null | undefined) =>
  c && c.length === 8 ? `${c.slice(0, 4)}.${c.slice(4, 6)}.${c.slice(6)}` : (c ?? '');

const MOTIVO: Record<LinhaRevisaoNcm['motivo'], string> = {
  sem_ncm: 'sem NCM',
  nao_existe: 'código não existe na tabela oficial',
  nao_combina: 'código de animal/planta/alimento',
  ia_nao_combina: 'o conferente achou que o código é de outra coisa',
};

/** De onde veio a sugestão: produtos parecidos da loja ou o conferente (IA) */
const origemSugestao = (l: LinhaRevisaoNcm) =>
  l.votos ? `usado em ${l.votos} parecido${l.votos > 1 ? 's' : ''} da loja${l.exemplo ? `, ex.: ${l.exemplo}` : ''}` : 'sugerido pelo conferente (IA)';

/**
 * Conferir NCM com IA em lotes (40 por vez) até acabar ou o usuário parar. O resultado entra nesta revisão
 * como "o conferente achou que o código é de outra coisa"; o produto só muda quando o dono clica.
 */
export function useConferirNcmLote() {
  const qc = useQueryClient();
  const [rodando, setRodando] = useState(false);
  const [progresso, setProgresso] = useState<{ feitos: number; faltam: number; nao: number } | null>(null);
  const parar = useRef(false);
  const [parando, setParando] = useState(false);
  const rodar = async () => {
    setRodando(true); setParando(false); parar.current = false;
    let feitos = 0, nao = 0, ok = true;
    try {
      for (let volta = 0; volta < 200; volta++) {
        const r = await conferirNcmComIa();
        if (r.ia !== 'ok' && r.ia !== 'nao_precisou') { toast.error(MSG_IA[r.ia] ?? 'A IA não está disponível.'); ok = false; break; }
        feitos += r.conferidos; nao += r.nao_combina;
        setProgresso({ feitos, faltam: r.faltam, nao });
        if (!r.faltam || !r.conferidos || parar.current) break;
      }
      if (ok && !feitos && !nao) toast.info('Nada para a IA conferir agora: ela só lê produtos que já têm NCM válido. Produto sem NCM precisa do código primeiro.');
      else if (ok) toast.success(nao ? `${nao} produto${nao > 1 ? 's' : ''} com NCM que parece ser de outra coisa. Veja na Revisão de NCM.` : `${feitos} produto${feitos === 1 ? '' : 's'} conferido${feitos === 1 ? '' : 's'}: nenhum NCM estranho.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRodando(false); setParando(false);
      qc.invalidateQueries({ queryKey: [CHAVE_NCM_REVISAO] });
    }
  };
  const pedirParar = () => { parar.current = true; setParando(true); };
  return { rodar, rodando, progresso, parando, pedirParar };
}

export function BotaoConferirNcmIa({ compacto }: { compacto?: boolean }) {
  const { rodar, rodando, progresso, parando, pedirParar } = useConferirNcmLote();
  return (
    <div className="space-y-1">
      <div className="flex gap-1.5">
        <Button type="button" size="sm" variant="outline" className={compacto ? 'h-7 text-xs' : ''} disabled={rodando} onClick={rodar}
          title="A IA lê o nome de cada produto e avisa quando o NCM parece ser de outra coisa. Cada produto é conferido uma vez.">
          {rodando ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 mr-1" />}
          {rodando ? 'Conferindo…' : 'Conferir NCM com IA'}
        </Button>
        {rodando && <Button type="button" size="sm" variant="ghost" className={compacto ? 'h-7 text-xs' : ''} disabled={parando} onClick={pedirParar}>{parando ? 'Parando…' : 'Parar'}</Button>}
      </div>
      {progresso && (
        <p className="text-[11px] text-muted-foreground">
          {progresso.feitos} conferido{progresso.feitos === 1 ? '' : 's'} · {progresso.nao} não combina{progresso.nao === 1 ? '' : 'm'}{progresso.faltam ? ` · faltam ${progresso.faltam}` : ''}
        </p>
      )}
    </div>
  );
}

function useGravarNcm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { ids: string[]; ncm?: string; conferido?: boolean }) => {
      const campos = v.conferido ? { ncm_conferido_em: new Date().toISOString() } : { ncm: v.ncm };
      const { error } = await supabase.from('inventory_products').update(campos as never).in('id', v.ids);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [CHAVE_NCM_REVISAO] });
      qc.invalidateQueries({ queryKey: ['inventory-products'] });
    },
    onError: (e: Error) => toast.error(`Não salvou: ${e.message}`),
  });
}

export function RevisarNcmDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: linhas = [], isLoading, error } = useNcmRevisao(open);
  const gravar = useGravarNcm();
  const [aba, setAba] = useState<'sugestao' | 'sem'>('sugestao');
  const [desmarcados, setDesmarcados] = useState<Set<string>>(new Set());
  const [buscandoPara, setBuscandoPara] = useState<LinhaRevisaoNcm | null>(null);

  const grupos = useMemo(() => {
    const m = new Map<string, LinhaRevisaoNcm[]>();
    for (const l of linhas) if (l.sugestao) m.set(l.sugestao, [...(m.get(l.sugestao) ?? []), l]);
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [linhas]);
  const semSugestao = useMemo(() => linhas.filter((l) => !l.sugestao), [linhas]);
  const comSugestao = linhas.length - semSugestao.length;

  const alternar = (id: string) => setDesmarcados((s) => {
    const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n;
  });

  const usarNoGrupo = (codigo: string, itens: LinhaRevisaoNcm[]) => {
    const ids = itens.filter((l) => !desmarcados.has(l.product_id)).map((l) => l.product_id);
    if (!ids.length) return;
    gravar.mutate({ ids, ncm: codigo }, {
      onSuccess: () => toast.success(`NCM ${formatarNcm(codigo)} gravado em ${ids.length} produto${ids.length > 1 ? 's' : ''}`),
    });
  };
  const estaCerto = (l: LinhaRevisaoNcm) =>
    gravar.mutate({ ids: [l.product_id], conferido: true }, { onSuccess: () => toast.success('Marcado como conferido') });

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto overflow-x-hidden [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>Revisar NCM{linhas.length ? ` · ${linhas.length} produtos` : ''}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">
          O NCM é o código fiscal que vai na nota. Aqui aparecem os produtos sem NCM ou com um código que
          não é de peça/acessório (ex.: 0102.39.19 é "bovinos vivos"). A sugestão é o código que os
          <b> produtos parecidos da sua loja</b> já usam. Se a loja errou num grupo inteiro, a sugestão
          repete o erro: leia a descrição oficial antes de usar. Na dúvida, confirme com quem cuida do fiscal.
          O <b>conferente (IA)</b> também lê o nome de cada produto e avisa quando o código parece ser de outra
          coisa (ex.: tanque com o código de pneu).
        </p>
        <BotaoConferirNcmIa />

        {isLoading ? (
          <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : error ? (
          <p className="text-sm text-destructive py-6 text-center">Não carregou a revisão: {(error as Error).message}</p>
        ) : linhas.length === 0 ? (
          <p className="text-sm text-muted-foreground py-10 text-center">Tudo certo: nenhum produto ativo com NCM vazio ou estranho.</p>
        ) : (
          <>
            <div className="flex gap-1.5">
              <Button size="sm" variant={aba === 'sugestao' ? 'default' : 'outline'} onClick={() => setAba('sugestao')}>
                Com sugestão ({comSugestao})
              </Button>
              <Button size="sm" variant={aba === 'sem' ? 'default' : 'outline'} onClick={() => setAba('sem')}>
                Sem sugestão ({semSugestao.length})
              </Button>
            </div>

            {aba === 'sugestao' ? (
              grupos.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">Nenhum produto com sugestão.</p>
              ) : (
                <div className="space-y-3">
                  {grupos.map(([codigo, itens]) => {
                    const marcados = itens.filter((l) => !desmarcados.has(l.product_id)).length;
                    return (
                      <div key={codigo} className="rounded-lg border border-border/60 p-3 space-y-2">
                        <div className="flex items-start gap-3">
                          <div className="flex-1 min-w-0">
                            <p className="font-mono font-semibold">{formatarNcm(codigo)}</p>
                            <p className="text-xs text-muted-foreground">{itens[0].sugestao_descricao ?? 'Descrição não encontrada'}</p>
                          </div>
                          <Button size="sm" className="shrink-0" disabled={!marcados || gravar.isPending} onClick={() => usarNoGrupo(codigo, itens)}>
                            <Check className="h-4 w-4 mr-1" /> Usar em {marcados} produto{marcados === 1 ? '' : 's'}
                          </Button>
                        </div>
                        <ul className="space-y-1">
                          {itens.map((l) => (
                            <li key={l.product_id} className="flex items-start gap-2 text-sm">
                              <Checkbox
                                className="mt-0.5"
                                checked={!desmarcados.has(l.product_id)}
                                onCheckedChange={() => alternar(l.product_id)}
                              />
                              <div className="flex-1 min-w-0">
                                <p className="truncate">{l.nome}</p>
                                <p className="text-[11px] text-muted-foreground">
                                  Hoje: {l.ncm_atual ? formatarNcm(l.ncm_atual) : 'vazio'} ({MOTIVO[l.motivo]})
                                  {' · '}{origemSugestao(l)}
                                </p>
                                {l.ia_motivo && <p className="text-[11px] text-amber-600">Conferente: {l.ia_motivo}</p>}
                              </div>
                              <AcoesLinha l={l} onBuscar={() => setBuscandoPara(l)} onCerto={() => estaCerto(l)} ocupado={gravar.isPending} />
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )
            ) : semSugestao.length === 0 ? (
              <p className="text-sm text-muted-foreground py-6 text-center">Todos têm sugestão.</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {semSugestao.map((l) => (
                  <li key={l.product_id} className="flex items-start gap-2 py-2 text-sm">
                    <div className="flex-1 min-w-0">
                      <p className="truncate">{l.nome}</p>
                      <p className="text-[11px] text-muted-foreground">
                        Hoje: {l.ncm_atual ? formatarNcm(l.ncm_atual) : 'vazio'} ({MOTIVO[l.motivo]})
                      </p>
                      {l.ia_motivo && <p className="text-[11px] text-amber-600">Conferente: {l.ia_motivo}</p>}
                    </div>
                    <AcoesLinha l={l} onBuscar={() => setBuscandoPara(l)} onCerto={() => estaCerto(l)} ocupado={gravar.isPending} />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        <BuscarNcmDialog
          produto={buscandoPara}
          onClose={() => setBuscandoPara(null)}
          onEscolher={(codigo) => {
            const l = buscandoPara;
            if (!l) return;
            gravar.mutate({ ids: [l.product_id], ncm: codigo }, {
              onSuccess: () => { toast.success(`NCM ${formatarNcm(codigo)} gravado`); setBuscandoPara(null); },
            });
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function AcoesLinha({ l, onBuscar, onCerto, ocupado }: { l: LinhaRevisaoNcm; onBuscar: () => void; onCerto: () => void; ocupado: boolean }) {
  return (
    <div className="flex gap-1 shrink-0">
      <Button size="sm" variant="outline" className="h-7 text-xs px-2" onClick={onBuscar} disabled={ocupado}>
        <Search className="h-3 w-3 mr-1" /> Escolher
      </Button>
      {(l.motivo === 'nao_combina' || l.motivo === 'ia_nao_combina') && (
        <Button
          size="sm" variant="ghost" className="h-7 text-xs px-2" disabled={ocupado} onClick={onCerto}
          title={`O código atual é: ${l.ncm_atual_descricao ?? ''}. Clique se ele estiver certo para este produto.`}
        >
          Está certo
        </Button>
      )}
    </div>
  );
}

/** Busca na tabela NCM oficial por palavras ("grampo", "tapete borracha") ou pelo começo do código. */
export function BuscarNcmDialog({ produto, onClose, onEscolher }: {
  produto: { nome: string } | null; onClose: () => void; onEscolher: (codigo: string) => void;
}) {
  const [texto, setTexto] = useState('');
  const [termo, setTermo] = useState('');
  useEffect(() => { if (produto) { setTexto(''); setTermo(''); } }, [produto]);
  useEffect(() => { const t = setTimeout(() => setTermo(texto.trim()), 350); return () => clearTimeout(t); }, [texto]);

  const { data: achados = [], isFetching } = useQuery({
    queryKey: ['ncm-buscar', termo],
    enabled: termo.length >= 3,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<{ codigo: string; descricao_completa: string }[]> => {
      const { data, error } = await db.rpc('ncm_buscar', { p_texto: termo });
      if (error) throw error;
      return data ?? [];
    },
  });

  return (
    <Dialog open={!!produto} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto overflow-x-hidden [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>Escolher NCM</DialogTitle>
        </DialogHeader>
        {produto && <p className="text-sm -mt-2 truncate">{produto.nome}</p>}
        <div className="relative">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            autoFocus className="pl-8 pr-8" value={texto} onChange={(e) => setTexto(e.target.value)}
            placeholder='Palavras da descrição oficial (ex.: "carroçarias", "tapetes") ou o código (ex.: 8708)'
          />
          {texto && (
            <button type="button" className="absolute right-2 top-2.5" onClick={() => setTexto('')} aria-label="Limpar">
              <X className="h-4 w-4 text-muted-foreground" />
            </button>
          )}
        </div>
        <p className="text-[11px] text-muted-foreground">
          A tabela é a oficial da Receita (Siscomex). Ela usa nomes técnicos: peça de carro costuma estar em
          "partes e acessórios dos veículos" (8708).
        </p>
        {termo.length < 3 ? null : isFetching ? (
          <div className="py-6 flex justify-center"><Loader2 className="h-4 w-4 animate-spin" /></div>
        ) : achados.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">Nada encontrado. Tente outra palavra ou os 4 primeiros números.</p>
        ) : (
          <ul className="divide-y divide-border/60">
            {achados.map((a) => (
              <li key={a.codigo}>
                <button
                  type="button"
                  className={cn('w-full text-left py-2 px-1 rounded hover:bg-muted/50')}
                  onClick={() => onEscolher(a.codigo)}
                >
                  <span className="font-mono font-semibold text-sm">{formatarNcm(a.codigo)}</span>
                  <span className="block text-xs text-muted-foreground">{a.descricao_completa}</span>
                </button>
              </li>
            ))}
            {achados.length === 30 && <li className="text-[11px] text-muted-foreground py-2">Mostrando os 30 primeiros. Escreva mais palavras para filtrar.</li>}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Aviso antes de emitir a nota da venda/OS: produtos desta venda que estão na revisão de NCM
 * (sem NCM = sai com o NCM padrão da loja; código de animal/alimento; ou o conferente (IA) achou que o código
 * é de outra coisa). A IA só roda no botão "Conferir com IA" (para não gastar à toa); produto já conferido não
 * vai de novo para a IA. Não trava a emissão:
 * o funcionário pode corrigir ali mesmo ("Usar" a sugestão / "Escolher") ou emitir como está.
 */
// Primeiro nível da descrição oficial ("Animais vivos da espécie bovina"), cortado se for enorme
const resumo = (d: string | null) => { const p = (d ?? '').split(' › ')[0]; return p.length > 70 ? `${p.slice(0, 70)}…` : p; };

export function AvisoNcmDaVenda({ balcaoOrderId, orderId, ncmPadrao }: { balcaoOrderId?: string; orderId?: string; ncmPadrao?: string | null }) {
  const idRef = balcaoOrderId ?? orderId;
  const { data: revisao = [] } = useNcmRevisao(!!idRef);
  const { data: idsDaVenda = [] } = useQuery({
    queryKey: ['ncm-itens-venda', idRef],
    enabled: !!idRef,
    queryFn: async (): Promise<string[]> => {
      const { data, error } = await db.from(balcaoOrderId ? 'balcao_items' : 'materials')
        .select('product_id, is_service').eq('order_id', idRef);
      if (error) throw error;
      return ((data ?? []) as { product_id: string | null; is_service?: boolean | null }[])
        .filter((i) => i.product_id && !i.is_service).map((i) => i.product_id as string);
    },
  });
  // Conferente (IA), só no clique: confere os produtos desta venda ainda não conferidos (cada produto uma vez só)
  const qc = useQueryClient();
  const [conferindo, setConferindo] = useState(false);
  const [resultadoIa, setResultadoIa] = useState<string | null>(null);
  const conferirComIa = async () => {
    setConferindo(true);
    try {
      const r = await conferirNcmComIa([...new Set(idsDaVenda)]);
      if (r.ia !== 'ok' && r.ia !== 'nao_precisou') { toast.error(MSG_IA[r.ia] ?? 'A IA não está disponível.'); return; }
      if (r.nao_combina > 0) qc.invalidateQueries({ queryKey: [CHAVE_NCM_REVISAO] });
      setResultadoIa(r.ia === 'nao_precisou' ? 'Nada para conferir: os produtos desta venda já foram conferidos ou ainda estão sem NCM.'
        : r.nao_combina ? `${r.nao_combina} produto${r.nao_combina > 1 ? 's' : ''} com NCM que parece ser de outra coisa (veja acima).`
        : `${r.conferidos} produto${r.conferidos > 1 ? 's' : ''} conferido${r.conferidos > 1 ? 's' : ''}: NCM combina.`);
    } catch (e) { toast.error((e as Error).message); }
    finally { setConferindo(false); }
  };
  const botaoIa = idsDaVenda.length > 0 && (
    <div className="flex items-center gap-2">
      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-[11px] gap-1" disabled={conferindo} onClick={conferirComIa}
        title="A IA lê o nome dos produtos desta venda e avisa se o NCM parece ser de outra coisa. Produto já conferido não gasta IA.">
        {conferindo ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />} Conferir NCM com IA
      </Button>
      {resultadoIa && <span className="text-[11px] text-muted-foreground">{resultadoIa}</span>}
    </div>
  );
  const gravar = useGravarNcm();
  const [buscandoPara, setBuscandoPara] = useState<LinhaRevisaoNcm | null>(null);
  const problemas = useMemo(() => {
    const ids = new Set(idsDaVenda);
    return revisao.filter((l) => ids.has(l.product_id));
  }, [revisao, idsDaVenda]);
  if (!problemas.length) return botaoIa || null;

  const padrao = (ncmPadrao ?? '').replace(/\D/g, '');
  const comoSai = (l: LinhaRevisaoNcm) =>
    l.motivo === 'sem_ncm'
      ? (padrao.length === 8 && !/^0+$/.test(padrao) ? `sem NCM, vai sair com o padrão da loja (${formatarNcm(padrao)})` : 'sem NCM, vai sair 0000.00.00')
      : `${formatarNcm(l.ncm_atual)} = ${resumo(l.ncm_atual_descricao) || MOTIVO[l.motivo]}`;
  const usar = (l: LinhaRevisaoNcm, codigo: string) =>
    gravar.mutate({ ids: [l.product_id], ncm: codigo }, {
      onSuccess: () => { toast.success(`NCM ${formatarNcm(codigo)} gravado em ${l.nome}`); setBuscandoPara(null); },
    });

  return (
    <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 space-y-1.5">
      <p className="text-xs font-semibold text-amber-600 flex items-center gap-1">
        <AlertTriangle className="h-3.5 w-3.5" /> NCM a conferir em {problemas.length} produto{problemas.length > 1 ? 's' : ''} desta nota
      </p>
      <ul className="space-y-1.5">
        {problemas.map((l) => (
          <li key={l.product_id} className="text-xs">
            <p className="font-medium truncate">{l.nome}</p>
            <p className="text-[11px] text-muted-foreground">Hoje: {comoSai(l)}</p>
            {l.ia_motivo && <p className="text-[11px] text-amber-600">Conferente: {l.ia_motivo}</p>}
            <div className="flex flex-wrap gap-1 mt-1">
              {l.sugestao && (
                <Button
                  type="button" size="sm" variant="outline" className="h-7 text-[11px] px-2" disabled={gravar.isPending}
                  title={l.sugestao_descricao ?? ''} onClick={() => usar(l, l.sugestao!)}
                >
                  <Check className="h-3 w-3 mr-1" /> Usar {formatarNcm(l.sugestao)}
                </Button>
              )}
              <Button type="button" size="sm" variant="outline" className="h-7 text-[11px] px-2" disabled={gravar.isPending} onClick={() => setBuscandoPara(l)}>
                <Search className="h-3 w-3 mr-1" /> Escolher
              </Button>
              {(l.motivo === 'nao_combina' || l.motivo === 'ia_nao_combina') && (
                <Button type="button" size="sm" variant="ghost" className="h-7 text-[11px] px-2" disabled={gravar.isPending}
                  title={`O código atual é: ${l.ncm_atual_descricao ?? ''}. Clique se ele estiver certo para este produto.`}
                  onClick={() => gravar.mutate({ ids: [l.product_id], conferido: true }, { onSuccess: () => toast.success('Marcado como conferido') })}>
                  Está certo
                </Button>
              )}
            </div>
            {l.sugestao && (
              <p className="text-[10px] text-muted-foreground mt-0.5">
                {formatarNcm(l.sugestao)}: {(l.sugestao_descricao ?? '').split(' › ').slice(-2).join(' › ')} ({origemSugestao(l)})
              </p>
            )}
          </li>
        ))}
      </ul>
      <p className="text-[10px] text-muted-foreground">Se estiver certo como está, pode emitir normalmente.</p>
      {botaoIa}
      <BuscarNcmDialog produto={buscandoPara} onClose={() => setBuscandoPara(null)} onEscolher={(c) => buscandoPara && usar(buscandoPara, c)} />
    </div>
  );
}
