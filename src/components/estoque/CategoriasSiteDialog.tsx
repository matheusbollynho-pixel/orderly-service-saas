import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Eye, EyeOff, ImagePlus, Loader2, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useStore } from '@/contexts/StoreContext';
import { confirmar, pedirTexto } from '@/components/v2/Confirmacao';
import {
  apagarFotoLoja, enviarFotoLoja, useExcluirCategoria, useLojaCategorias, useSalvarCategoria, type LojaCategoria,
} from '@/hooks/useLojaOnline';

/**
 * Categorias que o CLIENTE vê no site (barra do topo, bolinhas e menu).
 * Não é a categoria do estoque (essa é interna, dos relatórios).
 */
export function CategoriasSiteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: categorias = [], isLoading } = useLojaCategorias();
  const salvar = useSalvarCategoria();

  const maes = useMemo(() => categorias.filter((c) => !c.parent_id).sort(porOrdem), [categorias]);
  const filhasDe = (id: string) => categorias.filter((c) => c.parent_id === id).sort(porOrdem);

  const nova = async (parent?: LojaCategoria) => {
    const nome = await pedirTexto({
      titulo: parent ? `Nova subcategoria em "${parent.nome}"` : 'Nova categoria do site',
      descricao: parent ? 'Ex.: Cera de carnaúba, Vitrificador' : 'Ex.: Ceras & Vitrificadores, Tapeçaria, Máquinas',
      verbo: 'Criar',
      obrigatorio: true,
    });
    if (!nome?.trim()) return;
    const irmas = parent ? filhasDe(parent.id) : maes;
    salvar.mutate(
      { nome, parent_id: parent?.id ?? null, ordem: (irmas.at(-1)?.ordem ?? 0) + 1 },
      { onSuccess: () => toast.success('Categoria criada'), onError: (e) => toast.error(e.message) },
    );
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Categorias do site</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">
          É como o cliente encontra os produtos no site. Não muda a categoria do estoque.
          <Star className="inline h-3 w-3 mx-1 text-amber-500" />= aparece na barra do topo e nas bolinhas com foto.
          Categoria sem produto no site não aparece para o cliente.
        </p>

        {isLoading ? (
          <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : maes.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center">Nenhuma categoria ainda.</p>
        ) : (
          <div className="space-y-2">
            {maes.map((c, i) => (
              <div key={c.id} className={cn('rounded-lg border border-border/60 p-2', !c.ativo && 'opacity-60')}>
                <LinhaCategoria cat={c} irmas={maes} indice={i} />
                <div className="ml-10 mt-1 space-y-1">
                  {filhasDe(c.id).map((f, j, lista) => (
                    <LinhaCategoria key={f.id} cat={f} irmas={lista} indice={j} sub />
                  ))}
                  <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={() => nova(c)}>
                    <Plus className="h-3 w-3 mr-1" /> Subcategoria
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        <Button onClick={() => nova()} disabled={salvar.isPending} className="w-full">
          <Plus className="h-4 w-4 mr-1" /> Nova categoria
        </Button>
      </DialogContent>
    </Dialog>
  );
}

function porOrdem(a: LojaCategoria, b: LojaCategoria) {
  return a.ordem - b.ordem || a.nome.localeCompare(b.nome);
}

function LinhaCategoria({ cat, irmas, indice, sub }: { cat: LojaCategoria; irmas: LojaCategoria[]; indice: number; sub?: boolean }) {
  const { storeId } = useStore();
  const salvar = useSalvarCategoria();
  const excluir = useExcluirCategoria();
  const [enviando, setEnviando] = useState(false);
  const arquivo = useRef<HTMLInputElement>(null);
  const erro = (e: Error) => toast.error(e.message);

  const renomear = async () => {
    const nome = await pedirTexto({ titulo: 'Renomear categoria', verbo: 'Salvar', obrigatorio: true, valorInicial: cat.nome });
    if (nome?.trim() && nome.trim() !== cat.nome) salvar.mutate({ id: cat.id, nome }, { onError: erro });
  };

  // Troca a posição com a vizinha (ordem renumerada para não empatar)
  const mover = (delta: -1 | 1) => {
    const alvo = irmas[indice + delta];
    if (!alvo) return;
    salvar.mutate({ id: cat.id, ordem: indice + delta + 1 }, { onError: erro });
    salvar.mutate({ id: alvo.id, ordem: indice + 1 }, { onError: erro });
  };

  const trocarFoto = async (file?: File) => {
    if (!file || !storeId) return;
    setEnviando(true);
    try {
      const url = await enviarFotoLoja(storeId, file, 'categorias');
      const antiga = cat.foto_url;
      await salvar.mutateAsync({ id: cat.id, foto_url: url });
      if (antiga) apagarFotoLoja(antiga);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não consegui enviar a foto');
    } finally {
      setEnviando(false);
      if (arquivo.current) arquivo.current.value = '';
    }
  };

  const apagar = async () => {
    const ok = await confirmar({
      titulo: `Apagar "${cat.nome}"?`,
      descricao: sub
        ? 'Os produtos dessa subcategoria continuam no site, só na categoria-mãe.'
        : 'As subcategorias também são apagadas. Os produtos ficam sem categoria do site (continuam no estoque). Se for só tirar do site por um tempo, use o olho (esconder).',
      verbo: 'Apagar',
      perigo: true,
    });
    if (!ok) return;
    excluir.mutate(cat.id, {
      onSuccess: () => { if (cat.foto_url) apagarFotoLoja(cat.foto_url); toast.success('Categoria apagada'); },
      onError: erro,
    });
  };

  return (
    <div className="flex items-center gap-2">
      {!sub && (
        <button
          type="button"
          title="Foto da bolinha no site"
          onClick={() => arquivo.current?.click()}
          className="h-10 w-10 shrink-0 rounded-full border border-border/60 bg-muted/30 overflow-hidden flex items-center justify-center"
        >
          {enviando ? <Loader2 className="h-4 w-4 animate-spin" />
            : cat.foto_url ? <img src={cat.foto_url} alt="" className="h-full w-full object-cover" />
            : <ImagePlus className="h-4 w-4 text-muted-foreground" />}
        </button>
      )}
      <input ref={arquivo} type="file" accept="image/*" className="hidden" onChange={(e) => trocarFoto(e.target.files?.[0])} />
      <span className={cn('flex-1 truncate', sub ? 'text-sm' : 'font-medium')}>
        {cat.nome}
        {!cat.ativo && <span className="ml-2 text-xs text-muted-foreground">(escondida)</span>}
      </span>
      <div className="flex items-center">
        {!sub && (
          <Button variant="ghost" size="icon" className="h-8 w-8" title={cat.destaque ? 'Tirar do destaque' : 'Destacar (barra do topo e bolinhas)'}
            onClick={() => salvar.mutate({ id: cat.id, destaque: !cat.destaque }, { onError: erro })}>
            <Star className={cn('h-4 w-4', cat.destaque ? 'fill-amber-500 text-amber-500' : 'text-muted-foreground')} />
          </Button>
        )}
        <Button variant="ghost" size="icon" className="h-8 w-8" title="Subir" disabled={indice === 0} onClick={() => mover(-1)}>
          <ArrowUp className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" className="h-8 w-8" title="Descer" disabled={indice === irmas.length - 1} onClick={() => mover(1)}>
          <ArrowDown className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" className="h-8 w-8" title="Renomear" onClick={renomear}>
          <Pencil className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" className="h-8 w-8" title={cat.ativo ? 'Esconder do site' : 'Mostrar no site'}
          onClick={() => salvar.mutate({ id: cat.id, ativo: !cat.ativo }, { onError: erro })}>
          {cat.ativo ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4 text-muted-foreground" />}
        </Button>
        <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" title="Apagar" onClick={apagar}>
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
