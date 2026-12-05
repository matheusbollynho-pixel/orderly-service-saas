// Entrega e pagamento do site: retirada na loja, entrega na cidade (faixa de CEP, taxa, frete grátis
// acima de um valor), envio para todo o Brasil pelo Melhor Envio e desconto no Pix.
// O site lê isso e o pedido é calculado no banco com estes valores.
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Loader2, Store, Truck, QrCode, Package, Link2, Unplug, AlertTriangle, CreditCard } from 'lucide-react';
import { toast } from 'sonner';
import {
  useLojaConfig, useSalvarLojaConfig, CONFIG_PADRAO, type LojaConfig,
  useMelhorEnvioStatus, useConectarMelhorEnvio, useDesconectarMelhorEnvio, useProdutosSiteSemMedidas,
} from '@/hooks/useLojaOnline';

type Form = Omit<LojaConfig, 'store_id' | 'local_taxa' | 'local_gratis_acima' | 'pix_desconto_pct' | 'origem_cep' | 'correios_dias_extra'> & {
  local_taxa: string; local_gratis_acima: string; pix_desconto_pct: string; origem_cep: string; correios_dias_extra: string;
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
  const me = useMelhorEnvioStatus(open);
  const conectar = useConectarMelhorEnvio();
  const desconectar = useDesconectarMelhorEnvio();
  const conectado = !!me.data?.conectado;
  const semMedidas = useProdutosSiteSemMedidas(open && conectado);
  const [f, setF] = useState<Form | null>(null);

  useEffect(() => {
    if (!open || !data) return;
    setF({
      ...data,
      local_taxa: paraTexto(data.local_taxa),
      local_gratis_acima: paraTexto(data.local_gratis_acima),
      pix_desconto_pct: paraTexto(data.pix_desconto_pct),
      origem_cep: data.origem_cep ?? '',
      correios_dias_extra: String(data.correios_dias_extra ?? 1),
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
    const diasExtra = f.correios_dias_extra.trim() === '' ? 0 : Number(f.correios_dias_extra);
    if (!Number.isInteger(diasExtra) || diasExtra < 0 || diasExtra > 15) {
      toast.error('Dias para separar e postar: de 0 a 15.');
      return;
    }
    if (f.origem_cep !== '' && f.origem_cep.length !== 8) { toast.error('Confira o CEP de onde a loja posta.'); return; }
    // Status do Melhor Envio ainda carregando (ou falhou): mantém o que estava salvo, não desliga sem querer
    const correios = me.data ? conectado && f.correios_ativo : f.correios_ativo;
    if (correios && f.origem_cep.length !== 8) { toast.error('Informe o CEP de onde a loja posta as encomendas.'); return; }
    if (!f.retirada_ativa && !f.local_ativo && !correios) {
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
      correios_ativo: correios,
      origem_cep: f.origem_cep || null,
      correios_dias_extra: diasExtra,
      pix_desconto_pct: pix,
      cartao_parcelas_max: f.cartao_parcelas_max,
      cartao_sem_juros_ate: Math.min(f.cartao_sem_juros_ate, f.cartao_parcelas_max),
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

            <section className="space-y-3 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <Label className="flex items-center gap-2 text-base"><Package className="h-4 w-4" /> Correios e transportadoras</Label>
                {conectado && <Switch checked={f.correios_ativo} onCheckedChange={(v) => set('correios_ativo', v)} />}
              </div>
              {me.isLoading ? (
                <div className="flex justify-center py-2"><Loader2 className="h-4 w-4 animate-spin" /></div>
              ) : !conectado ? (
                <>
                  <p className="text-xs text-muted-foreground">
                    Envio para todo o Brasil pelo Melhor Envio: o cliente vê o preço e o prazo de cada transportadora no site.
                    Conecte a conta Melhor Envio da loja (as etiquetas são pagas pela carteira de lá).
                  </p>
                  <Button variant="outline" className="w-full" disabled={conectar.isPending}
                    onClick={() => conectar.mutate(undefined, { onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui abrir o Melhor Envio') })}>
                    {conectar.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />} Conectar Melhor Envio
                  </Button>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2 py-1.5 text-xs">
                    <span className="min-w-0 truncate">
                      Conta conectada{me.data?.conta_nome ? `: ${me.data.conta_nome}` : ''}{me.data?.conta_email ? ` (${me.data.conta_email})` : ''}
                    </span>
                    <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-xs" disabled={desconectar.isPending}
                      onClick={() => {
                        if (!window.confirm('Desconectar o Melhor Envio? O site para de oferecer envio pelos Correios e transportadoras.')) return;
                        desconectar.mutate(undefined, {
                          onSuccess: () => { set('correios_ativo', false); toast.success('Melhor Envio desconectado'); },
                          onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui desconectar'),
                        });
                      }}>
                      <Unplug className="h-3.5 w-3.5" /> Desconectar
                    </Button>
                  </div>
                  {me.data && !me.data.confere_entregas && (
                    <div className="space-y-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
                      <p>Reconecte o Melhor Envio para o sistema marcar o pedido como <b>entregue sozinho</b> quando a etiqueta for entregue (conta o prazo de 7 dias do cliente). É só autorizar de novo na página deles. <b>Opcional:</b> se não conseguir entrar lá, feche a página — a conexão atual continua funcionando (frete e etiquetas) e você marca "Entregue — concluir" à mão.</p>
                      <Button variant="outline" size="sm" className="h-7 text-xs" disabled={conectar.isPending}
                        onClick={() => conectar.mutate(undefined, { onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui abrir o Melhor Envio') })}>
                        <Link2 className="h-3.5 w-3.5" /> Reconectar Melhor Envio
                      </Button>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <Label>CEP de onde posta</Label>
                      <Input inputMode="numeric" value={mostrarCep(f.origem_cep)} onChange={(e) => set('origem_cep', soDigitos(e.target.value))} placeholder="48603-500" />
                    </div>
                    <div>
                      <Label>Dias para separar e postar</Label>
                      <Input inputMode="numeric" value={f.correios_dias_extra} onChange={(e) => set('correios_dias_extra', e.target.value.replace(/\D/g, '').slice(0, 2))} placeholder="1" />
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">Os dias são somados ao prazo da transportadora no que o cliente vê.</p>
                  {!!semMedidas.data && (
                    <p className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2 py-1.5 text-xs text-amber-700 dark:text-amber-400">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        {semMedidas.data === 1 ? '1 produto do site está' : `${semMedidas.data} produtos do site estão`} sem peso ou medidas.
                        Carrinho com esses produtos não mostra frete por transportadora; preencha no cadastro do produto (parte "Loja online").
                      </span>
                    </p>
                  )}
                </>
              )}
            </section>

            <section className="space-y-2 rounded-lg border border-border p-3">
              <Label className="flex items-center gap-2 text-base"><QrCode className="h-4 w-4" /> Desconto no Pix (%)</Label>
              <Input inputMode="decimal" value={f.pix_desconto_pct} onChange={(e) => set('pix_desconto_pct', e.target.value)} placeholder="0" className="w-28" />
              <p className="text-xs text-muted-foreground">Sobre o valor dos produtos (sem a entrega). 0 = sem desconto.</p>
            </section>

            <section className="space-y-2 rounded-lg border border-border p-3">
              <Label className="flex items-center gap-2 text-base"><CreditCard className="h-4 w-4" /> Cartão de crédito no site</Label>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>Parcelar em até</span>
                <select value={f.cartao_parcelas_max} onChange={(e) => set('cartao_parcelas_max', Number(e.target.value))}
                  className="h-9 rounded-md border border-input bg-background px-2">
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n === 1 ? 'só à vista' : `${n}x`}</option>)}
                </select>
                {f.cartao_parcelas_max > 1 && (
                  <>
                    <span>· sem juros até</span>
                    <select value={Math.min(f.cartao_sem_juros_ate, f.cartao_parcelas_max)} onChange={(e) => set('cartao_sem_juros_ate', Number(e.target.value))}
                      className="h-9 rounded-md border border-input bg-background px-2">
                      {Array.from({ length: f.cartao_parcelas_max }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n === 1 ? 'só à vista' : `${n}x`}</option>)}
                    </select>
                  </>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Sem juros: a loja paga a taxa do Asaas. Com juros: o cliente paga o acréscimo da tabela em
                Configurações › Cobrança online (Repassar juros); parcela sem % na tabela não aparece no site.
              </p>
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
