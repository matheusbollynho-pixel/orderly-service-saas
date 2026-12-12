import { pedirMotivoEstorno } from '@/lib/estorno';
import { useStore } from '@/contexts/StoreContext';
import { semEstornosAnulados } from '@/lib/caixaEstorno';
import { BotaoVale, ValesAbertos } from '@/components/caixa/Vales';
import { TurnoCaixa } from '@/components/caixa/TurnoCaixa';
import { matchesSearch } from '@/lib/textSearch';
import { SelectCategoria } from '@/components/relatorios/ClassificarSaidas';
import { filtrarOs, useLancarCompraOs, useOsParaCompra, type FormaCompra, type OsParaCompra } from '@/hooks/useCompraParaOs';
import { supabase } from '@/integrations/supabase/client';
import { useState, useEffect, useRef } from 'react';
import { useCashFlow, useCashFlowPeriod } from '@/hooks/useCashFlow';
import { useInventory, type InventoryProduct } from '@/hooks/useInventory';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ArrowUpCircle, ArrowDownCircle, DollarSign, Calendar, Undo2, Plus, Eye, EyeOff, Package } from 'lucide-react';
import { CashFlowType, PaymentMethod, CashFlow } from '@/types/service-order';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';

interface CashFlowPageProps {
  onSelectOrder?: (orderId: string) => void;
  onSelectBalcaoOrder?: (balcaoOrderId: string) => void;
  /** Abrir já no dia deste lançamento (vindo dos Relatórios) e destacar ele. */
  foco?: { data: string; id: string };
  onFocoUsado?: () => void;
}

