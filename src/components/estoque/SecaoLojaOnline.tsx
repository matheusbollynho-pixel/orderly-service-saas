import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { ImagePlus, Loader2, Plus, Star, X } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { useStore } from '@/contexts/StoreContext';
import { pedirTexto } from '@/components/v2/Confirmacao';
import { enviarFotoLoja, MAX_FOTOS_PRODUTO, useLojaCategorias, useSalvarCategoria } from '@/hooks/useLojaOnline';

export interface CamposLojaOnline {
  site_visivel?: boolean;
  site_nome?: string | null;
  site_categoria_id?: string | null;
  site_subcategoria_id?: string | null;
  site_descricao?: string | null;
  site_fotos?: string[] | null;
  site_banner?: boolean;
  site_banner_chamada?: string | null;
  site_peso_kg?: number | null;
  site_altura_cm?: number | null;
  site_largura_cm?: number | null;
  site_comprimento_cm?: number | null;
}

/** Peso e medidas da embalagem, para cotar frete de Correios/transportadora */
const MEDIDAS: { campo: keyof CamposLojaOnline; nome: string; dica: string }[] = [
  { campo: 'site_peso_kg', nome: 'Peso (kg)', dica: '0,5' },
  { campo: 'site_altura_cm', nome: 'Altura (cm)', dica: '10' },
  { campo: 'site_largura_cm', nome: 'Largura (cm)', dica: '15' },
  { campo: 'site_comprimento_cm', nome: 'Compr. (cm)', dica: '20' },
];

