// v2: trocar a etapa da moto em 1 toque — o MESMO código no Quadro e dentro da OS.
// Sem mecânico abre "Quem vai fazer?"; Pronta chama onPronta (janela "Avisar o cliente?", com o desfazer);
// as outras mostram um aviso com [Desfazer] por 5 s.
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useMechanics } from '@/hooks/useMechanics';
import { useMudarEtapa } from '@/hooks/useOficina';
import { ETAPAS, precisaMecanico, type Etapa } from '@/lib/etapaOS';
import type { ServiceOrder } from '@/types/service-order';

type Destino = Exclude<Etapa, 'entregue'>;

export function useExecutarEtapa({ onPronta, onMudou }: {
  /** Moto ficou pronta: abre "Avisar o cliente?" (com o desfazer junto). */
  onPronta?: (nova: ServiceOrder, desfazer: () => Promise<boolean>) => void;
  /** A OS mudou (ou voltou, no desfazer): para quem mostra a OS aberta atualizar a tela. */
  onMudou?: (os: ServiceOrder) => void;
} = {}) {
  const { mechanics } = useMechanics();
  const { mudar, desfazer } = useMudarEtapa();
  const [escolher, setEscolher] = useState<{ os: ServiceOrder; destino: Destino } | null>(null);
  const [mexendo, setMexendo] = useState<string | null>(null);

  const executar = async (os: ServiceOrder, destino: Destino, mecanicoId?: string) => {
    if (!mecanicoId && precisaMecanico(destino, os.mechanic_id)) { setEscolher({ os, destino }); return; }
    setMexendo(os.id);
    try {
      const { nova, anterior } = await mudar.mutateAsync({ os, destino, mecanicoId });
      onMudou?.(nova);
      const voltar = async () => {
        const ok = await desfazer(nova, anterior);
        if (ok) onMudou?.({ ...nova, ...anterior } as ServiceOrder);
        return ok;
      };
      if (destino === 'pronta' && onPronta) {
        onPronta(nova, voltar);   // a janela "Avisar o cliente?" traz o Desfazer
      } else {
        toast(`${os.client_name.split(' ')[0]}: ${ETAPAS[destino].nome}`, { duration: 5000, action: { label: 'Desfazer', onClick: () => { void voltar(); } } });
      }
    } catch { /* toast já mostrado */ } finally {
      setMexendo(null);
    }
  };

  // "Quem vai fazer?" — escolhe o mecânico e já avança
  const dialogo = escolher && (
    <AlertDialog open onOpenChange={(a) => { if (!a) setEscolher(null); }}>
      <AlertDialogContent className="max-sm:top-auto max-sm:bottom-0 max-sm:translate-y-0 max-sm:rounded-t-2xl max-sm:rounded-b-none max-sm:pb-8">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-left">Quem vai fazer?</AlertDialogTitle>
          <AlertDialogDescription className="text-left">{escolher.os.client_name} · {escolher.os.equipment}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="grid grid-cols-2 gap-2">
          {mechanics.filter((m) => m.active !== false).map((m) => (
            <Button key={m.id} variant="outline" className="h-14 text-base"
              onClick={() => { const p = escolher; setEscolher(null); void executar(p.os, p.destino, m.id); }}>
              {m.name}
            </Button>
          ))}
        </div>
        <Button variant="ghost" className="h-12" onClick={() => setEscolher(null)}>Cancelar</Button>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { executar, mexendo, dialogo };
}
