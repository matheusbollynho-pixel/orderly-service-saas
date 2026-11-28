// v2 (decisão 3): OS paga por inteiro com a moto ainda na oficina. Mesmo selo no cartão, no Quadro e na OS.
import { pagaSemEntregar } from '@/lib/saldoOS';
import type { ServiceOrder } from '@/types/service-order';

export function SeloPago({ os }: { os: Pick<ServiceOrder, 'status' | 'materials' | 'payments'> }) {
  if (!pagaSemEntregar(os)) return null;
  return (
    <span className="shrink-0 rounded-full border border-green-500/50 bg-green-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-green-500" title="Já pago por inteiro. Quando a moto ficar pronta e o cliente buscar, marque Entregue.">
      Pago
    </span>
  );
}
