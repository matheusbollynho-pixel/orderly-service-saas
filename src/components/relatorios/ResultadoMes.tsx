// Relatórios › Resultado: quanto sobrou no período (DRE simples), pelo que foi lançado no sistema.
// Vendas (mesma conta do Resumo + o que foi lançado à mão no caixa) − custo das peças − despesas = resultado.
// As despesas vêm das saídas do caixa por categoria (cash_flow.categoria_contabil) e das contas pagas.
// Retirada, gasto pessoal do dono e compra para o estoque ficam fora do resultado.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, ChevronDown, Eye, EyeOff, ListChecks } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';
import { buscarTodas } from '@/lib/buscarTodas';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { problemaNoPeriodo, rotuloPeriodo, type Periodo } from '@/lib/periodo';
import { BarraPeriodo, usePeriodo } from './BarraPeriodo';
import { CHAVE_CONTABIL, ClassificarSaidas, SelectCategoria } from './ClassificarSaidas';
import { PergunteFinanceiro } from './PergunteFinanceiro';
import { calcularResultado, type DadosDre } from '../../../supabase/functions/_shared/contabilResultado';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dataBr = (s: string) => { const [, m, d] = s.slice(0, 10).split('-'); return `${d}/${m}`; };

type Dre = DadosDre;

interface Saida { id: string; date: string; description: string | null; amount: number; category: string | null; categoria_contabil: string | null }

/** Saídas de uma categoria no período, com troca de categoria ali mesmo */
function ListaCategoria({ cat, periodo, valor }: { cat: string; periodo: Periodo; valor: (n: number) => string }) {
  const { storeId } = useStore();
  const qc = useQueryClient();
  const [gravando, setGravando] = useState<string | null>(null);
  const { data = [], isLoading } = useQuery({
    queryKey: [CHAVE_CONTABIL, 'lista', storeId, periodo.ini, periodo.fim],
    enabled: !!storeId,
    staleTime: 60_000,
    queryFn: () => buscarTodas<Saida>((de, ate) => db.from('cash_flow')
      .select('id, date, description, amount, category, categoria_contabil')
      .eq('store_id', storeId).eq('type', 'saida').is('estorno_de', null).is('estornado_em', null)
      .gte('date', periodo.ini).lte('date', periodo.fim)
      .order('date', { ascending: false }).order('id', { ascending: true }).range(de, ate)),
  });
  // Mesma regra do banco: vale sem categoria conta como funcionários
  const daCat = data.filter((s) => (s.categoria_contabil ?? (s.category === 'Vale' ? 'pessoal' : null)) === cat);

  const trocar = async (s: Saida, nova: string) => {
    setGravando(s.id);
    try {
      const { error } = await db.rpc('contabil_classificar', { p_store_id: storeId, p_itens: [{ id: s.id, cat: nova }] });
      if (error) throw error;
      await qc.invalidateQueries({ queryKey: [CHAVE_CONTABIL] });
    } catch (e) {
      toast.error((e as Error).message || 'Não consegui trocar.');
    } finally {
      setGravando(null);
    }
  };

  if (isLoading) return <Skeleton className="h-12 rounded-lg" />;
  if (daCat.length === 0) return <p className="text-xs text-muted-foreground">Só contas pagas (em Contas a pagar) nesta categoria.</p>;
  return (
    <ul className="mt-1 divide-y divide-border/50 rounded-lg border border-border/60">
      {daCat.map((s) => (
        <li key={s.id} className="flex flex-col gap-1 px-2 py-1.5 text-xs sm:flex-row sm:items-center">
          <span className="min-w-0 flex-1 truncate"><span className="text-muted-foreground">{dataBr(s.date)}</span> · {s.description || '(sem descrição)'} · {valor(Number(s.amount))}</span>
          {s.categoria_contabil ? (
            <SelectCategoria valor={s.categoria_contabil} disabled={gravando === s.id} onChange={(v) => trocar(s, v)} />
          ) : <span className="text-muted-foreground">vale (automático)</span>}
        </li>
      ))}
    </ul>
  );
}

