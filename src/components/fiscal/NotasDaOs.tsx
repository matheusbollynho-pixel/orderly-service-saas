// Notas da OS: peças (NFC-e/NF-e, em NotaFiscalVenda) e mão de obra (NFS-e), com um botão que emite as duas.
// A NFS-e só aparece se a loja ligou a nota de serviço em Configurações › Nota fiscal.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown, FileText, Loader2, MessageCircle, ReceiptText, RefreshCw, Wrench } from 'lucide-react';
import { useStoreSettings } from '@/hooks/useStoreSettings';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fmtCpf } from '@/lib/precoCliente';
import { cpfValido, docDaNota } from '@/lib/documento';
import { cnpjValido } from '@/lib/cnpj';
import { STATUS_NOTA, ErroConferirFiscal, chamarFiscal, emAndamento, urlPdf, abrirPdf, enviarNotaWhatsApp, type NotaFiscal } from '@/lib/fiscal';
import { NotaFiscalVenda, useNotaDaVenda } from './NotaFiscalVenda';
import { EntenderErroNota } from './ConferenteFiscal';
import { NovaNfe } from './NovaNfe';
import { SeletorNota, type TipoNotaPecas } from './SeletorNota';

const brl = (v: number | null) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const qtd = (t: unknown) => Number(String(t ?? '').trim().replace(',', '.').match(/^-?(?:\d+(?:\.\d*)?|\.\d+)/)?.[0] ?? 0);
const MORTA = ['rejeitada', 'erro', 'cancelada', 'denegada', 'inutilizada'];
const podeEmitir = (n: NotaFiscal | null | undefined) => !n || MORTA.includes(n.status);
// A prefeitura (ex.: Paulo Afonso) recusa NFS-e sem tomador: a nota de serviço só sai com CPF ou CNPJ válido
const docServico = (v: string | null | undefined) => {
  const d = String(v ?? '').replace(/\D/g, '');
  return cpfValido(d) || cnpjValido(d) ? d : null;
};

type MaterialOs = { descricao?: string | null; quantidade?: string | number | null; valor?: number | string | null; is_service?: boolean | null; product_id?: string | null };
const descr = (t: unknown) => String(t ?? '').replace(/\s+/g, ' ').trim();
type Props = {
  orderId: string; materials: MaterialOs[];
  clientCpf?: string | null; clientPhone?: string | null; clientId?: string | null; clientNome?: string | null;
};

