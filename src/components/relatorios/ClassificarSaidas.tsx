// Relatórios › Resultado › "Classificar saídas": lista as saídas do caixa sem categoria de despesa.
// Sugestão: primeiro o que a loja já classificou (banco, contabil_pendentes); o botão "Sugerir com IA"
// pede o resto à IA (contabil-classificar). Nada é gravado sem o dono apertar "Salvar".
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2, Sparkles } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';
import { usePlanFeatures } from '@/hooks/usePlanFeatures';
import { useIasDaLoja } from '@/hooks/useIasDaLoja';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { rotuloPeriodo, type Periodo } from '@/lib/periodo';
import { CATEGORIAS_CONTABIL } from '../../../supabase/functions/_shared/contabilCategorias';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dataBr = (s: string) => { const [, m, d] = s.slice(0, 10).split('-'); return `${d}/${m}`; };

export const CHAVE_CONTABIL = 'contabil';
const NENHUM: Pendente[] = [];

interface Pendente {
  id: string; data: string; descricao: string | null; valor: number; categoria_app: string | null;
  sugestao: string | null; exemplo: string | null; origem: 'historico' | 'ia' | null;
}

const AVISO_IA: Record<string, string> = {
  desligada: 'A IA de contabilidade está desligada em Configurações › IAs.',
  sem_limite: 'O limite de IA deste mês acabou. Escolha à mão ou fale com o suporte.',
  sem_plano: 'A sugestão por IA é do plano Premium. Dá para escolher à mão.',
  falhou: 'A IA não conseguiu sugerir agora. Tente de novo ou escolha à mão.',
  nao_precisou: 'Todas as saídas já têm sugestão pelo que você classificou antes.',
};