export function CashFlowPage({ onSelectOrder, onSelectBalcaoOrder, foco, onFocoUsado }: CashFlowPageProps = {}) {
    // Estados para os campos do cabeçalho
    const [status, setStatus] = useState('aberta');
    const [osAbertaPor, setOsAbertaPor] = useState('Matheus');
    const [mecanico, setMecanico] = useState('Anderson');
  // Função para obter a data local em timezone de Paulo Afonso
  const getLocalDate = () => {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Fortaleza',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    const parts = formatter.formatToParts(now);
    const day = parts.find(p => p.type === 'day')?.value || '01';
    const month = parts.find(p => p.type === 'month')?.value || '01';
    const year = parts.find(p => p.type === 'year')?.value || '2026';
    return `${year}-${month}-${day}`;
  };

  const getLocalMonth = () => {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Fortaleza',
      year: 'numeric',
      month: '2-digit'
    });
    const parts = formatter.formatToParts(now);
    const month = parts.find(p => p.type === 'month')?.value || '01';
    const year = parts.find(p => p.type === 'year')?.value || '2026';
    return `${year}-${month}`;
  };

  const [selectedDate, setSelectedDate] = useState<string>(foco?.data || getLocalDate());
  const [destaque, setDestaque] = useState<string | null>(null);
  const focoPendente = useRef(foco?.id ?? null);
  const [selectedMonth, setSelectedMonth] = useState<string>(getLocalMonth());
  const [activePeriod, setActivePeriod] = useState<'day' | 'week' | 'month'>('day');
  const [showForm, setShowForm] = useState(false);
  const [hideValues, setHideValues] = useState(false);
  const [entrySourceFilter, setEntrySourceFilter] = useState<'all' | 'without-os' | 'os-only' | 'online'>('all');
  const [vendaOnlineManual, setVendaOnlineManual] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState<string | undefined>(undefined);
  // Saída que foi compra para a moto de uma OS: liga à OS e, se quiser, já põe o item nela
  const [osCompra, setOsCompra] = useState<OsParaCompra | null>(null);
  const [buscaOs, setBuscaOs] = useState('');
  const [listaOsAberta, setListaOsAberta] = useState(false);
  const [cobrarNaOs, setCobrarNaOs] = useState('');
  const lancarCompra = useLancarCompraOs();
  const [productSuggestions, setProductSuggestions] = useState<InventoryProduct[]>([]);
  const [showProductSuggestions, setShowProductSuggestions] = useState(false);
  const productSuggestionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (productSuggestionsRef.current && !productSuggestionsRef.current.contains(e.target as Node)) {
        setShowProductSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Quando volta para dia, sempre volta a hoje (menos na abertura vinda dos Relatórios)
  const primeiraVez = useRef(true);
  useEffect(() => {
    if (primeiraVez.current) { primeiraVez.current = false; if (foco) return; }
    if (activePeriod === 'day') {
      setSelectedDate(getLocalDate());
    }
  }, [activePeriod]);
  const { cashFlow, summary, isLoading, createEntry, estornarEntry, isEstornando, isCreating } = useCashFlow(selectedDate);
  const { permissions: permsCaixa, storeId: lojaCaixa } = useStore();
  const podeEstornar = permsCaixa.estornar !== false;

  // Vindo dos Relatórios: rola até o lançamento e deixa ele destacado por uns segundos
  useEffect(() => {
    const id = focoPendente.current;
    if (!id || isLoading || !cashFlow?.some((e) => e.id === id)) return;
    focoPendente.current = null;
    setDestaque(id);
    requestAnimationFrame(() => document.getElementById(`lanc-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    const t = setTimeout(() => setDestaque(null), 4000);
    onFocoUsado?.();
    return () => clearTimeout(t);
  }, [cashFlow, isLoading, onFocoUsado]);
  const { products: inventoryProducts, createMovementAsync, isCreatingMovement } = useInventory();
  const { summary: weeklySummary, isLoading: weeklyLoading } = useCashFlowPeriod('week');
  const { summary: monthlySummary, isLoading: monthlyLoading } = useCashFlowPeriod('month', selectedMonth);

  const [formData, setFormData] = useState({
    type: 'entrada' as CashFlowType,
    saidaDestination: 'oficina' as 'oficina' | 'balcao',
    amount: '',
    description: '',
    category: '',
    payment_method: 'dinheiro' as PaymentMethod,
    notes: '',
    quantity: '',
    transactionDate: '',
    categoriaContabil: '',
  });
  const { data: osLista = [] } = useOsParaCompra(showForm && formData.type === 'saida');
  const osFiltradas = filtrarOs(osLista, buscaOs);

  // Saída: ao sair da descrição, repete o tipo de despesa da última saída igual que já foi classificada
  const sugerirTipoDespesa = async () => {
    const desc = formData.description.trim();
    if (formData.type !== 'saida' || formData.categoriaContabil || desc.length < 2 || !lojaCaixa) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase as any).from('cash_flow').select('categoria_contabil')
      .eq('store_id', lojaCaixa).eq('type', 'saida').ilike('description', desc.replace(/[%_\\]/g, ''))
      .not('categoria_contabil', 'is', null).order('created_at', { ascending: false }).limit(1);
    const cat = data?.[0]?.categoria_contabil as string | undefined;
    if (cat) setFormData((prev) => (prev.type === 'saida' && !prev.categoriaContabil && prev.description.trim() === desc ? { ...prev, categoriaContabil: cat } : prev));
  };

  const handleDescriptionChange = (value: string) => {
    setFormData((prev) => ({ ...prev, description: value }));
    setSelectedProductId(undefined);
    if (inventoryProducts.length > 0) {
      const q = value.trim().toLowerCase();
      const found = q.length === 0
        ? inventoryProducts.filter((p) => p.active).slice(0, 8)
        : inventoryProducts
            .filter((p) => p.active && matchesSearch(q, p.name, p.code))
            .slice(0, 8);
      setProductSuggestions(found);
      setShowProductSuggestions(true);
    }
  };

  const handleDescriptionFocus = () => {
    if (inventoryProducts.length > 0 && !selectedProductId) {
      const q = formData.description.trim().toLowerCase();
      const found = q.length === 0
        ? inventoryProducts.filter((p) => p.active).slice(0, 8)
        : inventoryProducts
            .filter((p) => p.active && matchesSearch(q, p.name, p.code))
            .slice(0, 8);
      setProductSuggestions(found);
      setShowProductSuggestions(true);
    }
  };

  const handleSelectInventoryProduct = (product: InventoryProduct) => {
    setFormData((prev) => ({
      ...prev,
      description: product.name,
      amount: product.sale_price > 0 ? String(product.sale_price) : prev.amount,
    }));
    setSelectedProductId(product.id);
    setShowProductSuggestions(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!formData.amount || !formData.description) {
      toast.error('Preencha todos os campos obrigatórios');
      return;
    }

    if (formData.type === 'saida' && !formData.saidaDestination) {
      toast.error('Selecione se a saída foi para Oficina ou Balcão');
      return;
    }

    const todayDate = getLocalDate();

    if (formData.type === 'saida' && osCompra) {
      // Compra para a moto de uma OS: o banco grava a saída (e o item na OS, se for cobrar) de uma vez
      const qtyNum = parseFloat(formData.quantity) || 1;
      const custo = qtyNum * (parseFloat(formData.amount) || 0);
      const cobrar = cobrarNaOs.trim() ? parseFloat(cobrarNaOs.replace(',', '.')) : null;
      if (cobrar !== null && !(cobrar >= 0)) {
        toast.error('Valor para o cliente inválido.');
        return;
      }
      const forma = (['dinheiro', 'pix', 'cartao'].includes(formData.payment_method) ? formData.payment_method : 'dinheiro') as FormaCompra;
      try {
        await lancarCompra.mutateAsync({
          orderId: osCompra.id,
          custo,
          forma,
          descricao: formData.description.trim(),
          valor: cobrar,
          quantidade: Number.isInteger(qtyNum) ? String(qtyNum).padStart(2, '0') : String(qtyNum),
        });
      } catch {
        return; // o aviso de erro já aparece; o formulário fica como está
      }
    } else if (selectedProductId && formData.type === 'entrada') {
      const qty = parseFloat(formData.quantity) || 1;
      const unitPrice = parseFloat(formData.amount) || 0;
      // Dá baixa no estoque e pega o ID do movimento
      const movement = await createMovementAsync({
        product_id: selectedProductId,
        type: 'saida_venda',
        quantity: qty,
        unit_price: unitPrice,
        notes: formData.notes || undefined,
        // Essa tela já cria a entrada de caixa vinculada logo abaixo — evita
        // que a trigger fn_register_sale_in_cash_flow duplique o lançamento.
        skip_cash_flow_trigger: true,
      });
      // Registra no caixa linkado ao movimento (permite restaurar estoque ao deletar)
      createEntry({
        type: 'entrada',
        amount: qty * unitPrice,
        description: formData.description,
        category: formData.category,
        payment_method: formData.payment_method,
        date: todayDate,
        notes: formData.notes,
        inventory_movement_id: movement.id,
        venda_online: vendaOnlineManual,
      });
    } else {
      // Item avulso (fora do estoque): o valor digitado é o preço unitário,
      // multiplica pela quantidade igual ao item de estoque.
      const qty = parseFloat(formData.quantity) || 1;
      createEntry({
        type: formData.type,
        amount: qty * (parseFloat(formData.amount) || 0),
        description: formData.description,
        category:
          formData.type === 'saida'
            ? (formData.saidaDestination === 'oficina' ? 'Saída - Oficina' : 'Saída - Balcão')
            : formData.category,
        payment_method: formData.payment_method,
        date: todayDate,
        notes: formData.notes,
        venda_online: formData.type === 'entrada' && vendaOnlineManual,
        categoria_contabil: formData.type === 'saida' ? formData.categoriaContabil || null : null,
      });
    }

    if (selectedDate !== todayDate) {
      toast.info('Por segurança, novos lançamentos são registrados apenas na data de hoje.');
      setSelectedDate(todayDate);
    }

    setFormData({
      type: 'entrada',
      saidaDestination: 'oficina',
      amount: '',
      description: '',
      category: '',
      payment_method: 'dinheiro',
      notes: '',
      quantity: '',
      transactionDate: '',
      categoriaContabil: '',
    });
    setSelectedProductId(undefined);
    setVendaOnlineManual(false);
    setOsCompra(null);
    setBuscaOs('');
    setCobrarNaOs('');
    setShowForm(false);
  };

  const formatCurrency = (value: number) => {
    return new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    }).format(value);
  };

  const formatTime = (dateString: string) => {
    if (!dateString) return '';
    const date = new Date(dateString);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Fortaleza',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  };

  const formatDisplayDate = (dateString: string) => {
    if (!dateString) return '';
    const date = new Date(`${dateString}T00:00:00`);
    if (Number.isNaN(date.getTime())) return '';
    return format(date, 'dd/MM/yyyy', { locale: ptBR });
  };

  const formatWeekDisplay = () => {
    const today = new Date();
    const day = today.getDay();
    const diff = today.getDate() - day + (day === 0 ? -6 : 1);
    const start = new Date(today.setDate(diff));
    const end = new Date(start);
    end.setDate(end.getDate() + 5);
    
    return `${format(start, 'dd/MM', { locale: ptBR })} - ${format(end, 'dd/MM/yyyy', { locale: ptBR })}`;
  };

  const formatMonthDisplay = (monthStr: string) => {
    if (!monthStr || !monthStr.includes('-')) return '';
    const [year, month] = monthStr.split('-');
    const date = new Date(parseInt(year), parseInt(month) - 1);
    if (Number.isNaN(date.getTime())) return '';
    return format(date, 'MMMM/yyyy', { locale: ptBR });
  };

  const isOrderEntry = (entry: CashFlow) => {
    // Entrada vinda de OS (order_id ou payment_id)
    if (entry?.type === 'entrada' && (!!entry?.order_id || !!entry?.payment_id)) {
      return true;
    }
    // Saída para Oficina
    if (entry?.type === 'saida' && typeof entry?.category === 'string' && entry?.category.includes('Oficina')) {
      return true;
    }
    return false;
  };

  const applyEntryFilter = (transactions: CashFlow[]) => {
    if (entrySourceFilter === 'all') return transactions;
    if (entrySourceFilter === 'os-only') {
      return transactions.filter((entry: CashFlow) => isOrderEntry(entry));
    }
    if (entrySourceFilter === 'online') {
      return transactions.filter((entry: CashFlow) => !!entry.venda_online);
    }

    // without-os: balcão da loja (sem OS, sem saídas para Oficina e sem as vendas online)
    return transactions.filter((entry: CashFlow) => !isOrderEntry(entry) && !entry.venda_online);
  };

  const renderSummaryCards = (transactions: CashFlow[], isLoadingData: boolean) => {
    if (isLoadingData) {
      return (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <Card key={i} className="animate-pulse">
              <CardContent className="p-6">
                <div className="h-20 bg-muted rounded" />
              </CardContent>
            </Card>
          ))}
        </div>
      );
    }

    // Lançamento estornado + estorno no mesmo período se anulam: não contam nos totais.
    const validas = semEstornosAnulados(transactions);
    const anulados = transactions.length - validas.length;
    const valorAnulado = transactions.filter(e => e.estorno_de && !validas.includes(e)).reduce((sum, e) => sum + e.amount, 0);
    const entradas = validas.filter(e => e.type === 'entrada');
    const saidas = validas.filter(e => e.type === 'saida');
    const retiradas = validas.filter(e => e.type === 'retirada');

    const total_entradas = entradas.reduce((sum, e) => sum + e.amount, 0);
    const total_saidas = saidas.reduce((sum, e) => sum + e.amount, 0);
    const total_retiradas = retiradas.reduce((sum, e) => sum + e.amount, 0);
    const saldo = total_entradas - total_saidas;

    return (
      <div className="space-y-1">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Total Entradas
                </p>
                <h3 className="text-2xl font-bold text-green-600">
                  {hideValues ? '****' : formatCurrency(total_entradas)}
                </h3>
              </div>
              <ArrowUpCircle className="h-12 w-12 text-green-600 opacity-20" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Total Saídas
                </p>
                <h3 className="text-2xl font-bold text-red-600">
                  {hideValues ? '****' : formatCurrency(total_saidas)}
                </h3>
              </div>
              <ArrowDownCircle className="h-12 w-12 text-red-600 opacity-20" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Total Retiradas
                </p>
                <h3 className="text-2xl font-bold text-orange-600">
                  {hideValues ? '****' : formatCurrency(total_retiradas)}
                </h3>
              </div>
              <ArrowDownCircle className="h-12 w-12 text-orange-600 opacity-20" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  Saldo
                </p>
                <h3
                  className={`text-2xl font-bold ${
                    saldo >= 0 ? 'text-blue-600' : 'text-red-600'
                  }`}
                >
                  {hideValues ? '****' : formatCurrency(saldo)}
                </h3>
              </div>
              <DollarSign
                className={`h-12 w-12 opacity-20 ${
                  saldo >= 0 ? 'text-blue-600' : 'text-red-600'
                }`}
              />
            </div>
          </CardContent>
        </Card>
      </div>
      {anulados > 0 && (
        <p className="text-xs text-muted-foreground">
          {anulados / 2 === 1 ? '1 lançamento estornado' : `${anulados / 2} lançamentos estornados`}
          {hideValues ? '' : ` (${formatCurrency(valorAnulado)})`} não entram nos totais: o lançamento e o estorno se anulam.
        </p>
      )}
      </div>
    );
  };

  const renderPaymentMethodCards = (transactions: Record<string, unknown>[]) => {
    if (!transactions || transactions.length === 0) return null;

    // Calcular saldo por forma de pagamento (apenas entradas - saídas)
    const paymentMethods = {
      dinheiro: 0,
      pix: 0,
      cartao: 0,
    };

    semEstornosAnulados(transactions as unknown as CashFlow[]).forEach((entry) => {
      const method = (entry.payment_method || 'dinheiro') as keyof typeof paymentMethods;
      const amount = entry.amount || 0;

      if (entry.type === 'entrada') {
        paymentMethods[method] = (paymentMethods[method] || 0) + amount;
      } else if (entry.type === 'saida') {
        paymentMethods[method] = (paymentMethods[method] || 0) - amount;
      } else if (entry.type === 'retirada') {
        // Retirada reduz apenas o caixa em espécie (dinheiro)
        paymentMethods['dinheiro'] = (paymentMethods['dinheiro'] || 0) - amount;
      }
    });

    const methodLabels = {
      dinheiro: { label: 'Dinheiro (Espécie)', icon: '💵', color: 'text-green-600' },
      pix: { label: 'PIX (Conta)', icon: '📱', color: 'text-blue-600' },
      cartao: { label: 'Cartão (Conta)', icon: '💳', color: 'text-purple-600' },
    };

    return (
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-muted-foreground">Controle por Forma de Pagamento</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {Object.entries(paymentMethods).map(([method, balance]) => {
            const config = methodLabels[method as keyof typeof methodLabels] ?? {
              label: String(method),
              icon: '💰',
              color: 'text-muted-foreground',
            };
            const isPositive = balance >= 0;

            return (
              <Card key={method}>
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-xs font-medium text-muted-foreground">
                        {config.icon} {config.label}
                      </p>
                      <h3 className={`text-lg font-bold ${isPositive ? config.color : 'text-red-600'}`}>
                        {hideValues ? '****' : formatCurrency(balance)}
                      </h3>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>
    );
  };

  const renderTransactionsList = (transactions: Record<string, unknown>[]) => {
    if (transactions.length === 0) {
      return (
        <Card>
          <CardContent className="p-6 text-center text-muted-foreground">
            Nenhuma transação neste período
          </CardContent>
        </Card>
      );
    }

    return (
      <div className="space-y-2">
        {transactions.map((entry) => {
          const isNavigable = !!(entry.order_id && onSelectOrder) || !!(entry.balcao_order_id && onSelectBalcaoOrder);
          const handleCardClick = () => {
            if (entry.order_id && onSelectOrder) onSelectOrder(entry.order_id);
            else if (entry.balcao_order_id && onSelectBalcaoOrder) onSelectBalcaoOrder(entry.balcao_order_id);
          };
          return (
          <Card
            key={entry.id}
            id={`lanc-${entry.id}`}
            onClick={isNavigable ? handleCardClick : undefined}
            className={`border-l-4 transition-colors ${destaque === entry.id ? 'ring-2 ring-primary bg-primary/10 ' : ''}${
              entry.type === 'entrada'
                ? 'border-l-green-500'
                : entry.type === 'retirada'
                ? 'border-l-orange-500'
                : 'border-l-red-500'
            } ${isNavigable ? 'cursor-pointer hover:bg-muted/50' : ''}`}
          >
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    {entry.type === 'entrada' ? (
                      <ArrowUpCircle className="h-5 w-5 text-green-600" />
                    ) : entry.type === 'retirada' ? (
                      <ArrowDownCircle className="h-5 w-5 text-orange-600" />
                    ) : (
                      <ArrowDownCircle className="h-5 w-5 text-red-600" />
                    )}
                    <h3 className={`font-semibold ${entry.estornado_em ? 'line-through opacity-60' : ''}`}>{entry.description}</h3>
                  </div>
                  {entry.estornado_em && (
                    <p className="text-xs font-medium text-amber-500 mb-1">
                      Estornado{entry.estorno_motivo ? `: ${entry.estorno_motivo}` : ''}
                    </p>
                  )}
                  {entry.category && (
                    <p className="text-sm text-muted-foreground mb-1">
                      {entry.category}
                    </p>
                  )}
                  {entry.venda_online && (
                    <p className="text-xs font-medium text-sky-500 mb-1">Venda online</p>
                  )}
                  {entry.type === 'saida' && (entry.category?.includes('Oficina') || entry.category?.includes('Balcão')) && (
                    <p className="text-xs font-medium text-amber-500 mb-1">
                      Destino: {entry.category.includes('Oficina') ? 'Oficina' : 'Balcão'}
                    </p>
                  )}
                  <div className="flex items-center gap-3 text-xs text-muted-foreground">
                    <span>{formatTime(entry.created_at)}</span>
                    {entry.payment_method && (
                      <span className="capitalize">
                        {entry.payment_method.replace('_', ' ')}
                      </span>
                    )}
                  </div>
                  {entry.notes && (
                    <p className="text-sm text-muted-foreground mt-2">
                      {entry.notes}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <span
                    className={`text-lg font-bold ${
                      entry.type === 'entrada'
                        ? 'text-green-600'
                        : 'text-red-600'
                    }`}
                  >
                    {entry.type === 'entrada' ? '+' : '-'}
                    {formatCurrency(Math.abs(entry.amount))}
                  </span>
                  {/* Saída ligada a OS (compra para a moto) também estorna aqui; pagamento de OS se corrige na OS */}
                  {podeEstornar && (!entry.order_id || entry.type === 'saida') && !entry.balcao_order_id && !entry.encomenda_id && !entry.payment_id &&
                    !entry.estorno_de && !entry.estornado_em && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-xs text-muted-foreground"
                      disabled={isEstornando}
                      onClick={async (e) => {
                        e.stopPropagation();
                        const motivo = await pedirMotivoEstorno(`"${entry.description}"`);
                        if (motivo) estornarEntry({ id: entry.id, motivo });
                      }}
                    >
                      <Undo2 className="h-4 w-4 mr-1" /> Estornar
                    </Button>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
          );
        })}
      </div>
    );
  };

  const renderEntrySourceFilter = () => (
    <div className="w-full md:w-[280px]">
      <Label htmlFor="entry-source-filter" className="text-xs text-muted-foreground">
        Mostrar entradas
      </Label>
      <Select
        value={entrySourceFilter}
        onValueChange={(value: 'all' | 'without-os' | 'os-only' | 'online') => setEntrySourceFilter(value)}
      >
        <SelectTrigger id="entry-source-filter" className="mt-1">
          <SelectValue placeholder="Selecione o filtro" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Tudo (Oficina + Balcão + Online)</SelectItem>
          <SelectItem value="without-os">Somente Balcão (na loja)</SelectItem>
          <SelectItem value="online">Somente Online</SelectItem>
          <SelectItem value="os-only">Somente Oficina</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <div className="space-y-6 pb-20">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Fluxo de Caixa</h1>
          <p className="text-sm text-muted-foreground">
            Controle suas entradas e saídas
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            onClick={() => setHideValues(!hideValues)}
            size="sm"
            variant="outline"
            title={hideValues ? 'Mostrar valores' : 'Ocultar valores'}
          >
            {hideValues ? (
              <EyeOff className="h-4 w-4" />
            ) : (
              <Eye className="h-4 w-4" />
            )}
          </Button>
          {activePeriod === 'day' && <BotaoVale />}
          {activePeriod === 'day' && (
            <Button onClick={() => setShowForm(!showForm)} size="sm">
              <Plus className="h-4 w-4 mr-2" />
              Nova Transação
            </Button>
          )}
        </div>
      </div>

      <TurnoCaixa ocultar={hideValues} />

      <ValesAbertos ocultar={hideValues} />

      {/* Layout igual ao anexo: linha com Status, OS Aberta por e Mecânico; Data de Entrada embaixo */}
      {/* Bloco removido: cabeçalho da OS não pertence ao fluxo de caixa */}
      {/* Bloco removido: Data de Entrada não pertence ao fluxo de caixa */}

      {/* Period Tabs */}
      <Tabs value={activePeriod} onValueChange={(v) => setActivePeriod(v as 'day' | 'week' | 'month')}>
        <TabsList>
          <TabsTrigger value="day">Diário</TabsTrigger>
          <TabsTrigger value="week">Semanal</TabsTrigger>
          <TabsTrigger value="month">Mensal</TabsTrigger>
        </TabsList>

        {/* Daily Tab */}
        <TabsContent value="day" className="space-y-6">
          {/* Date Selector */}
          <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div className="flex items-center gap-2">
              <Calendar className="h-5 w-5 text-muted-foreground" />
              <Input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="max-w-xs bg-muted/50 border-border/50 text-foreground"
              />
              <span className="text-sm text-muted-foreground">
                {formatDisplayDate(selectedDate)}
              </span>
            </div>
            {renderEntrySourceFilter()}
          </div>

          {/* Form */}
          {showForm && (
            <Card>
              <CardHeader>
                <CardTitle>Nova Transação</CardTitle>
                <CardDescription>
                  Adicione uma entrada ou saída manual no fluxo de caixa
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleSubmit} className="space-y-4">
                  <div className="grid grid-cols-12 gap-4">
                    {/* Quantidade */}
                    <div className="col-span-1">
                      <Label htmlFor="quantity">Qtd</Label>
                      <input
                        id="quantity"
                        type="text"
                        placeholder="1"
                        value={formData.quantity}
                        onChange={(e) => {
                          const value = e.target.value.replace(',', '.');
                          if (value === '' || /^\d*\.?\d*$/.test(value)) {
                            setFormData({ ...formData, quantity: value });
                          }
                        }}
                        inputMode="decimal"
                        className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                      />
                    </div>

                    {/* Descrição */}
                    <div className="col-span-5 relative" ref={productSuggestionsRef}>
                      <Label htmlFor="description">
                        Descrição {selectedProductId && <span className="text-green-600 ml-1 text-xs">✓ estoque</span>}
                      </Label>
                      <Textarea
                        id="description"
                        placeholder="Descrição ou clique para buscar no estoque..."
                        value={formData.description}
                        onChange={(e) => handleDescriptionChange(e.target.value)}
                        onFocus={handleDescriptionFocus}
                        onBlur={sugerirTipoDespesa}
                        autoComplete="off"
                        spellCheck
                        lang="pt-BR"
                        rows={1}
                        required
                        className="min-h-0 py-1.5 resize-none"
                      />
                      {showProductSuggestions && (
                        <div className="absolute top-full left-0 right-0 z-[100] mt-1 rounded-md border border-border bg-popover shadow-lg max-h-52 overflow-y-auto">
                          {productSuggestions.length === 0 ? (
                            <div className="px-3 py-2 text-xs text-muted-foreground">Nenhum produto encontrado</div>
                          ) : (
                            productSuggestions.map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                onMouseDown={(e) => { e.preventDefault(); handleSelectInventoryProduct(p); }}
                                className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted transition-colors"
                              >
                                <Package className="h-3 w-3 text-muted-foreground flex-shrink-0" />
                                <div className="flex-1 min-w-0">
                                  <span className="font-medium truncate block">{p.name}</span>
                                  <span className="text-muted-foreground">{p.code} · Estoque: {p.stock_current} {p.unit} · R$ {p.sale_price.toFixed(2)}</span>
                                </div>
                                {p.stock_current <= 0 && <span className="text-red-500 flex-shrink-0">Zerado</span>}
                                {p.stock_current > 0 && p.stock_current <= p.stock_minimum && <span className="text-orange-500 flex-shrink-0">Baixo</span>}
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    {/* Forma de Pagamento */}
                    <div className="col-span-2">
                      <Label htmlFor="payment_method">Pagamento</Label>
                      <Select
                        value={formData.payment_method}
                        onValueChange={(value: PaymentMethod) =>
                          setFormData({ ...formData, payment_method: value })
                        }
                      >
                        <SelectTrigger id="payment_method">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="dinheiro">Dinheiro</SelectItem>
                          <SelectItem value="pix">PIX</SelectItem>
                          <SelectItem value="cartao">Cartão</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Tipo */}
                    <div className="col-span-2">
                      <Label htmlFor="type">Tipo</Label>
                      <Select
                        value={formData.type}
                        onValueChange={(value: CashFlowType) =>
                          setFormData({
                            ...formData,
                            type: value,
                            saidaDestination: value === 'saida' ? formData.saidaDestination : 'oficina',
                          })
                        }
                      >
                        <SelectTrigger id="type">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="entrada">Entrada</SelectItem>
                          <SelectItem value="saida">Saída</SelectItem>
                          <SelectItem value="retirada">Retirada</SelectItem>
                        </SelectContent>
                      </Select>
                      
                      {/* Entrada: venda na loja ou online */}
                      {formData.type === 'entrada' && (
                        <div className="mt-2 flex gap-2">
                          <Button type="button" size="sm" className="flex-1" variant={!vendaOnlineManual ? 'default' : 'outline'} onClick={() => setVendaOnlineManual(false)}>
                            Na loja
                          </Button>
                          <Button type="button" size="sm" className="flex-1" variant={vendaOnlineManual ? 'default' : 'outline'} onClick={() => setVendaOnlineManual(true)}>
                            Online
                          </Button>
                        </div>
                      )}
                      {/* Saída Destination Selector - below select */}
                      {formData.type === 'saida' && (
                        <div className="mt-2 flex gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant={formData.saidaDestination === 'oficina' ? 'default' : 'outline'}
                            onClick={() => setFormData({ ...formData, saidaDestination: 'oficina' })}
                            className="flex-1"
                          >
                            Oficina
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant={formData.saidaDestination === 'balcao' ? 'default' : 'outline'}
                            onClick={() => setFormData({ ...formData, saidaDestination: 'balcao' })}
                            className="flex-1"
                          >
                            Balcão
                          </Button>
                        </div>
                      )}
                    </div>

                    {/* Valor */}
                    <div className="col-span-2">
                      <Label htmlFor="amount">
                        {selectedProductId || (parseFloat(formData.quantity) || 1) !== 1 ? (
                          <>
                            Preço unit.{' '}
                            {formData.quantity && formData.amount && (
                              <span className="text-green-600 font-normal text-xs">
                                = R$ {((parseFloat(formData.amount) || 0) * (parseFloat(formData.quantity) || 1)).toFixed(2)} total
                              </span>
                            )}
                          </>
                        ) : 'Valor'}
                      </Label>
                      <input
                        id="amount"
                        type="text"
                        placeholder="0.00"
                        value={formData.amount}
                        onChange={(e) => {
                          const value = e.target.value.replace(',', '.');
                          if (value === '' || /^\d*\.?\d*$/.test(value)) {
                            setFormData({ ...formData, amount: value });
                          }
                        }}
                        inputMode="decimal"
                        required
                        className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                      />
                    </div>
                  </div>

                  {formData.type === 'saida' && (
                    <div className="space-y-1">
                      <Label>É para uma OS? <span className="font-normal text-muted-foreground">(compra para a moto do cliente: gasolina, peça que a loja não tem)</span></Label>
                      {osCompra ? (
                        <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2 space-y-2">
                          <div className="flex items-center justify-between gap-2 text-sm">
                            <span className="font-medium">{osCompra.equipment || 'OS'}{osCompra.client_name ? ` · ${osCompra.client_name}` : ''}</span>
                            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => { setOsCompra(null); setCobrarNaOs(''); }}>Trocar</Button>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span>Pôr o item na OS cobrando do cliente R$</span>
                            <input
                              type="text" inputMode="decimal" placeholder="0,00" value={cobrarNaOs}
                              onChange={(e) => { const v = e.target.value; if (v === '' || /^\d*[.,]?\d{0,2}$/.test(v)) setCobrarNaOs(v); }}
                              className="flex h-8 w-24 rounded-md border border-input bg-transparent px-2 py-1 text-right text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            />
                            {(parseFloat(formData.quantity) || 1) !== 1 && <span className="text-muted-foreground">por unidade</span>}
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            {cobrarNaOs.trim()
                              ? 'A saída fica ligada à OS e o item entra nela com esse valor.'
                              : 'Deixe vazio para só ligar a saída à OS (o item você põe na OS depois).'}
                            {' '}Tipo de despesa: Peças e insumos.
                          </p>
                        </div>
                      ) : (
                        <div className="relative">
                          <Input
                            placeholder="Não é para OS. Para ligar, busque pela placa, moto ou cliente..."
                            value={buscaOs}
                            onChange={(e) => { setBuscaOs(e.target.value); setListaOsAberta(true); }}
                            onFocus={() => setListaOsAberta(true)}
                            onBlur={() => setTimeout(() => setListaOsAberta(false), 150)}
                            autoComplete="off"
                          />
                          {listaOsAberta && (
                            <div className="absolute top-full left-0 right-0 z-[100] mt-1 rounded-md border border-border bg-popover shadow-lg max-h-52 overflow-y-auto">
                              {osFiltradas.length === 0 ? (
                                <div className="px-3 py-2 text-xs text-muted-foreground">Nenhuma OS em andamento encontrada</div>
                              ) : osFiltradas.map((o) => (
                                <button key={o.id} type="button"
                                  onMouseDown={(e) => { e.preventDefault(); setOsCompra(o); setBuscaOs(''); setListaOsAberta(false); }}
                                  className="w-full px-3 py-2 text-left text-xs hover:bg-muted transition-colors">
                                  <span className="font-medium block">{o.equipment || 'OS sem veículo'}</span>
                                  <span className="text-muted-foreground">{o.client_name || 'sem cliente'}{o.status === 'concluida_entregue' ? ' · entregue' : ''}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {formData.type === 'saida' && !osCompra && (
                    <div className="space-y-1">
                      <Label>Tipo de despesa <span className="font-normal text-muted-foreground">(opcional, para o Resultado do mês)</span></Label>
                      <SelectCategoria valor={formData.categoriaContabil} onChange={(v) => setFormData((prev) => ({ ...prev, categoriaContabil: v }))} />
                    </div>
                  )}

                  <div className="flex gap-2">
                    <Button type="submit" disabled={isCreating || isCreatingMovement || lancarCompra.isPending}>
                      {(isCreating || isCreatingMovement || lancarCompra.isPending) ? 'Salvando...' : 'Salvar'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setShowForm(false)}
                    >
                      Cancelar
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          {/* Summary Cards */}
          {renderSummaryCards(applyEntryFilter(cashFlow), isLoading)}

          {/* Payment Method Cards */}
          {renderPaymentMethodCards(applyEntryFilter(cashFlow))}

          {/* Transactions List */}
          <div className="space-y-4">
            <h2 className="text-lg font-semibold">Transações do Dia</h2>
            {renderTransactionsList(applyEntryFilter(cashFlow))}
          </div>
        </TabsContent>

        {/* Weekly Tab */}
        <TabsContent value="week" className="space-y-6">
          <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Calendar className="h-5 w-5" />
              <span>Semana: {formatWeekDisplay()}</span>
            </div>
            {renderEntrySourceFilter()}
          </div>

          {/* Summary Cards */}
          {renderSummaryCards(
            applyEntryFilter(
              weeklySummary
                ? [
                    ...weeklySummary.entradas,
                    ...weeklySummary.saidas,
                    ...weeklySummary.retiradas,
                  ]
                : []
            ),
            weeklyLoading
          )}

          {/* Transactions List */}
          <div className="space-y-4">
            <h2 className="text-lg font-semibold">Transações da Semana</h2>
            {weeklySummary ? renderTransactionsList([
              ...weeklySummary.entradas,
              ...weeklySummary.saidas,
              ...weeklySummary.retiradas,
            ].filter((entry) => applyEntryFilter([entry]).length > 0)
             .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())) : (
              <div className="flex justify-center py-8">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
              </div>
            )}
          </div>
        </TabsContent>

        {/* Monthly Tab */}
        <TabsContent value="month" className="space-y-6">
          {/* Month Selector */}
          <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div className="flex items-center gap-2">
              <Calendar className="h-5 w-5 text-muted-foreground" />
              <Input
                type="month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="max-w-xs"
              />
              <span className="text-sm text-muted-foreground">
                {formatMonthDisplay(selectedMonth)}
              </span>
            </div>
            {renderEntrySourceFilter()}
          </div>

          {/* Summary Cards */}
          {renderSummaryCards(
            applyEntryFilter(
              monthlySummary
                ? [
                    ...monthlySummary.entradas,
                    ...monthlySummary.saidas,
                    ...monthlySummary.retiradas,
                  ]
                : []
            ),
            monthlyLoading
          )}

          {/* Transactions List */}
          <div className="space-y-4">
            <h2 className="text-lg font-semibold">Transações do Mês</h2>
            {monthlySummary ? renderTransactionsList([
              ...monthlySummary.entradas,
              ...monthlySummary.saidas,
              ...monthlySummary.retiradas,
            ].filter((entry) => applyEntryFilter([entry]).length > 0)
             .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())) : (
              <div className="flex justify-center py-8">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
              </div>
            )}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
