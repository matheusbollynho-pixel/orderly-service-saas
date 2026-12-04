import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Globe, Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { confirmar } from '@/components/v2/Confirmacao';
import { useLojaCategorias } from '@/hooks/useLojaOnline';
import type { CamposLojaOnline } from './SecaoLojaOnline';

export type FiltroSite = 'todos' | 'no_site' | 'fora' | 'sem_foto' | 'sem_nome' | 'sem_categoria' | 'banner';

const FILTROS: { id: FiltroSite; rotulo: string }[] = [
  { id: 'todos', rotulo: 'Todos' },
  { id: 'no_site', rotulo: 'No site' },
  { id: 'fora', rotulo: 'Fora do site' },
  { id: 'sem_foto', rotulo: 'No site sem foto' },
  { id: 'sem_nome', rotulo: 'No site sem nome do site' },
  { id: 'sem_categoria', rotulo: 'No site sem categoria' },
  { id: 'banner', rotulo: 'No banner' },
];

export function passaFiltroSite(p: CamposLojaOnline, filtro: FiltroSite) {
  const noSite = p.site_visivel === true;
  switch (filtro) {
    case 'no_site': return noSite;
    case 'fora': return !noSite;
    case 'sem_foto': return noSite && !(p.site_fotos?.length);
    case 'sem_nome': return noSite && !p.site_nome?.trim();
    case 'sem_categoria': return noSite && !p.site_categoria_id;
    case 'banner': return noSite && p.site_banner === true;
    default: return true;
  }
}

/** Atualiza vários produtos de uma vez (em blocos, para não estourar o tamanho da URL). */
async function atualizarEmLote(ids: string[], campos: Record<string, unknown>) {
  for (let i = 0; i < ids.length; i += 150) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase as any).from('inventory_products').update(campos).in('id', ids.slice(i, i + 150));
    if (error) throw error;
  }
}

const NENHUMA = '__nenhuma__';

interface Props {
  filtro: FiltroSite;
  onFiltro: (f: FiltroSite) => void;
  selecionando: boolean;
  onSelecionando: (v: boolean) => void;
  selecionados: Set<string>;
  onSelecionados: (s: Set<string>) => void;
  idsVisiveis: string[];   // produtos que estão na lista agora (busca + filtros)
}

/** Filtros da loja online + seleção em lote ("colocar no site na categoria X" / "tirar do site"). */
export function BarraLojaOnline({ filtro, onFiltro, selecionando, onSelecionando, selecionados, onSelecionados, idsVisiveis }: Props) {
  const qc = useQueryClient();
  const { data: categorias = [] } = useLojaCategorias();
  const [dialogo, setDialogo] = useState(false);
  const [categoria, setCategoria] = useState<string>(NENHUMA);
  const [subcategoria, setSubcategoria] = useState<string>(NENHUMA);
  const [salvando, setSalvando] = useState(false);

  const maes = categorias.filter((c) => !c.parent_id && c.ativo);
  const subs = categorias.filter((c) => c.parent_id === categoria && c.ativo);
  const qtd = selecionados.size;
  const todosMarcados = idsVisiveis.length > 0 && idsVisiveis.every((id) => selecionados.has(id));

  const sair = () => { onSelecionando(false); onSelecionados(new Set()); };

  const aplicar = async (campos: Record<string, unknown>, msg: string) => {
    setSalvando(true);
    try {
      await atualizarEmLote([...selecionados], campos);
      await qc.invalidateQueries({ queryKey: ['inventory-products'] });
      toast.success(msg);
      setDialogo(false);
      sair();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não consegui atualizar');
    } finally {
      setSalvando(false);
    }
  };

  const colocar = () => {
    const campos: Record<string, unknown> = { site_visivel: true };
    // "Manter" a categoria de cada um = não mandar o campo
    if (categoria !== NENHUMA) {
      campos.site_categoria_id = categoria;
      campos.site_subcategoria_id = subcategoria === NENHUMA ? null : subcategoria;
    }
    aplicar(campos, `${qtd} produto(s) no site`);
  };

  const tirar = async () => {
    if (!(await confirmar({ titulo: `Tirar ${qtd} produto(s) do site?`, descricao: 'Continuam no estoque, com fotos e categoria guardadas.', verbo: 'Tirar do site' }))) return;
    aplicar({ site_visivel: false }, `${qtd} produto(s) fora do site`);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        <Globe className="h-4 w-4 text-muted-foreground shrink-0" />
        {FILTROS.map((f) => (
          <button key={f.id} type="button" onClick={() => onFiltro(f.id)}
            className={cn('shrink-0 rounded-full border px-3 py-1 text-xs',
              filtro === f.id ? 'border-primary bg-primary/10 text-primary font-medium' : 'border-border/60 text-muted-foreground hover:bg-muted/30')}>
            {f.rotulo}
          </button>
        ))}
        {!selecionando && (
          <Button variant="outline" size="sm" className="ml-auto h-7 text-xs shrink-0" onClick={() => onSelecionando(true)}>
            Selecionar vários
          </Button>
        )}
      </div>

      {selecionando && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 p-2 text-sm">
          <span className="font-medium">{qtd} selecionado(s)</span>
          <Button variant="ghost" size="sm" className="h-7 text-xs"
            onClick={() => onSelecionados(todosMarcados ? new Set() : new Set(idsVisiveis))}>
            {todosMarcados ? 'Desmarcar todos' : `Marcar os ${idsVisiveis.length} da lista`}
          </Button>
          <div className="ml-auto flex gap-1.5">
            <Button size="sm" className="h-7 text-xs" disabled={!qtd || salvando} onClick={() => setDialogo(true)}>Colocar no site</Button>
            <Button size="sm" variant="outline" className="h-7 text-xs" disabled={!qtd || salvando} onClick={tirar}>Tirar do site</Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={sair}>Cancelar</Button>
          </div>
        </div>
      )}

      <Dialog open={dialogo} onOpenChange={(v) => !v && setDialogo(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Colocar {qtd} produto(s) no site</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Categoria do site</Label>
              <Select value={categoria} onValueChange={(v) => { setCategoria(v); setSubcategoria(NENHUMA); }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NENHUMA}>Manter a de cada produto</SelectItem>
                  {maes.map((c) => <SelectItem key={c.id} value={c.id}>{c.nome}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            {categoria !== NENHUMA && subs.length > 0 && (
              <div>
                <Label>Subcategoria</Label>
                <Select value={subcategoria} onValueChange={setSubcategoria}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NENHUMA}>Nenhuma</SelectItem>
                    {subs.map((c) => <SelectItem key={c.id} value={c.id}>{c.nome}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <p className="text-xs text-muted-foreground">Só aparecem no site os que tiverem estoque e preço de venda.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogo(false)} disabled={salvando}>Cancelar</Button>
            <Button onClick={colocar} disabled={salvando}>
              {salvando && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Colocar no site
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