/** Caixa de seleção simples (rápida com centenas de linhas) */
export function SelectCategoria({ valor, onChange, disabled }: { valor: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <select value={valor} disabled={disabled} onChange={(e) => onChange(e.target.value)}
      className="h-9 w-full min-w-0 rounded-md border border-border bg-background px-2 text-xs sm:w-56">
      <option value="">— escolher —</option>
      {CATEGORIAS_CONTABIL.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
    </select>
  );
}

export function ClassificarSaidas({ aberto, onClose, periodo }: { aberto: boolean; onClose: () => void; periodo: Periodo }) {
  const { storeId } = useStore();
  const qc = useQueryClient();
  const { canAccess } = usePlanFeatures();
  const iaLigada = useIasDaLoja().ligada('contabilidade');
  const [escolha, setEscolha] = useState<Record<string, string>>({});
  const [origemIa, setOrigemIa] = useState<Set<string>>(new Set());
  const [sugerindo, setSugerindo] = useState(false);
  const [iaRodou, setIaRodou] = useState(false);
  const [avisoIa, setAvisoIa] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const { data, isLoading, isError } = useQuery({
    queryKey: [CHAVE_CONTABIL, 'pendentes', storeId, periodo.ini, periodo.fim],
    enabled: aberto && !!storeId,
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await db.rpc('contabil_pendentes', { p_store_id: storeId, p_ini: periodo.ini, p_fim: periodo.fim });
      if (error) throw error;
      return (data ?? []) as Pendente[];
    },
  });
  const itens = data ?? NENHUM;

  // Ao abrir (ou recarregar a lista): começa com a sugestão do histórico
  useEffect(() => {
    if (!aberto) return;
    setEscolha(Object.fromEntries(itens.filter((p) => p.sugestao).map((p) => [p.id, p.sugestao!])));
    setOrigemIa(new Set());
    setAvisoIa(null);
    setIaRodou(false);
  }, [aberto, itens]);

  const semSugestao = useMemo(() => itens.filter((p) => !escolha[p.id]).length, [itens, escolha]);
  const marcadas = Object.values(escolha).filter(Boolean).length;
  const podeIa = canAccess('ia-atendimento') && iaLigada;

  const sugerirIa = async () => {
    setSugerindo(true);
    setAvisoIa(null);
    try {
      const { data, error } = await supabase.functions.invoke('contabil-classificar', { body: { ini: periodo.ini, fim: periodo.fim } });
      if (error) {
        let msg = 'A IA não respondeu agora. Tente de novo.';
        try { const j = await (error as { context?: Response }).context?.json(); if (j?.error) msg = j.error; } catch { /* mantém */ }
        throw new Error(msg);
      }
      const vindos = (data?.itens ?? []) as Pendente[];
      const novos: Record<string, string> = {};
      const daIa = new Set<string>();
      for (const p of vindos) {
        if (p.origem === 'ia' && p.sugestao && !escolha[p.id]) { novos[p.id] = p.sugestao; daIa.add(p.id); }
      }
      setEscolha((e) => ({ ...novos, ...e }));
      setOrigemIa((s) => new Set([...s, ...daIa]));
      const restou = vindos.filter((p) => !p.sugestao && !escolha[p.id]).length;
      setIaRodou(true);
      if (data?.ia && data.ia !== 'ok') setAvisoIa(AVISO_IA[data.ia] ?? null);
      else setAvisoIa(`A IA sugeriu ${daIa.size}.${restou > 0 ? ` ${restou === 1 ? '1 ficou' : `${restou} ficaram`} sem sugestão porque a descrição não deixa claro: escolha à mão.` : ''}`);
    } catch (e) {
      setAvisoIa((e as Error).message);
    } finally {
      setSugerindo(false);
    }
  };

  const salvar = async () => {
    const lista = Object.entries(escolha).filter(([, c]) => c).map(([id, cat]) => ({ id, cat }));
    if (!lista.length) return;
    setSalvando(true);
    try {
      const { error } = await db.rpc('contabil_classificar', { p_store_id: storeId, p_itens: lista });
      if (error) throw error;
      toast.success(`${lista.length} saída${lista.length > 1 ? 's' : ''} classificada${lista.length > 1 ? 's' : ''}.`);
      await qc.invalidateQueries({ queryKey: [CHAVE_CONTABIL] });
      onClose();
    } catch (e) {
      toast.error((e as Error).message || 'Não consegui salvar.');
    } finally {
      setSalvando(false);
    }
  };

  return (
    <Dialog open={aberto} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto overflow-x-hidden [&>*]:min-w-0">
        <DialogHeader><DialogTitle>Classificar saídas · {rotuloPeriodo(periodo)}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">
          Escolha o tipo de cada saída do caixa. As que se parecem com saídas que você já classificou vêm preenchidas.
          Confira antes de salvar.
        </p>

        {isLoading ? <Skeleton className="h-40 rounded-lg" />
        : isError ? <p className="text-sm text-red-500">Não consegui carregar as saídas.</p>
        : itens.length === 0 ? <p className="rounded-lg border border-border p-4 text-center text-sm text-muted-foreground">Nenhuma saída sem categoria neste período.</p>
        : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {podeIa && !iaRodou && semSugestao > 0 && (
                <Button type="button" variant="outline" size="sm" className="h-9 gap-1" disabled={sugerindo} onClick={sugerirIa}>
                  {sugerindo ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {semSugestao === 1 ? 'Sugerir a que falta com IA' : `Sugerir as ${semSugestao} que faltam com IA`}
                </Button>
              )}
              <span className="text-xs text-muted-foreground">{itens.length} saídas · {marcadas} com categoria</span>
            </div>
            {avisoIa && <p className="text-xs text-muted-foreground">{avisoIa}</p>}

            <ul className="divide-y divide-border/60 rounded-lg border border-border">
              {itens.map((p) => (
                <li key={p.id} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="truncate"><span className="text-muted-foreground">{dataBr(p.data)}</span> · {p.descricao || '(sem descrição)'}</p>
                    <p className="text-xs text-muted-foreground">
                      {brl(Number(p.valor))}
                      {escolha[p.id] && escolha[p.id] === p.sugestao && p.origem === 'historico' && p.exemplo && <> · parecida com "{p.exemplo}"</>}
                      {origemIa.has(p.id) && escolha[p.id] && <> · sugestão da IA</>}
                    </p>
                  </div>
                  <SelectCategoria valor={escolha[p.id] ?? ''} onChange={(v) => setEscolha((e) => ({ ...e, [p.id]: v }))} />
                </li>
              ))}
            </ul>

            <div className="sticky bottom-0 flex justify-end gap-2 bg-background pt-2">
              <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
              <Button type="button" disabled={salvando || marcadas === 0} onClick={salvar}>
                {salvando && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Salvar {marcadas}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