export function NotasDaOs(props: Props) {
  const { orderId, materials, clientCpf } = props;
  const { settings } = useStoreSettings();
  const s = settings as { fiscal_ativo?: boolean; fiscal_nfse_ativo?: boolean } | null;
  const ativo = !!s?.fiscal_ativo;
  const nfse = ativo && !!s?.fiscal_nfse_ativo;
  const comValor = (m: MaterialOs) => qtd(m.quantidade) > 0 && (Number(m.valor) || 0) > 0;
  // Linha digitada à mão que a loja marcou como serviço ou "não entra na nota" (mesma regra do servidor)
  const digitadas = [...new Set(materials.filter((m) => !m.product_id && comValor(m)).map((m) => descr(m.descricao)).filter(Boolean))].sort();
  const { data: tipos } = useQuery({
    queryKey: ['fiscal-itens-tipo', digitadas],
    enabled: nfse && digitadas.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc('fiscal_itens_tipo_ler', { p_descricoes: digitadas });
      if (error) throw error;
      return new Map(((data ?? []) as { descricao: string; tipo: string }[]).map((x) => [x.descricao, x.tipo]));
    },
  });
  const tipoDe = (m: MaterialOs) => (m.product_id ? undefined : tipos?.get(descr(m.descricao)));
  const entra = (m: MaterialOs) => comValor(m) && tipoDe(m) !== 'fora';
  const ehServico = (m: MaterialOs) => !!m.is_service || tipoDe(m) === 'servico';
  const temPecas = materials.some((m) => entra(m) && !ehServico(m));
  const temServico = materials.some((m) => entra(m) && ehServico(m));
  const { data: notaPecas } = useNotaDaVenda(orderId, nfse && temPecas, 'order_id', 'produto');
  const { data: notaServ } = useNotaDaVenda(orderId, nfse && temServico, 'order_id', 'servico');
  const qc = useQueryClient();
  const [emitindo, setEmitindo] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [escolha, setEscolha] = useState<Escolha | null>(null);
  const [pecasEm, setPecasEm] = useState<TipoNotaPecas>('nfce');
  const [nfeAberta, setNfeAberta] = useState(false);
  // "As 2 notas": a de serviço só sai com CPF/CNPJ (a prefeitura recusa sem); vem da OS e dá para digitar aqui
  const [docDuas, setDocDuas] = useState(clientCpf ?? '');
  useEffect(() => { setDocDuas(clientCpf ?? ''); }, [clientCpf]);

  if (!ativo) return null;
  // Loja sem NFS-e: como sempre foi (só a nota das peças)
  if (!nfse) return <NotaFiscalVenda orderId={orderId} clientCpf={clientCpf} clientPhone={props.clientPhone} clientId={props.clientId} clientNome={props.clientNome} />;

  const duas = temPecas && temServico && podeEmitir(notaPecas) && podeEmitir(notaServ);
  // Peças em NF-e: o formulário do cliente abre e, quando a NF-e é enviada, a nota de serviço sai em seguida
  const emitirDuas = async (soServico = false, docNfe?: string) => {
    const d = String(clientCpf ?? '').replace(/\D/g, '');
    const cpf = d.length === 11 || d.length === 14 ? d : null;
    const docServ = docServico(docNfe) ?? docServico(docDuas) ?? docServico(clientCpf);
    setEmitindo(true);
    const msgs: string[] = [];
    let falhou = false;
    // Uma não depende da outra: se a das peças parar (ex.: conferir item à mão), a de serviço sai mesmo assim
    const passos = [['emitir_nfce', 'Peças'], ['emitir_nfse', 'Serviço']] as const;
    for (const [acao, nome] of soServico ? passos.slice(1) : passos) {
      if (acao === 'emitir_nfse' && !docServ) {
        falhou = true;
        msgs.push(`${nome}: precisa do CPF ou CNPJ do cliente (aba "Só serviço")`);
        continue;
      }
      try {
        // O documento digitado aqui vale para as duas notas (o cupom com CPF também é aceito)
        const r = await chamarFiscal<{ status: string; motivo?: string | null }>({ acao, order_id: orderId, cpf: acao === 'emitir_nfse' ? docServ : (docServ ?? cpf) });
        msgs.push(`${nome}: ${r.status === 'autorizada' ? 'autorizada' : r.status === 'rejeitada' ? `rejeitada (${r.motivo ?? 'veja abaixo'})` : 'enviada, aguardando'}`);
        if (r.status === 'rejeitada') falhou = true;
      } catch (e) {
        falhou = true;
        msgs.push(`${nome}: ${e instanceof ErroConferirFiscal ? 'confira os itens na janela que abriu' : (e as Error).message}`);
      }
    }
    setEmitindo(false);
    qc.invalidateQueries({ queryKey: ['nota-venda', orderId] });
    qc.invalidateQueries({ queryKey: ['notas-fiscais'] });
    (falhou ? toast.error : toast.success)(msgs.join(' · '), { duration: 8000 });
  };

  if (!temPecas && !temServico) return null;
  // Opções que fazem sentido nesta OS: "as 2" só quando tem peça e serviço e nenhuma das duas está viva
  const opcoes = ([
    duas && { id: 'duas', nome: 'As 2 notas' },
    temPecas && { id: 'pecas', nome: 'Só peças' },
    temServico && { id: 'servico', nome: 'Só serviço' },
  ].filter(Boolean) as { id: Escolha; nome: string }[]);
  const atual = opcoes.find((o) => o.id === escolha)?.id ?? opcoes[0].id;
  const resumo = [
    temPecas && notaPecas && `Peças: ${STATUS_NOTA[notaPecas.status]?.nome ?? notaPecas.status}${notaPecas.numero ? ` nº ${notaPecas.numero}` : ''}`,
    temServico && notaServ && `Serviço: ${STATUS_NOTA[notaServ.status]?.nome ?? notaServ.status}${notaServ.numero ? ` nº ${notaServ.numero}` : ''}`,
  ].filter(Boolean).join(' · ');

  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" className="w-full h-10 justify-between gap-1.5 text-sm" onClick={() => setAberto((a) => !a)} aria-expanded={aberto}>
        <span className="flex items-center gap-1.5 min-w-0">
          <ReceiptText className="h-4 w-4 shrink-0" />
          <span className="font-semibold">Nota fiscal</span>
          {resumo && <span className="truncate text-xs font-normal text-muted-foreground">{resumo}</span>}
        </span>
        <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${aberto ? 'rotate-180' : ''}`} />
      </Button>
      {aberto && (
        <>
          {opcoes.length > 1 && (
            <div className="grid gap-1 rounded-lg bg-muted p-1" style={{ gridTemplateColumns: `repeat(${opcoes.length}, minmax(0, 1fr))` }} role="tablist">
              {opcoes.map((o) => (
                <button key={o.id} type="button" role="tab" aria-selected={atual === o.id} onClick={() => setEscolha(o.id)}
                  className={`h-8 rounded-md text-xs font-medium transition-colors ${atual === o.id ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                  {o.nome}
                </button>
              ))}
            </div>
          )}
          {atual === 'duas' && (
            <div className="rounded-lg border border-border bg-muted/20 px-3 py-2.5 space-y-2">
              <SeletorNota rotulo="Peças em:" valor={pecasEm} onMudar={setPecasEm} />
              <p className="text-[11px] text-muted-foreground">
                {pecasEm === 'nfce'
                  ? 'Emite o cupom das peças e a nota de serviço (NFS-e) da mão de obra. Uma não depende da outra.'
                  : 'Abre os dados do cliente para a NF-e das peças (CPF ou CNPJ e endereço). Quando a NF-e for enviada, a nota de serviço sai em seguida.'}
              </p>
              {pecasEm === 'nfce' && (
                <>
                  <Input value={docDuas} onChange={(e) => setDocDuas(e.target.value)}
                    onBlur={() => { const d = docServico(docDuas); if (d) setDocDuas(fmtCpf(d)); }}
                    placeholder="CPF ou CNPJ do cliente (obrigatório)" className="h-9 text-sm" inputMode="numeric" aria-invalid={!docServico(docDuas)} />
                  {!docServico(docDuas) && (
                    <p className="text-[11px] text-red-500">
                      {docDuas.replace(/\D/g, '') ? 'CPF ou CNPJ inválido. Confira os números.' : 'Obrigatório: a prefeitura não aceita nota de serviço sem o CPF ou CNPJ do cliente.'}
                    </p>
                  )}
                </>
              )}
              <Button type="button" className="w-full h-10 gap-1.5 text-sm" disabled={emitindo || (pecasEm === 'nfce' && !docServico(docDuas))}
                onClick={() => (pecasEm === 'nfe' ? setNfeAberta(true) : emitirDuas())}>
                {emitindo ? <Loader2 className="h-4 w-4 animate-spin" /> : <ReceiptText className="h-4 w-4" />}
                {pecasEm === 'nfe' ? 'Emitir NF-e + nota de serviço' : 'Emitir as 2 notas (peças + serviço)'}
              </Button>
            </div>
          )}
          {atual === 'pecas' && <NotaFiscalVenda orderId={orderId} clientCpf={clientCpf} clientPhone={props.clientPhone} clientId={props.clientId} clientNome={props.clientNome} />}
          {atual === 'servico' && <NotaServicoOs orderId={orderId} clientCpf={clientCpf} clientPhone={props.clientPhone} />}
        </>
      )}
      {/* Fora das abas: depois que a NF-e sai, a aba "As 2 notas" some, mas a janela e a nota de serviço precisam continuar */}
      <NovaNfe aberto={nfeAberta} onFechar={() => setNfeAberta(false)} onEnviada={(doc) => { void emitirDuas(true, doc); }}
        orderId={orderId} clientId={props.clientId} clientNome={props.clientNome} clientDoc={clientCpf} />
    </div>
  );
}

