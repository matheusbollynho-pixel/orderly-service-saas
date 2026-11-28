// Configurações › Cobrança online: % de acréscimo por número de parcelas, para "Repassar juros ao cliente"
// no link do Asaas (cartão parcelado). Vazio = não repassa naquela quantidade de parcelas.
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';
import { useStoreSettings } from '@/hooks/useStoreSettings';
import { Button } from '@/components/ui/button';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const PARCELAS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

export function TabelaJurosParcelas() {
  const { storeId } = useStore();
  const { settings } = useStoreSettings();
  const [tabela, setTabela] = useState<Record<string, string>>({});
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    const t = (settings as { asaas_acrescimo_parcelas?: Record<string, number> } | null)?.asaas_acrescimo_parcelas ?? {};
    setTabela(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, String(v).replace('.', ',')])));
  }, [settings]);

  const salvar = async () => {
    const limpa: Record<string, number> = {};
    for (const [k, v] of Object.entries(tabela)) {
      const n = Number(String(v).replace(',', '.'));
      if (String(v).trim() === '') continue;
      if (!Number.isFinite(n) || n < 0 || n > 50) { toast.error(`Acréscimo de ${k}x inválido.`); return; }
      if (n > 0) limpa[k] = Math.round(n * 100) / 100;
    }
    setSalvando(true);
    const { error } = await db.from('store_settings').update({ asaas_acrescimo_parcelas: limpa }).eq('id', storeId);
    setSalvando(false);
    if (error) { toast.error('Não consegui salvar: ' + error.message); return; }
    toast.success(Object.keys(limpa).length ? 'Acréscimos salvos. A opção "Repassar juros" aparece no link de cartão parcelado.' : 'Acréscimos apagados.');
  };

  return (
    <div className="border border-white/10 rounded-lg p-3 space-y-3 bg-black/20">
      <p className="text-sm font-semibold text-neutral-200">Repassar juros do parcelamento ao cliente</p>
      <p className="text-xs text-neutral-500">
        Quanto somar no valor quando o cliente parcela no cartão pelo link. Use as taxas do seu plano no Asaas.
        Ex.: 8% em 6x → OS de R$ 1.000 vira R$ 1.080. Na OS e no caixa entra só o valor da OS. Vazio = não repassa.
      </p>
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
        {PARCELAS.map((n) => (
          <label key={n} className="space-y-1">
            <span className="text-xs text-neutral-400">{n}x (%)</span>
            <input inputMode="decimal" value={tabela[String(n)] ?? ''} placeholder="—"
              onChange={(e) => setTabela((t) => ({ ...t, [String(n)]: e.target.value.replace(/[^\d.,]/g, '') }))}
              className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200" />
          </label>
        ))}
      </div>
      <Button className="w-full" disabled={salvando || !storeId} onClick={salvar}>{salvando ? 'Salvando...' : 'Salvar acréscimos'}</Button>
    </div>
  );
}
