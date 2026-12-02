// Aviso de VENDA NOVA no site, por cima de qualquer tela (como o aviso da agenda).
// Aparece na hora em que o cliente compra (tempo real) e, se o app estava fechado, assim que abrir.
// Some para quem já viu; cada pessoa da equipe (dono e balcão) vê o seu.
import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ShoppingBag, Store, Truck, Loader2, Receipt } from 'lucide-react';
import { toast } from 'sonner';
import { usePedidosNaoVistos, useAbrirPedidoNoBalcao, PAGAMENTO_SITE } from '@/hooks/useLojaOnline';

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function quando(iso: string) {
  const d = new Date(iso);
  const hoje = new Date();
  const ontem = new Date(); ontem.setDate(hoje.getDate() - 1);
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === hoje.toDateString()) return `hoje às ${hora}`;
  if (d.toDateString() === ontem.toDateString()) return `ontem às ${hora}`;
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${hora}`;
}

/** "Plim" curto feito no próprio navegador (sem arquivo de som). */
function tocarAviso() {
  try {
    const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    [880, 1320].forEach((freq, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = freq;
      o.type = 'sine';
      const t = ctx.currentTime + i * 0.18;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.4);
    });
    setTimeout(() => ctx.close(), 1200);
  } catch { /* navegador sem som liberado */ }
}

export function PedidoSiteAlerta({ ligado, onAbrirVenda, onVerPedidos }: {
  ligado: boolean;
  onAbrirVenda: (balcaoOrderId: string) => void;
  onVerPedidos: () => void;
}) {
  const { pedidos, marcarVistos } = usePedidosNaoVistos(ligado);
  const abrir = useAbrirPedidoNoBalcao();
  const [abrindo, setAbrindo] = useState<string | null>(null);
  const jaTocou = useRef(new Set<string>());

  const aberto = ligado && pedidos.length > 0;

  // Toca o som uma vez por pedido novo que aparece
  useEffect(() => {
    const novos = pedidos.filter((p) => !jaTocou.current.has(p.id));
    if (novos.length) {
      novos.forEach((p) => jaTocou.current.add(p.id));
      tocarAviso();
    }
  }, [pedidos]);

  const fecharTodos = () => marcarVistos(pedidos.map((p) => p.id));

  const abrirNoBalcao = async (id: string) => {
    setAbrindo(id);
    try {
      const nota = await abrir.mutateAsync(id);
      await marcarVistos([id]);
      onAbrirVenda(nota);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não consegui abrir no Balcão');
    } finally {
      setAbrindo(null);
    }
  };

  const total = pedidos.reduce((s, p) => s + p.total, 0);

  return (
    <Dialog open={aberto} onOpenChange={(o) => { if (!o) fecharTodos(); }}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto border-green-500/50">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-green-500/15">
              <ShoppingBag className="h-5 w-5 text-green-500" />
            </span>
            {pedidos.length === 1 ? 'Venda nova no site!' : `${pedidos.length} vendas novas no site!`}
          </DialogTitle>
        </DialogHeader>
        {pedidos.length > 1 && (
          <p className="-mt-2 text-sm text-muted-foreground">Total: <b className="text-foreground">{brl(total)}</b></p>
        )}

        <div className="space-y-3">
          {pedidos.map((p) => (
            <div key={p.id} className="space-y-2 rounded-xl border border-border p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold">#{p.numero} · {p.cliente_nome}</p>
                  <p className="text-xs text-muted-foreground">Feito {quando(p.created_at)} · {p.qtd_itens} item(ns)</p>
                </div>
                <span className="shrink-0 text-lg font-black">{brl(p.total)}</span>
              </div>
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {p.entrega_tipo === 'retirada' ? <Store className="h-3.5 w-3.5" /> : <Truck className="h-3.5 w-3.5" />}
                {p.entrega_nome} · pagar com {PAGAMENTO_SITE[p.pagamento] ?? p.pagamento}
              </p>
              <Button className="h-11 w-full" disabled={!!abrindo} onClick={() => abrirNoBalcao(p.id)}>
                {abrindo === p.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Receipt className="h-4 w-4" />}
                Abrir venda no Balcão
              </Button>
            </div>
          ))}
        </div>

        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={() => { fecharTodos(); onVerPedidos(); }}>Ver pedidos do site</Button>
          <Button variant="ghost" className="flex-1" onClick={fecharTodos}>Fechar</Button>
        </div>
        <p className="text-center text-[11px] text-muted-foreground">
          A venda abre no Balcão com os itens. Ao finalizar lá, sai do estoque, entra no caixa e o pedido fica como pago.
        </p>
      </DialogContent>
    </Dialog>
  );
}
