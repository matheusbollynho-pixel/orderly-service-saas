// Nota fiscal do FIADO: sai quando o fiado é pago (cada pagamento), só dos itens que o dinheiro cobre inteiros.
// - NotaFiscalFiadoDialog: notas já emitidas, o que dá para emitir agora, crédito que sobrou e o que falta.
// - SugestaoValoresNota: no "Registrar pagamento", valores que fecham itens inteiros (a nota bate com o que entra).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { FileText, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { STATUS_NOTA, ErroConferirFiscal, chamarFiscal, type StatusNota } from '@/lib/fiscal';

const brl = (v: number | null | undefined) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export interface ResumoNotaFiado {
  prevista: { valor: number; itens: { descricao: string; quantidade: number }[] } | null;
  sobra: number;
  proximos: number[];
  pendentes: { descricao: string; quantidade: number; valor: number }[];
  formas_auto: string[];
  notas: { id: string; status: StatusNota; numero: number | null; valor: number | null; created_at: string }[];
  /** Fiado com nota NA VENDA (resto como Pagamento posterior): recebimentos informados nela por ECONF */
  conciliacao?: {
    nota_venda_id: string;
    nota_autorizada: boolean;
    posterior: number;
    eventos: { forma: string; valor: number; status: string; motivo: string | null; created_at: string }[];
    a_informar: number;
  } | null;
}

const STATUS_EVENTO: Record<string, { nome: string; cor: string }> = {
  enviando: { nome: 'Enviando', cor: 'text-amber-500' },
  processando: { nome: 'Aguardando SEFAZ', cor: 'text-amber-500' },
  registrado: { nome: 'Registrado', cor: 'text-emerald-500' },
  rejeitado: { nome: 'Recusado', cor: 'text-red-500' },
  erro: { nome: 'Erro no envio', cor: 'text-red-500' },
  cancelado: { nome: 'Cancelado', cor: 'text-muted-foreground' },
};

export function useResumoNotaFiado(fiadoId: string | null | undefined, ativo: boolean) {
  return useQuery({
    queryKey: ['resumo-nota-fiado', fiadoId],
    enabled: ativo && !!fiadoId,
    retry: false,
    staleTime: 10_000,
    queryFn: () => chamarFiscal<ResumoNotaFiado>({ acao: 'resumo_nota_fiado', fiado_id: fiadoId }),
  });
}

const qtd = (q: number) => String(Math.round(q * 1000) / 1000).replace('.', ',');

