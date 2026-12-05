// Pedidos feitos pelo site da loja (loja online). O pedido reserva os produtos no site;
// a baixa de estoque e o caixa continuam pelo Balcão, como qualquer venda.
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Globe, Settings2, MessageCircle, Store, Truck, Check, Ban, PackageCheck, Loader2, ShoppingBag, Info, Receipt,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import {
  usePedidosSite, useMudarStatusPedido, useAbrirPedidoNoBalcao, useDataEntregaPedido, fimArrependimento, STATUS_PEDIDO_SITE, PAGAMENTO_SITE,
  type PedidoSite, type StatusPedidoSite,
} from '@/hooks/useLojaOnline';
import { ConfigEntregaDialog } from '@/components/estoque/ConfigEntregaDialog';
import { FaturarPedidoSite } from '@/components/fiscal/FaturarPedidoSite';

const brl = (v: number) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dataHora = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const soDigitos = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');
const cep = (v: string) => (v.length === 8 ? `${v.slice(0, 5)}-${v.slice(5)}` : v);
const fone = (v: string) => (v.length === 11 ? `(${v.slice(0, 2)}) ${v.slice(2, 7)}-${v.slice(7)}`
  : v.length === 10 ? `(${v.slice(0, 2)}) ${v.slice(2, 6)}-${v.slice(6)}` : v);
const cpf = (v: string) => (v.length === 11 ? `${v.slice(0, 3)}.${v.slice(3, 6)}.${v.slice(6, 9)}-${v.slice(9)}` : v);

type Filtro = 'abertos' | StatusPedidoSite | 'todos';
const FILTROS: { id: Filtro; nome: string; status: StatusPedidoSite[] }[] = [
  { id: 'abertos', nome: 'Em aberto', status: ['novo', 'pago', 'enviado'] },
  { id: 'novo', nome: 'Novos', status: ['novo'] },
  { id: 'concluido', nome: 'Concluídos', status: ['concluido'] },
  { id: 'cancelado', nome: 'Cancelados', status: ['cancelado'] },
  { id: 'todos', nome: 'Todos', status: ['novo', 'pago', 'enviado', 'concluido', 'cancelado'] },
];

function linkWhats(p: PedidoSite, texto: string) {
  let tel = soDigitos(p.cliente_telefone);
  if (!tel) return null;
  if (tel.length <= 11) tel = `55${tel}`;
  return `https://wa.me/${tel}?text=${encodeURIComponent(texto)}`;
}

function mensagemPadrao(p: PedidoSite) {
  const nome = p.cliente_nome.split(' ')[0];
  switch (p.status) {
    case 'novo':
      return `Olá, ${nome}! Recebemos seu pedido #${p.numero} no site (${brl(p.total)}). ` +
        `Vou te passar os dados para pagamento (${PAGAMENTO_SITE[p.pagamento] ?? p.pagamento}).`;
    case 'pago':
      return `Olá, ${nome}! Pagamento do pedido #${p.numero} confirmado. Já estamos separando seus produtos.`;
    case 'enviado':
      return p.entrega_tipo === 'retirada'
        ? `Olá, ${nome}! Seu pedido #${p.numero} está pronto para retirar na loja.`
        : `Olá, ${nome}! Seu pedido #${p.numero} saiu para entrega.${p.rastreio ? ` Rastreio: ${p.rastreio}` : ''}`;
    default:
      return `Olá, ${nome}! Sobre o seu pedido #${p.numero} no site:`;
  }
}

function Selo({ status }: { status: StatusPedidoSite }) {
  const s = STATUS_PEDIDO_SITE[status];
  return <span className={cn('inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold', s.cor)}>{s.nome}</span>;
}

