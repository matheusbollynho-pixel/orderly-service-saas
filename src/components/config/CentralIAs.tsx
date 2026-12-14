// Configurações › IAs: todas as IAs da loja num lugar só, por categoria.
// Cada uma com o que faz, liga/desliga (salva na hora) e quanto foi usada no mês.
// O gasto aparece só em % do limite: o lojista não precisa saber quanto em reais vem no plano.
// Loja sem o plano com IA vê a mesma lista trancada, com o botão do plano (vitrine).
// A IA do aniversário não aparece aqui: a chave dela fica em Mensagens › Aniversário, junto do texto.
import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bot, Cake, Calculator, ChartColumn, FileCheck, Lock, Package, ReceiptText, Sparkles, Star } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { StoreSettings } from '@/hooks/useStoreSettings';
import { CHAVE_IAS_DA_LOJA } from '@/hooks/useIasDaLoja';
import { usePlanFeatures } from '@/hooks/usePlanFeatures';
import { UpgradeModal } from '@/components/UpgradeModal';
import { CATEGORIAS_IA, IAS, iaLigada, type IaId } from '../../../supabase/functions/_shared/iasCatalogo';
import { PLAN_BUDGET_BRL, USD_TO_BRL } from '../../../supabase/functions/_shared/aiUsage';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const ICONE: Record<IaId, typeof Bot> = { atendimento: Bot, aniversario: Cake, financeiro: ChartColumn, contabilidade: Calculator, produto: Package, cotacao: ReceiptText, fiscal: FileCheck };

function Chave({ ligada, onClick, disabled, titulo }: { ligada: boolean; onClick: () => void; disabled?: boolean; titulo: string }) {
  return (
    <button type="button" role="switch" aria-checked={ligada} aria-label={titulo} title={titulo} disabled={disabled} onClick={onClick}
      className={cn('relative h-6 w-11 flex-shrink-0 rounded-full transition-colors disabled:opacity-50', ligada ? 'bg-primary' : 'bg-white/20')}>
      <span className={cn('absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform', ligada ? 'translate-x-5' : 'translate-x-0')} />
    </button>
  );
}

/** Liga/desliga uma IA na hora (ai_enabled para o atendimento, ia_desligadas para as outras) */
function useChavesIa(settings: StoreSettings | null, onAtendimentoMudou?: (ligada: boolean) => void) {
  const qc = useQueryClient();
  const storeId = settings?.id;
  const [desligadas, setDesligadas] = useState<string[] | null>(null);
  const [atendimento, setAtendimento] = useState<boolean | null>(null);
  const [salvando, setSalvando] = useState<IaId | null>(null);
  const loja = { ia_desligadas: desligadas ?? settings?.ia_desligadas ?? [], ai_enabled: atendimento ?? settings?.ai_enabled ?? true };

  const alternar = async (id: IaId) => {
    if (!storeId || salvando) return;
    const ligar = !iaLigada(loja, id);
    setSalvando(id);
    try {
      if (id === 'atendimento') {
        const { error } = await db.from('store_settings').update({ ai_enabled: ligar }).eq('id', storeId);
        if (error) throw error;
        setAtendimento(ligar);
        onAtendimentoMudou?.(ligar);
      } else {
        const novas = ligar ? loja.ia_desligadas.filter((x) => x !== id) : [...new Set([...loja.ia_desligadas, id])];
        const { error } = await db.from('store_settings').update({ ia_desligadas: novas }).eq('id', storeId);
        if (error) throw error;
        setDesligadas(novas);
      }
      qc.invalidateQueries({ queryKey: [CHAVE_IAS_DA_LOJA] });
      toast.success(`${IAS.find((i) => i.id === id)!.nome}: ${ligar ? 'ligada' : 'desligada'}.`);
    } catch (e) {
      toast.error(`Não consegui salvar: ${(e as Error).message}`);
    } finally {
      setSalvando(null);
    }
  };
  return { loja, alternar, salvando };
}

