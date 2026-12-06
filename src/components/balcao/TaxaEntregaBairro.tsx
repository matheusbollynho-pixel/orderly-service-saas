// Balcão: botão "Taxa de entrega" — escolhe o bairro e a taxa entra como item, pela regra de
// Configurações › Loja › Entrega por bairro. Só aparece se a loja tiver bairros cadastrados.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Truck } from 'lucide-react';
import { toast } from 'sonner';
import { useBairros } from '@/hooks/useBairros';
import { resumoRegra, taxaDoBairro, type Bairro } from '@/lib/entregaBairro';

export const PREFIXO_TAXA_ENTREGA = 'Taxa de entrega';

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function TaxaEntregaBairro({ subtotal, disabled, onAdicionar }: {
  subtotal: number;                      // compras da nota, sem taxa de entrega já lançada
  disabled?: boolean;
  onAdicionar: (descricao: string, valor: number) => Promise<void>;
}) {
  const { data: bairros } = useBairros();
  const [aberto, setAberto] = useState(false);
  const [busca, setBusca] = useState('');
  const [escolhido, setEscolhido] = useState<Bairro | null>(null);
  const [salvando, setSalvando] = useState(false);

  if (!bairros?.length) return null;

  const lista = bairros.filter((b) => b.nome.toLowerCase().includes(busca.trim().toLowerCase()));
  const r = escolhido ? taxaDoBairro(escolhido, subtotal) : null;

  const fechar = () => { setAberto(false); setBusca(''); setEscolhido(null); };

  const lancar = async () => {
    if (!escolhido || !r) return;
    if ('motivo' in r) { toast.error(r.motivo); return; }
    if ('valor' in r && r.valor <= 0) { toast.success(`Entrega grátis no bairro ${escolhido.nome} para esta compra.`); fechar(); return; }
    setSalvando(true);
    try {
      await onAdicionar(`${PREFIXO_TAXA_ENTREGA} - ${escolhido.nome}`, 'valor' in r ? r.valor : 0);
      fechar();
    } finally {
      setSalvando(false);
    }
  };

  return (
    <>
      <Button type="button" variant="outline" size="sm" className="gap-1.5" disabled={disabled} onClick={() => setAberto(true)}>
        <Truck className="h-4 w-4" /> Taxa de entrega
      </Button>
      <Dialog open={aberto} onOpenChange={(v) => (v ? setAberto(true) : fechar())}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Taxa de entrega por bairro</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Compra atual: {brl(subtotal)}</p>
          <Input autoFocus value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Procurar bairro" />
          <ul className="max-h-64 space-y-1 overflow-y-auto">
            {lista.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  onClick={() => setEscolhido(b)}
                  className={`w-full rounded-md border px-3 py-2 text-left text-sm ${escolhido?.id === b.id ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted/40'}`}
                >
                  <span className="font-medium">{b.nome}</span>
                  <span className="block text-xs text-muted-foreground">{resumoRegra(b)}</span>
                </button>
              </li>
            ))}
            {!lista.length && <li className="px-1 text-sm text-muted-foreground">Nenhum bairro com esse nome. Lance a taxa como item avulso.</li>}
          </ul>
          {escolhido && r && (
            <p className={`text-sm font-medium ${'motivo' in r ? 'text-red-400' : ''}`}>
              {'motivo' in r ? r.motivo : (r.valor > 0 ? `Taxa: ${brl(r.valor)}` : 'Entrega grátis para esta compra')}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={fechar}>Cancelar</Button>
            <Button disabled={!escolhido || salvando || (r ? 'motivo' in r : true)} onClick={lancar}>
              {r && 'valor' in r && r.valor <= 0 ? 'Ok' : 'Lançar taxa'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