export default function PedidosSitePage({ onAbrirVenda }: { onAbrirVenda?: (balcaoOrderId: string) => void }) {
  const { data: pedidos = [], isLoading, error } = usePedidosSite();
  const [filtro, setFiltro] = useState<Filtro>('abertos');
  const [abertoId, setAbertoId] = useState<string | null>(null);
  const [config, setConfig] = useState(false);
  const qc = useQueryClient();

  // Voltou da tela "Autorizar" do Melhor Envio: avisa, limpa o endereço e reabre a configuração
  useEffect(() => {
    const url = new URL(window.location.href);
    const r = url.searchParams.get('melhor_envio');
    if (!r) return;
    url.searchParams.delete('melhor_envio');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    if (r === 'conectado') toast.success('Melhor Envio conectado! Confira o CEP de onde a loja posta e ligue o envio.');
    else if (r === 'cancelado') toast.info('Conexão com o Melhor Envio cancelada.');
    else if (r === 'expirou') toast.error('A autorização demorou demais. Clique em "Conectar Melhor Envio" de novo.');
    else toast.error('Não consegui conectar o Melhor Envio. Tente de novo.');
    qc.invalidateQueries({ queryKey: ['melhor-envio-status'] });
    setConfig(true);
  }, [qc]);

  const contagem = useMemo(() => {
    const c: Record<string, number> = {};
    for (const f of FILTROS) c[f.id] = pedidos.filter((p) => f.status.includes(p.status)).length;
    return c;
  }, [pedidos]);
  const lista = pedidos.filter((p) => FILTROS.find((f) => f.id === filtro)!.status.includes(p.status));
  const aberto = pedidos.find((p) => p.id === abertoId) ?? null;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold"><Globe className="h-5 w-5 text-primary" /> Pedidos do site</h2>
          <p className="text-sm text-muted-foreground">Compras feitas pelos clientes na sua loja online.</p>
        </div>
        <Button variant="outline" className="h-10 shrink-0" onClick={() => setConfig(true)}>
          <Settings2 className="h-4 w-4" /> <span className="hidden sm:inline">Entrega e pagamento</span>
        </Button>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1">
        {FILTROS.map((f) => (
          <button key={f.id} type="button" onClick={() => setFiltro(f.id)}
            className={cn('shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors',
              filtro === f.id ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground')}>
            {f.nome} <span className="ml-1 text-xs opacity-70">{contagem[f.id] ?? 0}</span>
          </button>
        ))}
      </div>

      {error ? (
        <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-400">
          Não consegui carregar os pedidos: {(error as Error).message}
        </p>
      ) : isLoading ? (
        <div className="space-y-2">{[...Array(3)].map((_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)}</div>
      ) : lista.length === 0 ? (
        <div className="py-12 text-center text-muted-foreground">
          <ShoppingBag className="mx-auto mb-3 h-12 w-12 opacity-30" />
          <p>{filtro === 'abertos' ? 'Nenhum pedido em aberto.' : 'Nenhum pedido aqui.'}</p>
        </div>
      ) : (
        <div className="space-y-2">
          {lista.map((p) => (
            <button key={p.id} type="button" onClick={() => setAbertoId(p.id)}
              className="w-full rounded-xl border border-border bg-card p-3 text-left transition-colors hover:border-primary/50">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold">#{p.numero} · {p.cliente_nome}</p>
                  <p className="text-xs text-muted-foreground">
                    {dataHora(p.created_at)} · {p.itens.reduce((s, i) => s + i.quantidade, 0)} item(ns) ·{' '}
                    {p.entrega_tipo === 'retirada' ? 'Retirada' : p.entrega_nome}
                  </p>
                </div>
                <span className="shrink-0 text-lg font-black">{brl(p.total)}</span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Selo status={p.status} />
                {p.nota && p.nota.status !== 'cancelada' && (
                  <span className="text-[11px] text-muted-foreground">Venda nº {p.nota.numero} {p.nota.status === 'aberta' ? '(aberta no Balcão)' : '(finalizada)'}</span>
                )}
              </div>
            </button>
          ))}
        </div>
      )}

      {aberto && <DetalhePedido pedido={aberto} onClose={() => setAbertoId(null)} onAbrirVenda={onAbrirVenda} />}
      <ConfigEntregaDialog open={config} onClose={() => setConfig(false)} />
    </div>
  );
}

function DetalhePedido({ pedido: p, onClose, onAbrirVenda }: { pedido: PedidoSite; onClose: () => void; onAbrirVenda?: (id: string) => void }) {
  const mudar = useMudarStatusPedido();
  const abrirNoBalcao = useAbrirPedidoNoBalcao();
  const dataEntrega = useDataEntregaPedido();
  const [corrigindoData, setCorrigindoData] = useState(false);
  const nota = p.nota && p.nota.status !== 'cancelada' ? p.nota : null;
  const vendaFinalizada = nota?.status === 'finalizada' || nota?.status === 'fiado';
  const irParaBalcao = () => abrirNoBalcao.mutate(p.id, {
    onSuccess: (id) => { onClose(); onAbrirVenda?.(id); },
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui abrir no Balcão'),
  });
  const [rastreio, setRastreio] = useState(p.rastreio ?? '');
  const [cancelando, setCancelando] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [confirmarConclusao, setConfirmarConclusao] = useState(false);
  const whats = linkWhats(p, mensagemPadrao(p));

  const ir = (status: StatusPedidoSite, extra?: { rastreio?: string; motivo?: string }, msg?: string) =>
    mudar.mutate({ id: p.id, status, ...extra }, {
      onSuccess: () => { toast.success(msg ?? 'Pedido atualizado'); setCancelando(false); setConfirmarConclusao(false); },
      onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui atualizar'),
    });

  const aberto = ['novo', 'pago', 'enviado'].includes(p.status);
  const e = p.entrega_endereco;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Pedido #{p.numero}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Selo status={p.status} />
            <span className="text-xs text-muted-foreground">feito em {dataHora(p.created_at)}</span>
          </div>

          <section className="space-y-1 rounded-lg border border-border p-3">
            <p className="font-semibold">{p.cliente_nome}</p>
            {p.cliente_telefone && <p className="text-muted-foreground">WhatsApp: {fone(p.cliente_telefone)}</p>}
            {p.cliente_email && <p className="text-muted-foreground">{p.cliente_email}</p>}
            {p.cliente_cpf && <p className="text-muted-foreground">CPF: {cpf(p.cliente_cpf)}</p>}
            {whats && (
              <Button asChild size="sm" className="mt-2 bg-[#25D366] text-white hover:bg-[#20ba5a]">
                <a href={whats} target="_blank" rel="noopener noreferrer"><MessageCircle className="h-4 w-4" /> Chamar no WhatsApp</a>
              </Button>
            )}
          </section>

          <section className="rounded-lg border border-border p-3">
            <p className="mb-2 font-semibold">Itens</p>
            <div className="space-y-2">
              {p.itens.map((i) => (
                <div key={i.id} className="flex items-center gap-2">
                  {i.foto ? <img src={i.foto} alt="" className="h-10 w-10 rounded object-cover" /> : <div className="h-10 w-10 rounded bg-muted" />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate">{i.nome}</p>
                    <p className="text-xs text-muted-foreground">{i.quantidade} × {brl(i.preco_unit)}</p>
                  </div>
                  <span className="font-semibold">{brl(i.subtotal)}</span>
                </div>
              ))}
            </div>
            <div className="mt-3 space-y-1 border-t border-border pt-2">
              <Linha nome="Produtos" valor={brl(p.subtotal)} />
              {p.desconto > 0 && <Linha nome="Desconto Pix" valor={`- ${brl(p.desconto)}`} />}
              <Linha nome="Entrega" valor={p.frete > 0 ? brl(p.frete) : 'Grátis'} />
              <Linha nome="Total" valor={brl(p.total)} forte />
              <p className="pt-1 text-xs text-muted-foreground">Pagamento escolhido: <b>{PAGAMENTO_SITE[p.pagamento] ?? p.pagamento}</b></p>
              {p.status === 'novo' && p.cobranca && (
                <p className="mt-1 rounded-md bg-primary/10 p-2 text-xs">
                  Cliente pagando online ({p.cobranca.forma === 'pix' ? 'Pix' : 'cartão'}). Quando o pagamento cair, a venda
                  finaliza sozinha (estoque e caixa) e o pedido passa para <b>Pago — separar</b>. Não precisa cobrar.
                </p>
              )}
            </div>
          </section>

          <section className="rounded-lg border border-border p-3">
            <p className="mb-1 flex items-center gap-1.5 font-semibold">
              {p.entrega_tipo === 'retirada' ? <Store className="h-4 w-4" /> : <Truck className="h-4 w-4" />} {p.entrega_nome}
            </p>
            {p.entrega_prazo && <p className="text-xs text-muted-foreground">{p.entrega_prazo}</p>}
            {e && (
              <p className="mt-1">
                {e.destinatario}<br />
                {e.logradouro}, {e.numero}{e.complemento ? ` - ${e.complemento}` : ''}<br />
                {e.bairro} · {e.cidade}-{e.uf} · CEP {cep(e.cep)}
                {e.referencia && <><br />Ref.: {e.referencia}</>}
              </p>
            )}
            {p.rastreio && <p className="mt-1 text-xs">Rastreio: <b>{p.rastreio}</b></p>}
            {p.status === 'concluido' && p.entregue_em && (() => {
              const fim = fimArrependimento(p.entregue_em);
              const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bahia' });
              const br = (d: string) => d.split('-').reverse().join('/');
              return (
                <div className="mt-1 text-xs">
                  <p>
                    {p.entrega_tipo === 'retirada' ? 'Retirado' : 'Entregue'} em <b>{new Date(p.entregue_em).toLocaleDateString('pt-BR', { timeZone: 'America/Bahia' })}</b>
                    {' · '}{hoje <= fim ? <>cliente pode desistir até <b>{br(fim)}</b></> : <span className="text-muted-foreground">prazo de desistência acabou em {br(fim)}</span>}
                    {!corrigindoData && <button type="button" className="ml-2 underline text-muted-foreground" onClick={() => setCorrigindoData(true)}>corrigir data</button>}
                  </p>
                  {corrigindoData && (
                    <form className="mt-1 flex items-center gap-2" onSubmit={(ev) => {
                      ev.preventDefault();
                      const d = String(new FormData(ev.currentTarget).get('data') ?? '');
                      dataEntrega.mutate({ id: p.id, data: d }, {
                        onSuccess: () => { toast.success('Data de entrega corrigida'); setCorrigindoData(false); },
                        onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui corrigir'),
                      });
                    }}>
                      <Input type="date" name="data" required className="h-8 w-40" max={hoje}
                        defaultValue={new Date(p.entregue_em).toLocaleDateString('en-CA', { timeZone: 'America/Bahia' })} />
                      <Button size="sm" className="h-8" disabled={dataEntrega.isPending}>Salvar</Button>
                      <Button size="sm" type="button" variant="ghost" className="h-8" onClick={() => setCorrigindoData(false)}>Voltar</Button>
                    </form>
                  )}
                  <p className="text-muted-foreground">Dia em que o cliente recebeu (veja no rastreio). Conta os 7 dias de arrependimento no site.</p>
                </div>
              );
            })()}
          </section>

          {p.observacao && (
            <section className="rounded-lg border border-border p-3">
              <p className="mb-1 font-semibold">Observação do cliente</p>
              <p className="whitespace-pre-wrap">{p.observacao}</p>
            </section>
          )}
          {p.status === 'cancelado' && p.motivo_cancelamento && (
            <p className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-red-400">Motivo: {p.motivo_cancelamento}</p>
          )}

          {onAbrirVenda && (aberto || nota) && (
            <section className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
              <p className="font-semibold">
                {!nota ? 'Venda ainda não lançada no Balcão'
                  : vendaFinalizada ? `Venda nº ${nota.numero} finalizada no Balcão`
                  : `Venda nº ${nota.numero} aberta no Balcão`}
              </p>
              <p className="text-xs text-muted-foreground">
                {vendaFinalizada ? 'Estoque e caixa já atualizados.'
                  : `Abre a venda com os itens, a entrega e o desconto do site. Ao finalizar lá: sai do estoque, entra no caixa e o pedido fica como pago.${p.entrega_tipo === 'retirada' ? '' : ' A nota fiscal sai aqui, em "Faturar pedido", quando for separar o pacote.'}`}
              </p>
              <Button className="h-11 w-full" disabled={abrirNoBalcao.isPending} onClick={irParaBalcao}>
                {abrirNoBalcao.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Receipt className="h-4 w-4" />}
                {nota ? 'Ver venda no Balcão' : 'Abrir venda no Balcão'}
              </Button>
            </section>
          )}

          {nota?.status === 'finalizada' && p.balcao_order_id && p.status !== 'cancelado' && (
            <FaturarPedidoSite pedidoId={p.id} balcaoOrderId={p.balcao_order_id} entregaTipo={p.entrega_tipo} clienteEmail={p.cliente_email} clienteTelefone={p.cliente_telefone} />
          )}

          {aberto && !cancelando && !confirmarConclusao && (
            <div className="space-y-2">
              {p.status === 'novo' && (
                <Button className="h-11 w-full" disabled={mudar.isPending} onClick={() => ir('pago', undefined, 'Pagamento confirmado')}>
                  <Check className="h-4 w-4" /> Pagamento confirmado
                </Button>
              )}
              {p.status === 'pago' && (
                <>
                  {p.entrega_tipo === 'correios' && (
                    <Input placeholder="Código de rastreio (opcional)" value={rastreio} onChange={(ev) => setRastreio(ev.target.value)} />
                  )}
                  <Button className="h-11 w-full" disabled={mudar.isPending}
                    onClick={() => ir('enviado', { rastreio }, p.entrega_tipo === 'retirada' ? 'Marcado como pronto para retirar' : 'Marcado como enviado')}>
                    {p.entrega_tipo === 'retirada' ? <><PackageCheck className="h-4 w-4" /> Pronto para retirar</> : <><Truck className="h-4 w-4" /> Saiu para entrega</>}
                  </Button>
                </>
              )}
              {p.status === 'enviado' && (
                <Button className="h-11 w-full" disabled={mudar.isPending}
                  onClick={() => (vendaFinalizada ? ir('concluido', undefined, 'Pedido concluído') : setConfirmarConclusao(true))}>
                  <Check className="h-4 w-4" /> Entregue — concluir pedido
                </Button>
              )}
              {p.status === 'enviado' && p.entrega_tipo !== 'retirada' ? (
                // Trava (também no banco): saiu para entrega não cancela; devolução é pela venda no Balcão
                <p className="flex gap-1.5 text-xs text-muted-foreground">
                  <Ban className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  Pedido já saiu para entrega: não pode mais ser cancelado. Se o cliente devolver (ele tem 7 dias pelo direito de arrependimento), use "Devolver item" na venda do Balcão e, se o pedido tem nota, "Devolução" em Notas fiscais.
                </p>
              ) : (
                <Button variant="outline" className="h-10 w-full text-red-400" onClick={() => setCancelando(true)}>
                  <Ban className="h-4 w-4" /> Cancelar pedido
                </Button>
              )}
              <p className="flex gap-1.5 text-xs text-muted-foreground">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                Os produtos ficam reservados no site até a venda ser finalizada no Balcão (ou o pedido cancelado).
              </p>
            </div>
          )}

          {confirmarConclusao && (
            <div className="space-y-2 rounded-lg border border-yellow-500/40 bg-yellow-500/10 p-3">
              <p className="font-semibold">A venda deste pedido ainda não foi finalizada no Balcão</p>
              <p className="text-xs text-muted-foreground">
                Sem finalizar a venda, o estoque não baixa e o valor não entra no caixa. Concluir mesmo assim?
              </p>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setConfirmarConclusao(false)}>Voltar</Button>
                <Button className="flex-1" disabled={mudar.isPending} onClick={() => ir('concluido', undefined, 'Pedido concluído')}>
                  {mudar.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Sim, concluir
                </Button>
              </div>
            </div>
          )}

          {cancelando && (
            <div className="space-y-2 rounded-lg border border-red-500/40 bg-red-500/10 p-3">
              <p className="font-semibold">Cancelar o pedido #{p.numero}?</p>
              <Input placeholder="Motivo (o cliente vê no site)" value={motivo} onChange={(ev) => setMotivo(ev.target.value)} />
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setCancelando(false)}>Voltar</Button>
                <Button variant="destructive" className="flex-1" disabled={mudar.isPending}
                  onClick={() => ir('cancelado', { motivo }, 'Pedido cancelado')}>
                  {mudar.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Cancelar pedido
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Linha({ nome, valor, forte }: { nome: string; valor: string; forte?: boolean }) {
  return (
    <div className={cn('flex justify-between', forte && 'text-base font-black')}>
      <span className={forte ? '' : 'text-muted-foreground'}>{nome}</span>
      <span>{valor}</span>
    </div>
  );
}