/**
 * Mensagens › Aniversário: a chave da IA fica junto do texto que a loja escreveu
 * (é o mesmo envio; a IA só deixa mais pessoal). Plano sem IA: aparece trancada com "Premium".
 */
export function ChaveAniversarioIa({ settings, bloqueado }: { settings: StoreSettings | null; bloqueado: boolean }) {
  const { loja, alternar, salvando } = useChavesIa(settings);
  const { getRequiredPlan, getUpgradeLink } = usePlanFeatures();
  const [verPlano, setVerPlano] = useState(false);
  const ligada = iaLigada(loja, 'aniversario');
  return (
    <div className="flex items-start gap-3 rounded-lg border border-white/10 bg-black/20 p-3">
      {verPlano && (
        <UpgradeModal feature="IA no aniversário" requiredPlan={getRequiredPlan('ia-atendimento')}
          upgradeLink={getUpgradeLink('ia-atendimento')} onClose={() => setVerPlano(false)} />
      )}
      <Sparkles className={cn('mt-0.5 h-4 w-4 flex-shrink-0', bloqueado || !ligada ? 'text-neutral-500' : 'text-primary')} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-neutral-200">Deixar mais pessoal com IA</p>
        <p className="text-xs text-neutral-500">
          {bloqueado || ligada
            ? 'Usa este texto e só troca o jeito de falar (nome e veículo do cliente). Desconto e prazo ficam iguais ao seu texto.'
            : 'Desligada: vai exatamente o texto acima para todos.'}
        </p>
      </div>
      {bloqueado
        ? <button type="button" onClick={() => setVerPlano(true)} className="flex flex-shrink-0 items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-neutral-400 hover:bg-white/20"><Lock className="h-3 w-3" /> Premium</button>
        : <Chave ligada={ligada} disabled={salvando !== null} onClick={() => alternar('aniversario')} titulo={`${ligada ? 'Desligar' : 'Ligar'} a IA no aniversário`} />}
    </div>
  );
}

