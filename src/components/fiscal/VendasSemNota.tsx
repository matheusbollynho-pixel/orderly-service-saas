// Vendas do balcão finalizadas no período que estão SEM nota fiscal válida, com emissão em lote
// (ex.: vende o dia todo e à noite marca as vendas e emite). Cada nota sai com a data/hora em que é emitida.
// Em destaque: as que a regra da loja (nota automática por forma de pagamento) dizia para emitir e não saíram,
// contadas só depois da primeira nota emitida (não acusa o passado de quando o módulo não existia).
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, FileText, Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';
import { useStoreSettings } from '@/hooks/useStoreSettings';
import { Button } from '@/components/ui/button';
import { confirmar } from '@/components/v2/Confirmacao';
import { buscarTodas } from '@/lib/buscarTodas';
import { chamarFiscal, deveEmitirAuto, formasDaNotaAuto, type FiscalAuto } from '@/lib/fiscal';
import type { Periodo } from '@/lib/periodo';
import { deIso, iso } from '@/lib/periodo';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const TZ = '-03:00';
const LIMITE = 500;
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

interface Venda {
  id: string; numero: number; total: number; finalized_at: string | null; created_at: string;
  payment_method: string | null; payment_methods: { method: string }[] | null;
  client_name: string | null; client_cpf: string | null; venda_online: boolean | null;
}
type Linha = Venda & { devia: boolean };

const formasDe = (v: Venda) => (v.payment_methods?.length ? v.payment_methods.map((x) => x.method) : [v.payment_method ?? '']);