/** Chips com valores que fecham itens inteiros (o crédito que sobrou já descontado). */
export function SugestaoValoresNota({ fiadoId, saldo, onEscolher }: { fiadoId: string; saldo: number; onEscolher: (v: number) => void }) {
  const { data } = useResumoNotaFiado(fiadoId, true);
  const valores = (data?.proximos ?? []).filter((v) => v > 0 && v <= saldo + 0.01);
  if (!valores.length) return null;
  return (
    <div className="text-xs text-muted-foreground space-y-1">
      <p>Valores que fecham peças inteiras na nota fiscal{data!.sobra > 0 ? ` (já tem ${brl(data!.sobra)} de crédito sem nota)` : ''}:</p>
      <div className="flex flex-wrap gap-1.5">
        {valores.map((v) => (
          <button key={v} type="button" onClick={() => onEscolher(v)}
            className="rounded-md border border-border px-2 py-0.5 font-medium text-foreground hover:bg-muted">
            {brl(v)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function NotaFiscalFiadoDialog({ fiadoId, cliente, onClose }: { fiadoId: string | null; cliente?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useResumoNotaFiado(fiadoId, !!fiadoId);
  const [emitindo, setEmitindo] = useState(false);

  const emitir = async () => {
    if (!fiadoId) return;
    setEmitindo(true);
    try {
      const r = await chamarFiscal<{ status?: StatusNota; motivo?: string | null; valor?: number; reenviada?: boolean; nota?: null; pulou?: string; conciliacao?: { valor: number; status: string; motivo: string | null }[] }>({ acao: 'emitir_nfce_fiado', fiado_id: fiadoId });
      if (r.conciliacao) {
        const ruim = r.conciliacao.find((x) => x.status === 'rejeitado' || x.status === 'erro');
        if (ruim) toast.error(`Recebimento não foi informado: ${ruim.motivo ?? 'tente de novo'}`);
        else toast.success(`${brl(r.conciliacao.reduce((s, x) => s + x.valor, 0))} informado à SEFAZ na nota da venda.`);
      } else if (r.pulou) toast.info(r.pulou);
      else if (!r.status) toast.info('O que foi pago ainda não fecha uma peça inteira. Fica de crédito para a próxima nota.');
      else if (r.status === 'autorizada') toast.success(`Nota fiscal de ${brl(r.valor)} emitida${r.reenviada ? ' (reenvio da que tinha dado erro)' : ''}.`);
      else if (r.status === 'rejeitada') toast.error(`Nota fiscal recusada: ${r.motivo ?? 'veja em Notas fiscais'}`);
      else toast.success('Nota fiscal enviada. Aguardando a SEFAZ...');
    } catch (e) {
      if (!(e instanceof ErroConferirFiscal)) toast.error((e as Error).message); // conferência: a janela já abriu
    } finally {
      setEmitindo(false);
      qc.invalidateQueries({ queryKey: ['resumo-nota-fiado', fiadoId] });
      refetch();
    }
  };

  return (
    <Dialog open={!!fiadoId} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><FileText className="h-4 w-4" /> Nota fiscal do fiado{cliente ? ` · ${cliente}` : ''}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          A nota sai quando o dinheiro entra: cada pagamento vira nota das peças que ele cobre inteiras. O que sobra fica de crédito
          para a próxima. Serviço e juros não entram na NFC-e.
          {data?.formas_auto?.length ? ' Sai sozinha nos pagamentos das formas marcadas em Configurações › Nota fiscal.' : ''}
        </p>
        {isLoading && <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin" /></div>}
        {error && <p className="text-sm text-amber-600">{(error as Error).message}</p>}
        {data && (
          <div className="space-y-3 text-sm">
            {data.notas.length > 0 && (
              <div>
                <p className="font-medium mb-1">Notas deste fiado</p>
                <ul className="space-y-0.5">
                  {data.notas.map((n) => (
                    <li key={n.id} className="flex justify-between gap-2">
                      <span>{n.numero ? `Nº ${n.numero}` : 'Sem número'} · {new Date(n.created_at).toLocaleDateString('pt-BR')}</span>
                      <span>{brl(n.valor)} · <span className={STATUS_NOTA[n.status]?.cor}>{STATUS_NOTA[n.status]?.nome ?? n.status}</span></span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {data.prevista ? (
              <div className="rounded-md border border-emerald-500/40 bg-emerald-500/5 p-2">
                <p className="font-medium">Pode emitir agora: {brl(data.prevista.valor)}</p>
                <p className="text-xs text-muted-foreground">{data.prevista.itens.map((i) => `${qtd(i.quantidade)}× ${i.descricao}`).join(' · ')}</p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Nada novo para emitir agora.</p>
            )}
            {data.sobra > 0 && <p className="text-xs">Crédito pago sem nota (não fecha uma peça inteira): <strong>{brl(data.sobra)}</strong></p>}
            {data.pendentes.length > 0 && (
              <div className="text-xs">
                <p className="font-medium">Peças ainda sem nota</p>
                <p className="text-muted-foreground">{data.pendentes.map((i) => `${qtd(i.quantidade)}× ${i.descricao} (${brl(i.valor)})`).join(' · ')}</p>
                {data.proximos.length > 0 && <p className="mt-1">Para fechar a próxima peça, o cliente paga: <strong>{data.proximos.map(brl).join(' · ')}</strong></p>}
              </div>
            )}
            {data.conciliacao && (
              <div className="rounded-md border border-border p-2 text-xs space-y-1">
                <p className="font-medium text-sm">Pagamento posterior: {brl(data.conciliacao.posterior)}</p>
                <p className="text-muted-foreground">A nota saiu na venda. Cada pagamento depois é informado à SEFAZ nessa mesma nota (conciliação financeira), sem nota nova.</p>
                {data.conciliacao.eventos.length > 0 && (
                  <ul className="space-y-0.5">
                    {data.conciliacao.eventos.map((e, k) => (
                      <li key={k} className="flex justify-between gap-2">
                        <span>{new Date(e.created_at).toLocaleDateString('pt-BR')} · {e.forma}</span>
                        <span>{brl(e.valor)} · <span className={STATUS_EVENTO[e.status]?.cor} title={e.motivo ?? undefined}>{STATUS_EVENTO[e.status]?.nome ?? e.status}</span></span>
                      </li>
                    ))}
                  </ul>
                )}
                {data.conciliacao.eventos.some((e) => e.status === 'rejeitado' || e.status === 'erro') && (
                  <p className="text-red-500">{data.conciliacao.eventos.filter((e) => e.motivo && (e.status === 'rejeitado' || e.status === 'erro')).slice(-1)[0]?.motivo}</p>
                )}
                {!data.conciliacao.nota_autorizada && <p className="text-amber-500">A nota da venda ainda não foi autorizada: os recebimentos são informados depois.</p>}
                {data.conciliacao.a_informar > 0 && data.conciliacao.nota_autorizada && (
                  <Button size="sm" variant="outline" className="w-full" disabled={emitindo} onClick={emitir}>
                    {emitindo ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <FileText className="h-4 w-4 mr-1" />}
                    Informar {brl(data.conciliacao.a_informar)} na nota da venda
                  </Button>
                )}
              </div>
            )}
            {!data.conciliacao && <Button className="w-full" disabled={!data.prevista || emitindo} onClick={emitir}>
              {emitindo ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <FileText className="h-4 w-4 mr-1" />}
              {data.prevista ? `Emitir nota de ${brl(data.prevista.valor)}` : 'Emitir nota'}
            </Button>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