export function CentralIAs({ settings, bloqueado, onVerPlano, onAtendimentoMudou, extraAtendimento }: {
  settings: StoreSettings | null;
  /** Plano sem IA: tudo trancado, com o botão do plano */
  bloqueado: boolean;
  onVerPlano: () => void;
  /** O atendimento usa ai_enabled, que a tela de Configurações também guarda no estado dela */
  onAtendimentoMudou: (ligada: boolean) => void;
  /** Ensinar a IA + perfil da loja (ficam dentro do cartão do atendimento) */
  extraAtendimento?: ReactNode;
}) {
  const storeId = settings?.id;
  const { loja, alternar, salvando } = useChavesIa(settings, onAtendimentoMudou);
  // Plano e orçamento vêm da mesma linha de store_settings (a tela pede essas colunas)
  const plano = settings as (StoreSettings & { plan?: string | null; ai_monthly_budget_brl?: number | null; ai_budget_avulso_desde?: string | null }) | null;

  const { data: uso = [] } = useQuery({
    queryKey: ['ia-uso-do-mes', storeId],
    enabled: !!storeId && !bloqueado,
    queryFn: async () => {
      const { data, error } = await db.rpc('ia_uso_do_mes', { p_store_id: storeId });
      if (error) throw error;
      return (data ?? []) as { function_name: string; usos: number; custo_usd: number; desde: string }[];
    },
  });
  const gastoTotal = uso.reduce((s, u) => s + Number(u.custo_usd || 0), 0) * USD_TO_BRL;
  const orcamento = (plano?.ai_monthly_budget_brl != null ? Number(plano.ai_monthly_budget_brl) : null) ?? PLAN_BUDGET_BRL[plano?.plan ?? 'trial'] ?? PLAN_BUDGET_BRL.trial;
  const semLimite = orcamento === Infinity;
  const avulso = !!plano?.ai_budget_avulso_desde && plano?.ai_monthly_budget_brl != null;
  const pct = semLimite || !orcamento ? 0 : Math.min(100, (gastoTotal / orcamento) * 100);
  const pctTxt = pct === 0 ? '0%' : pct < 1 ? 'menos de 1%' : `${Math.floor(pct)}%`;
  const usoDa = (funcoes: string[]) => {
    const linhas = uso.filter((u) => funcoes.includes(u.function_name));
    return { usos: linhas.reduce((s, u) => s + Number(u.usos || 0), 0) };
  };

  return (
    <div className="space-y-4">
      {bloqueado ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 p-5 text-center">
          <div className="rounded-full bg-primary/10 p-3"><Lock className="h-6 w-6 text-primary" /></div>
          <div>
            <p className="text-sm font-semibold text-neutral-200">As IAs são do plano Premium</p>
            <p className="mt-1 max-w-sm text-xs text-neutral-500">Veja abaixo o que cada uma faz pela sua loja. Com o Premium, todas ficam liberadas e você liga só as que quiser.</p>
          </div>
          <Button onClick={onVerPlano} className="gap-1.5"><Star className="h-4 w-4" /> Ver plano Premium</Button>
        </div>
      ) : (
        <div className="space-y-2 rounded-lg border border-white/10 bg-black/20 p-3">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-sm font-medium text-neutral-200">Uso de IA {avulso ? 'do saldo' : 'neste mês'}</p>
            <p className="text-sm tabular-nums text-neutral-200">
              {semLimite ? <span className="text-neutral-500">sem limite</span> : <>{pctTxt} <span className="text-neutral-500">do limite</span></>}
            </p>
          </div>
          {!semLimite && (
            <div className="h-2 overflow-hidden rounded-full bg-white/10">
              <div className={cn('h-full rounded-full', pct >= 90 ? 'bg-red-500' : pct >= 70 ? 'bg-amber-500' : 'bg-primary')} style={{ width: `${pct}%` }} />
            </div>
          )}
          {!semLimite && pct >= 100 && <p className="text-xs text-red-400">O limite acabou: as IAs param até {avulso ? 'o saldo ser renovado' : 'o mês virar'}. Fale com o suporte para liberar mais.</p>}
        </div>
      )}

      {CATEGORIAS_IA.map((cat) => (
        <div key={cat} className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{cat}</p>
          {IAS.filter((ia) => ia.categoria === cat && ia.naCentral !== false).map((ia) => {
            const Icone = ICONE[ia.id];
            const ligada = iaLigada(loja, ia.id);
            const u = usoDa(ia.funcoes);
            return (
              <div key={ia.id} className={cn('rounded-lg border border-white/10 bg-black/20 p-3', bloqueado && 'opacity-80')}>
                <div className="flex items-start gap-3">
                  <Icone className={cn('mt-0.5 h-4 w-4 flex-shrink-0', bloqueado || !ligada ? 'text-neutral-500' : 'text-primary')} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-neutral-200">{ia.nome}</p>
                    <p className="text-xs text-neutral-500">{ia.oQueFaz}</p>
                    {!bloqueado && (
                      <p className="mt-1 text-[11px] text-neutral-500">
                        {ligada
                          ? <>{u.usos > 0 ? `${u.usos} ${u.usos === 1 ? 'uso' : 'usos'} ${avulso ? 'no saldo' : 'este mês'}` : `Sem uso ${avulso ? 'no saldo' : 'este mês'}`}{ia.onde ? ` · fica em ${ia.onde}` : ''}</>
                          : <span className="text-amber-500/90">Desligada. {ia.desligada}</span>}
                      </p>
                    )}
                  </div>
                  {bloqueado
                    ? <span className="flex flex-shrink-0 items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-neutral-400"><Lock className="h-3 w-3" /> Premium</span>
                    : <Chave ligada={ligada} disabled={salvando !== null} onClick={() => alternar(ia.id)} titulo={`${ligada ? 'Desligar' : 'Ligar'} ${ia.nome}`} />}
                </div>
                {ia.id === 'atendimento' && !bloqueado && extraAtendimento && <div className="mt-3 space-y-2">{extraAtendimento}</div>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
