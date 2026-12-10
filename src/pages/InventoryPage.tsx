import { matchesSearch } from '@/lib/textSearch';
import { useState, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useStore } from '@/contexts/StoreContext';
import { diasParaVencer, type Lote } from '@/components/ValidadeEstoque';
import { useInventory, type InventoryProduct, type InventoryProductInsert, type InventoryMovementInsert } from '@/hooks/useInventory';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Boxes, FileCheck2, FileUp, Globe,
  Package,
  Plus,
  Search,
  TrendingDown,
  TrendingUp,
  ArrowLeftRight,
  AlertTriangle,
  Edit2,
  Sparkles,
  Loader2,
  Lock,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useVehicleLabel } from '@/hooks/useVehicleLabel';
import { useStoreSettings } from '@/hooks/useStoreSettings';
import { useTeamMembers } from '@/hooks/useTeamMembers';
import { useMechanics } from '@/hooks/useMechanics';
import { useColaboradorLogado } from '@/hooks/useColaboradorLogado';
import { usePlanFeatures } from '@/hooks/usePlanFeatures';
import { useIasDaLoja } from '@/hooks/useIasDaLoja';
import { useTiposCliente } from '@/hooks/useTiposCliente';
import { EntradaXml } from '@/components/estoque/EntradaXml';
import { AbaAlmoxarifado } from '@/components/estoque/AbaAlmoxarifado';
import { KitDialog } from '@/components/estoque/KitDialog';
import { CategoriasSiteDialog } from '@/components/estoque/CategoriasSiteDialog';
import { RevisarNcmDialog, useNcmRevisao } from '@/components/estoque/RevisarNcmDialog';
import { InfoNcm } from '@/components/estoque/InfoNcm';
import { SecaoLojaOnline, type CamposLojaOnline } from '@/components/estoque/SecaoLojaOnline';
import { BarraLojaOnline, passaFiltroSite, type FiltroSite } from '@/components/estoque/LojaOnlineLote';
import { useLojaOnlineAtiva } from '@/hooks/useLojaOnline';
import { UpgradeModal } from '@/components/UpgradeModal';

// ── Helpers ──────────────────────────────────────────────────────────────────

const STATUS_LABELS: Record<string, string> = {
  ativo: 'Ativo',
  inativo: 'Inativo',
  em_falta: 'Em falta',
  descontinuado: 'Descontinuado',
};

const STATUS_COLORS: Record<string, string> = {
  ativo: 'bg-green-500/15 text-green-700 border-green-300',
  inativo: 'bg-gray-500/15 text-gray-600 border-gray-300',
  em_falta: 'bg-orange-500/15 text-orange-700 border-orange-300',
  descontinuado: 'bg-red-500/15 text-red-700 border-red-300',
};

const MOV_LABELS: Record<string, string> = {
  entrada_manual: 'Entrada',
  saida_os: 'Saída OS',
  saida_venda: 'Venda avulsa',
  ajuste: 'Ajuste',
  devolucao: 'Devolução',
  saida_balcao: 'Venda balcão',
  transf_para_almox: 'Loja → almoxarifado',
  transf_para_loja: 'Almoxarifado → loja',
  consumo_interno: 'Baixa sem OS',
};

const MOV_COLORS: Record<string, string> = {
  entrada_manual: 'text-green-600',
  devolucao: 'text-green-600',
  saida_os: 'text-red-500',
  saida_venda: 'text-red-500',
  ajuste: 'text-blue-500',
  saida_balcao: 'text-red-500',
  transf_para_almox: 'text-blue-500',
  transf_para_loja: 'text-blue-500',
  consumo_interno: 'text-red-500',
};

// Campos novos do banco (almoxarifado e fiscais) ainda não estão nos tipos gerados.
type ProdutoAlmox = { stock_almox?: number | null };
const saldoAlmox = (p: unknown) => Number((p as ProdutoAlmox)?.stock_almox ?? 0);

// Opções da janela Movimentar → tipo + local gravados na movimentação
type OpcaoMov = 'entrada_manual' | 'saida_venda' | 'ajuste' | 'transf_para_almox' | 'transf_para_loja' | 'entrada_almox' | 'ajuste_almox';
const MOV_DESTINO: Record<OpcaoMov, { type: string; local: 'loja' | 'almox' }> = {
  entrada_manual: { type: 'entrada_manual', local: 'loja' },
  saida_venda: { type: 'saida_venda', local: 'loja' },
  ajuste: { type: 'ajuste', local: 'loja' },
  transf_para_almox: { type: 'transf_para_almox', local: 'loja' },
  transf_para_loja: { type: 'transf_para_loja', local: 'almox' },
  entrada_almox: { type: 'entrada_manual', local: 'almox' },
  ajuste_almox: { type: 'ajuste', local: 'almox' },
};

function fmtCurrency(v: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
}

function fmtDate(s: string) {
  return new Date(s).toLocaleDateString('pt-BR');
}

// ── Empty form ────────────────────────────────────────────────────────────────

const EMPTY_FORM: InventoryProductInsert = {
  code: '',
  name: '',
  barcode: '',
  sku: '',
  description: '',
  classification: '',
  category: '',
  subcategory: '',
  brand: '',
  supplier: '',
  part_type: null,
  moto_brand: '',
  moto_model: '',
  moto_year: '',
  moto_displacement: '',
  moto_version: '',
  compatibility: '',
  manufacturer_part_number: '',
  dimensions: '',
  color: '',
  material: '',
  side: null,
  unit: 'un',
  stock_current: 0,
  stock_minimum: 0,
  stock_maximum: null,
  location: '',
  lot: '',
  cost_price: 0,
  sale_price: 0,
  profit_margin: null,
  promotional_price: null,
  active: true,
  status: 'ativo',
  notes: '',
};

// ── Product Form Dialog ───────────────────────────────────────────────────────

interface ProductFormProps {
  open: boolean;
  product: InventoryProductInsert | (InventoryProduct & { id: string });
  isEditing: boolean;
  isSaving: boolean;
  usaAlmox: boolean;
  onChange: (field: string, value: unknown) => void;
  onBulkChange: (fields: Record<string, unknown>) => void;
  onSave: () => void;
  onClose: () => void;
}