export default function ResultadoMes() {
  const { storeId } = useStore();
  const per = usePeriodo('mes');
  const { atual } = per.escolhido;
  const [oculto, setOculto] = useState(true);
  const [classificar, setClassificar] = useState(false);
  const [aberta, setAberta] = useState<string | null>(null);
  const v = (n: number) => (oculto ? 'R$ ••••' : brl(n));
  const problema = problemaNoPeriodo(atual);

  const { data: d, isLoading, isError, error, refetch } = useQuery({
    queryKey: [CHAVE_CONTABIL, 'dre', storeId, atual.ini, atual.fim],
    enabled: !!storeId && !problema,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await db.rpc('contabil_dre', { p_store_id: storeId, p_ini: atual.ini, p_fim: atual.fim });
      if (error) throw error;
      return data as Dre;
    },
  });

  const Linha = ({ nome, valor, tom, forte, sub, cat }: { nome: string; valor: number; tom?: string; forte?: boolean; sub?: string; cat?: string }) => (
    <div>
      <div className="flex items-center justify-between gap-2">
        {cat ? (
          <button type="button" onClick={() => setAberta((a) => (a === cat ? null : cat))}
            className="flex min-w-0 items-center gap-1 text-left text-muted-foreground underline decoration-dotted underline-offset-2 hover:opacity-80">
            <span className="truncate">{nome}</span>
            <ChevronDown className={cn('h-3 w-3 shrink-0 transition-transform', aberta === cat && 'rotate-180')} />
          </button>
        ) : <span className={cn('text-muted-foreground', forte && 'font-semibold text-foreground')}>{nome}</span>}
        <span className={cn('shrink-0 tabular-nums', forte && 'font-semibold', tom)}>{v(valor)}</span>
      </div>
      {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
      {cat && aberta === cat && <ListaCategoria cat={cat} periodo={atual} valor={v} />}
    </div>
  );
  const Bloco = ({ titulo, children }: { titulo: string; children: React.ReactNode }) => (
    <div className="rounded-xl border border-border bg-card p-4">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{titulo}</p>
      <div className="space-y-1.5 text-sm">{children}</div>
    </div>
  );

  let conteudo: React.ReactNode;
  if (problema) conteudo = <p className="rounded-xl border border-border p-4 text-center text-sm text-muted-foreground">{problema}</p>;
  else if (isLoading) conteudo = <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>;
  else if (isError || !d) conteudo = (
    <div className="space-y-2 rounded-xl border border-border p-4 text-sm">
      <p>Não consegui calcular o resultado.</p>
      {error instanceof Error && <p className="text-xs text-muted-foreground">{error.message}</p>}
      <Button variant="outline" onClick={() => refetch()}>Tentar de novo</Button>
    </div>
  );
  else {
    const x = calcularResultado(d);
    const { vendas, receita, custoEstoque, pecasCompradas, bruto, despesas, semCategoria: semCat, totalDespesas, resultado } = x;
    const subContas = (l: { qtdContas: number }) =>
      l.qtdContas > 0 ? `inclui ${l.qtdContas} conta${l.qtdContas > 1 ? 's' : ''} paga${l.qtdContas > 1 ? 's' : ''} em Contas a pagar` : undefined;
    const fora = x.fora.map((f) => ({ ...f, cat: f.id === 'retiradas' ? undefined : f.id }));

    conteudo = (
      <>
        {semCat.qtd > 0 && (
          <div className="flex flex-col gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm sm:flex-row sm:items-center">
            <p className="flex flex-1 items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
              <span>{semCat.qtd} saída{semCat.qtd > 1 ? 's' : ''} sem categoria ({v(semCat.valor)}). Elas entram como despesa, mas sem dizer de quê.</span>
            </p>
            <Button size="sm" className="h-9 gap-1" onClick={() => setClassificar(true)}><ListChecks className="h-4 w-4" /> Classificar</Button>
          </div>
        )}

        <Bloco titulo="Vendas">
          <Linha nome={`${vendas.osQtd} OS entregue${vendas.osQtd === 1 ? '' : 's'}`} valor={vendas.os} />
          {vendas.notasQtd > 0 && <Linha nome={`${vendas.notasQtd} nota${vendas.notasQtd === 1 ? '' : 's'} do balcão`} valor={vendas.notas} />}
          {vendas.devolucoesQtd > 0 && <Linha nome="Devoluções" valor={-vendas.devolucoes} tom="text-red-500" />}
          {vendas.lancadoAMao > 0 && <Linha nome="Lançado à mão no caixa" valor={vendas.lancadoAMao} sub="Vendas lançadas direto no Caixa. Se alguma não for venda (empréstimo, dinheiro do dono), ela aumenta o resultado sem ser." />}
          <div className="my-1 border-t border-border/60" />
          <Linha nome="Total vendido" valor={receita} forte />
        </Bloco>

        <Bloco titulo="Custo do que foi vendido">
          {custoEstoque > 0 && (
            <Linha nome="Peças vendidas do estoque (custo)" valor={-custoEstoque}
              sub={x.pecasSemCusto.produtos > 0 ? `${x.pecasSemCusto.produtos} produto${x.pecasSemCusto.produtos > 1 ? 's' : ''} vendido${x.pecasSemCusto.produtos > 1 ? 's' : ''} sem custo no cadastro (${v(x.pecasSemCusto.valorVenda)} de venda): o custo deles não entrou.` : undefined} />
          )}
          {(pecasCompradas.valor > 0 || custoEstoque <= 0) && (
            <Linha nome={pecasCompradas.nome} valor={-pecasCompradas.valor} cat={pecasCompradas.valor > 0 ? 'pecas_servico' : undefined} sub={subContas(pecasCompradas)} />
          )}
          <div className="my-1 border-t border-border/60" />
          <Linha nome="Sobra depois do custo" valor={bruto} forte />
        </Bloco>

        <Bloco titulo="Despesas da loja">
          {despesas.length === 0 && semCat.valor <= 0 && <p className="text-xs text-muted-foreground">Nenhuma despesa lançada no período.</p>}
          {despesas.map((l) => <Linha key={l.id} nome={l.nome} valor={-l.valor} cat={l.id} sub={subContas(l)} />)}
          {semCat.valor > 0 && <Linha nome="Sem categoria" valor={-semCat.valor} tom="text-amber-500" />}
          <div className="my-1 border-t border-border/60" />
          <Linha nome="Total de despesas" valor={-totalDespesas} forte />
        </Bloco>

        <div className={cn('rounded-xl border p-4', resultado >= 0 ? 'border-green-500/40 bg-green-500/5' : 'border-red-500/40 bg-red-500/5')}>
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Resultado · {rotuloPeriodo(atual)}</p>
            <p className={cn('font-display text-2xl font-bold tabular-nums', resultado >= 0 ? 'text-green-500' : 'text-red-500')}>{v(resultado)}</p>
          </div>
          {!oculto && receita > 0 && (
            <p className="text-xs text-muted-foreground">
              {resultado >= 0 ? `Sobraram ${Math.round((resultado / receita) * 100)}% do que foi vendido.` : 'As despesas e custos passaram do que foi vendido.'}
            </p>
          )}
        </div>

        {fora.length > 0 && (
          <Bloco titulo="Fora do resultado">
            {fora.map((f) => <Linha key={f.nome} nome={f.nome} valor={f.valor} cat={f.cat} />)}
            <p className="text-[11px] text-muted-foreground">Não é gasto da loja: dinheiro que os donos tiraram ou mercadoria que foi para o estoque (o custo dela conta quando for vendida).</p>
          </Bloco>
        )}

        <p className="text-[11px] text-muted-foreground">
          Conta feita com o que foi lançado no sistema. Gasto pago fora do caixa (por exemplo, aluguel pago no Pix pessoal) não aparece:
          lance como saída no Caixa ou em Contas a pagar. É uma conta para acompanhar a loja, não substitui o contador.
        </p>
      </>
    );
  }

  return (
    <div className="space-y-3">
      <BarraPeriodo p={per} />
      <div className="flex flex-wrap justify-end gap-2">
        <PergunteFinanceiro />
        <Button variant="outline" size="sm" className="h-10 gap-2" onClick={() => setClassificar(true)}><ListChecks className="h-4 w-4" /> Classificar saídas</Button>
        <Button variant="ghost" size="sm" className="h-10 gap-2" onClick={() => setOculto((o) => !o)}>
          {oculto ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}{oculto ? 'Mostrar valores' : 'Esconder valores'}
        </Button>
      </div>
      {conteudo}
      <ClassificarSaidas aberto={classificar} onClose={() => setClassificar(false)} periodo={atual} />
    </div>
  );
}
