import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';
import type { Bairro, RegraBairro } from '@/lib/entregaBairro';

// Entrega por bairro (tabela loja_bairros): todos da loja leem (Balcão); só o dono grava.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sb = supabase as any;

export function useBairros() {
  const { storeId } = useStore();
  return useQuery({
    queryKey: ['loja-bairros', storeId],
    enabled: !!storeId,
    queryFn: async (): Promise<Bairro[]> => {
      const { data, error } = await sb.from('loja_bairros')
        .select('id, store_id, nome, regra, taxa, valor_limite')
        .eq('store_id', storeId)
        .order('nome');
      if (error) throw error;
      return (data ?? []).map((b: Bairro) => ({
        ...b,
        taxa: Number(b.taxa) || 0,
        valor_limite: b.valor_limite == null ? null : Number(b.valor_limite),
      }));
    },
  });
}

export interface BairroForm { id?: string; nome: string; regra: RegraBairro; taxa: number; valor_limite: number | null }

export function useSalvarBairro() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (b: BairroForm) => {
      const campos = {
        nome: b.nome.trim(), regra: b.regra, taxa: b.taxa,
        valor_limite: b.regra === 'taxa_gratis' || b.regra === 'minimo_gratis' ? b.valor_limite : null,
        updated_at: new Date().toISOString(),
      };
      const { error } = b.id
        ? await sb.from('loja_bairros').update(campos).eq('id', b.id).eq('store_id', storeId)
        : await sb.from('loja_bairros').insert({ ...campos, store_id: storeId });
      if (error) throw new Error(error.code === '23505' ? 'Esse bairro já está na lista.' : error.message);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['loja-bairros', storeId] }),
  });
}

/** Adiciona vários bairros de uma vez (colados um por linha), todos com a mesma regra. Pula os que já existem. */
export function useAdicionarBairros() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: { nomes: string[]; regra: RegraBairro; taxa: number; valor_limite: number | null }) => {
      const linhas = a.nomes.map((nome) => ({
        store_id: storeId, nome, regra: a.regra, taxa: a.taxa,
        valor_limite: a.regra === 'taxa_gratis' || a.regra === 'minimo_gratis' ? a.valor_limite : null,
      }));
      let novos = 0;
      for (const l of linhas) {
        const { error } = await sb.from('loja_bairros').insert(l);
        if (!error) novos++;
        else if (error.code !== '23505') throw new Error(error.message);
      }
      return novos;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['loja-bairros', storeId] }),
  });
}

export function useExcluirBairro() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await sb.from('loja_bairros').delete().eq('id', id).eq('store_id', storeId);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['loja-bairros', storeId] }),
  });
}