function ProductFormDialog({ open, product, isEditing, isSaving, usaAlmox, onChange, onBulkChange, onSave, onClose }: ProductFormProps) {
  // Sem "Ajustar estoque": o saldo não é digitado aqui (entra por movimentação). O banco também confere.
  const podeAjustar = useStore().permissions.ajustar_estoque !== false;
  // Preço de atacado só aparece se a loja tem um tipo de cliente que usa ele (Clientes > Tipos)
  const { data: tiposCliente = [] } = useTiposCliente();
  const usaAtacado = tiposCliente.some(t => t.ativo && t.usa_preco_atacado) || Number(product.preco_atacado) > 0;
  // Campos novos (almoxarifado e fiscais) ainda fora dos tipos gerados do banco
  const extra = product as typeof product & {
    stock_almox?: number | null; ncm?: string | null; cest?: string | null;
    origem_fiscal?: number | null; csosn?: string | null; cfop?: string | null; pis_cofins_cst?: number | null;
  };
  const { VEHICLE_CAP } = useVehicleLabel();
  // Loja com site ligado: seção "Loja online" (mostrar no site, categoria do site, fotos)
  const { data: lojaOnline = false } = useLojaOnlineAtiva();
  const { canAccess, getUpgradeLink, getRequiredPlan } = usePlanFeatures();
  const iaLocked = !canAccess('ia-atendimento');
  // Loja desligou "Preencher produto com IA" em Configurações › IAs: o quadro some
  const iaProdutoLigada = useIasDaLoja().ligada('produto');
  const [showIaUpgrade, setShowIaUpgrade] = useState(false);
  const [aiDescription, setAiDescription] = useState('');
  const [isAiLoading, setIsAiLoading] = useState(false);

  const handleAiFill = async () => {
    if (!aiDescription.trim()) {
      toast.error('Descreva a peça antes de usar a IA');
      return;
    }
    setIsAiLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke('ai-fill-product', {
        body: { description: aiDescription },
      });
      if (error) throw error;
      if (data?.fields) {
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(data.fields)) {
          if (v !== null && v !== undefined && v !== '') clean[k] = v;
        }
        onBulkChange(clean);
        toast.success('Campos preenchidos pela IA! Revise e confirme.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Erro ao chamar IA';
      toast.error(msg);
    } finally {
      setIsAiLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEditing ? 'Editar Produto' : 'Novo Produto'}</DialogTitle>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {showIaUpgrade && (
            <UpgradeModal
              feature="IA de estoque"
              requiredPlan={getRequiredPlan('ia-atendimento')}
              upgradeLink={getUpgradeLink('ia-atendimento')}
              onClose={() => setShowIaUpgrade(false)}
            />
          )}
          {/* IA */}
          {iaLocked ? (
            <section
              role="button"
              onClick={() => setShowIaUpgrade(true)}
              className="rounded-xl border border-dashed border-muted-foreground/30 bg-muted/20 p-3 space-y-1 cursor-pointer hover:bg-muted/30 transition-colors"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
                <Lock className="h-4 w-4" />
                Preencher com IA — exclusivo do Premium
              </div>
              <p className="text-xs text-muted-foreground">Descreva a peça e a IA preenche os campos automaticamente. Assine o Premium pra liberar.</p>
            </section>
          ) : !iaProdutoLigada ? null : (
            <section className="rounded-xl border border-primary/30 bg-primary/5 p-3 space-y-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-primary">
                <Sparkles className="h-4 w-4" />
                Preencher com IA
              </div>
              <p className="text-xs text-muted-foreground">Descreva a peça e a IA preenche os campos automaticamente. Revise antes de salvar.</p>
              <div className="flex gap-2">
                <Input
                  placeholder='Ex: pastilha de freio dianteira Honda CG 160 2020'
                  value={aiDescription}
                  onChange={(e) => setAiDescription(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAiFill()}
                  disabled={isAiLoading}
                  className="flex-1"
                />
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={handleAiFill}
                  disabled={isAiLoading || !aiDescription.trim()}
                  className="flex-shrink-0"
                >
                  {isAiLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {isAiLoading ? 'Preenchendo...' : 'Preencher'}
                </Button>
              </div>
            </section>
          )}

          {/* Identificação */}
          <section>
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">Identificação</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Código interno {isEditing ? '*' : ''}</Label>
                <Input value={product.code ?? ''} onChange={(e) => onChange('code', e.target.value)} placeholder={isEditing ? 'Ex: PEÇ-001' : 'Em branco = gera automático'} />
              </div>
              <div>
                <Label>Nome *</Label>
                <Input value={product.name} onChange={(e) => onChange('name', e.target.value)} placeholder="Nome da peça" />
              </div>
              <div>
                <Label>Código de barras</Label>
                <Input value={product.barcode ?? ''} onChange={(e) => onChange('barcode', e.target.value)} placeholder="EAN/GTIN" />
              </div>
              <div>
                <Label>SKU</Label>
                <Input value={product.sku ?? ''} onChange={(e) => onChange('sku', e.target.value)} placeholder="SKU" />
              </div>
            </div>
            <div className="mt-3">
              <Label>Descrição</Label>
              <Textarea value={product.description ?? ''} onChange={(e) => onChange('description', e.target.value)} placeholder="Descrição detalhada" rows={2} />
            </div>
          </section>

          {/* Classificação */}
          <section>
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">Classificação</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Categoria</Label>
                <Input value={product.category ?? ''} onChange={(e) => onChange('category', e.target.value)} placeholder="Ex: freio, motor, suspensão" />
              </div>
              <div>
                <Label>Subcategoria</Label>
                <Input value={product.subcategory ?? ''} onChange={(e) => onChange('subcategory', e.target.value)} placeholder="Subcategoria" />
              </div>
              <div>
                <Label>Classificação geral</Label>
                <Input value={product.classification ?? ''} onChange={(e) => onChange('classification', e.target.value)} placeholder="Classificação" />
              </div>
              <div>
                <Label>Marca da peça</Label>
                <Input value={product.brand ?? ''} onChange={(e) => onChange('brand', e.target.value)} placeholder="Marca" />
              </div>
              <div>
                <Label>Fornecedor</Label>
                <Input value={product.supplier ?? ''} onChange={(e) => onChange('supplier', e.target.value)} placeholder="Fornecedor" />
              </div>
              <div>
                <Label>Tipo de peça</Label>
                <Select value={product.part_type ?? ''} onValueChange={(v) => onChange('part_type', v || null)}>
                  <SelectTrigger><SelectValue placeholder="Selecionar" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="original">Original</SelectItem>
                    <SelectItem value="paralela">Paralela</SelectItem>
                    <SelectItem value="usada">Usada</SelectItem>
                    <SelectItem value="remanufaturada">Remanufaturada</SelectItem>
                    <SelectItem value="outro">Outro</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </section>

          {/* Aplicação */}
          <section>
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">Aplicação da peça</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Marca d{VEHICLE_CAP === 'Moto' ? 'a moto' : 'o ' + VEHICLE_CAP.toLowerCase()}</Label>
                <Input value={product.moto_brand ?? ''} onChange={(e) => onChange('moto_brand', e.target.value)} placeholder={VEHICLE_CAP === 'Carro' ? 'Ex: Fiat, Volkswagen' : 'Ex: Honda, Yamaha'} />
              </div>
              <div>
                <Label>Modelo</Label>
                <Input value={product.moto_model ?? ''} onChange={(e) => onChange('moto_model', e.target.value)} placeholder={VEHICLE_CAP === 'Carro' ? 'Ex: Uno, Gol, Palio' : 'Ex: CG 160, Factor'} />
              </div>
              <div>
                <Label>Ano</Label>
                <Input value={product.moto_year ?? ''} onChange={(e) => onChange('moto_year', e.target.value)} placeholder="Ex: 2020-2024" />
              </div>
              <div>
                <Label>Cilindrada</Label>
                <Input value={product.moto_displacement ?? ''} onChange={(e) => onChange('moto_displacement', e.target.value)} placeholder="Ex: 160cc" />
              </div>
              <div>
                <Label>Versão</Label>
                <Input value={product.moto_version ?? ''} onChange={(e) => onChange('moto_version', e.target.value)} placeholder="Versão" />
              </div>
              <div>
                <Label>Lado</Label>
                <Select value={product.side ?? ''} onValueChange={(v) => onChange('side', v || null)}>
                  <SelectTrigger><SelectValue placeholder="Selecionar" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="direito">Direito</SelectItem>
                    <SelectItem value="esquerdo">Esquerdo</SelectItem>
                    <SelectItem value="dianteiro">Dianteiro</SelectItem>
                    <SelectItem value="traseiro">Traseiro</SelectItem>
                    <SelectItem value="ambos">Ambos</SelectItem>
                    <SelectItem value="nao_aplicavel">N/A</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="mt-3">
              <Label>Compatibilidade (texto livre)</Label>
              <Textarea value={product.compatibility ?? ''} onChange={(e) => onChange('compatibility', e.target.value)} placeholder={VEHICLE_CAP === 'Carro' ? 'Ex: compatível com Uno 1.0/1.4 2010 em diante' : 'Ex: compatível com CG 125/150/160 2014 em diante'} rows={2} />
            </div>
          </section>

          {/* Características técnicas */}
          <section>
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">Características técnicas</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Nº fabricante</Label>
                <Input value={product.manufacturer_part_number ?? ''} onChange={(e) => onChange('manufacturer_part_number', e.target.value)} placeholder="Part number" />
              </div>
              <div>
                <Label>Dimensões</Label>
                <Input value={product.dimensions ?? ''} onChange={(e) => onChange('dimensions', e.target.value)} placeholder="Ex: 30x15mm" />
              </div>
              <div>
                <Label>Cor</Label>
                <Input value={product.color ?? ''} onChange={(e) => onChange('color', e.target.value)} placeholder="Cor" />
              </div>
              <div>
                <Label>Material</Label>
                <Input value={product.material ?? ''} onChange={(e) => onChange('material', e.target.value)} placeholder="Material" />
              </div>
              <div>
                <Label>Unidade de venda</Label>
                <Select value={product.unit ?? 'un'} onValueChange={(v) => onChange('unit', v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="un">Unidade (un)</SelectItem>
                    <SelectItem value="par">Par</SelectItem>
                    <SelectItem value="jogo">Jogo</SelectItem>
                    <SelectItem value="kit">Kit</SelectItem>
                    <SelectItem value="m">Metro (m)</SelectItem>
                    <SelectItem value="l">Litro (l)</SelectItem>
                    <SelectItem value="kg">Quilo (kg)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </section>

          {/* Estoque */}
          <section>
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">Controle de estoque</h3>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label>{usaAlmox ? 'Estoque da loja' : 'Estoque atual'}</Label>
                <Input type="number" min="0" step="0.001" value={product.stock_current ?? 0} onChange={(e) => onChange('stock_current', parseFloat(e.target.value) || 0)} disabled={!podeAjustar || !!(product as { e_kit?: boolean }).e_kit} title={(product as { e_kit?: boolean }).e_kit ? 'Kit: o estoque é quantos dá para montar com as peças' : podeAjustar ? undefined : 'Só quem pode ajustar o estoque muda o saldo'} />
              </div>
              <div>
                <Label>Estoque mínimo</Label>
                <Input type="number" min="0" step="0.001" value={product.stock_minimum ?? 0} onChange={(e) => onChange('stock_minimum', parseFloat(e.target.value) || 0)} />
              </div>
              <div>
                <Label>Estoque máximo</Label>
                <Input type="number" min="0" step="0.001" value={product.stock_maximum ?? ''} onChange={(e) => onChange('stock_maximum', e.target.value ? parseFloat(e.target.value) : null)} placeholder="Opcional" />
              </div>
              <div>
                <Label>Localização</Label>
                <Input value={product.location ?? ''} onChange={(e) => onChange('location', e.target.value)} placeholder="Ex: A2-P3-G1" />
              </div>
              <div>
                <Label>Lote</Label>
                <Input value={product.lot ?? ''} onChange={(e) => onChange('lot', e.target.value)} placeholder="Lote" />
              </div>
              <div>
                <Label>Status</Label>
                <Select value={product.status ?? 'ativo'} onValueChange={(v) => onChange('status', v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ativo">Ativo</SelectItem>
                    <SelectItem value="inativo">Inativo</SelectItem>
                    <SelectItem value="em_falta">Em falta</SelectItem>
                    <SelectItem value="descontinuado">Descontinuado</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="col-span-3">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={!!(extra as { controla_validade?: boolean }).controla_validade}
                    onChange={(e) => onChange('controla_validade', e.target.checked)}
                  />
                  Controla lote e validade
                </label>
                <p className="text-xs text-muted-foreground">Para produtos que vencem (ceras, shampoos, colas). A entrada pede lote e validade e a saída usa primeiro o que vence antes.</p>
              </div>
              {usaAlmox && (
                <div>
                  <Label>Estoque do almoxarifado</Label>
                  <Input type="number" min="0" step="0.001" value={extra.stock_almox ?? 0} onChange={(e) => onChange('stock_almox', parseFloat(e.target.value) || 0)} disabled={!podeAjustar} title={podeAjustar ? undefined : 'Só quem pode ajustar o estoque muda o saldo'} />
                </div>
              )}
              {usaAlmox && (
                <div>
                  <Label>Mínimo do almoxarifado</Label>
                  <Input type="number" min="0" step="0.001" value={(extra as { stock_minimo_almox?: number | null }).stock_minimo_almox ?? 0}
                    onChange={(e) => onChange('stock_minimo_almox', parseFloat(e.target.value) || 0)} />
                </div>
              )}
              {usaAlmox && (
                <>
                  <div>
                    <Label>Uso</Label>
                    <Select value={(extra as { uso?: string }).uso ?? 'ambos'} onValueChange={(v) => onChange('uso', v)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ambos">Venda e uso interno</SelectItem>
                        <SelectItem value="venda">Só venda (na OS sai da loja)</SelectItem>
                        <SelectItem value="interno">Só uso interno (material da oficina)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="col-span-2">
                    <Label>Conteúdo de 1 {product.unit || 'unidade'} (opcional)</Label>
                    <div className="flex gap-2">
                      <Input type="number" min="0" step="0.001" className="w-28" placeholder="Ex.: 300"
                        value={(extra as { conteudo_qtd?: number | null }).conteudo_qtd ?? ''}
                        onChange={(e) => {
                          const q = e.target.value ? parseFloat(e.target.value) : null;
                          onChange('conteudo_qtd', q);
                          const un = (extra as { conteudo_unidade?: string | null }).conteudo_unidade;
                          if (q && !un) onChange('conteudo_unidade', 'ml');
                          if (!q) onChange('conteudo_unidade', null);
                        }} />
                      <Select value={(extra as { conteudo_unidade?: string | null }).conteudo_unidade ?? 'ml'} onValueChange={(v) => onChange('conteudo_unidade', v)}>
                        <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {['ml', 'l', 'g', 'kg', 'cm', 'm', 'un'].map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">Ex.: lata de desengripante = 300 ml; rolo de fita = 20 m. Na OS dá para lançar só o que usou.</p>
                  </div>
                </>
              )}
            </div>
          </section>

          {/* Dados fiscais (para a nota fiscal; o XML do fornecedor preenche) */}
          <section>
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-1">Dados fiscais (opcional)</h3>
            <p className="text-xs text-muted-foreground mb-3">Usados na nota fiscal. NCM, CEST e origem vêm na nota do fornecedor; CSOSN e CFOP o contador informa.</p>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label>NCM</Label>
                <Input inputMode="numeric" value={extra.ncm ?? ''} onChange={(e) => onChange('ncm', e.target.value.replace(/\D/g, '').slice(0, 8) || null)} placeholder="8 dígitos" />
              </div>
              <div>
                <Label>CEST</Label>
                <Input inputMode="numeric" value={extra.cest ?? ''} onChange={(e) => onChange('cest', e.target.value.replace(/\D/g, '').slice(0, 7) || null)} placeholder="7 dígitos" />
              </div>
              <div>
                <Label>Origem</Label>
                <Select value={extra.origem_fiscal != null ? String(extra.origem_fiscal) : 'nenhuma'} onValueChange={(v) => onChange('origem_fiscal', v === 'nenhuma' ? null : Number(v))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="nenhuma">Não informada</SelectItem>
                    <SelectItem value="0">0 - Nacional</SelectItem>
                    <SelectItem value="1">1 - Importado direto</SelectItem>
                    <SelectItem value="2">2 - Importado no mercado interno</SelectItem>
                    <SelectItem value="3">3 - Nacional, mais de 40% importado</SelectItem>
                    <SelectItem value="4">4 - Nacional, processo básico</SelectItem>
                    <SelectItem value="5">5 - Nacional, até 40% importado</SelectItem>
                    <SelectItem value="6">6 - Importado direto, sem similar</SelectItem>
                    <SelectItem value="7">7 - Importado interno, sem similar</SelectItem>
                    <SelectItem value="8">8 - Nacional, mais de 70% importado</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="col-span-3 -mt-1">
                <InfoNcm ncm={extra.ncm} nome={product.name} productId={(product as { id?: string }).id} onUsar={(c) => onChange('ncm', c)} />
              </div>
              <div>
                <Label>CSOSN / CST ICMS</Label>
                <Input inputMode="numeric" value={extra.csosn ?? ''} onChange={(e) => onChange('csosn', e.target.value.replace(/\D/g, '').slice(0, 3) || null)} placeholder="Ex: 102 ou 60 (ST)" />
              </div>
              <div>
                <Label>CFOP</Label>
                <Input inputMode="numeric" value={extra.cfop ?? ''} onChange={(e) => onChange('cfop', e.target.value.replace(/\D/g, '').slice(0, 4) || null)} placeholder="Ex: 5102" />
              </div>
              <div>
                <Label>CST PIS/COFINS</Label>
                <Input inputMode="numeric" value={extra.pis_cofins_cst ?? ''} onChange={(e) => { const d = e.target.value.replace(/\D/g, '').slice(0, 2); onChange('pis_cofins_cst', d ? Number(d) : null); }} placeholder="Padrão da loja" title="Ex.: 4 = peça monofásica; 1 = tributável. Vazio usa o padrão da loja." />
              </div>
            </div>
          </section>

          {/* Preços */}
          <section>
            <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide mb-3">Preços</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Preço de custo (R$)</Label>
                <Input type="number" min="0" step="0.01" value={product.cost_price ?? 0} onChange={(e) => onChange('cost_price', parseFloat(e.target.value) || 0)} />
              </div>
              <div>
                <Label>Preço de venda (R$)</Label>
                <Input type="number" min="0" step="0.01" value={product.sale_price ?? 0} onChange={(e) => onChange('sale_price', parseFloat(e.target.value) || 0)} />
              </div>
              <div>
                <Label>Margem de lucro (%)</Label>
                <Input type="number" min="0" step="0.01" value={product.profit_margin ?? ''} onChange={(e) => onChange('profit_margin', e.target.value ? parseFloat(e.target.value) : null)} placeholder="Opcional" />
              </div>
              <div>
                <Label>Lucro (R$)</Label>
                <Input readOnly disabled value={fmtCurrency((Number(product.sale_price) || 0) - (Number(product.cost_price) || 0))} className="text-muted-foreground" />
              </div>
              <div>
                <Label>Preço promocional (R$)</Label>
                <Input type="number" min="0" step="0.01" value={product.promotional_price ?? ''} onChange={(e) => onChange('promotional_price', e.target.value ? parseFloat(e.target.value) : null)} placeholder="Opcional" />
              </div>
              {usaAtacado && (
                <div>
                  <Label>Preço de atacado (R$)</Label>
                  <Input type="number" min="0" step="0.01" value={product.preco_atacado ?? ''} onChange={(e) => onChange('preco_atacado', e.target.value ? parseFloat(e.target.value) : null)} placeholder="Para lojista" />
                </div>
              )}
            </div>
          </section>

          {lojaOnline && <SecaoLojaOnline produto={product as CamposLojaOnline} nomeCadastro={product.name} onChange={onChange} />}

          {/* Observações */}
          <section>
            <Label>Observações</Label>
            <Textarea value={product.notes ?? ''} onChange={(e) => onChange('notes', e.target.value)} placeholder="Observações adicionais..." rows={2} />
          </section>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isSaving}>Cancelar</Button>
          <Button onClick={onSave} disabled={isSaving}>
            {isSaving ? 'Salvando...' : isEditing ? 'Salvar alterações' : 'Cadastrar produto'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Movement Dialog ───────────────────────────────────────────────────────────

interface MovementDialogProps {
  open: boolean;
  product: InventoryProduct | null;
  usaAlmox: boolean;
  equipe: string[]; // nomes de atendentes + mecânicos/estofadores ativos
  isSaving: boolean;
  onSave: (movement: InventoryMovementInsert) => void;
  onClose: () => void;
}

function MovementDialog({ open, product, usaAlmox, equipe, isSaving, onSave, onClose }: MovementDialogProps) {
  const podeAjustar = useStore().permissions.ajustar_estoque !== false;
  const [type, setType] = useState<OpcaoMov>('entrada_manual');
  const [quem, setQuem] = useState('');
  const [lote, setLote] = useState({ numero: '', fabricacao: '', validade: '' });
  const controlaValidade = !!(product as { controla_validade?: boolean } | null)?.controla_validade;
  const ehEntrada = type === 'entrada_manual' || type === 'entrada_almox';
  const [quantity, setQuantity] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [notes, setNotes] = useState('');

  const handleSave = () => {
    if (!product) return;
    const qty = parseFloat(quantity);
    if (!qty || qty <= 0) {
      toast.error('Informe uma quantidade válida');
      return;
    }
    // Igual à OS: se a loja tem equipe cadastrada, precisa dizer quem está fazendo
    if (equipe.length > 0 && !quem) {
      toast.error('Selecione quem está fazendo a movimentação.');
      return;
    }
    // Produto com validade: entrada precisa da validade do lote
    if (controlaValidade && ehEntrada && !lote.validade) {
      toast.error('Informe a validade do lote.');
      return;
    }
    // Transferência não pode tirar mais do que existe no lugar de origem
    if (type === 'transf_para_almox' && qty > Number(product.stock_current)) {
      toast.error(`Só tem ${product.stock_current} ${product.unit} na loja.`);
      return;
    }
    if (type === 'transf_para_loja' && qty > saldoAlmox(product)) {
      toast.error(`Só tem ${saldoAlmox(product)} ${product.unit} no almoxarifado.`);
      return;
    }
    const destino = MOV_DESTINO[type];
    // 'local' e os tipos de transferência ainda não estão nos tipos gerados do banco
    onSave({
      product_id: product.id,
      type: destino.type,
      local: destino.local,
      quantity: qty,
      unit_cost: unitCost ? parseFloat(unitCost) : null,
      unit_price: unitPrice ? parseFloat(unitPrice) : null,
      notes: notes || null,
      // Nome escolhido na lista; sem equipe, o banco grava o e-mail do login
      ...(quem ? { feito_por: quem } : {}),
      ...(controlaValidade && ehEntrada
        ? { lote: lote.numero.trim() || null, fabricacao: lote.fabricacao || null, validade: lote.validade || null }
        : {}),
    } as unknown as InventoryMovementInsert);
    setType('entrada_manual');
    setQuantity('');
    setUnitCost('');
    setUnitPrice('');
    setNotes('');
    setQuem('');
    setLote({ numero: '', fabricacao: '', validade: '' });
  };

  if (!product) return null;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Registrar movimentação</DialogTitle>
          <p className="text-sm text-muted-foreground">
            {product.name} — {usaAlmox ? 'loja' : 'estoque atual'}: <strong>{product.stock_current} {product.unit}</strong>
            {usaAlmox && <> · almoxarifado: <strong>{saldoAlmox(product)} {product.unit}</strong></>}
          </p>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div>
            <Label>Tipo</Label>
            <Select value={type} onValueChange={(v) => setType(v as typeof type)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="entrada_manual">Entrada manual</SelectItem>
                <SelectItem value="saida_venda">Venda avulsa</SelectItem>
                {podeAjustar && <SelectItem value="ajuste">{usaAlmox ? 'Ajuste da loja (define o saldo)' : 'Ajuste (define valor absoluto)'}</SelectItem>}
                {usaAlmox && (
                  <>
                    <SelectItem value="transf_para_almox">Transferir loja → almoxarifado</SelectItem>
                    <SelectItem value="transf_para_loja">Transferir almoxarifado → loja</SelectItem>
                    <SelectItem value="entrada_almox">Entrada no almoxarifado (sem passar pela loja)</SelectItem>
                    {podeAjustar && <SelectItem value="ajuste_almox">Ajuste do almoxarifado (define o saldo)</SelectItem>}
                  </>
                )}
              </SelectContent>
            </Select>
          </div>
          {equipe.length > 0 && (
            <div>
              <Label>Quem está fazendo? *</Label>
              <Select value={quem} onValueChange={setQuem}>
                <SelectTrigger><SelectValue placeholder="Selecione" /></SelectTrigger>
                <SelectContent>
                  {equipe.map((nome) => <SelectItem key={nome} value={nome}>{nome}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          <div>
            <Label>Quantidade ({product.unit})</Label>
            <Input type="number" min="0" step="0.001" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="0" />
          </div>
          {controlaValidade && ehEntrada && (
            <div className="grid grid-cols-3 gap-2">
              <div>
                <Label>Lote</Label>
                <Input value={lote.numero} onChange={(e) => setLote({ ...lote, numero: e.target.value })} placeholder="Opcional" />
              </div>
              <div>
                <Label>Fabricação</Label>
                <Input type="date" value={lote.fabricacao} onChange={(e) => setLote({ ...lote, fabricacao: e.target.value })} />
              </div>
              <div>
                <Label>Validade *</Label>
                <Input type="date" value={lote.validade} onChange={(e) => setLote({ ...lote, validade: e.target.value })} />
              </div>
            </div>
          )}
          {(type === 'entrada_manual' || type === 'entrada_almox') && (
            <div>
              <Label>Custo unitário (R$)</Label>
              <Input type="number" min="0" step="0.01" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} placeholder="Opcional" />
            </div>
          )}
          {type === 'saida_venda' && (
            <div>
              <Label>Preço de venda unitário (R$)</Label>
              <Input type="number" min="0" step="0.01" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} placeholder={String(product.sale_price)} />
            </div>
          )}
          <div>
            <Label>{type.startsWith('transf_') ? 'Motivo' : 'Observação'}</Label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={type.startsWith('transf_') ? 'Ex.: para a OS do Uno do João' : 'Opcional'} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isSaving}>Cancelar</Button>
          <Button onClick={handleSave} disabled={isSaving}>
            {isSaving ? 'Salvando...' : 'Confirmar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function InventoryPage() {
  const {
    products,
    isLoadingProducts,
    createProduct,
    updateProduct,
    isCreatingProduct,
    isUpdatingProduct,
    movements,
    isLoadingMovements,
    createMovement,
    isCreatingMovement,
  } = useInventory();

  const { VEHICLE_CAP } = useVehicleLabel();
  const { settings: lojaCfg } = useStoreSettings();
  const usaAlmox = !!(lojaCfg as { usa_almoxarifado?: boolean } | null)?.usa_almoxarifado;
  const { storeId } = useStore();
  const diasAviso = Number((lojaCfg as { dias_aviso_validade?: number } | null)?.dias_aviso_validade ?? 30);
  const algumComValidade = products.some((p) => (p as { controla_validade?: boolean }).controla_validade);
  const { data: lotes = [] } = useQuery({
    queryKey: ['inventory-lotes'],
    enabled: algumComValidade,
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any)
        .from('inventory_lotes')
        .select('id, product_id, local, lote, fabricacao, validade, quantidade')
        .gt('quantidade', 0);
      if (error) throw error;
      return (data ?? []) as Lote[];
    },
  });
  // Próxima validade de cada produto (lote com saldo que vence primeiro)
  const proximaValidade = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of lotes) {
      const d = diasParaVencer(l.validade);
      if (d == null) continue;
      if (!m.has(l.product_id) || d < m.get(l.product_id)!) m.set(l.product_id, d);
    }
    return m;
  }, [lotes]);
  const { members: atendentes } = useTeamMembers();
  const { mechanics } = useMechanics();
  // Login de uma pessoa: o banco grava o nome dela, sem perguntar "Quem está fazendo?"
  const eu = useColaboradorLogado();
  // Atendentes + mecânicos/estofadores ativos, sem repetir nome
  const equipe = useMemo(() => {
    if (eu) return [];
    const nomes = [
      ...atendentes.filter((m) => m.active !== false).map((m) => m.name),
      ...mechanics.filter((m) => m.active !== false).map((m) => m.name),
    ].map((n) => (n || '').trim()).filter(Boolean);
    return [...new Set(nomes)].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [atendentes, mechanics, eu]);
  const [search, setSearch] = useState('');
  const [xmlOpen, setXmlOpen] = useState(false);
  const fiscalAtivo = !!(lojaCfg as { fiscal_ativo?: boolean } | null)?.fiscal_ativo;
  const [revisarNcmAberto, setRevisarNcmAberto] = useState(false);
  const { data: revisaoNcm = [] } = useNcmRevisao(fiscalAtivo);
  const [kitAberto, setKitAberto] = useState<InventoryProduct | 'novo' | null>(null);
  const [categoriasSiteAberto, setCategoriasSiteAberto] = useState(false);
  const { data: lojaOnline = false } = useLojaOnlineAtiva();
  const [filtroSite, setFiltroSite] = useState<FiltroSite>('todos');
  const [selecionando, setSelecionando] = useState(false);
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set());
  const alternarSelecao = (id: string) => setSelecionados((prev) => {
    const n = new Set(prev);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const [tab, setTab] = useState('produtos');
  const [filterLowStock, setFilterLowStock] = useState(false);

  // Product form
  const [formOpen, setFormOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<InventoryProduct | null>(null);
  const [formData, setFormData] = useState<InventoryProductInsert>({ ...EMPTY_FORM });

  // Movement dialog
  const [movOpen, setMovOpen] = useState(false);
  const [movProduct, setMovProduct] = useState<InventoryProduct | null>(null);

  // Filtered products
  const filteredProducts = useMemo(() => {
    let list = products;
    if (filterLowStock) {
      list = list.filter((p) => p.active && p.stock_minimum > 0 && p.stock_current <= p.stock_minimum);
    }
    if (lojaOnline && filtroSite !== 'todos') {
      list = list.filter((p) => passaFiltroSite(p as CamposLojaOnline, filtroSite));
    }
    if (!search.trim()) return list;
    const q = search.toLowerCase();
    return list.filter(
      (p) =>
        matchesSearch(q, p.name, p.code, p.category, p.brand, p.moto_model)
    );
  }, [products, search, filterLowStock, lojaOnline, filtroSite]);

  const lowStock = useMemo(
    () => products.filter((p) => p.active && p.stock_minimum > 0 && p.stock_current <= p.stock_minimum),
    [products]
  );

  const handleOpenNew = () => {
    setEditingProduct(null);
    // Código interno é gerado no servidor (trigger) quando enviado em branco.
    setFormData({ ...EMPTY_FORM });
    setFormOpen(true);
  };

  const handleOpenEdit = (p: InventoryProduct) => {
    setEditingProduct(p);
    const cost = Number(p.cost_price) || 0;
    const sale = Number(p.sale_price) || 0;
    setFormData({ ...p, profit_margin: cost > 0 ? Math.round(((sale - cost) / cost) * 10000) / 100 : p.profit_margin });
    setFormOpen(true);
  };

  const handleFormChange = (field: string, value: unknown) => {
    setFormData((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'cost_price' || field === 'sale_price') {
        const cost = Number(next.cost_price) || 0;
        const sale = Number(next.sale_price) || 0;
        next.profit_margin = cost > 0 ? Math.round(((sale - cost) / cost) * 10000) / 100 : null;
      }
      return next;
    });
  };

  const handleBulkChange = (fields: Record<string, unknown>) => {
    setFormData((prev) => ({ ...prev, ...fields }));
  };

  const handleSaveProduct = () => {
    if (!formData.name.trim()) { toast.error('Nome obrigatório'); return; }
    // Cadastro novo: código em branco é gerado pelo servidor. Na edição continua obrigatório.
    if (editingProduct && !formData.code.trim()) { toast.error('Código interno obrigatório'); return; }

    if (editingProduct) {
      updateProduct({ id: editingProduct.id, ...formData }, { onSuccess: () => setFormOpen(false) });
    } else {
      createProduct(formData, { onSuccess: () => setFormOpen(false) });
    }
  };

  const handleOpenMovement = (p: InventoryProduct) => {
    setMovProduct(p);
    setMovOpen(true);
  };

  const handleSaveMovement = (movement: InventoryMovementInsert) => {
    createMovement(movement, { onSuccess: () => setMovOpen(false) });
  };

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
          <Package className="h-5 w-5" /> Estoque
        </h2>
        <div className="flex gap-1.5">
          {lojaOnline && (
            <Button size="sm" variant="outline" onClick={() => setCategoriasSiteAberto(true)}>
              <Globe className="h-4 w-4 mr-1" /> Categorias do site
            </Button>
          )}
          {fiscalAtivo && (
            <Button size="sm" variant="outline" onClick={() => setRevisarNcmAberto(true)}>
              <FileCheck2 className="h-4 w-4 mr-1" /> Revisar NCM
              {revisaoNcm.length > 0 && <Badge variant="destructive" className="ml-1.5 h-5 px-1.5 text-[10px]">{revisaoNcm.length}</Badge>}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => setXmlOpen(true)}>
            <FileUp className="h-4 w-4 mr-1" /> Entrada por XML
          </Button>
          <Button size="sm" variant="outline" onClick={() => setKitAberto('novo')}>
            <Boxes className="h-4 w-4 mr-1" /> Novo kit
          </Button>
          <Button size="sm" onClick={handleOpenNew}>
            <Plus className="h-4 w-4 mr-1" /> Novo produto
          </Button>
        </div>
      </div>
      <EntradaXml open={xmlOpen} onClose={() => setXmlOpen(false)} products={products} usaAlmox={usaAlmox} equipe={equipe} />
      {fiscalAtivo && <RevisarNcmDialog open={revisarNcmAberto} onClose={() => setRevisarNcmAberto(false)} />}
      <CategoriasSiteDialog open={categoriasSiteAberto} onClose={() => setCategoriasSiteAberto(false)} />
      <KitDialog open={!!kitAberto} kit={kitAberto === 'novo' ? null : kitAberto} products={products} onClose={() => setKitAberto(null)} />

      {/* Alerta estoque baixo – clicável para filtrar */}
      {lowStock.length > 0 && (
        <button
          type="button"
          onClick={() => { setFilterLowStock((v) => !v); setTab('produtos'); }}
          className="w-full flex items-center justify-between gap-2 rounded-lg border-2 px-3 py-2 text-sm font-semibold transition-colors"
          style={{
            borderColor: '#C1272D',
            color: '#C1272D',
            backgroundColor: filterLowStock ? 'rgba(193,39,45,0.12)' : 'transparent',
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 flex-shrink-0" />
            <span>{lowStock.length} produto{lowStock.length > 1 ? 's' : ''} com estoque baixo ou zerado</span>
          </div>
          <span className="text-xs font-normal opacity-80">
            {filterLowStock ? '✕ limpar filtro' : 'ver todos →'}
          </span>
        </button>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full">
          <TabsTrigger value="produtos" className="flex-1">Produtos ({products.length})</TabsTrigger>
          {usaAlmox && <TabsTrigger value="almoxarifado" className="flex-1">Almoxarifado</TabsTrigger>}
          <TabsTrigger value="movimentacoes" className="flex-1">Movimentações</TabsTrigger>
        </TabsList>

        {usaAlmox && (
          <TabsContent value="almoxarifado" className="mt-3">
            <AbaAlmoxarifado products={products} equipe={equipe} />
          </TabsContent>
        )}

        {/* ── ABA PRODUTOS ── */}
        <TabsContent value="produtos" className="space-y-3 mt-3">
          {/* Busca */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
            <Input
              className="pl-10 h-11"
              placeholder="Buscar por nome, código, categoria, marca..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {lojaOnline && (
            <BarraLojaOnline
              filtro={filtroSite}
              onFiltro={setFiltroSite}
              selecionando={selecionando}
              onSelecionando={setSelecionando}
              selecionados={selecionados}
              onSelecionados={setSelecionados}
              idsVisiveis={filteredProducts.map((p) => p.id)}
            />
          )}

          {isLoadingProducts ? (
            <div className="space-y-2">
              {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-20 rounded-xl" />)}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <Package className="h-12 w-12 mx-auto mb-3 opacity-30" />
              <p>{search ? `Nenhum produto encontrado para "${search}"` : 'Nenhum produto cadastrado ainda'}</p>
              {!search && (
                <Button variant="outline" size="sm" className="mt-4" onClick={handleOpenNew}>
                  <Plus className="h-4 w-4 mr-1" /> Cadastrar primeiro produto
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {filteredProducts.map((p) => {
                const isLow = p.stock_minimum > 0 && p.stock_current <= p.stock_minimum;
                return (
                  <div
                    key={p.id}
                    className={cn(
                      'rounded-xl border bg-card p-3 flex items-start gap-3',
                      isLow && 'border-[#C1272D] border-2'
                    )}
                  >
                    {selecionando && (
                      <input
                        type="checkbox"
                        aria-label={`Selecionar ${p.name}`}
                        className="mt-0.5 h-5 w-5 flex-shrink-0 accent-primary"
                        checked={selecionados.has(p.id)}
                        onChange={() => alternarSelecao(p.id)}
                      />
                    )}
                    {/* Stock indicator */}
                    <div className={cn(
                      'mt-0.5 flex-shrink-0 w-2 h-2 rounded-full',
                      isLow ? 'bg-[#C1272D]' : 'bg-green-500'
                    )} />

                    {/* Info */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-sm truncate">
                            {(p as { e_kit?: boolean }).e_kit && <span className="mr-1.5 rounded bg-sky-500/15 px-1.5 text-[10px] font-semibold text-sky-500 align-middle">KIT</span>}
                            {p.name}
                            {lojaOnline && (p as CamposLojaOnline).site_visivel && (
                              <span className="ml-1.5 rounded bg-emerald-500/15 px-1.5 text-[10px] font-semibold text-emerald-500 align-middle">NO SITE</span>
                            )}
                          </p>
                          <p className="text-xs text-muted-foreground">{p.code}{p.category ? ` · ${p.category}` : ''}{p.brand ? ` · ${p.brand}` : ''}</p>
                        </div>
                        {proximaValidade.has(p.id) && (() => {
                          const d = proximaValidade.get(p.id)!;
                          const cls = d < 0 ? 'border-red-500 text-red-500' : d <= diasAviso ? 'border-amber-500 text-amber-500' : 'text-muted-foreground';
                          return (
                            <Badge variant="outline" className={cn('text-[10px] flex-shrink-0', cls)}>
                              {d < 0 ? 'vencido' : d === 0 ? 'vence hoje' : `vence em ${d}d`}
                            </Badge>
                          );
                        })()}
                        <Badge variant="outline" className={cn('text-[10px] flex-shrink-0', STATUS_COLORS[p.status])}>
                          {STATUS_LABELS[p.status]}
                        </Badge>
                      </div>

                      <div className="flex items-center gap-3 mt-2 text-xs">
                        <span className={cn('font-bold', isLow ? 'text-[#C1272D]' : 'text-foreground')} style={isLow ? { color: '#C1272D' } : {}}>
                          {p.stock_current} {p.unit.toUpperCase()}.
                          {isLow && <span style={{ color: '#C1272D' }} className="ml-1">(mín: {p.stock_minimum})</span>}
                          {usaAlmox && <span className="ml-1 font-normal text-muted-foreground">loja</span>}
                        </span>
                        {usaAlmox && (
                          <span className="font-bold text-foreground">
                            {saldoAlmox(p)} {p.unit.toUpperCase()}. <span className="font-normal text-muted-foreground">almox.</span>
                          </span>
                        )}
                        <span className="text-muted-foreground">Venda: {fmtCurrency(p.sale_price)}</span>
                        {p.location && <span className="text-muted-foreground">📦 {p.location}</span>}
                      </div>

                      <div className="flex items-center gap-2 mt-2">
                        {(p as { e_kit?: boolean }).e_kit ? (
                          <Button variant="outline" size="sm" className="h-7 text-xs px-2" onClick={() => setKitAberto(p)}>
                            <Boxes className="h-3 w-3 mr-1" /> Peças do kit
                          </Button>
                        ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs px-2"
                          onClick={() => handleOpenMovement(p)}
                        >
                          <ArrowLeftRight className="h-3 w-3 mr-1" /> Movimentar
                        </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 p-0"
                          onClick={() => handleOpenEdit(p)}
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* ── ABA MOVIMENTAÇÕES ── */}
        <TabsContent value="movimentacoes" className="space-y-2 mt-3">
          {isLoadingMovements ? (
            <div className="space-y-2">
              {[...Array(5)].map((_, i) => <Skeleton key={i} className="h-14 rounded-xl" />)}
            </div>
          ) : movements.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <ArrowLeftRight className="h-12 w-12 mx-auto mb-3 opacity-30" />
              <p>Nenhuma movimentação registrada</p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {movements.map((m) => {
                const isIn = ['entrada_manual', 'devolucao'].includes(m.type);
                const isOut = ['saida_os', 'saida_venda', 'saida_balcao'].includes(m.type);
                const noAlmox = (m as { local?: string }).local === 'almox';
                return (
                  <div key={m.id} className="rounded-lg border bg-card px-3 py-2 flex items-center gap-3">
                    <div className="flex-shrink-0">
                      {isIn && <TrendingUp className="h-4 w-4 text-green-600" />}
                      {isOut && <TrendingDown className="h-4 w-4 text-red-500" />}
                      {!isIn && !isOut && <ArrowLeftRight className="h-4 w-4 text-blue-500" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium truncate">
                        {(m as any).inventory_products?.name ?? '—'}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {MOV_LABELS[m.type] ?? m.type}{noAlmox && !m.type.startsWith('transf_') ? ' (almoxarifado)' : ''} · {fmtDate(m.created_at)}
                        {m.notes ? ` · ${m.notes}` : ''}
                        {' · por '}{(m as { feito_por?: string | null }).feito_por || 'sistema'}
                      </p>
                    </div>
                    <span className={cn('text-sm font-bold flex-shrink-0', MOV_COLORS[m.type])}>
                      {m.type.startsWith('transf_') ? '' : isOut ? '-' : isIn ? '+' : '='}{m.quantity}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Dialogs */}
      <ProductFormDialog
        open={formOpen}
        product={formData}
        isEditing={!!editingProduct}
        isSaving={isCreatingProduct || isUpdatingProduct}
        usaAlmox={usaAlmox}
        onChange={handleFormChange}
        onBulkChange={handleBulkChange}
        onSave={handleSaveProduct}
        onClose={() => setFormOpen(false)}
      />

      <MovementDialog
        open={movOpen}
        product={movProduct}
        usaAlmox={usaAlmox}
        equipe={equipe}
        isSaving={isCreatingMovement}
        onSave={handleSaveMovement}
        onClose={() => setMovOpen(false)}
      />
    </div>
  );
}
