// Config › Nota fiscal: itens digitados à mão que o servidor ENCAIXOU sozinho numa família aprovada pelo dono
// (fiscal_familias), para a nota não parar. O dono revisa: "Está certo" tira da lista; "Corrigir" abre a conferência.
// Só aparece se houver algo para revisar.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Loader2, Pencil } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';
import { Button } from '@/components/ui/button';
import { abrirConferenciaFiscal } from '@/lib/fiscal';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

interface Encaixado { descricao: string; familia: string; codigo: string; quando: string }
const fmtNcm = (n: string) => (n.length === 8 ? `${n.slice(0, 4)}.${n.slice(4, 6)}.${n.slice(6)}` : n);

export function ItensEncaixados() {
  const { storeId } = useStore();
  const qc = useQueryClient();
  const [ocupado, setOcupado] = useState<string | null>(null);

  const { data: itens = [] } = useQuery({
    queryKey: ['fiscal-encaixados', storeId],
    enabled: !!storeId,
    queryFn: async () => {
      const [pecas, tipos, fams] = await Promise.all([
        db.from('fiscal_itens_avulsos').select('descricao, ncm, cest, cfop, encaixe_familia, conferido_em')
          .eq('store_id', storeId).not('encaixe_familia', 'is', null).order('conferido_em', { ascending: false }).limit(200),
        db.from('fiscal_itens_tipo').select('descricao, tipo, encaixe_familia, conferido_em')
          .eq('store_id', storeId).not('encaixe_familia', 'is', null).order('conferido_em', { ascending: false }).limit(200),
        db.from('fiscal_familias').select('id, nome').eq('store_id', storeId),
      ]);
      const erro = pecas.error ?? tipos.error ?? fams.error;
      if (erro) throw erro;
      const nome = new Map(((fams.data ?? []) as { id: string; nome: string }[]).map((f) => [f.id, f.nome]));
      const lista: Encaixado[] = [
        ...((pecas.data ?? []) as { descricao: string; ncm: string; cest: string | null; cfop: string; encaixe_familia: string; conferido_em: string }[])
          .map((p) => ({ descricao: p.descricao, familia: nome.get(p.encaixe_familia) ?? p.encaixe_familia,
            codigo: `NCM ${fmtNcm(p.ncm)}${p.cest ? ` · CEST ${p.cest}` : ''} · CFOP ${p.cfop}`, quando: p.conferido_em })),
        ...((tipos.data ?? []) as { descricao: string; tipo: string; encaixe_familia: string; conferido_em: string }[])
          .map((t) => ({ descricao: t.descricao, familia: nome.get(t.encaixe_familia) ?? t.encaixe_familia,
            codigo: t.tipo === 'servico' ? 'Serviço (nota de serviço)' : 'Não entra na nota', quando: t.conferido_em })),
      ];
      return lista.sort((a, b) => b.quando.localeCompare(a.quando));
    },
  });

  if (!itens.length) return null;

  const confirmar = async (descricoes: string[]) => {
    setOcupado(descricoes[0]);
    try {
      const { error } = await db.rpc('fiscal_encaixe_confirmar', { p_descricoes: descricoes });
      if (error) throw error;
      toast.success('Conferido.');
      qc.invalidateQueries({ queryKey: ['fiscal-encaixados'] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setOcupado(null);
    }
  };

  return (
    <div id="fiscal-encaixados" className="scroll-mt-4 border border-amber-500/30 rounded-lg p-3 space-y-2 bg-amber-500/5">
      <p className="text-sm font-semibold text-neutral-200">Itens encaixados sozinhos ({itens.length})</p>
      <p className="text-[11px] text-neutral-400">
        Digitados à mão de um jeito novo e encaixados pela família que você aprovou, para a nota não parar. Confira:
        se estiver certo, toque em "Está certo"; se não, em "Corrigir" (vale para as próximas notas).
      </p>
      <ul className="divide-y divide-white/10">
        {itens.map((i) => (
          <li key={i.descricao} className="py-2 flex flex-col sm:flex-row sm:items-center gap-2">
            <div className="flex-1 min-w-0 text-xs">
              <p className="font-semibold text-neutral-200 break-words">{i.descricao}</p>
              <p className="text-neutral-400">{i.familia} · {i.codigo}</p>
            </div>
            <div className="flex gap-1.5 shrink-0">
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs gap-1" disabled={!!ocupado}
                onClick={() => confirmar([i.descricao])}>
                {ocupado === i.descricao ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />} Está certo
              </Button>
              <Button type="button" size="sm" variant="outline" className="h-7 text-xs gap-1" disabled={!!ocupado}
                onClick={() => abrirConferenciaFiscal([i.descricao])}>
                <Pencil className="h-3 w-3" /> Corrigir
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
