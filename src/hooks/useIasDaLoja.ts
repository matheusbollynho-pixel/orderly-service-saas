// Quais IAs a loja deixou ligadas (Configurações › IAs). Usado para esconder o botão da IA desligada
// no Estoque, na Cotação e nos Relatórios. O servidor também bloqueia (checkAiBudget), isto é só a tela.
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';
import { iaLigada, type IaId } from '../../supabase/functions/_shared/iasCatalogo';

export const CHAVE_IAS_DA_LOJA = 'ias-da-loja';

export function useIasDaLoja() {
  const { storeId } = useStore();
  const q = useQuery({
    queryKey: [CHAVE_IAS_DA_LOJA, storeId],
    enabled: !!storeId,
    staleTime: 60_000,
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).from('store_settings')
        .select('ai_enabled, ia_desligadas').eq('id', storeId!).maybeSingle();
      if (error) throw error;
      return data as { ai_enabled: boolean | null; ia_desligadas: string[] | null } | null;
    },
  });
  // Enquanto carrega, conta como ligada (é o padrão de toda loja)
  return { ligada: (id: IaId) => iaLigada(q.data, id) };
}
