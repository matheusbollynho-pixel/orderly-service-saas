// "Faturar pedido" do site: depois que a venda do pedido foi finalizada no Balcão.
// Retirada na loja → NFC-e (presencial). Entrega/Correios → NF-e com o endereço e o CPF do pedido, frete na nota,
// XML e PDF no e-mail do cliente (Spedy) e o DANFE para imprimir e ir junto com o pacote.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileText, Loader2, MessageCircle, ReceiptText, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useStoreSettings } from '@/hooks/useStoreSettings';
import { SIGLA_MODELO, STATUS_NOTA, chamarFiscal, emAndamento, urlPdf, abrirPdf, enviarNotaWhatsApp } from '@/lib/fiscal';
import { useNotaDaVenda } from './NotaFiscalVenda';

export function FaturarPedidoSite({ pedidoId, balcaoOrderId, entregaTipo, clienteEmail, clienteTelefone }: {
  pedidoId: string;
  balcaoOrderId: string;
  entregaTipo: 'retirada' | 'local' | 'correios';
  clienteEmail: string | null;
  clienteTelefone?: string | null;
}) {
  const qc = useQueryClient();
  const { settings } = useStoreSettings();
  const ativo = !!(settings as { fiscal_ativo?: boolean } | null)?.fiscal_ativo;
  const teste = (settings as { fiscal_ambiente?: string } | null)?.fiscal_ambiente !== 'producao';
  const { data: nota, isLoading } = useNotaDaVenda(balcaoOrderId, ativo);
  const [enviando, setEnviando] = useState(false);
  if (!ativo) return null;

  const entrega = entregaTipo !== 'retirada';
  const recarregar = () => {
    qc.invalidateQueries({ queryKey: ['nota-venda', balcaoOrderId] });
    qc.invalidateQueries({ queryKey: ['notas-fiscais'] });
  };
  const faturar = async () => {
    setEnviando(true);
    try {
      const r = await chamarFiscal<{ status: string; motivo?: string | null; numero?: number | null }>({ acao: 'faturar_pedido_site', pedido_id: pedidoId });
      if (r.status === 'autorizada') toast.success(`${entrega ? 'NF-e' : 'NFC-e'}${r.numero ? ` nº ${r.numero}` : ''} autorizada.${entrega ? ' Imprima o DANFE para ir com o pacote.' : ''}`);
      else if (r.status === 'rejeitada') toast.error(`Nota recusada: ${r.motivo ?? 'veja o motivo abaixo'}`);
      else toast.success('Nota enviada. Aguardando a SEFAZ...');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setEnviando(false);
      recarregar();
    }
  };
  const consultar = async () => {
    if (!nota) return;
    setEnviando(true);
    try { await chamarFiscal({ acao: 'atualizar', nota_id: nota.id }); } catch (e) { toast.error((e as Error).message); }
    finally { setEnviando(false); recarregar(); }
  };

  const podeFaturar = !nota || ['rejeitada', 'erro', 'cancelada', 'denegada', 'inutilizada'].includes(nota.status);
  const st = nota ? STATUS_NOTA[nota.status] ?? { nome: nota.status, cor: '' } : null;
  const pdf = nota?.status === 'autorizada' ? urlPdf(nota) : null;
  // Manda a nota no WhatsApp do cliente: PDF como arquivo se a loja tem WhatsApp conectado; senão, o link
  const whatsapp = async () => {
    if (!pdf || !nota) return;
    const nome = (settings as { company_name?: string } | null)?.company_name ?? '';
    const como = await enviarNotaWhatsApp({
      pdf, telefone: clienteTelefone,
      texto: `${nome}\nSua nota fiscal${nota.numero ? ` nº ${nota.numero}` : ''} do pedido do site.`,
      nomeArquivo: `${nota.modelo === 'nfe' ? 'NF-e' : 'NFC-e'}-${nota.numero ?? 'nota'}.pdf`,
    });
    if (como === 'arquivo') toast.success('Nota enviada no WhatsApp do cliente.');
  };

  return (
    <section className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold">Nota fiscal do pedido</p>
        {teste && <span className="text-[10px] font-medium text-amber-600">teste · sem valor fiscal</span>}
      </div>
      <p className="text-xs text-muted-foreground">
        {entrega
          ? `Sai NF-e com o endereço e o CPF do pedido, com o frete. Imprima o DANFE e mande junto com o pacote.${clienteEmail ? ' O XML e o PDF vão para o e-mail do cliente.' : ' O pedido não tem e-mail: mande o PDF pelo WhatsApp.'}`
          : 'Retirada na loja: sai NFC-e (cupom), entregue ao cliente na retirada.'}
      </p>
      {isLoading ? <p className="text-xs text-muted-foreground">Carregando…</p> : (
        <>
          {nota && st && (
            <div className="text-sm">
              <span className={`font-semibold ${st.cor}`}>{st.nome}</span>
              {nota.numero ? <span className="text-muted-foreground"> · {SIGLA_MODELO[nota.modelo]} nº {nota.numero}</span> : null}
              {nota.status !== 'autorizada' && (nota.motivo || nota.cancel_motivo) && (
                <p className="mt-1 rounded-md bg-red-500/10 px-2 py-1 text-[11px] text-red-500">
                  {nota.status === 'cancelada' ? `Cancelada: ${nota.cancel_motivo ?? ''}` : nota.motivo}
                </p>
              )}
            </div>
          )}
          {pdf && (
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="h-10 flex-1 gap-1.5" onClick={() => abrirPdf(pdf)}>
                <FileText className="h-4 w-4" /> {nota?.modelo === 'nfe' ? 'Imprimir DANFE (vai com o pacote)' : 'Ver / imprimir cupom'}
              </Button>
              <Button type="button" variant="outline" onClick={whatsapp}
                className="h-10 flex-1 gap-1.5 text-green-600 border-green-300 hover:bg-green-50 dark:text-green-400 dark:border-green-700 dark:hover:bg-green-950/30">
                <MessageCircle className="h-4 w-4" /> WhatsApp
              </Button>
            </div>
          )}
          {nota && emAndamento(nota.status) && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Esperando a SEFAZ autorizar. A tela atualiza sozinha.
            </p>
          )}
          {nota && emAndamento(nota.status) && (
            <Button type="button" variant="outline" className="h-10 w-full gap-1.5" disabled={enviando} onClick={consultar}>
              <RefreshCw className={`h-4 w-4 ${enviando ? 'animate-spin' : ''}`} /> Consultar na SEFAZ
            </Button>
          )}
          {podeFaturar && (
            <Button type="button" className="h-11 w-full gap-1.5" disabled={enviando} onClick={faturar}>
              {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <ReceiptText className="h-4 w-4" />}
              {nota && !['cancelada', 'inutilizada'].includes(nota.status) ? 'Corrigir e faturar de novo' : `Faturar pedido (${entrega ? 'NF-e' : 'NFC-e'})`}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