export function VendasSemNota({ periodo, ambiente, onAbrirVenda }: { periodo: Periodo; ambiente: 'sandbox' | 'producao'; onAbrirVenda?: (id: string) => void }) {
  const { storeId } = useStore();
  const { settings } = useStoreSettings();
  const qc = useQueryClient();
  const marcadasRegra = formasDaNotaAuto(settings as { fiscal_auto?: FiscalAuto; fiscal_auto_formas?: string[] | null } | null);
  const [ver, setVer] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [progresso, setProgresso] = useState<{ feitas: number; total: number } | null>(null);

  const chave = ['fiscal-vendas-sem-nota', storeId, ambiente, marcadasRegra.join(','), periodo.ini, periodo.fim];
  const { data: faltando = [] } = useQuery({
    queryKey: chave,
    enabled: !!storeId,
    queryFn: async () => {
      const f = deIso(periodo.fim); f.setDate(f.getDate() + 1);
      const vendas = await buscarTodas<Venda>((a, b) => db.from('balcao_orders')
        .select('id, numero, total, finalized_at, created_at, payment_method, payment_methods, client_name, client_cpf, venda_online')
        .eq('store_id', storeId).eq('status', 'finalizada')
        .gte('finalized_at', `${periodo.ini}T00:00:00${TZ}`).lt('finalized_at', `${iso(f)}T00:00:00${TZ}`)
        .order('finalized_at', { ascending: false }).order('id').range(a, b));
      if (!vendas.length) return [] as Linha[];
      // Notas válidas (ou em andamento) dessas vendas — mesma regra do servidor para não emitir em dobro
      const comNota = new Set<string>();
      for (let i = 0; i < vendas.length; i += 200) {
        const { data } = await db.from('notas_fiscais').select('balcao_order_id')
          .in('balcao_order_id', vendas.slice(i, i + 200).map((v) => v.id))
          .not('status', 'in', '(rejeitada,denegada,cancelada,erro,inutilizada)');
        for (const n of data ?? []) comNota.add(n.balcao_order_id);
        // Venda que foi para o fiado: a nota sai a cada pagamento do fiado (tela Fiados), não aqui
        const { data: fds } = await db.from('fiados').select('origin_id').eq('origin_type', 'balcao')
          .in('origin_id', vendas.slice(i, i + 200).map((v) => v.id));
        for (const f of fds ?? []) comNota.add(f.origin_id);
      }
      // Desde quando a loja emite nota neste ambiente (para o destaque "devia ter saído")
      const { data: primeira } = await db.from('notas_fiscais').select('created_at').eq('store_id', storeId).eq('ambiente', ambiente)
        .order('created_at').limit(1);
      const desde = primeira?.[0]?.created_at ? new Date(primeira[0].created_at).getTime() : Infinity;
      return vendas.filter((v) => !comNota.has(v.id)).map((v) => ({
        ...v,
        devia: deveEmitirAuto(marcadasRegra, formasDe(v)) && new Date(v.finalized_at ?? v.created_at).getTime() >= desde,
      }));
    },
  });

  if (!faltando.length) return null;
  const emitiveis = faltando.filter((v) => !v.venda_online).slice(0, LIMITE);
  const devia = faltando.filter((v) => v.devia);
  const total = faltando.reduce((s, v) => s + (Number(v.total) || 0), 0);
  const selecionadas = emitiveis.filter((v) => sel.has(v.id));
  const todasMarcadas = emitiveis.length > 0 && selecionadas.length === emitiveis.length;
  const ocupado = progresso !== null;

  const alternar = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const emitir = async () => {
    const lista = selecionadas;
    if (!lista.length) return;
    const valor = lista.reduce((s, v) => s + (Number(v.total) || 0), 0);
    if (!(await confirmar({
      titulo: `Emitir ${lista.length} ${lista.length === 1 ? 'nota fiscal' : 'notas fiscais'} (${brl(valor)})?`,
      descricao: `Cada nota sai com a data e a hora de agora, não a da venda.${ambiente === 'sandbox' ? ' Ambiente de teste: notas sem valor fiscal.' : ''} Não feche esta tela até terminar.`,
      verbo: 'Emitir notas',
    }))) return;
    let ok = 0, aguardando = 0;
    const falhas: string[] = [];
    setProgresso({ feitas: 0, total: lista.length });
    // Uma por vez: a numeração é sequencial e a SEFAZ responde nota a nota
    for (const [i, v] of lista.entries()) {
      const cpf = (v.client_cpf ?? '').replace(/\D/g, '');
      try {
        // Em lote não abre a conferência de cada venda: a venda com item à mão sem conferir fica na lista
        // (o erro diz qual item); emitindo ela sozinha (no botão "Abrir"/na venda) a conferência abre.
        const r = await chamarFiscal<{ status: string; motivo?: string | null }>({
          acao: 'emitir_nfce', balcao_order_id: v.id, cpf: cpf.length === 11 || cpf.length === 14 ? cpf : null,
        }, { semConferencia: true });
        if (r.status === 'autorizada') ok++;
        else if (r.status === 'rejeitada' || r.status === 'denegada') falhas.push(`#${String(v.numero).padStart(4, '0')}: ${r.motivo ?? 'recusada'}`);
        else aguardando++;
      } catch (e) {
        falhas.push(`#${String(v.numero).padStart(4, '0')}: ${(e as Error).message}`);
      }
      setProgresso({ feitas: i + 1, total: lista.length });
    }
    setProgresso(null);
    setSel(new Set());
    qc.invalidateQueries({ queryKey: ['fiscal-vendas-sem-nota'] });
    qc.invalidateQueries({ queryKey: ['notas-fiscais'] });
    const partes = [`${ok} autorizada${ok === 1 ? '' : 's'}`];
    if (aguardando) partes.push(`${aguardando} aguardando a SEFAZ`);
    if (falhas.length) {
      partes.push(`${falhas.length} com problema`);
      toast.error(`Notas: ${partes.join(', ')}.\n${falhas.slice(0, 5).join('\n')}${falhas.length > 5 ? '\n…' : ''}`, { duration: 15000 });
    } else toast.success(`Notas: ${partes.join(', ')}.`);
  };

  const destaque = devia.length > 0;
  return (
    <div className={`rounded-xl border p-3 ${destaque ? 'border-amber-500/40 bg-amber-500/10' : 'bg-card'}`}>
      <div className="flex flex-wrap items-center gap-2">
        {destaque ? <AlertTriangle className="h-4 w-4 text-amber-600" /> : <FileText className="h-4 w-4 text-muted-foreground" />}
        <p className={`flex-1 text-sm font-semibold ${destaque ? 'text-amber-600' : ''}`}>
          {faltando.length} {faltando.length === 1 ? 'venda' : 'vendas'} sem nota fiscal ({brl(total)})
        </p>
        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setVer((v) => !v)} disabled={ocupado}>{ver ? 'Esconder' : 'Ver e emitir'}</Button>
      </div>
      {destaque && (
        <p className="text-[11px] text-muted-foreground">
          {devia.length} {devia.length === 1 ? 'devia' : 'deviam'} ter saído sozinha pela regra da loja (internet caiu, nota recusada…).
        </p>
      )}
      {ver && (
        <div className="mt-2 space-y-1">
          <div className="flex flex-wrap items-center gap-2 pb-1">
            <label className="flex cursor-pointer items-center gap-2 text-xs">
              <input type="checkbox" className="h-4 w-4" checked={todasMarcadas} disabled={ocupado || !emitiveis.length}
                onChange={() => setSel(todasMarcadas ? new Set() : new Set(emitiveis.map((v) => v.id)))} />
              Marcar todas
            </label>
            <Button size="sm" className="ml-auto h-7 gap-1.5 text-xs" disabled={ocupado || !selecionadas.length} onClick={emitir}>
              {ocupado ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Emitindo {progresso!.feitas} de {progresso!.total}…</>
                : <>Emitir {selecionadas.length || ''} {selecionadas.length === 1 ? 'nota' : 'notas'}{selecionadas.length ? ` (${brl(selecionadas.reduce((s, v) => s + (Number(v.total) || 0), 0))})` : ''}</>}
            </Button>
          </div>
          {faltando.slice(0, LIMITE).map((v) => (
            <div key={v.id} className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${v.devia ? 'border-amber-500/40 bg-card' : 'bg-card'}`}>
              {v.venda_online
                ? <span className="w-4" title="Pedido do site: a nota de pedido do site ainda não está liberada" />
                : <input type="checkbox" className="h-4 w-4 shrink-0" checked={sel.has(v.id)} disabled={ocupado} onChange={() => alternar(v.id)} />}
              <button type="button" className="flex-1 text-left" disabled={ocupado || !!v.venda_online} onClick={() => alternar(v.id)}>
                Venda #{String(v.numero).padStart(4, '0')} · {new Date(v.finalized_at ?? v.created_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                {v.client_name ? ` · ${v.client_name}` : ''}
                {v.venda_online ? <span className="ml-1 text-muted-foreground">· pedido do site (ainda sem nota em lote)</span> : null}
              </button>
              <span className="flex items-center gap-2 font-medium">{brl(Number(v.total) || 0)}
                {onAbrirVenda && <Button size="sm" variant="outline" className="h-6 text-[11px]" disabled={ocupado} onClick={() => onAbrirVenda(v.id)}>Abrir</Button>}
              </span>
            </div>
          ))}
          {faltando.length > LIMITE && <p className="text-[11px] text-muted-foreground">Mostrando as {LIMITE} mais recentes. Diminua o período para ver as outras.</p>}
        </div>
      )}
    </div>
  );
}
