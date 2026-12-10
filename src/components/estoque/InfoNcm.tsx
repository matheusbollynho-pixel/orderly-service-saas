import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Check, Loader2, Search, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useStore } from '@/contexts/StoreContext';
import { BuscarNcmDialog, formatarNcm } from './RevisarNcmDialog';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

/**
 * Embaixo do campo NCM do cadastro: o que o código digitado significa na tabela oficial,
 * "Sugerir" (o código que os produtos PARECIDOS da loja usam, mesma regra da Revisar NCM)
 * e "Buscar na tabela". Nada é gravado sozinho: o "Usar" só preenche o campo do formulário.
 */

type Oficial = { codigo: string; descricao_completa: string; capitulo: number };
type Sugestao = { ncm: string; votos: number; exemplo: string; descricao: string };

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
// Trigramas no estilo do pg_trgm (palavra com 2 espaços antes e 1 depois), para dar o mesmo resultado da revisão
const trigramas = (s: string) => {
  const out = new Set<string>();
  for (const w of semAcento(s).split(/[^a-z0-9]+/).filter(Boolean)) {
    const p = `  ${w} `;
    for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3));
  }
  return out;
};
const parecido = (a: Set<string>, b: Set<string>) => {
  let comum = 0;
  a.forEach((t) => { if (b.has(t)) comum++; });
  const uniao = a.size + b.size - comum;
  return uniao ? comum / uniao : 0;
};

async function buscarOficiais(codigos: string[]): Promise<Map<string, Oficial>> {
  if (!codigos.length) return new Map();
  const { data, error } = await db.from('ncm_oficial').select('codigo, descricao_completa, capitulo').in('codigo', codigos);
  if (error) throw error;
  return new Map(((data ?? []) as Oficial[]).map((o) => [o.codigo, o]));
}

export function InfoNcm({ ncm, nome, productId, onUsar }: {
  ncm: string | null | undefined; nome: string; productId?: string | null; onUsar: (codigo: string) => void;
}) {
  const { storeId } = useStore();
  const codigo = (ncm ?? '').replace(/\D/g, '');
  const [buscando, setBuscando] = useState(false);
  const [sugestoes, setSugestoes] = useState<Sugestao[] | null>(null);
  const [sugerindo, setSugerindo] = useState(false);

  const { data: oficial, isFetching } = useQuery({
    queryKey: ['ncm-oficial', codigo],
    enabled: codigo.length === 8 && !/^0+$/.test(codigo),
    staleTime: 60 * 60_000,
    queryFn: async () => (await buscarOficiais([codigo])).get(codigo) ?? null,
  });

  const sugerir = async () => {
    const primeira = nome.trim().split(/\s+/)[0] ?? '';
    if (primeira.length < 2 || !storeId) return;
    setSugerindo(true);
    try {
      const { data, error } = await db.from('inventory_products').select('id, name, ncm')
        .eq('store_id', storeId).eq('active', true).not('ncm', 'is', null).ilike('name', `${primeira}%`).limit(300);
      if (error) throw error;
      const meu = trigramas(nome);
      const candidatos = ((data ?? []) as { id: string; name: string; ncm: string }[])
        .filter((p) => p.id !== productId)
        .map((p) => ({ ...p, ncm: p.ncm.replace(/\D/g, ''), sim: parecido(meu, trigramas(p.name)) }))
        .filter((p) => p.ncm.length === 8 && !/^0+$/.test(p.ncm) && p.sim >= 0.35);
      // Só vota quem tem NCM aceito: existe na tabela oficial e não é de animal/planta/alimento (cap. 01 a 21)
      const oficiais = await buscarOficiais([...new Set(candidatos.map((c) => c.ncm))]);
      const bons = candidatos
        .filter((c) => { const o = oficiais.get(c.ncm); return o && !(o.capitulo >= 1 && o.capitulo <= 21); })
        .sort((a, b) => b.sim - a.sim).slice(0, 10);
      const porNcm = new Map<string, { peso: number; votos: number; exemplo: string }>();
      for (const c of bons) {
        const g = porNcm.get(c.ncm) ?? { peso: 0, votos: 0, exemplo: c.name };
        g.peso += c.sim; g.votos += 1;
        porNcm.set(c.ncm, g);
      }
      setSugestoes([...porNcm.entries()].sort((a, b) => b[1].peso - a[1].peso).slice(0, 3)
        .map(([n, g]) => ({ ncm: n, votos: g.votos, exemplo: g.exemplo, descricao: oficiais.get(n)?.descricao_completa ?? '' })));
    } catch {
      setSugestoes([]);
    } finally {
      setSugerindo(false);
    }
  };

  const zerado = codigo.length > 0 && /^0+$/.test(codigo);
  return (
    <div className="mt-2 space-y-1.5">
      {codigo.length === 8 && !zerado && (
        isFetching ? <p className="text-[11px] text-muted-foreground">Conferindo na tabela oficial…</p>
        : !oficial ? (
          <p className="text-[11px] text-red-500 flex items-start gap-1"><AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" /> {formatarNcm(codigo)} não existe na tabela NCM oficial.</p>
        ) : (
          <p className={`text-[11px] flex items-start gap-1 ${oficial.capitulo <= 21 ? 'text-amber-600' : 'text-muted-foreground'}`}>
            {oficial.capitulo <= 21 && <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />}
            <span><b>{formatarNcm(codigo)}</b>: {oficial.descricao_completa}{oficial.capitulo <= 21 ? ' (código de animal/planta/alimento: confira)' : ''}</span>
          </p>
        )
      )}
      {zerado && <p className="text-[11px] text-amber-600">0000.00.00 não é um NCM: a nota sai sem código fiscal de verdade.</p>}
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="sm" variant="outline" className="h-7 text-xs px-2" disabled={sugerindo || nome.trim().length < 2} onClick={sugerir}>
          {sugerindo ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Sparkles className="h-3 w-3 mr-1" />} Sugerir pelos parecidos
        </Button>
        <Button type="button" size="sm" variant="outline" className="h-7 text-xs px-2" onClick={() => setBuscando(true)}>
          <Search className="h-3 w-3 mr-1" /> Buscar na tabela
        </Button>
      </div>
      {sugestoes && (
        sugestoes.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">Nenhum produto parecido na loja com NCM conferido. Use "Buscar na tabela" ou o NCM da nota do fornecedor.</p>
        ) : (
          <ul className="space-y-1">
            {sugestoes.map((s) => (
              <li key={s.ncm} className="flex items-start gap-2 rounded-md border border-border/60 px-2 py-1.5">
                <div className="flex-1 min-w-0 text-[11px]">
                  <p><b className="font-mono">{formatarNcm(s.ncm)}</b> · usado em {s.votos} parecido{s.votos > 1 ? 's' : ''}, ex.: {s.exemplo}</p>
                  <p className="text-muted-foreground">{s.descricao}</p>
                </div>
                <Button type="button" size="sm" className="h-7 text-xs px-2 shrink-0" onClick={() => { onUsar(s.ncm); setSugestoes(null); }}>
                  <Check className="h-3 w-3 mr-1" /> Usar
                </Button>
              </li>
            ))}
            <li className="text-[10px] text-muted-foreground">É o que a sua loja já usa em produtos parecidos, não uma certeza: leia a descrição.</li>
          </ul>
        )
      )}
      <BuscarNcmDialog
        produto={buscando ? { nome: nome || 'Produto' } : null}
        onClose={() => setBuscando(false)}
        onEscolher={(c) => { onUsar(c); setBuscando(false); }}
      />
    </div>
  );
}
