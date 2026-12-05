// Conexão da conta Melhor Envio da loja (frete do site e "entregue sozinho"). Fica em Configurações › Loja online,
// só para o dono: desconectar tira o envio pelos Correios/transportadoras do site na hora.
// Voltando da tela "Autorizar" do Melhor Envio, o endereço chega com ?melhor_envio=conectado|cancelado|expirou|erro.
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Loader2, Link2, Package, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { useMelhorEnvioStatus, useConectarMelhorEnvio, useDesconectarMelhorEnvio } from '@/hooks/useLojaOnline';

export function MelhorEnvioConexao() {
  const qc = useQueryClient();
  const me = useMelhorEnvioStatus(true);
  const conectar = useConectarMelhorEnvio();
  const desconectar = useDesconectarMelhorEnvio();
  const conectado = !!me.data?.conectado;

  useEffect(() => {
    const url = new URL(window.location.href);
    const r = url.searchParams.get('melhor_envio');
    if (!r) return;
    url.searchParams.delete('melhor_envio');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    if (r === 'conectado') toast.success('Melhor Envio conectado! Em Pedidos do site › Entrega e pagamento confira o CEP de onde a loja posta e ligue o envio.');
    else if (r === 'cancelado') toast.info('Conexão com o Melhor Envio cancelada.');
    else if (r === 'expirou') toast.error('A autorização demorou demais. Clique em "Conectar Melhor Envio" de novo.');
    else toast.error('Não consegui conectar o Melhor Envio. Tente de novo.');
    qc.invalidateQueries({ queryKey: ['melhor-envio-status'] });
  }, [qc]);

  const abrir = () => conectar.mutate('/config?aba=loja-online', {
    onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui abrir o Melhor Envio'),
  });

  return (
    <section className="space-y-3 rounded-lg border border-border p-4 text-sm">
      <h3 className="flex items-center gap-2 text-base font-semibold"><Package className="h-4 w-4" /> Melhor Envio</h3>
      <p className="text-xs text-muted-foreground">
        Conta que calcula o frete dos Correios e transportadoras no site e avisa quando a encomenda foi entregue.
        As etiquetas são compradas no painel do Melhor Envio, com a carteira de lá.
      </p>
      {me.isLoading ? (
        <div className="flex justify-center py-2"><Loader2 className="h-4 w-4 animate-spin" /></div>
      ) : !conectado ? (
        <Button variant="outline" className="w-full" disabled={conectar.isPending} onClick={abrir}>
          {conectar.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />} Conectar Melhor Envio
        </Button>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2 py-1.5 text-xs">
            <span className="min-w-0 truncate">
              Conta conectada{me.data?.conta_nome ? `: ${me.data.conta_nome}` : ''}{me.data?.conta_email ? ` (${me.data.conta_email})` : ''}
            </span>
            <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-xs" disabled={desconectar.isPending}
              onClick={() => {
                if (!window.confirm('Desconectar o Melhor Envio? O site para de oferecer envio pelos Correios e transportadoras na hora.')) return;
                desconectar.mutate(undefined, {
                  onSuccess: () => toast.success('Melhor Envio desconectado'),
                  onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui desconectar'),
                });
              }}>
              <Unplug className="h-3.5 w-3.5" /> Desconectar
            </Button>
          </div>
          {me.data && !me.data.confere_entregas && (
            <div className="space-y-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
              <p>
                Reconecte para o sistema marcar o pedido como <b>entregue sozinho</b> quando a etiqueta for entregue
                (conta o prazo de 7 dias do cliente). <b>Opcional:</b> se não conseguir entrar no Melhor Envio, feche a
                página — a conexão atual continua funcionando e a equipe marca "Entregue — concluir" à mão.
              </p>
              <Button variant="outline" size="sm" className="h-7 text-xs" disabled={conectar.isPending} onClick={abrir}>
                <Link2 className="h-3.5 w-3.5" /> Reconectar Melhor Envio
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