/** "0,5" → 0.5 ; vazio → null */
function lerNumero(v: string): number | null {
  const t = v.trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const NENHUMA = '__nenhuma__';

/** Seção "Loja online" do cadastro do produto: mostrar no site, categoria do site, fotos e descrição. */
export function SecaoLojaOnline({ produto, nomeCadastro, onChange }: { produto: CamposLojaOnline; nomeCadastro?: string; onChange: (campo: string, valor: unknown) => void }) {
  const { storeId } = useStore();
  const { data: categorias = [] } = useLojaCategorias();
  const salvarCategoria = useSalvarCategoria();
  const [enviando, setEnviando] = useState(0);
  const arquivo = useRef<HTMLInputElement>(null);

  const fotos = produto.site_fotos ?? [];
  const visivel = produto.site_visivel === true;
  const maes = categorias.filter((c) => !c.parent_id && c.ativo);
  const subs = categorias.filter((c) => c.parent_id && c.parent_id === produto.site_categoria_id && c.ativo);

  const criarCategoria = async (parentId: string | null) => {
    const nome = await pedirTexto({
      titulo: parentId ? 'Nova subcategoria' : 'Nova categoria do site',
      descricao: 'Fica disponível para os outros produtos também.',
      verbo: 'Criar',
      obrigatorio: true,
    });
    if (!nome?.trim()) return;
    const irmas = categorias.filter((c) => c.parent_id === parentId);
    try {
      const nova = await salvarCategoria.mutateAsync({ nome, parent_id: parentId, ordem: irmas.length + 1 });
      if (parentId) onChange('site_subcategoria_id', nova.id);
      else { onChange('site_categoria_id', nova.id); onChange('site_subcategoria_id', null); }
      toast.success('Categoria criada');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não consegui criar a categoria');
    }
  };

  const adicionarFotos = async (lista: FileList | null) => {
    if (!lista?.length || !storeId) return;
    const cabem = MAX_FOTOS_PRODUTO - fotos.length;
    const escolhidas = Array.from(lista).slice(0, Math.max(0, cabem));
    if (lista.length > cabem) toast.message(`No máximo ${MAX_FOTOS_PRODUTO} fotos por produto`);
    setEnviando(escolhidas.length);
    const novas: string[] = [];
    for (const f of escolhidas) {
      try {
        novas.push(await enviarFotoLoja(storeId, f, 'produtos'));
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'Não consegui enviar a foto');
      }
      setEnviando((n) => n - 1);
    }
    if (novas.length) onChange('site_fotos', [...fotos, ...novas]);
    if (arquivo.current) arquivo.current.value = '';
  };

  // A primeira foto é a que aparece no card do site
  const tornarPrincipal = (i: number) => onChange('site_fotos', [fotos[i], ...fotos.filter((_, j) => j !== i)]);
  const remover = (i: number) => onChange('site_fotos', fotos.filter((_, j) => j !== i));

  return (
    <section className="rounded-xl border border-border/60 p-3 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Loja online</h3>
          <p className="text-xs text-muted-foreground">Aparece no site só se estiver marcado, com estoque e preço de venda.</p>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium shrink-0">
          <Switch checked={visivel} onCheckedChange={(v) => onChange('site_visivel', v)} />
          Mostrar no site
        </label>
      </div>

      <div className={cn('space-y-3', !visivel && 'opacity-60')}>
        <div>
          <Label>Nome no site <span className="font-normal text-xs text-muted-foreground">(o que o cliente vê; vazio = usa o nome do cadastro)</span></Label>
          <Input
            maxLength={120}
            value={produto.site_nome ?? ''}
            onChange={(e) => onChange('site_nome', e.target.value || null)}
            placeholder={nomeCadastro || 'Ex.: Capa de Pedal Embreagem/Freio – Palio, Siena, Uno'}
          />
          <p className="mt-0.5 text-[11px] text-muted-foreground">O balcão e a nota fiscal continuam usando o nome do cadastro.</p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label>Categoria do site</Label>
            <div className="flex gap-1">
              <Select
                value={produto.site_categoria_id ?? NENHUMA}
                onValueChange={(v) => { onChange('site_categoria_id', v === NENHUMA ? null : v); onChange('site_subcategoria_id', null); }}
              >
                <SelectTrigger><SelectValue placeholder="Escolha" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NENHUMA}>Sem categoria</SelectItem>
                  {maes.map((c) => <SelectItem key={c.id} value={c.id}>{c.nome}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button type="button" variant="outline" size="icon" title="Nova categoria" onClick={() => criarCategoria(null)}>
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div>
            <Label>Subcategoria</Label>
            <div className="flex gap-1">
              <Select
                value={produto.site_subcategoria_id ?? NENHUMA}
                onValueChange={(v) => onChange('site_subcategoria_id', v === NENHUMA ? null : v)}
                disabled={!produto.site_categoria_id}
              >
                <SelectTrigger><SelectValue placeholder="Opcional" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NENHUMA}>Nenhuma</SelectItem>
                  {subs.map((c) => <SelectItem key={c.id} value={c.id}>{c.nome}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button type="button" variant="outline" size="icon" title="Nova subcategoria" disabled={!produto.site_categoria_id}
                onClick={() => criarCategoria(produto.site_categoria_id ?? null)}>
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>

        <div>
          <Label>Fotos ({fotos.length}/{MAX_FOTOS_PRODUTO}) <span className="font-normal text-xs text-muted-foreground">— a primeira é a da vitrine</span></Label>
          <div className="flex flex-wrap gap-2 mt-1">
            {fotos.map((url, i) => (
              <div key={url} className={cn('relative h-20 w-20 rounded-lg overflow-hidden border', i === 0 ? 'border-primary' : 'border-border/60')}>
                <img src={url} alt="" className="h-full w-full object-cover" />
                <button type="button" title="Tirar foto" onClick={() => remover(i)}
                  className="absolute top-0.5 right-0.5 rounded-full bg-black/60 p-0.5 text-white">
                  <X className="h-3 w-3" />
                </button>
                {i > 0 && (
                  <button type="button" title="Usar como principal" onClick={() => tornarPrincipal(i)}
                    className="absolute bottom-0.5 left-0.5 rounded-full bg-black/60 p-0.5 text-white">
                    <Star className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
            {Array.from({ length: enviando }).map((_, i) => (
              <div key={`env-${i}`} className="h-20 w-20 rounded-lg border border-dashed flex items-center justify-center">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            ))}
            {fotos.length + enviando < MAX_FOTOS_PRODUTO && (
              <button type="button" onClick={() => arquivo.current?.click()}
                className="h-20 w-20 rounded-lg border border-dashed border-muted-foreground/40 flex flex-col items-center justify-center text-xs text-muted-foreground hover:bg-muted/30">
                <ImagePlus className="h-5 w-5 mb-1" /> Foto
              </button>
            )}
          </div>
          <input ref={arquivo} type="file" accept="image/*" multiple className="hidden" onChange={(e) => adicionarFotos(e.target.files)} />
        </div>

        <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-2.5 space-y-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <Switch checked={produto.site_banner === true} onCheckedChange={(v) => onChange('site_banner', v)} />
            Destaque no banner do topo
          </label>
          {produto.site_banner && (
            <>
              <Input
                maxLength={40}
                value={produto.site_banner_chamada ?? ''}
                onChange={(e) => onChange('site_banner_chamada', e.target.value)}
                placeholder="Frase da faixa (opcional) — ex.: OFERTA DA SEMANA"
              />
              {!fotos.length && <p className="text-xs text-amber-600">Coloque pelo menos 1 foto — o banner fica sem imagem.</p>}
            </>
          )}
        </div>

        <div>
          <Label>Embalagem para frete <span className="font-normal text-xs text-muted-foreground">(Correios/transportadora — produto embalado)</span></Label>
          <div className="mt-1 grid grid-cols-4 gap-2">
            {MEDIDAS.map((m) => (
              <div key={m.campo}>
                <span className="block text-[11px] text-muted-foreground">{m.nome}</span>
                <Input
                  inputMode="decimal"
                  defaultValue={produto[m.campo] == null ? '' : String(produto[m.campo]).replace('.', ',')}
                  onChange={(e) => onChange(m.campo, lerNumero(e.target.value))}
                  placeholder={m.dica}
                />
              </div>
            ))}
          </div>
        </div>

        <div>
          <Label>Descrição para o site <span className="font-normal text-xs text-muted-foreground">(vazio = usa a descrição do produto)</span></Label>
          <Textarea rows={3} value={produto.site_descricao ?? ''} onChange={(e) => onChange('site_descricao', e.target.value)}
            placeholder="Como usar, rendimento, diluição, para que serve..." />
        </div>
      </div>
    </section>
  );
}