type Escolha = 'duas' | 'pecas' | 'servico';

/** Bloco da NFS-e (mão de obra) da OS: emitir, status, PDF/WhatsApp, consultar. */
function NotaServicoOs({ orderId, clientCpf, clientPhone }: { orderId: string; clientCpf?: string | null; clientPhone?: string | null }) {
  const { settings } = useStoreSettings();
  const teste = (settings as { fiscal_ambiente?: string } | null)?.fiscal_ambiente !== 'producao';
  const qc = useQueryClient();
  const { data: nota, isLoading } = useNotaDaVenda(orderId, true, 'order_id', 'servico');
  const [cpf, setCpf] = useState(clientCpf ?? '');
  const [enviando, setEnviando] = useState(false);
  useEffect(() => { setCpf(clientCpf ?? ''); }, [clientCpf]);
  const docOk = !!docServico(cpf);

  const recarregar = () => {
    qc.invalidateQueries({ queryKey: ['nota-venda', orderId] });
    qc.invalidateQueries({ queryKey: ['notas-fiscais'] });
  };
  const emitir = async () => {
    const d = docServico(cpf);
    if (!d) { toast.error('Digite um CPF ou CNPJ válido do cliente: a prefeitura não aceita nota de serviço sem ele.'); return; }
    setEnviando(true);
    try {
      const r = await chamarFiscal<{ status: string; motivo?: string | null }>({ acao: 'emitir_nfse', order_id: orderId, cpf: d });
      if (r.status === 'autorizada') toast.success('Nota de serviço autorizada!');
      else if (r.status === 'rejeitada') toast.error(`Nota de serviço rejeitada: ${r.motivo ?? 'veja o motivo abaixo'}`);
      else toast.success('Nota de serviço enviada. Aguardando a prefeitura...');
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
  const pdf = nota ? urlPdf(nota) : null;
  const whatsapp = async () => {
    if (!pdf || !nota) return;
    const como = await enviarNotaWhatsApp({
      pdf, telefone: clientPhone,
      texto: `${settings?.company_name ?? ''}\nSua nota fiscal de serviço nº ${nota.numero ?? ''} (${brl(nota.valor)}).`,
      nomeArquivo: `NFS-e-${nota.numero ?? 'nota'}.pdf`,
    });
    if (como === 'arquivo') toast.success('Nota enviada no WhatsApp do cliente.');
  };
  const st = nota ? STATUS_NOTA[nota.status] ?? { nome: nota.status, cor: '' } : null;

  return (
    <div className="rounded-lg border border-border bg-muted/20 px-3 py-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Nota de serviço (NFS-e)</p>
          <p className="text-[11px] text-muted-foreground">Só a mão de obra. As peças vão na nota das peças.</p>
        </div>
        {teste && <span className="text-[10px] font-medium text-amber-600">teste · sem valor fiscal</span>}
      </div>
      {isLoading ? <p className="text-xs text-muted-foreground">Carregando…</p> : (
        <>
          {nota && st && (
            <div className="text-sm">
              <span className={`font-semibold ${st.cor}`}>{st.nome}</span>
              {nota.numero ? <span className="text-muted-foreground"> · NFS-e nº {nota.numero}</span> : null}
              {nota.valor ? <span className="text-muted-foreground"> · {brl(nota.valor)}</span> : null}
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
              <RefreshCw className={`h-4 w-4 ${enviando ? 'animate-spin' : ''}`} /> Consultar na prefeitura
            </Button>
          )}
          {podeEmitir(nota) && (
            <div className="space-y-1.5">
              <Input value={cpf} onChange={(e) => setCpf(e.target.value)} onBlur={() => { const d = docServico(cpf); if (d) setCpf(fmtCpf(d)); }}
                placeholder="CPF ou CNPJ do cliente (obrigatório)" className="h-9 text-sm" inputMode="numeric" aria-invalid={!docOk} />
              {!docOk && (
                <p className="text-[11px] text-red-500">
                  {cpf.replace(/\D/g, '') ? 'CPF ou CNPJ inválido. Confira os números.' : 'Obrigatório: a prefeitura não aceita nota de serviço sem o CPF ou CNPJ do cliente.'}
                </p>
              )}
              <Button type="button" className="w-full h-10 gap-1.5 text-sm" disabled={enviando || !docOk} onClick={emitir}>
                {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wrench className="h-4 w-4" />}
                {nota && !['cancelada', 'inutilizada'].includes(nota.status) ? 'Corrigir e enviar de novo' : 'Emitir nota de serviço (NFS-e)'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
