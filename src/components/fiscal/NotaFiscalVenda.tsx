// Bloco "Nota fiscal" dentro da venda do balcão ou da OS (só as peças): emitir NFC-e/NF-e, ver status, PDF/WhatsApp, tentar de novo.
// Não aparece se o módulo fiscal da loja estiver desligado.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileText, Loader2, MessageCircle, ReceiptText, RefreshCw } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useStoreSettings } from '@/hooks/useStoreSettings';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fmtCpf } from '@/lib/precoCliente';
import { docDaNota } from '@/lib/documento';
import { SIGLA_MODELO, STATUS_NOTA, ErroConferirFiscal, chamarFiscal, emAndamento, urlPdf, type NotaFiscal, abrirPdf, enviarNotaWhatsApp } from '@/lib/fiscal';
import { NovaNfe } from './NovaNfe';
import { AvisoNcmDaVenda } from '@/components/estoque/RevisarNcmDialog';
import { EntenderErroNota } from './ConferenteFiscal';
import { SeletorNota, type TipoNotaPecas } from './SeletorNota';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const brl = (v: number | null) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Nota fiscal mais recente da venda (a "viva" vem antes). tipo 'servico' = a NFS-e da OS; 'produto' = NFC-e/NF-e das peças. */
export function useNotaDaVenda(balcaoOrderId: string, ativo: boolean, coluna: 'balcao_order_id' | 'order_id' = 'balcao_order_id', tipo: 'produto' | 'servico' = 'produto') {
  const qc = useQueryClient();
  useEffect(() => {
    if (!ativo) return;
    // Nome único por uso: a venda abre este hook 2 vezes (detalhe + bloco da nota) e o Supabase reaproveita
    // canal de mesmo nome; o segundo .on() depois do subscribe() derruba a tela nas versões novas do cliente.
    const canal = supabase.channel(`nota-venda-${balcaoOrderId}-${Math.random().toString(36).slice(2, 8)}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notas_fiscais', filter: `${coluna}=eq.${balcaoOrderId}` },
        () => qc.invalidateQueries({ queryKey: ['nota-venda', balcaoOrderId] }))
      .subscribe();
    return () => { supabase.removeChannel(canal); };
  }, [balcaoOrderId, ativo, qc, coluna]);
  const q = useQuery({
    queryKey: ['nota-venda', balcaoOrderId, tipo],
    enabled: ativo,
    queryFn: async () => {
      const { data, error } = await db.from('notas_fiscais').select('*').eq(coluna, balcaoOrderId)
        .in('modelo', tipo === 'servico' ? ['nfse'] : ['nfce', 'nfe'])
        .order('created_at', { ascending: false }).limit(5);
      if (error) throw error;
      const lista = (data ?? []) as NotaFiscal[];
      return lista.find((n) => n.status !== 'cancelada') ?? lista[0] ?? null;
    },
  });
  // Nota "processando": a Spedy não avisa o sistema quando a SEFAZ autoriza. Consulta sozinha a cada 5 s
  // (até 2 min) para o cupom, o imprimir e o WhatsApp aparecerem sem o funcionário clicar em "Consultar".
  const nota = q.data;
  useEffect(() => {
    if (!ativo || !nota || !emAndamento(nota.status)) return;
    let vezes = 0;
    const t = setInterval(async () => {
      vezes += 1;
      if (vezes > 24) { clearInterval(t); return; }
      try { await chamarFiscal({ acao: 'atualizar', nota_id: nota.id }); } catch { /* tenta de novo na próxima */ }
      qc.invalidateQueries({ queryKey: ['nota-venda', balcaoOrderId] });
    }, 5000);
    return () => clearInterval(t);
  }, [ativo, nota?.id, nota?.status, balcaoOrderId, qc]); // eslint-disable-line react-hooks/exhaustive-deps
  return q;
}

export function NotaFiscalVenda({ balcaoOrderId, orderId, clientCpf, clientPhone, clientId, clientNome }: {
  /** Venda do balcão... */
  balcaoOrderId?: string;
  /** ...ou OS (a nota leva só as peças) */
  orderId?: string;
  clientCpf?: string | null; clientPhone?: string | null; clientId?: string | null; clientNome?: string | null;
}) {
  const ehOs = !balcaoOrderId && !!orderId;
  const idRef = (balcaoOrderId ?? orderId)!;
  const refCorpo = ehOs ? { order_id: idRef } : { balcao_order_id: idRef };
  const [nfeAberta, setNfeAberta] = useState(false);
  const [tipoEscolhido, setTipoEscolhido] = useState<TipoNotaPecas | null>(null);
  const { settings } = useStoreSettings();
  const ativo = !!(settings as { fiscal_ativo?: boolean } | null)?.fiscal_ativo;
  const teste = (settings as { fiscal_ambiente?: string } | null)?.fiscal_ambiente !== 'producao';
  const qc = useQueryClient();
  const { data: nota, isLoading } = useNotaDaVenda(idRef, ativo, ehOs ? 'order_id' : 'balcao_order_id');
  const [cpf, setCpf] = useState(clientCpf ?? '');
  const [enviando, setEnviando] = useState(false);
  useEffect(() => { setCpf(clientCpf ?? ''); }, [clientCpf]);

  if (!ativo) return null;

  const recarregar = () => {
    qc.invalidateQueries({ queryKey: ['nota-venda', idRef] });
    qc.invalidateQueries({ queryKey: ['notas-fiscais'] });
  };
  const emitir = async () => {
    const d = cpf.replace(/\D/g, '');
    if (d && d.length !== 11 && d.length !== 14) { toast.error('CPF/CNPJ incompleto. Corrija ou deixe em branco.'); return; }
    setEnviando(true);
    try {
      const r = await chamarFiscal<{ status: string; motivo?: string | null }>({ acao: 'emitir_nfce', ...refCorpo, cpf: d || null });
      if (r.status === 'autorizada') toast.success('Nota fiscal autorizada!');
      else if (r.status === 'rejeitada') toast.error(`Nota rejeitada: ${r.motivo ?? 'veja o motivo abaixo'}`);
      else toast.success('Nota enviada. Aguardando a SEFAZ...');
    } catch (e) {
      if (!(e instanceof ErroConferirFiscal)) toast.error((e as Error).message); // conferência: a janela já abriu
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
  // Manda a nota no WhatsApp do cliente: PDF como arquivo se a loja tem WhatsApp conectado; senão, o link
  const whatsapp = async () => {
    const link = nota ? urlPdf(nota) : null;
    if (!link || !nota) return;
    const como = await enviarNotaWhatsApp({
      pdf: link, telefone: clientPhone,
      texto: `${settings?.company_name ?? ''}\nSua nota fiscal nº ${nota.numero ?? ''} (${brl(nota.valor)}).`,
      nomeArquivo: `${nota.modelo === 'nfe' ? 'NF-e' : 'NFC-e'}-${nota.numero ?? 'nota'}.pdf`,
    });
    if (como === 'arquivo') toast.success('Nota enviada no WhatsApp do cliente.');
  };

  const podeEmitir = !nota || ['rejeitada', 'erro', 'cancelada', 'denegada', 'inutilizada'].includes(nota.status);
  // Nota recusada do mesmo tipo: o botão reenvia corrigida. Sem escolha feita, abre no tipo da nota recusada.
  const tipo: TipoNotaPecas = tipoEscolhido ?? (nota?.modelo === 'nfe' && !['cancelada', 'inutilizada'].includes(nota.status) ? 'nfe' : 'nfce');
  const refazer = !!nota && nota.modelo === tipo && !['cancelada', 'inutilizada'].includes(nota.status);
  const st = nota ? STATUS_NOTA[nota.status] ?? { nome: nota.status, cor: '' } : null;
  const pdf = nota ? urlPdf(nota) : null;

  return (
    <div className="rounded-lg border border-border bg-muted/20 px-3 py-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Nota fiscal{ehOs ? ' das peças' : ''}</p>
          {ehOs && <p className="text-[11px] text-muted-foreground">Só as peças. A mão de obra vai na nota de serviço (NFS-e).</p>}
        </div>
        {teste && <span className="text-[10px] font-medium text-amber-600">teste · sem valor fiscal</span>}
      </div>
      {isLoading ? <p className="text-xs text-muted-foreground">Carregando…</p> : (
        <>
          {nota && st && (
            <div className="text-sm">
              <span className={`font-semibold ${st.cor}`}>{st.nome}</span>
              {nota.numero ? <span className="text-muted-foreground"> · {SIGLA_MODELO[nota.modelo]} nº {nota.numero}</span> : nota.modelo === 'nfe' ? <span className="text-muted-foreground"> · NF-e</span> : null}
              {docDaNota(nota.cpf_cnpj_cliente) ? <span className="text-muted-foreground"> · {fmtCpf(docDaNota(nota.cpf_cnpj_cliente))}</span> : null}
              {(nota.status !== 'autorizada' || nota.motivo) && (nota.motivo || nota.cancel_motivo) && (
                <p className={`mt-1 rounded-md px-2 py-1 text-[11px] ${nota.status === 'cancelada' ? 'bg-muted text-muted-foreground' : nota.status === 'autorizada' ? 'bg-amber-500/10 text-amber-600' : 'bg-red-500/10 text-red-500'}`}>
                  {nota.status === 'cancelada' ? `Cancelada: ${nota.cancel_motivo ?? ''}` : nota.motivo}
                </p>
              )}
              {['rejeitada', 'denegada', 'erro'].includes(nota.status) && nota.motivo && (
                <div className="mt-1"><EntenderErroNota key={`${nota.id}-${nota.motivo}`} notaId={nota.id} /></div>
              )}
            </div>
          )}
          {nota?.status === 'autorizada' && pdf && (
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="flex-1 h-9 gap-1.5 text-sm" onClick={() => abrirPdf(pdf)}>
                <FileText className="h-4 w-4" /> Ver / imprimir
              </Button>
              <Button type="button" variant="outline" onClick={whatsapp}
                className="flex-1 h-9 gap-1.5 text-sm text-green-600 border-green-300 hover:bg-green-50 dark:text-green-400 dark:border-green-700 dark:hover:bg-green-950/30">
                <MessageCircle className="h-4 w-4" /> WhatsApp
              </Button>
            </div>
          )}
          {nota && emAndamento(nota.status) && (
            <Button type="button" variant="outline" className="w-full h-9 gap-1.5 text-sm" disabled={enviando} onClick={consultar}>
              <RefreshCw className={`h-4 w-4 ${enviando ? 'animate-spin' : ''}`} /> Consultar na SEFAZ
            </Button>
          )}
          {podeEmitir && (
            <div className="space-y-1.5">
              <AvisoNcmDaVenda balcaoOrderId={balcaoOrderId} orderId={ehOs ? orderId : undefined}
                ncmPadrao={(settings as { fiscal_ncm_padrao?: string | null } | null)?.fiscal_ncm_padrao} />
              <SeletorNota rotulo={ehOs ? 'Peças em:' : 'Nota em:'} valor={tipo} onMudar={setTipoEscolhido} />
              <p className="text-[11px] text-muted-foreground">
                {tipo === 'nfce' ? 'Cupom: sai num clique. CPF ou CNPJ é opcional.' : 'NF-e: abre os dados do cliente (CPF ou CNPJ e endereço completo).'}
              </p>
              {tipo === 'nfce' && (
                <Input value={cpf} onChange={(e) => setCpf(e.target.value)} placeholder="CPF/CNPJ na nota (opcional)" className="h-9 text-sm" inputMode="numeric" />
              )}
              <Button type="button" className="w-full h-10 gap-1.5 text-sm" disabled={enviando} onClick={() => (tipo === 'nfe' ? setNfeAberta(true) : emitir())}>
                {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <ReceiptText className="h-4 w-4" />}
                {refazer
                  ? (tipo === 'nfe' ? 'Corrigir e enviar a NF-e de novo' : 'Corrigir e enviar de novo')
                  : (tipo === 'nfe' ? 'Emitir NF-e' : 'Emitir nota fiscal (NFC-e)')}
              </Button>
            </div>
          )}
        </>
      )}
      <NovaNfe aberto={nfeAberta} onFechar={() => setNfeAberta(false)} balcaoOrderId={balcaoOrderId} orderId={ehOs ? orderId : undefined}
        clientId={clientId} clientNome={clientNome} clientDoc={clientCpf} />
    </div>
  );
}
