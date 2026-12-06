// Quais contas Asaas a loja tem (peças / serviços), sem trazer as chaves para o navegador.
// As chaves ficam só no servidor (migration 20261206007); a tela só precisa saber se são duas contas diferentes.
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';

export interface AsaasContasLoja { pecas: boolean; servicos: boolean; duas_contas: boolean }

export function useAsaasContas() {
  const { storeId } = useStore();
  return useQuery({
    queryKey: ['asaas-contas', storeId],
    enabled: !!storeId,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<AsaasContasLoja> => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc('asaas_contas_loja', { p_store_id: storeId });
      if (error) throw error;
      const r = Array.isArray(data) ? data[0] : data;
      return { pecas: !!r?.pecas, servicos: !!r?.servicos, duas_contas: !!r?.duas_contas };
    },
  });
}
