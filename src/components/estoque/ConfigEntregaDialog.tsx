// Entrega e pagamento do site: retirada na loja, entrega na cidade (faixa de CEP, taxa, frete grátis
// acima de um valor) e desconto no Pix. O site lê isso e o pedido é calculado no banco com estes valores.
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Loader2, Store, Truck, QrCode, Package } from 'lucide-react';
import { toast } from 'sonner';
import { useLojaConfig, useSalvarLojaConfig, CONFIG_PADRAO, type LojaConfig } from '@/hooks/useLojaOnline';

type Form = Omit<LojaConfig, 'store_id' | 'local_taxa' | 'local_gratis_acima' | 'pix_desconto_pct'> & {
  local_taxa: string; local_gratis_acima: string; pix_desconto_pct: string;
};

const soDigitos = (v: string) => v.replace(/\D/g, '').slice(0, 8);
const mostrarCep = (v: string) => (v.length > 5 ? `${v.slice(0, 5)}-${v.slice(5)}` : v);
const numero = (v: string) => {
  const t = v.trim().replace(/\./g, '').replace(',', '.');
  return t === '' ? null : Number(t);
};
const paraTexto = (v: number | null) => (v == null ? '' : String(v).replace('.', ','));

export function ConfigEntregaDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, isLoading } = useLojaConfig();
  const salvar = useSalvarLojaConfig();
  const [f, setF] = useState<Form | null>(null);

  useEffect(() => {
    if (!open || !data) return;
    setF({
      ...data,
      local_taxa: paraTexto(data.local_taxa),
      local_gratis_acima: paraTexto(data.local_gratis_acima),
      pix_desconto_pct: paraTexto(data.pix_desconto_pct),
    });
  }, [open, data]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => (x ? { ...x, [k]: v } : x));

  const enviar = () => {
    if (!f) return;
    const taxa = numero(f.local_taxa) ?? 0;
    const gratis = numero(f.local_gratis_acima);
    const pix = numero(f.pix_desconto_pct) ?? 0;
    if ([taxa, pix].some((n) => Number.isNaN(n) || n < 0) || (gratis != null && (Number.isNaN(gratis) || gratis < 0))) {
      toast.error('Confira os valores: use só números (ex.: 10,00).');
      return;
    }
    if (pix > 30) { toast.error('Desconto no Pix de no máximo 30%.'); return; }
    if (f.local_ativo && (f.local_cep_inicio.length !== 8 || f.local_cep_fim.length !== 8 || f.local_cep_inicio > f.local_cep_fim)) {
      toast.error('Confira a faixa de CEP da entrega na cidade.');
      return;
    }
    if (!f.retirada_ativa && !f.local_ativo) {
      toast.error('Deixe ao menos uma forma de entrega ligada.');
      return;
    }
    salvar.mutate({
      retirada_ativa: f.retirada_ativa,
      retirada_prazo: f.retirada_prazo.trim() || CONFIG_PADRAO.retirada_prazo,
      local_ativo: f.local_ativo,
      local_nome: f.local_nome.trim() || CONFIG_PADRAO.local_nome,
      local_cep_inicio: f.local_cep_inicio.padEnd(8, '0'),
      local_cep_fim: f.local_cep_fim.padEnd(8, '0'),
      local_taxa: taxa,
      local_gratis_acima: gratis,
      local_prazo: f.local_prazo.trim() || CONFIG_PADRAO.local_prazo,
      correios_ativo: false,
      pix_desconto_pct: pix,
    }, {
      onSuccess: () => { toast.success('Entrega e pagamento do site salvos'); onClose(); },
      onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui salvar'),
    });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader><DialogTitle>Entrega e pagamento do site</DialogTitle></DialogHeader>
        {isLoading || !f ? (
          <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : (
          <div className="space-y-4 text-sm">
            <section className="space-y-3 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <Label className="flex items-center gap-2 text-base"><Store className="h-4 w-4" /> Retirar na loja</Label>
                <Switch checked={f.retirada_ativa} onCheckedChange={(v) => set('retirada_ativa', v)} />
              </div>
              {f.retirada_ativa && (
                <div>
                  <Label>Prazo que o cliente vê</Label>
                  <Input value={f.retirada_prazo} onChange={(e) => set('retirada_prazo', e.target.value)} maxLength={80} />
                </div>
              )}
            </section>

            <section className="space-y-3 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <Label className="flex items-center gap-2 text-base"><Truck className="h-4 w-4" /> Entrega na cidade</Label>
                <Switch checked={f.local_ativo} onCheckedChange={(v) => set('local_ativo', v)} />
              </div>
              {f.local_ativo && (
                <>
                  <div>
                    <Label>Nome que o cliente vê</Label>
                    <Input value={f.local_nome} onChange={(e) => set('local_nome', e.target.value)} maxLength={60} placeholder="Entrega em Paulo Afonso" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Label>CEP de</Label>
                      <Input inputMode="numeric" value={mostrarCep(f.local_cep_inicio)} onChange={(e) => set('local_cep_inicio', soDigitos(e.target.value))} placeholder="48600-000" />
                    </div>
                    <div>
                      <Label>CEP até</Label>
                      <Input inputMode="numeric" value={mostrarCep(f.local_cep_fim)} onChange={(e) => set('local_cep_fim', soDigitos(e.target.value))} placeholder="48609-999" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Label>Taxa de entrega (R$)</Label>
                      <Input inputMode="decimal" value={f.local_taxa} onChange={(e) => set('local_taxa', e.target.value)} placeholder="10,00" />
                    </div>
                    <div>
                      <Label>Grátis a partir de (R$)</Label>
                      <Input inputMode="decimal" value={f.local_gratis_acima} onChange={(e) => set('local_gratis_acima', e.target.value)} placeholder="vazio = nunca" />
                    </div>
                  </div>
                  <div>
                    <Label>Prazo que o cliente vê</Label>
                    <Input value={f.local_prazo} onChange={(e) => set('local_prazo', e.target.value)} maxLength={80} />
                  </div>
                </>
              )}
            </section>

            <section className="space-y-2 rounded-lg border border-dashed border-border p-3 text-muted-foreground">
              <p className="flex items-center gap-2 font-medium"><Package className="h-4 w-4" /> Correios e transportadoras</p>
              <p className="text-xs">Em breve, pelo Melhor Envio. Para cotar, cada produto precisa de peso e medidas (no cadastro do produto, parte "Loja online").</p>
            </section>

            <section className="space-y-2 rounded-lg border border-border p-3">
              <Label className="flex items-center gap-2 text-base"><QrCode className="h-4 w-4" /> Desconto no Pix (%)</Label>
              <Input inputMode="decimal" value={f.pix_desconto_pct} onChange={(e) => set('pix_desconto_pct', e.target.value)} placeholder="0" className="w-28" />
              <p className="text-xs text-muted-foreground">Sobre o valor dos produtos (sem a entrega). 0 = sem desconto.</p>
            </section>

            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={onClose}>Cancelar</Button>
              <Button className="flex-1" disabled={salvar.isPending} onClick={enviar}>
                {salvar.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Salvar
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
