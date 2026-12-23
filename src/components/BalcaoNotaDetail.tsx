import { confirmar } from '@/components/v2/Confirmacao';
import { BuscaCliente } from '@/components/v2/BuscaCliente';
import { matchesSearch } from '@/lib/textSearch';
import { produtoPeloCodigo } from '@/lib/codigoBarras';
import { acrescimoParcela, valorComJuros } from '../../supabase/functions/_shared/jurosParcelamento';
import { AvisoFiadoCliente } from '@/components/fiado/AvisoFiadoCliente';
import { useTipoDoCliente, useTiposCliente } from '@/hooks/useTiposCliente';
import { useSituacaoCaixa, textoTravaCaixa } from '@/hooks/useCaixaFechado';
import { NotaFiscalVenda, useNotaDaVenda } from '@/components/fiscal/NotaFiscalVenda';
import { ErroConferirFiscal, chamarFiscal, deveEmitirAuto, formasDaNotaAuto, type FiscalAuto } from '@/lib/fiscal';
import { motivoCancelamento } from '@/lib/motivoCancelamento';
import { digitadoParaCliente, economiaUnit, precoParaCliente, regraDoTipo, tipoEmDia, type TipoCliente } from '@/lib/precoCliente';
import { useState, useRef, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useBalcao, type BalcaoOrder, type BalcaoItem, type PaymentEntry } from '@/hooks/useBalcao';
import { useInventory, type InventoryProduct } from '@/hooks/useInventory';
import { useTeamMembers } from '@/hooks/useTeamMembers';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { ArrowLeft, Plus, Trash2, CheckCircle, XCircle, Package, Printer, Send, FileText, Link, Copy, CheckCheck, Loader2, HandCoins, Undo2 } from 'lucide-react';
import { DevolverItemDialog, useDevolucoes } from '@/components/balcao/DevolverItem';
import { notaDoFiadoNaVenda } from '@/lib/notaAuto';
import { TaxaEntregaBairro, PREFIXO_TAXA_ENTREGA } from '@/components/balcao/TaxaEntregaBairro';
import { toast } from 'sonner';
import { sendWhatsAppText, sendWhatsAppDocument } from '@/lib/whatsappService';
import { supabase } from '@/integrations/supabase/client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useStoreSettings } from '@/hooks/useStoreSettings';
import { useAsaasContas } from '@/hooks/useAsaasContas';
import { useStore } from '@/contexts/StoreContext';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import LOGO_BASE64 from '@/assets/logo';
import { linksDaCobranca, textoDosLinks, type RespostaCobranca } from '@/lib/cobrancasAsaas';

interface Props {
  order: BalcaoOrder;
  isAdmin: boolean;
  onBack: () => void;
}

const PAYMENT_LABELS: Record<string, string> = {
  dinheiro: 'Dinheiro',
  pix: 'PIX',
  cartao_credito: 'Cartão Crédito',
  cartao_debito: 'Cartão Débito',
  transferencia: 'Transferência',
  fiado: 'Fiado',
};

const STATUS_COLORS: Record<string, string> = {
  aberta: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  finalizada: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
  cancelada: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
  fiado: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400',
};

const STATUS_LABELS: Record<string, string> = {
  aberta: 'Aberta',
  finalizada: 'Finalizada',
  cancelada: 'Cancelada',
  fiado: 'Fiado',
};

export function BalcaoNotaDetail({ order, isAdmin, onBack }: Props) {
  const { updateOrder, addItem, updateItem, removeItem, finalizeOrder, cancelOrder, isFinalizing, isCancelling, discardOrder, isDiscarding } = useBalcao({ recentes: true });
  const { products } = useInventory();
  const { members: teamMembers } = useTeamMembers();
  const { settings: storeSettings } = useStoreSettings();
  const { storeId, permissions } = useStore();
  const podeDesconto = permissions.dar_desconto !== false;
  const podeEstornar = permissions.estornar !== false;
  const queryClient = useQueryClient();

  const items: BalcaoItem[] = order.balcao_items ?? [];
  const isEditable = order.status === 'aberta';
  // Devolução de item: nota finalizada ou no fiado, para quem pode estornar
  const podeDevolver = (order.status === 'finalizada' || order.status === 'fiado');
  const { data: devolucoes } = useDevolucoes(order.id, podeDevolver);
  const devolvidoPorItem = new Map<string, number>();
  for (const d of devolucoes ?? []) if (d.item_id) devolvidoPorItem.set(d.item_id, (devolvidoPorItem.get(d.item_id) ?? 0) + Number(d.quantidade));
  const [devolvendo, setDevolvendo] = useState<BalcaoItem | null>(null);
  const fiscalLigado = !!(storeSettings as { fiscal_ativo?: boolean } | null)?.fiscal_ativo;
  const { data: notaFiscal } = useNotaDaVenda(order.id, fiscalLigado && order.status !== 'aberta');
  // Loja que usa abertura de caixa: com o caixa fechado não adiciona item nem finaliza
  const situacaoDoCaixa = useSituacaoCaixa();
  const caixaFechado = situacaoDoCaixa.bloqueado;
  const canAct = isEditable && !!order.atendente_id && !caixaFechado;

  // Remove acentos de vogais mas mantém ç
  const stripAccents = (text: string) =>
    text.normalize('NFD').replace(/[\u0300-\u036f]/g, c => c === '\u0327' ? c : '').normalize('NFC');

  // ── campos do novo item ──────────────────────────────────────
  const [newDesc, setNewDesc] = useState('');
  const [newQty, setNewQty] = useState('1');
  const [newPrice, setNewPrice] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<InventoryProduct | null>(null);
  const [suggestions, setSuggestions] = useState<InventoryProduct[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const suggestionsRef = useRef<HTMLDivElement>(null);

  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelNotes, setCancelNotes] = useState('');

  const [editClientName, setEditClientName] = useState(order.client_name ?? '');
  const [editClientCpf, setEditClientCpf] = useState(order.client_cpf ?? '');
  // Cadastro do cliente ligado à nota (ref: o blur do campo pode chegar depois da escolha)
  const clienteIdRef = useRef<string | null>(order.client_id ?? null);
  // Tocar num cliente da lista tira o foco do campo antes: o blur salvaria o texto digitado por cima da escolha
  const ultimaEscolhaRef = useRef(0);
  const [editClientPhone, setEditClientPhone] = useState(order.client_phone ?? '');
  const [editClientAddress, setEditClientAddress] = useState(order.client_address ?? '');
  const [discountPct, setDiscountPct] = useState(String(order.discount_pct || ''));
  const [discountVal, setDiscountVal] = useState(
    order.discount_pct > 0
      ? String((order.subtotal * order.discount_pct / 100).toFixed(2))
      : ''
  );
  const initPayments = (): PaymentEntry[] => {
    if (Array.isArray(order.payment_methods) && order.payment_methods.length > 0)
      return order.payment_methods;
    return [{ method: order.payment_method ?? 'dinheiro', amount: 0 }];
  };
  const [paymentEntries, setPaymentEntries] = useState<PaymentEntry[]>(initPayments);
  const [isSendingWpp, setIsSendingWpp] = useState(false);
  const [isSendingOrc, setIsSendingOrc] = useState(false);
  const [docType, setDocType] = useState<'nota' | 'orcamento'>('nota');

  // ── Asaas ──────────────────────────────────────────────────────
  const [asaasOpen, setAsaasOpen] = useState(false);
  const [asaasLoading, setAsaasLoading] = useState(false);
  const [asaasResult, setAsaasResult] = useState<null | RespostaCobranca>(null);
  const [asaasCopied, setAsaasCopied] = useState(false);
  const [asaasInstallments, setAsaasInstallments] = useState(1);
  // Link do Asaas no cartão parcelado: repassar ao cliente os juros (acréscimo da tabela da loja)
  const [repassarJuros, setRepassarJuros] = useState(false);
  // Loja com duas contas Asaas (serviço x peças): item avulso pode ser marcado como serviço
  const duasContasAsaas = !!useAsaasContas().data?.duas_contas;
  const tabelaJuros = (storeSettings as { asaas_acrescimo_parcelas?: Record<string, number> } | null)?.asaas_acrescimo_parcelas ?? null;
  const temTabelaJuros = !!tabelaJuros && Object.keys(tabelaJuros).length > 0;
  const [asaasAmount, setAsaasAmount] = useState<string>('');
  const [asaasShowInstallments, setAsaasShowInstallments] = useState(false);

  // ── Fiado ──────────────────────────────────────────────────────
  const [showFiadoDialog, setShowFiadoDialog] = useState(false);
  const [fiadoDueDate, setFiadoDueDate] = useState('');
  const [fiadoNotes, setFiadoNotes] = useState('');
  const [fiadoInterestRate, setFiadoInterestRate] = useState('2');
  const [fiadoLoading, setFiadoLoading] = useState(false);

  // Material "só uso interno" (almoxarifado: desengripante, estopa...) não aparece na busca da venda
  const activeProducts = products.filter(p => p.active !== false && (p as { uso?: string | null }).uso !== 'interno');

  // ── Tipo do cliente (Lojista etc.): preço diferente ─────────────
  const { data: tiposCli = [], isLoading: carregandoTipos } = useTiposCliente();
  const { data: tipoCli } = useTipoDoCliente(order.client_id);
  const tipoDoCliente = order.client_id ? tiposCli.find(t => t.id === tipoCli?.tipo_cliente_id) ?? null : null;
  const tipoEfetivo: TipoCliente | null = tipoDoCliente && tipoEmDia(tipoDoCliente, tipoCli?.tipo_valido_ate) ? tipoDoCliente : null;
  const tipoCarregado = !order.client_id || (tipoCli !== undefined && !carregandoTipos);
  // undefined = ainda não sabe o tipo desta nota (a 1ª leitura não mexe nos preços)
  const tipoAplicadoRef = useRef<string | null | undefined>(undefined);
  const precoDe = (p: InventoryProduct) => precoParaCliente(p as InventoryProduct & { preco_atacado?: number | null }, tipoEfetivo);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (suggestionsRef.current && !suggestionsRef.current.contains(e.target as Node))
        setShowSuggestions(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // ── Cálculos ──────────────────────────────────────────────────
  const subtotal = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
  const discPct = parseFloat(discountPct) || 0;
  const discountAmount = subtotal * (discPct / 100);
  const total = subtotal - discountAmount;
  // Economia pelo tipo de cliente (já está dentro dos preços)
  const economiaTipo = items.reduce((s, i) => s + economiaUnit(i, i.unit_price) * i.quantity, 0);
  const nomeTipoNota = items.find((i) => economiaUnit(i, i.unit_price) > 0)?.tipo_preco ?? '';

  // ── Salvar totais no servidor ─────────────────────────────────
  // overrideSub permite passar o subtotal já calculado antes da query ser invalidada
  const saveTotals = async (pct: number, overrideSub?: number) => {
    const sub = overrideSub ?? items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
    const disc = sub * (pct / 100);
    await updateOrder({
      id: order.id,
      discount_pct: pct,
      subtotal: sub,
      discount_amount: disc,
      total: sub - disc,
    });
  };

  const handleBlurDiscount = () => saveTotals(discPct);

  // Trocou o cliente (ou o tipo venceu/entrou): itens do estoque com o preço do tipo anterior
  // passam para o preço do novo. Preço mexido à mão fica como está.
  const reprecificar = async (antigo: TipoCliente | null, novo: TipoCliente | null) => {
    let sub = 0;
    let mudou = 0;
    for (const i of items) {
      let preco = i.unit_price;
      const prod = i.type === 'estoque' && i.product_id ? products.find(p => p.id === i.product_id) : undefined;
      if (prod) {
        const pa = prod as InventoryProduct & { preco_atacado?: number | null };
        const np = precoParaCliente(pa, novo);
        if (Math.abs(i.unit_price - precoParaCliente(pa, antigo)) < 0.005 && Math.abs(np - i.unit_price) >= 0.005) {
          const normal = Number(pa.sale_price) || 0;
          const comTipo = !!novo && np < normal - 0.004;
          await updateItem({ id: i.id, unit_price: np, preco_tabela: comTipo ? normal : null, tipo_preco: comTipo ? novo!.nome : null });
          preco = np;
          mudou++;
        }
      } else if (i.type === 'avulso') {
        // Digitado: a base é o valor normal guardado (ou o próprio preço, se ainda não teve desconto)
        const base = i.tipo_preco ? Number(i.preco_tabela) || i.unit_price : i.unit_price;
        const np = digitadoParaCliente(base, novo);
        if (Math.abs(i.unit_price - digitadoParaCliente(base, antigo)) < 0.005 && Math.abs(np - i.unit_price) >= 0.005) {
          const comTipo = !!novo && np < base - 0.004;
          await updateItem({ id: i.id, unit_price: np, preco_tabela: comTipo ? base : null, tipo_preco: comTipo ? novo!.nome : null });
          preco = np;
          mudou++;
        }
      }
      sub += preco * i.quantity;
    }
    if (mudou) {
      await saveTotals(discPct, sub);
      toast.success(novo ? `Preço de ${novo.nome} aplicado em ${mudou} item(ns)` : `Preço normal de volta em ${mudou} item(ns)`);
    }
  };

  useEffect(() => {
    if (!tipoCarregado) return;
    const novoId = tipoEfetivo?.id ?? null;
    const antes = tipoAplicadoRef.current;
    tipoAplicadoRef.current = novoId;
    if (antes === undefined || antes === novoId || !isEditable) return;
    reprecificar(tiposCli.find(t => t.id === antes) ?? null, tipoEfetivo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tipoCarregado, tipoEfetivo?.id]);

  const handleChangePct = (val: string) => {
    setDiscountPct(val);
    const pct = parseFloat(val) || 0;
    setDiscountVal(pct > 0 && subtotal > 0 ? (subtotal * pct / 100).toFixed(2) : '');
  };

  const handleChangeVal = (val: string) => {
    setDiscountVal(val);
    const v = parseFloat(val) || 0;
    const pct = subtotal > 0 ? (v / subtotal) * 100 : 0;
    setDiscountPct(pct > 0 ? pct.toFixed(4) : '');
  };

  const handleBlurDiscountVal = () => saveTotals(discPct);

  const handleBlurClient = async () => {
    await new Promise((ok) => setTimeout(ok, 350));
    if (Date.now() - ultimaEscolhaRef.current < 2000) return; // escolheu da lista: onEscolher já salvou
    await updateOrder({
      id: order.id,
      client_name: editClientName || null,
      client_cpf: editClientCpf || null,
      client_phone: editClientPhone || null,
      client_address: editClientAddress || null,
      client_id: clienteIdRef.current,
    });
  };

  const savePayments = async (entries: PaymentEntry[]) => {
    setPaymentEntries(entries);
    await updateOrder({
      id: order.id,
      payment_method: entries[0]?.method ?? 'dinheiro',
      payment_methods: entries,
    });
  };

  const handleAddPayment = () => savePayments([...paymentEntries, { method: 'dinheiro', amount: 0 }]);

  const handleRemovePayment = (idx: number) => {
    if (paymentEntries.length === 1) return;
    savePayments(paymentEntries.filter((_, i) => i !== idx));
  };

  const handlePaymentMethodChange = (idx: number, method: string) => {
    if (method === 'fiado') {
      if (!canAct) return;
      setShowFiadoDialog(true);
      return;
    }
    if (method === 'asaas') {
      if (!canAct) return;
      setAsaasOpen(true);
      return;
    }
    // Trocou de crédito para outra forma: some o parcelamento
    const updated = paymentEntries.map((e, i) => i === idx ? { method, amount: e.amount, ...(method === 'cartao_credito' && e.parcelas ? { parcelas: e.parcelas } : {}) } : e);
    savePayments(updated);
  };

  const handleParcelasChange = (idx: number, parcelas: number) => {
    const updated = paymentEntries.map((e, i) => i === idx ? { ...e, parcelas: parcelas > 1 ? parcelas : undefined } : e);
    savePayments(updated);
  };

  const handlePaymentAmountChange = (idx: number, val: string) => {
    const amount = parseFloat(val.replace(',', '.')) || 0;
    const updated = paymentEntries.map((e, i) => i === idx ? { ...e, amount } : e);
    savePayments(updated);
  };

  // ── Asaas ──────────────────────────────────────────────────────
  const handleCobrarAsaas = async (billingType: string) => {
    if (total <= 0) return;
    const chargeAmount = asaasAmount !== '' ? parseFloat(asaasAmount.replace(',', '.')) : total;
    if (!chargeAmount || chargeAmount <= 0) { toast.error('Informe um valor válido'); return; }
    setAsaasLoading(true);
    setAsaasResult(null);
    const { data, error } = await supabase.functions.invoke('asaas-cobranca', {
      body: {
        order_id: order.id,
        billing_type: billingType,
        installment_count: asaasInstallments,
        amount: chargeAmount,
        repassar_juros: repassarJuros && billingType === 'CREDIT_CARD' && asaasInstallments > 1,
        client_name: editClientName || undefined,
        client_phone: editClientPhone || undefined,
        client_cpf: editClientCpf || undefined,
      },
    });
    setAsaasLoading(false);
    if (data?.error || error) {
      const body = await (error as any)?.context?.json?.().catch(() => null);
      const errMsg = data?.error || body?.error || error?.message || 'Erro ao gerar cobrança';
      toast.error(errMsg);
      return;
    }
    setAsaasResult(data);
    // Loja com duas contas: parte que não deu para cobrar (abaixo do mínimo, falha numa das contas)
    for (const a of (data as RespostaCobranca)?.avisos ?? []) toast.warning(a, { duration: 12000 });
  };

  const handleCobrarAsaasCopy = () => {
    const url = textoDosLinks(asaasResult);
    if (!url) return;
    navigator.clipboard.writeText(url);
    setAsaasCopied(true);
    setTimeout(() => setAsaasCopied(false), 2000);
  };

  const handleCobrarAsaasWhatsApp = () => {
    const url = textoDosLinks(asaasResult);
    if (!url || !editClientPhone) return;
    const msg = `Olá${editClientName ? ' ' + editClientName.split(' ')[0] : ''}! 👋\n\n${linksDaCobranca(asaasResult).length > 1 ? 'Seguem os links' : 'Segue o link'} para pagamento da nota *#${order.id.slice(0, 8)}* — *${storeSettings?.company_name || 'Loja'}*:\n\n${url}\n\nQualquer dúvida é só chamar. 😊`;
    sendWhatsAppText({ phone: editClientPhone, text: msg });
  };

  // ── Fiado ──────────────────────────────────────────────────────
  const handleRegistrarFiado = async () => {
    if (!fiadoDueDate) { toast.error('Informe a data de vencimento'); return; }
    if (!editClientPhone.trim()) { toast.error('Telefone do cliente é obrigatório pra registrar fiado'); return; }
    if (!editClientCpf.trim()) { toast.error('CPF ou CNPJ do cliente é obrigatório pra registrar fiado'); return; }
    setFiadoLoading(true);
    // Check for duplicate
    const { data: existing } = await supabase
      .from('fiados')
      .select('id')
      .eq('origin_type', 'balcao')
      .eq('origin_id', order.id)
      .limit(1);
    if (existing && existing.length > 0) {
      toast.error('Esta nota já foi registrada como fiado');
      setFiadoLoading(false);
      setShowFiadoDialog(false);
      return;
    }
    const fiadoItems = items.map(i => ({
      desc: i.description || '',
      qty: i.quantity || 1,
      value: i.unit_price || 0,
      // Liga o item ao produto do estoque (relatório "Fiado em aberto")
      ...(i.product_id ? { inventory_product_id: i.product_id } : {}),
    })).filter(i => i.desc);
    const amountAlreadyPaid = paymentEntries.reduce((s, e) => s + e.amount, 0);
    const pending = Math.max(total - amountAlreadyPaid, 0);
    const { data: fiadoNovo, error } = await supabase.from('fiados').insert([{
      store_id: storeId!,
      origin_type: 'balcao',
      origin_id: order.id,
      // "Quem atendeu?" da nota vira o "Lançado por" no card do Fiado
      responsavel_staff_id: order.atendente_id ?? null,
      client_name: editClientName || order.client_name || 'Cliente',
      client_phone: editClientPhone || null,
      client_cpf: editClientCpf || null,
      client_id: clienteIdRef.current ?? order.client_id ?? null,
      items: fiadoItems,
      original_amount: pending > 0 ? pending : total,
      amount_paid: 0,
      interest_accrued: 0,
      due_date: fiadoDueDate,
      interest_rate_monthly: parseFloat(fiadoInterestRate) || 2,
      notes: fiadoNotes || null,
      status: 'pendente',
    }]).select('id').single();
    setFiadoLoading(false);
    // Recado do banco (cliente não aprovado, passa do limite) aparece inteiro
    if (error) { toast.error(/aprovad|limite|cliente cadastrado/i.test(error.message) ? error.message : 'Erro ao registrar fiado'); return; }
    // O que o cliente pagou na hora (entrada) vai para o caixa, ligado à venda, como numa venda finalizada.
    // Antes só o resto (fiado) era anotado e essa entrada nunca aparecia no caixa.
    const resumoItens = items.map((i) => `${i.quantity}x ${i.description}`).join(', ');
    const descCaixa = `Nota Balcão${order.client_name ? ` - ${order.client_name}` : ''}: ${resumoItens} (entrada do fiado)`;
    const entradas = paymentEntries.filter((p) => p.method !== 'fiado' && p.amount > 0);
    for (const pm of entradas) {
      // Tipos gerados do caixa estão velhos (não conhecem cartao_credito/cartao_debito): cliente sem tipo, como no useBalcao
      const { error: cfErr } = await (supabase as unknown as SupabaseClient).from('cash_flow').insert({
        store_id: storeId!,
        type: 'entrada',
        amount: pm.amount,
        description: pm.method === 'cartao_credito' && (pm.parcelas ?? 1) > 1 ? `${descCaixa} (crédito ${pm.parcelas}x)` : descCaixa,
        category: 'venda_balcao',
        payment_method: pm.method,
        date: new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' }).split('/').reverse().join('-'),
        balcao_order_id: order.id,
      });
      if (cfErr) toast.error(`Fiado registrado, mas a entrada de R$ ${pm.amount.toFixed(2)} não entrou no caixa: ${cfErr.message}. Lance pelo Caixa.`);
    }
    if (entradas.length) {
      queryClient.invalidateQueries({ queryKey: ['cash-flow'] });
      queryClient.invalidateQueries({ queryKey: ['cash-flow-summary'] });
    }
    // "Fiado (crediário)" marcado na nota automática: NFC-e na hora da venda (o pago agora + resto em crediário)
    if (fiadoNovo?.id) void notaDoFiadoNaVenda(storeId, fiadoNovo.id);

    // Busca os itens frescos do banco para garantir type e product_id corretos
    const { data: freshItems } = await supabase
      .from('balcao_items')
      .select('*')
      .eq('order_id', order.id);

    // Deduz estoque dos itens tipo 'estoque'
    for (const item of (freshItems ?? items)) {
      if (item.type === 'estoque' && item.product_id) {
        const { error: movErr } = await supabase.from('inventory_movements').insert({
          store_id: storeId!,
          product_id: item.product_id,
          type: 'saida_balcao',
          quantity: item.quantity,
          unit_price: item.unit_price,
          notes: `Fiado Balcão #${order.id.slice(0, 8)}${order.client_name ? ` - ${order.client_name}` : ''}`,
          balcao_order_id: order.id,
        });
        if (movErr) {
          console.error('Erro ao deduzir estoque (fiado):', movErr);
          toast.error(`Erro ao deduzir estoque: ${movErr.message}`);
        }
      }
    }

    // Invalida cache de estoque para refletir imediatamente
    queryClient.invalidateQueries({ queryKey: ['inventory-products'] });

    // Marca a nota de balcão como 'fiado' e invalida o cache
    await updateOrder({ id: order.id, status: 'fiado' as const });

    setShowFiadoDialog(false);
    setFiadoDueDate('');
    setFiadoNotes('');
    setFiadoInterestRate('2');
    toast.success('Fiado registrado! Nota marcada como Fiado.');
  };

  // ── Autocomplete ──────────────────────────────────────────────
  const handleDescChange = (val: string) => {
    setNewDesc(val);
    setSelectedProduct(null);
    const q = val.trim().toLowerCase();
    const found = q.length === 0
      ? activeProducts.slice(0, 8)
      : activeProducts.filter(p =>
          matchesSearch(q, p.name, p.code, p.barcode)
        ).slice(0, 8);
    setSuggestions(found);
    setShowSuggestions(true);
  };

  const handleDescFocus = () => {
    if (!selectedProduct) {
      const q = newDesc.trim().toLowerCase();
      const found = q.length === 0
        ? activeProducts.slice(0, 8)
        : activeProducts.filter(p =>
            matchesSearch(q, p.name, p.code, p.barcode)
          ).slice(0, 8);
      setSuggestions(found);
      setShowSuggestions(true);
    }
  };

  const handleSelectProduct = (p: InventoryProduct) => {
    setSelectedProduct(p);
    setNewDesc(stripAccents(p.name));
    const preco = precoDe(p);
    if (preco > 0) setNewPrice(String(preco));
    setShowSuggestions(false);
  };

  // ── Leitor de código de barras ───────────────────────────────
  // O leitor digita o código e aperta Enter: se bate com um produto, entra direto (qtd 1);
  // se o produto já está na nota, soma 1 na mesma linha.
  const handleEnterDescricao = async () => {
    const lido = !selectedProduct ? produtoPeloCodigo(activeProducts, newDesc) : null;
    // Só números e nenhum produto com esse código: é leitura de código não cadastrado, não item digitado
    if (!lido && !selectedProduct && /^\d{8,14}$/.test(newDesc.trim())) {
      toast.error(`Código ${newDesc.trim()} não cadastrado. Busque o produto pelo nome ou cadastre o código no estoque.`);
      return;
    }
    if (!lido) { handleAddItem(); return; }
    const naNota = items.find(i => i.type === 'estoque' && i.product_id === lido.id);
    setShowSuggestions(false);
    if (naNota) {
      setNewDesc('');
      await handleUpdateItem(naNota.id, 'quantity', String(Number(naNota.quantity) + 1));
      return;
    }
    await handleAddItem(lido);
  };

  // ── Adicionar item ────────────────────────────────────────────
  const selectedProdutoTela = selectedProduct;
  const handleAddItem = async (lido?: InventoryProduct) => {
    if (!lido && !newDesc.trim()) { toast.error('Informe a descrição'); return; }
    const qty = lido ? 1 : (parseFloat(newQty) || 1);
    const price = lido ? 0 : (parseFloat(newPrice) || 0);
    const selectedProduct = lido ?? selectedProdutoTela;

    let effectivePrice = price;
    if (selectedProduct) {
      const alreadyInCart = items.find(i => i.product_id === selectedProduct.id);
      const qtdNoCarrinho = alreadyInCart ? alreadyInCart.quantity : 0;
      effectivePrice = price || precoDe(selectedProduct);
      if (effectivePrice <= 0) {
        // Sem preço de venda no cadastro: não vende pelo custo nem por R$ 0 sem ninguém perceber
        setSelectedProduct(selectedProduct);
        setNewDesc(stripAccents(selectedProduct.name));
        setShowSuggestions(false);
        toast.error('Produto sem preço de venda. Digite o valor e clique em Add.');
        return;
      }
      // Estoque do sistema pode estar desatualizado (antes do balanço): avisa, mas deixa vender
      if (qty + qtdNoCarrinho > selectedProduct.stock_current && !(await confirmar({
        titulo: 'Estoque do sistema zerado para este produto',
        descricao: `${stripAccents(selectedProduct.name)}: o sistema mostra ${Math.max(0, selectedProduct.stock_current - qtdNoCarrinho)} ${selectedProduct.unit} disponível. Se o produto está na mão, pode vender (o estoque fica negativo até o próximo ajuste).`,
        verbo: 'Vender mesmo assim',
      }))) return;
      const normal = Number(selectedProduct.sale_price) || 0;
      // Saiu com o preço do tipo (não digitado à mão): guarda o normal para destacar na nota
      const comTipo = !!tipoEfetivo && Math.abs(effectivePrice - precoDe(selectedProduct)) < 0.005 && effectivePrice < normal - 0.004;
      await addItem({
        order_id: order.id,
        type: 'estoque',
        product_id: selectedProduct.id,
        description: stripAccents(selectedProduct.name),
        quantity: qty,
        unit_price: effectivePrice,
        total_price: effectivePrice * qty,
        ...(comTipo ? { preco_tabela: normal, tipo_preco: tipoEfetivo!.nome } : {}),
      });
    } else {
      if (price <= 0) { toast.error('Informe o valor do item'); return; }
      // Item digitado: cliente com tipo (Lojista etc.) leva o desconto % em cima do valor
      const final = digitadoParaCliente(price, tipoEfetivo);
      effectivePrice = final;
      await addItem({
        order_id: order.id,
        type: 'avulso',
        product_id: null,
        description: newDesc.trim(),
        quantity: qty,
        unit_price: final,
        total_price: final * qty,
        ...(final < price - 0.004 ? { preco_tabela: price, tipo_preco: tipoEfetivo!.nome } : {}),
      });
    }

    setNewDesc('');
    setNewQty('1');
    setNewPrice('');
    setSelectedProduct(null);
    // Calcula subtotal incluindo o item recém adicionado (items ainda não foi atualizado)
    const newSub = items.reduce((s, i) => s + i.unit_price * i.quantity, 0) + effectivePrice * qty;
    await saveTotals(discPct, newSub);
  };

  // Taxa de entrega pelo bairro (Configurações › Loja › Entrega por bairro): entra como item avulso
  const lancarTaxaEntrega = async (descricao: string, valor: number) => {
    await addItem({
      order_id: order.id,
      type: 'avulso',
      product_id: null,
      description: descricao,
      quantity: 1,
      unit_price: valor,
      total_price: valor,
    });
    const newSub = items.reduce((s, i) => s + i.unit_price * i.quantity, 0) + valor;
    await saveTotals(discPct, newSub);
  };

  const handleUpdateItem = async (itemId: string, field: 'quantity' | 'unit_price' | 'description', val: string) => {
    const item = items.find(i => i.id === itemId);
    if (!item) return;
    if (field === 'quantity') {
      const qty = parseFloat(val) || 0;
      if (qty <= 0) {
        await removeItem(itemId);
        const sub = items.filter(i => i.id !== itemId).reduce((s, i) => s + i.unit_price * i.quantity, 0);
        await saveTotals(discPct, sub);
        return;
      }
      if (item.type === 'estoque' && item.product_id) {
        const prod = products.find(p => p.id === item.product_id);
        if (prod && qty > prod.stock_current && qty > item.quantity && !(await confirmar({
          titulo: 'Quantidade maior que o estoque do sistema',
          descricao: `O sistema mostra ${prod.stock_current} ${prod.unit}. Se o produto está na mão, pode vender (o estoque fica negativo até o próximo ajuste).`,
          verbo: 'Vender mesmo assim',
        }))) return;
      }
      await updateItem({ id: itemId, quantity: qty });
      const sub = items.reduce((s, i) => s + (i.id === itemId ? qty : i.quantity) * i.unit_price, 0);
      await saveTotals(discPct, sub);
    } else if (field === 'unit_price') {
      const newPrice = parseFloat(val) || 0;
      await updateItem({ id: itemId, unit_price: newPrice, ...(item.tipo_preco ? { preco_tabela: null, tipo_preco: null } : {}) });
      const sub = items.reduce((s, i) => s + i.quantity * (i.id === itemId ? newPrice : i.unit_price), 0);
      await saveTotals(discPct, sub);
    } else {
      await updateItem({ id: itemId, description: val });
    }
  };

  const handleRemoveItem = async (itemId: string) => {
    await removeItem(itemId);
    const sub = items.filter(i => i.id !== itemId).reduce((s, i) => s + i.unit_price * i.quantity, 0);
    await saveTotals(discPct, sub);
  };

  // ── Finalizar ─────────────────────────────────────────────────
  // Sem janela de confirmação (o dono pediu): a trava evita fechar a venda duas vezes num clique duplo,
  // já que o botão só desabilita quando a gravação começa (depois de salvar os totais).
  const finalizandoRef = useRef(false);
  const handleFinalizar = async () => {
    if (finalizandoRef.current) return;
    finalizandoRef.current = true;
    try { await finalizarVenda(); } finally { finalizandoRef.current = false; }
  };
  const finalizarVenda = async () => {
    if (items.length === 0) { toast.error('Adicione ao menos um item'); return; }
    if (!order.atendente_id) { toast.error('Selecione o atendente antes de finalizar'); return; }
    if (paymentEntries.length > 1) {
      const pago = paymentEntries.reduce((s, e) => s + e.amount, 0);
      const restante = total - pago;
      if (Math.abs(restante) >= 0.01) {
        toast.error(restante > 0
          ? `Faltam R$ ${restante.toFixed(2)} para fechar o pagamento`
          : `Pagamento excede o total em R$ ${Math.abs(restante).toFixed(2)}`);
        return;
      }
    }
    await saveTotals(discPct);
    await finalizeOrder(order.id);
    // Nota fiscal automática (Configurações › Nota fiscal). Só depois de finalizar com sucesso.
    const regra = formasDaNotaAuto(storeSettings as { fiscal_auto?: FiscalAuto; fiscal_auto_formas?: string[] | null } | null);
    const formas = paymentEntries.length ? paymentEntries.map((e) => e.method) : [];
    if (fiscalLigado && deveEmitirAuto(regra, formas)) {
      const cpf = editClientCpf.replace(/\D/g, '');
      chamarFiscal<{ status: string; motivo?: string | null }>({ acao: 'emitir_nfce', balcao_order_id: order.id, cpf: cpf.length === 11 || cpf.length === 14 ? cpf : null })
        .then((r) => {
          if (r.status === 'autorizada') toast.success('Nota fiscal emitida automaticamente.');
          else if (r.status === 'rejeitada') toast.error(`Nota fiscal recusada: ${r.motivo ?? 'veja na venda'}`);
          else toast.success('Nota fiscal enviada. Aguardando a SEFAZ...');
        })
        .catch((e) => !(e instanceof ErroConferirFiscal) && toast.error(`Nota fiscal não saiu: ${(e as Error).message}. Use o botão "Emitir nota fiscal" na venda.`))
        .finally(() => queryClient.invalidateQueries({ queryKey: ['nota-venda', order.id] }));
    }
  };

  // ── Descartar (venda aberta sem itens: apaga em vez de cancelar) ──
  const vazia = order.status === 'aberta' && items.length === 0;
  const handleDescartar = async () => {
    if (!(await confirmar({
      titulo: `Descartar a venda #${String(order.numero ?? '').padStart(4, '0')}?`,
      descricao: 'Ela não tem nenhum item e some da lista. Se for a venda mais recente da loja, a próxima reaproveita este número.',
      verbo: 'Descartar venda', perigo: true,
    }))) return;
    try { await discardOrder(order.id); onBack(); } catch { /* aviso já sai no hook */ }
  };

  // ── Cancelar ──────────────────────────────────────────────────
  const handleCancelar = async () => {
    if (notaFiscal?.status === 'autorizada' && !(await confirmar({
      titulo: `Esta venda tem nota fiscal nº ${notaFiscal.numero ?? ''} autorizada`,
      descricao: 'Cancelar a venda também cancela a nota na SEFAZ, se ainda estiver no prazo (30 min depois de emitida). Passou do prazo: a nota fica marcada em Mais › Notas fiscais para emitir a nota de devolução.',
      verbo: 'Cancelar a venda mesmo assim', perigo: true,
    }))) return;
    setCancelReason('');
    setCancelNotes('');
    setShowCancelDialog(true);
  };

  const handleConfirmCancel = async () => {
    if (!cancelReason) { toast.error('Selecione o motivo do cancelamento'); return; }
    setShowCancelDialog(false);
    await cancelOrder({ orderId: order.id, cancelReason, cancelNotes });
    onBack();
  };

  // ── HTML base para PDF ────────────────────────────────────────
  const buildPdfHtml = (titulo: string, extra: string = '', logoSrc?: string) => {
    const logoUrl = logoSrc ?? LOGO_BASE64;
    const isBandara = (import.meta.env.VITE_LOGO_PATH || '/bandara-logo.png').includes('bandara');
    const logoHeight = isBandara ? '120px' : '70px';
    const numeroNota = String(order.numero ?? '').padStart(4, '0');
    const nomeCliente = editClientName || order.client_name || '';
    const dataHoje = new Date().toLocaleDateString('pt-BR');
    // Só mostra CPF quando é um documento real (11 dígitos) — nunca placeholder legado "EXP-..."
    const cpfNota = (editClientCpf || '').replace(/\D/g, '').length === 11 ? editClientCpf : '';

    const itemsHtml = items.map((i, idx) => `
      <tr style="background:${idx % 2 === 0 ? '#fff' : '#f9f9f9'}">
        <td style="padding:7px 10px;border-bottom:1px solid #e5e5e5;">${i.description}${economiaUnit(i, i.unit_price) > 0 ? `<br><span style="font-size:10px;color:#2a9d2a;font-weight:700">PREÇO ${String(i.tipo_preco).toUpperCase()}</span>` : ''}</td>
        <td style="padding:7px 10px;text-align:center;border-bottom:1px solid #e5e5e5;">${i.quantity}</td>
        <td style="padding:7px 10px;text-align:right;border-bottom:1px solid #e5e5e5;">${economiaUnit(i, i.unit_price) > 0 ? `<s style="color:#999;font-size:11px">R$ ${Number(i.preco_tabela).toFixed(2)}</s><br>` : ''}R$ ${i.unit_price.toFixed(2)}</td>
        <td style="padding:7px 10px;text-align:right;border-bottom:1px solid #e5e5e5;font-weight:600;">R$ ${(i.unit_price * i.quantity).toFixed(2)}</td>
      </tr>`).join('');

    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${titulo} #${numeroNota}</title>
    <style>
      *{box-sizing:border-box;margin:0;padding:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      body{font-family:Arial,sans-serif;font-size:13px;color:#222;background:#fff}
      .page{max-width:780px;margin:0 auto;padding:32px}
      /* Cabeçalho */
      .header{display:flex;align-items:center;justify-content:space-between;background:#1a1a1a;color:#fff;padding:20px 24px;border-radius:4px 4px 0 0}
      .header img{height:${logoHeight};object-fit:contain}
      .header-title{text-align:center;flex:1}
      .header-title h1{font-size:22px;font-weight:800;letter-spacing:2px;color:#fff}
      .header-title p{font-size:11px;color:#aaa;margin-top:2px}
      .header-box{text-align:right;min-width:140px}
      .header-box .num{font-size:24px;font-weight:800;color:#C1272D}
      .header-box .lbl{font-size:10px;color:#aaa;text-transform:uppercase}
      .header-box .date{font-size:11px;color:#ccc;margin-top:4px}
      /* Linha vermelha */
      .redline{height:4px;background:#C1272D;margin-bottom:16px}
      /* Seção */
      .section-title{background:#1a1a1a;color:#fff;padding:6px 12px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1px;margin-bottom:0}
      .section-body{border:1px solid #ddd;border-top:none;padding:12px;margin-bottom:14px}
      .info-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 24px}
      .info-row{font-size:12px;padding:3px 0;border-bottom:1px solid #f0f0f0}
      .info-row span{color:#888;margin-right:6px}
      /* Tabela */
      table{width:100%;border-collapse:collapse;font-size:12px}
      thead tr{background:#1a1a1a;color:#fff}
      thead th{padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:0.5px}
      thead th:nth-child(2){text-align:center}
      thead th:nth-child(3),thead th:nth-child(4){text-align:right}
      /* Totais */
      .totais{display:flex;justify-content:flex-end;margin-top:4px}
      .totais-box{width:280px;border:1px solid #ddd;border-radius:4px;overflow:hidden}
      .totais-row{display:flex;justify-content:space-between;padding:7px 14px;font-size:13px;border-bottom:1px solid #eee}
      .totais-row.total{background:#C1272D;color:#fff;font-size:16px;font-weight:800;border:none}
      .totais-row.desconto span:last-child{color:#2a9d2a;font-weight:600}
      /* Footer */
      .footer{margin-top:24px;border-top:2px solid #C1272D;padding-top:10px;text-align:center;font-size:11px;color:#888}
      @media print{.page{padding:16px}}
    </style></head><body><div class="page">
      <div class="header">
        <img src="${logoUrl}" alt="Logo" onerror="this.style.display='none'">
        <div class="header-title">
          <h1>${titulo}</h1>
          <p style="font-size:13px;font-weight:700;color:#fff;margin-top:4px">${storeSettings?.company_name || 'Minha Oficina'}</p>
          ${storeSettings?.store_owner || storeSettings?.store_cnpj ? `<p style="font-size:10px;color:#aaa;margin-top:2px">${[storeSettings?.store_owner, storeSettings?.store_cnpj ? 'CNPJ: ' + storeSettings.store_cnpj : ''].filter(Boolean).join(' · ')}</p>` : ''}
          ${storeSettings?.store_address ? `<p style="font-size:10px;color:#aaa">${storeSettings.store_address}</p>` : ''}
        </div>
        <div class="header-box">
          <div class="lbl">Nº</div>
          <div class="num">#${numeroNota}</div>
          <div class="date">${dataHoje}</div>
        </div>
      </div>
      <div class="redline"></div>

      ${nomeCliente || cpfNota || editClientPhone || editClientAddress ? `
      <div class="section-title">Dados do Cliente</div>
      <div class="section-body">
        <div class="info-grid">
          ${nomeCliente ? `<div class="info-row"><span>Nome:</span><strong>${nomeCliente}</strong></div>` : ''}
          ${cpfNota ? `<div class="info-row"><span>CPF:</span>${cpfNota}</div>` : ''}
          ${editClientPhone ? `<div class="info-row"><span>Telefone:</span>${editClientPhone}</div>` : ''}
          ${editClientAddress ? `<div class="info-row"><span>Endereço:</span>${editClientAddress}</div>` : ''}
        </div>
      </div>` : ''}

      <div class="section-title">Produtos / Serviços</div>
      <div style="border:1px solid #ddd;border-top:none;margin-bottom:14px">
        <table>
          <thead><tr><th>Descrição</th><th style="text-align:center">Qtd</th><th style="text-align:right">Valor Unit.</th><th style="text-align:right">Total</th></tr></thead>
          <tbody>${itemsHtml}</tbody>
        </table>
      </div>

      <div class="totais">
        <div class="totais-box">
          ${discPct > 0 ? `
          <div class="totais-row"><span>Subtotal:</span><span>R$ ${subtotal.toFixed(2)}</span></div>
          <div class="totais-row desconto"><span>Desconto (${discPct}%):</span><span>- R$ ${discountAmount.toFixed(2)}</span></div>
          ` : ''}
          ${economiaTipo > 0 ? `<div class="totais-row desconto"><span>Desconto ${nomeTipoNota}:</span><span style="white-space:nowrap">- R$ ${economiaTipo.toFixed(2)}</span></div>` : ''}
          <div class="totais-row total"><span>TOTAL:</span><span>R$ ${total.toFixed(2)}</span></div>
        </div>
      </div>

      ${extra}

      <div class="footer">
        ${[storeSettings?.company_name, storeSettings?.store_cnpj ? 'CNPJ: ' + storeSettings.store_cnpj : '', storeSettings?.store_phone, storeSettings?.store_instagram].filter(Boolean).join(' · ')}<br>
        ${storeSettings?.store_address || ''}
      </div>
    </div></body></html>`;
  };

  // ── Busca logo em base64 (usa logo local via env var) ─────────
  const fetchLogoBase64 = async (): Promise<string> => {
    const url = `${window.location.origin}${import.meta.env.VITE_LOGO_PATH || '/bandara-logo.png'}`;
    return new Promise<string>((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          canvas.getContext('2d')!.drawImage(img, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        } catch {
          resolve(LOGO_BASE64);
        }
      };
      img.onerror = () => resolve(LOGO_BASE64);
      img.src = url;
    });
  };

  // ── Helper: imprime via iframe com srcdoc (com CSS preservado) ─
  const printViaIframe = (html: string) => {
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;width:800px;height:0;border:none;left:-9999px;top:0;visibility:hidden';
    document.body.appendChild(iframe);
    iframe.onload = () => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => document.body.removeChild(iframe), 2000);
    };
    iframe.srcdoc = html;
  };

  // ── Helper: gera HTML das formas de pagamento ─────────────────
  const buildPaymentHtml = () => {
    const entries: PaymentEntry[] = Array.isArray(order.payment_methods) && order.payment_methods.length > 0
      ? order.payment_methods
      : [{ method: order.payment_method ?? 'dinheiro', amount: order.total }];
    // "Cartão Crédito 3x" quando parcelado
    const rotulo = (e: PaymentEntry) => `${PAYMENT_LABELS[e.method] ?? e.method}${e.method === 'cartao_credito' && (e.parcelas ?? 1) > 1 ? ` ${e.parcelas}x` : ''}`;
    if (entries.length === 1) {
      const label = rotulo(entries[0]);
      return `<div style="margin-top:16px;font-size:12px;color:#555;padding:10px 14px;border:1px solid #ddd;border-radius:4px">
        <strong>Forma de Pagamento:</strong> ${label}
      </div>`;
    }
    const rows = entries.map(e =>
      `<tr><td style="padding:4px 8px">${rotulo(e)}</td><td style="padding:4px 8px;text-align:right">R$ ${e.amount.toFixed(2)}</td></tr>`
    ).join('');
    return `<div style="margin-top:16px;font-size:12px;color:#555;padding:10px 14px;border:1px solid #ddd;border-radius:4px">
      <strong>Formas de Pagamento:</strong>
      <table style="width:100%;margin-top:6px;border-collapse:collapse">${rows}</table>
    </div>`;
  };

  // ── Imprimir (Nota de Venda) ───────────────────────────────────
  const handlePrint = async () => {
    const logo = await fetchLogoBase64();
    printViaIframe(buildPdfHtml('NOTA DE VENDA', buildPaymentHtml(), logo));
  };

  // ── Helper: gera PDF base64 a partir do HTML ─────────────────
  const generatePdfBase64 = async (html: string): Promise<string> => {
    const bodyMatch = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    const bodyContent = bodyMatch ? bodyMatch[1] : html;
    const styleMatch = html.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
    const cssText = styleMatch ? styleMatch[1] : '';

    // Injeta CSS temporariamente no documento
    const tmpStyle = document.createElement('style');
    tmpStyle.textContent = cssText;
    document.head.appendChild(tmpStyle);

    const container = document.createElement('div');
    container.style.cssText = 'position:fixed;left:-9999px;top:0;width:800px;background:#fff;z-index:-1';
    container.innerHTML = bodyContent;
    document.body.appendChild(container);

    try {
      const canvas = await html2canvas(container, { scale: 2, useCORS: true, backgroundColor: '#ffffff' });
      const imgData = canvas.toDataURL('image/jpeg', 0.85);
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pdfW = pdf.internal.pageSize.getWidth();
      const pdfH = (canvas.height * pdfW) / canvas.width;
      pdf.addImage(imgData, 'JPEG', 0, 0, pdfW, pdfH);
      return pdf.output('datauristring');
    } finally {
      document.body.removeChild(container);
      document.head.removeChild(tmpStyle);
    }
  };

  // ── Enviar WhatsApp (Nota de Venda como PDF) ─────────────────
  const handleSendWhatsApp = async () => {
    const phone = editClientPhone || order.client_phone;
    if (!phone) { toast.error('Informe o telefone do cliente para enviar'); return; }

    try {
      setIsSendingWpp(true);
      toast.info('Gerando PDF...');
      const logo = await fetchLogoBase64();
      const base64 = await generatePdfBase64(buildPdfHtml('NOTA DE VENDA', buildPaymentHtml(), logo));
      const numeroNota = String(order.numero ?? '').padStart(4, '0');
      const nomeCliente = editClientName || order.client_name;
      const caption = nomeCliente
        ? `Olá, *${nomeCliente}*! Segue sua Nota de Venda #${numeroNota} 🏍️`
        : `Nota de Venda #${numeroNota} — ${storeSettings?.company_name || 'Minha Oficina'} 🏍️`;
      const enviouDireto = await sendWhatsAppDocument({ phone, base64, fileName: `nota-balcao-${numeroNota}.pdf`, caption, store_id: storeId ?? undefined });
      if (enviouDireto) toast.success('Nota enviada no WhatsApp!');
    } catch (e: unknown) {
      toast.error(`Erro ao enviar: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setIsSendingWpp(false);
    }
  };

  // ── Orçamento PDF ─────────────────────────────────────────────
  const handleOrcamentoPdf = async () => {
    const logo = await fetchLogoBase64();
    const extra = `<div style="margin-top:16px;padding:10px 14px;border:1px solid #ddd;border-radius:4px;font-size:11px;color:#888">
      ⏳ Este orçamento tem validade de <strong>7 dias</strong> a partir da data de emissão.
    </div>`;
    printViaIframe(buildPdfHtml('ORÇAMENTO', extra, logo));
  };

  // ── Orçamento WhatsApp (PDF) ──────────────────────────────────
  const handleOrcamentoWhatsApp = async () => {
    const phone = editClientPhone || order.client_phone;
    if (!phone) { toast.error('Informe o telefone do cliente para enviar'); return; }

    try {
      setIsSendingOrc(true);
      toast.info('Gerando PDF do orçamento...');
      const logo = await fetchLogoBase64();
      const extra = `<div style="margin-top:16px;padding:10px 14px;border:1px solid #ddd;border-radius:4px;font-size:11px;color:#888">
        ⏳ Este orçamento tem validade de <strong>7 dias</strong> a partir da data de emissão.
      </div>`;
      const base64 = await generatePdfBase64(buildPdfHtml('ORÇAMENTO', extra, logo));
      const numeroNota = String(order.numero ?? '').padStart(4, '0');
      const nomeCliente = editClientName || order.client_name;
      const caption = nomeCliente
        ? `Olá, *${nomeCliente}*! Segue seu Orçamento #${numeroNota} — válido por 7 dias 🏍️`
        : `Orçamento #${numeroNota} — ${storeSettings?.company_name || 'Minha Oficina'} 🏍️`;
      const enviouDireto = await sendWhatsAppDocument({ phone, base64, fileName: `orcamento-${numeroNota}.pdf`, caption, store_id: storeId ?? undefined });
      if (enviouDireto) toast.success('Orçamento enviado no WhatsApp!');
    } catch (e: unknown) {
      toast.error(`Erro ao enviar: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setIsSendingOrc(false);
    }
  };

  return (
    <div className="animate-fade-in max-w-2xl mx-auto">
      {/* ── Header ── */}
      <div className="flex items-center gap-3 mb-4">
        <button type="button" title="Voltar" onClick={onBack} className="text-muted-foreground hover:text-foreground transition-colors">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold">Nota #{String(order.numero ?? '').padStart(4, '0')}</h2>
            <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${STATUS_COLORS[order.status]}`}>
              {STATUS_LABELS[order.status] ?? order.status}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {new Date(order.created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </p>
        </div>
      </div>

      {order.status === 'cancelada' && (
        <div className="mb-3 rounded-xl border border-red-500/50 bg-red-500/10 p-3 text-sm">
          <p className="font-semibold text-red-500">
            Nota cancelada{order.updated_at ? ` em ${new Date(order.updated_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}
          </p>
          <p className="text-xs">
            Motivo: <b>{motivoCancelamento(order.cancel_reason)}</b>
            {order.cancel_notes ? <> · {order.cancel_notes}</> : null}
          </p>
        </div>
      )}
      {isEditable && caixaFechado && (
        <div className="mb-3 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          <p className="font-semibold text-amber-500">{situacaoDoCaixa.motivo === 'outro_dia' ? `Caixa do dia ${situacaoDoCaixa.dia} ainda aberto` : 'Caixa fechado'}</p>
          <p className="text-xs text-muted-foreground">{textoTravaCaixa(situacaoDoCaixa)}</p>
        </div>
      )}
      <div className="border-2 border-border rounded-xl overflow-hidden shadow-sm bg-card">

        {/* ── Cabeçalho da nota ── */}
        <div className="bg-muted/50 border-b-2 border-border px-5 py-3 space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs text-muted-foreground uppercase font-semibold tracking-wide">Nota de Balcão</p>
              <p className="text-lg font-bold">#{String(order.numero ?? '').padStart(4, '0')}</p>
              <p className="text-xs text-muted-foreground">{new Date(order.created_at).toLocaleDateString('pt-BR')}</p>
            </div>
            <div className="flex-1 max-w-xs">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Cliente</label>
              {isEditable ? (
                // v2: busca única. Escolher preenche nome, CPF, telefone e endereço da nota.
                <BuscaCliente
                  className="mt-1"
                  valor={editClientName}
                  onChange={(v) => { setEditClientName(v); clienteIdRef.current = null; }}
                  onBlur={handleBlurClient}
                  placeholder="Opcional: nome, telefone ou placa"
                  onEscolher={async (c) => {
                    const tel = c.whatsapp || c.phone || '';
                    ultimaEscolhaRef.current = Date.now();
                    clienteIdRef.current = c.id;
                    setEditClientName(c.name);
                    setEditClientCpf(c.cpf || '');
                    setEditClientPhone(tel);
                    setEditClientAddress(c.endereco || '');
                    await updateOrder({ id: order.id, client_name: c.name, client_cpf: c.cpf || null, client_phone: tel || null, client_address: c.endereco || null, client_id: c.id });
                  }}
                />
              ) : (
                <Input value={editClientName} disabled className="mt-1 h-8 text-sm bg-background" />
              )}
              {tipoDoCliente && (
                <p className={`mt-1 text-[11px] font-medium ${tipoEfetivo ? 'text-emerald-500' : 'text-amber-500'}`}>
                  {tipoEfetivo
                    ? `${tipoDoCliente.nome}: ${regraDoTipo(tipoDoCliente).split(' · ')[0]}`
                    : `${tipoDoCliente.nome} vencido${tipoCli?.tipo_valido_ate ? ` em ${new Date(tipoCli.tipo_valido_ate + 'T12:00:00').toLocaleDateString('pt-BR')}` : ''}: preço normal.${tipoDoCliente.compra_minima > 0 ? ` Compra a partir de R$ ${tipoDoCliente.compra_minima.toFixed(2)} renova para as próximas.` : ' Esta compra renova para as próximas.'}`}
                </p>
              )}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Atendente</label>
              <Select
                value={order.atendente_id ?? 'none'}
                onValueChange={v => updateOrder({ id: order.id, atendente_id: v === 'none' ? null : v })}
                disabled={!isEditable}
              >
                <SelectTrigger className="mt-1 h-8 text-sm bg-background">
                  <SelectValue placeholder="Quem atendeu?" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Não definido</SelectItem>
                  {teamMembers.filter(m => m.active).map(m => (
                    <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">CPF</label>
              <Input
                placeholder="000.000.000-00 (opcional)"
                value={editClientCpf}
                onChange={e => setEditClientCpf(e.target.value)}
                onBlur={handleBlurClient}
                disabled={!isEditable}
                className="mt-1 h-8 text-sm bg-background"
              />
            </div>
            <div>
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Telefone</label>
              <Input
                placeholder="(00) 00000-0000 (opcional)"
                value={editClientPhone}
                onChange={e => setEditClientPhone(e.target.value)}
                onBlur={handleBlurClient}
                disabled={!isEditable}
                className="mt-1 h-8 text-sm bg-background"
              />
            </div>
          </div>
          <div>
            <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Endereço</label>
            <Input
              placeholder="Endereço completo (opcional)"
              value={editClientAddress}
              onChange={e => setEditClientAddress(e.target.value)}
              onBlur={handleBlurClient}
              disabled={!isEditable}
              className="mt-1 h-9 text-sm bg-background w-full"
            />
          </div>
          {/* Cliente com fiado atrasado: continua comprando, só o aviso */}
          <AvisoFiadoCliente clientId={order.client_id} />
          {/* Onde vendeu: o caixa e o relatório separam as vendas online */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mr-1">Onde vendeu</span>
            <Button type="button" size="sm" className="h-7 text-xs" disabled={!isEditable}
              variant={!order.venda_online ? 'default' : 'outline'}
              onClick={() => order.venda_online && updateOrder({ id: order.id, venda_online: false })}>
              Na loja
            </Button>
            <Button type="button" size="sm" className="h-7 text-xs" disabled={!isEditable}
              variant={order.venda_online ? 'default' : 'outline'}
              onClick={() => !order.venda_online && updateOrder({ id: order.id, venda_online: true })}>
              Online (Instagram / WhatsApp)
            </Button>
          </div>
        </div>

        {/* ── Cabeçalho tabela ── */}
        <div className="grid grid-cols-[1fr_72px_108px_96px_32px] border-b border-border bg-muted/30">
          <div className="px-4 py-2 text-xs font-bold uppercase text-muted-foreground">Produto / Descrição</div>
          <div className="px-2 py-2 text-xs font-bold uppercase text-muted-foreground text-center">Qtd</div>
          <div className="px-2 py-2 text-xs font-bold uppercase text-muted-foreground text-right">Preço Unit.</div>
          <div className="px-2 py-2 text-xs font-bold uppercase text-muted-foreground text-right">Total</div>
          <div />
        </div>

        {/* ── Linhas ── */}
        <div className="divide-y divide-border">
          {items.length === 0 && (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">
              {isEditable ? 'Use o campo abaixo para adicionar itens' : 'Nenhum item'}
            </div>
          )}

          {items.map(item => { const devolvido = devolvidoPorItem.get(item.id) ?? 0; return (
            <div key={item.id} className="grid grid-cols-[1fr_72px_108px_96px_32px] items-center hover:bg-muted/20">
              <div className="px-4 py-2">
                {item.type === 'avulso' && isEditable ? (
                  <>
                    <Textarea
                      value={item.description}
                      onChange={e => handleUpdateItem(item.id, 'description', e.target.value)}
                      spellCheck
                      lang="pt-BR"
                      rows={1}
                      className="h-7 min-h-0 py-1 text-sm border-dashed resize-none"
                    />
                    {duasContasAsaas && (
                      <button type="button" title="Serviço é cobrado na conta Asaas de serviços; peça/produto, na de peças"
                        onClick={() => updateItem({ id: item.id, is_service: !item.is_service })}
                        className={`mr-2 inline-flex items-center rounded px-1.5 text-[10px] font-semibold ${item.is_service ? 'bg-violet-500/20 text-violet-400' : 'bg-muted text-muted-foreground'}`}>
                        {item.is_service ? '✓ serviço' : 'é serviço?'}
                      </button>
                    )}
                    {economiaUnit(item, item.unit_price) > 0 && (
                      <span className="inline-flex items-center rounded bg-emerald-500/15 px-1.5 text-[10px] font-semibold text-emerald-500">
                        Preço {item.tipo_preco} · normal R$ {Number(item.preco_tabela).toFixed(2)}
                      </span>
                    )}
                  </>
                ) : (
                  <div>
                    <p className="text-sm font-medium leading-tight">{item.description}</p>
                    {economiaUnit(item, item.unit_price) > 0 && (
                      <span className="mr-2 inline-flex items-center rounded bg-emerald-500/15 px-1.5 text-[10px] font-semibold text-emerald-500">
                        Preço {item.tipo_preco} · normal R$ {Number(item.preco_tabela).toFixed(2)}
                      </span>
                    )}
                    {item.is_service && (
                      <span className="mr-2 inline-flex items-center rounded bg-violet-500/20 px-1.5 text-[10px] font-semibold text-violet-400">serviço</span>
                    )}
                    {item.type === 'estoque' && (
                      <span className="inline-flex items-center gap-1 text-[10px] text-blue-500">
                        <Package className="h-2.5 w-2.5" /> estoque
                      </span>
                    )}
                    {devolvido > 0 && (
                      <span className="ml-2 inline-flex items-center rounded bg-orange-500/15 px-1.5 text-[10px] font-semibold text-orange-500">
                        devolvido {String(Number(devolvido.toFixed(3))).replace('.', ',')}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="px-2 py-2">
                {isEditable ? (
                  <Input
                    type="number"
                    value={item.quantity}
                    onChange={e => handleUpdateItem(item.id, 'quantity', e.target.value)}
                    className="h-7 text-center text-sm px-1"
                    min={0.01}
                    step={0.01}
                  />
                ) : (
                  <span className="text-sm text-center block">{item.quantity}</span>
                )}
              </div>

              <div className="px-2 py-2">
                {isEditable ? (
                  <div className="relative">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">R$</span>
                    <Input
                      type="number"
                      value={item.unit_price}
                      onChange={e => handleUpdateItem(item.id, 'unit_price', e.target.value)}
                      className="h-7 pl-7 text-right text-sm"
                      min={0}
                      step={0.01}
                    />
                  </div>
                ) : (
                  <span className="text-sm text-right block">
                    {economiaUnit(item, item.unit_price) > 0 && <s className="block text-[11px] text-muted-foreground">R$ {Number(item.preco_tabela).toFixed(2)}</s>}
                    R$ {item.unit_price.toFixed(2)}
                  </span>
                )}
              </div>

              <div className="px-2 py-2 text-right">
                <span className="text-sm font-semibold">R$ {(item.unit_price * item.quantity).toFixed(2)}</span>
              </div>

              <div className="flex items-center justify-center py-2">
                {canAct && (
                  <button type="button" title="Remover" onClick={() => handleRemoveItem(item.id)}
                    className="text-muted-foreground hover:text-destructive transition-colors">
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                {podeDevolver && permissions.estornar !== false && item.quantity - devolvido > 0.0005 && (
                  <button type="button" title="Devolver item" onClick={() => setDevolvendo(item)}
                    className="text-muted-foreground hover:text-orange-500 transition-colors">
                    <Undo2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ); })}
          {(devolucoes?.length ?? 0) > 0 && (
            <div className="px-4 py-2 text-xs text-orange-600 dark:text-orange-400">
              Devoluções: {devolucoes!.length} · −R$ {devolucoes!.reduce((s, d) => s + Number(d.valor), 0).toFixed(2)}
              {' '}({devolucoes!.map((d) => d.forma === 'abater_fiado' ? 'abatido do fiado' : (PAYMENT_LABELS[d.forma] ?? d.forma)).filter((v, i, a) => a.indexOf(v) === i).join(', ')})
            </div>
          )}

          {/* ── Adicionar item (só quando aberta) ── */}
          {isEditable && (
            <div className="px-4 py-3 bg-muted/10">
              <div className="grid grid-cols-[1fr_72px_108px_auto] gap-2 items-end" ref={suggestionsRef}>
                <div className="relative">
                  <label className="text-xs text-muted-foreground mb-1 block">Produto ou descrição</label>
                  <Textarea
                    placeholder="Buscar no estoque ou texto livre..."
                    value={newDesc}
                    onChange={e => handleDescChange(e.target.value)}
                    onFocus={handleDescFocus}
                    onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleEnterDescricao(); } }}
                    autoComplete="off"
                    spellCheck
                    lang="pt-BR"
                    rows={1}
                    className={`min-h-0 py-1.5 resize-none ${selectedProduct ? 'border-blue-400 bg-blue-50/30 dark:bg-blue-950/20' : ''}`}
                  />
                  {selectedProduct && (
                    <span className="absolute right-2 top-8 text-[10px] text-blue-500 font-medium">✓ estoque</span>
                  )}
                  {showSuggestions && (
                    <div className="absolute left-0 right-0 top-full mt-1 z-50 border rounded-lg shadow-lg bg-popover divide-y max-h-48 overflow-y-auto">
                      {suggestions.length === 0 ? (
                        <p className="px-3 py-2 text-xs text-muted-foreground">Nenhum produto — será adicionado como avulso</p>
                      ) : suggestions.map(p => (
                        <button type="button" key={p.id}
                          onMouseDown={e => { e.preventDefault(); handleSelectProduct(p); }}
                          className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted transition-colors">
                          <Package className="h-3 w-3 text-muted-foreground flex-shrink-0" />
                          <div className="flex-1 min-w-0">
                            <span className="font-medium block truncate">{p.name}</span>
                            <span className="text-muted-foreground">
                              {p.code && `${p.code} · `}Estoque: {p.stock_current} {p.unit} · R$ {precoDe(p).toFixed(2)}{tipoEfetivo && precoDe(p) !== (p.sale_price ?? 0) ? ` (${tipoEfetivo.nome})` : ''}
                            </span>
                          </div>
                          {p.stock_current <= 0 && <span className="text-red-500 text-[10px]">Zerado</span>}
                          {p.stock_current > 0 && p.stock_current <= p.stock_minimum && <span className="text-orange-500 text-[10px]">Baixo</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <label className="text-xs text-muted-foreground mb-1 block">Qtd</label>
                  <Input type="number" value={newQty} onChange={e => setNewQty(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && handleAddItem()}
                    className="h-9 text-center text-sm px-1" min={0.01} step={0.01} />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground mb-1 block">Preço unit.</label>
                  <div className="relative">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">R$</span>
                    <Input type="number" placeholder="0,00" value={newPrice} onChange={e => setNewPrice(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && handleAddItem()}
                      className="h-9 pl-7 text-right text-sm" min={0} step={0.01} />
                  </div>
                  {!selectedProduct && tipoEfetivo && digitadoParaCliente(parseFloat(newPrice) || 0, tipoEfetivo) < (parseFloat(newPrice) || 0) && (
                    <p className="mt-1 text-[11px] font-medium text-emerald-500 whitespace-nowrap">
                      {tipoEfetivo.nome}: sai R$ {digitadoParaCliente(parseFloat(newPrice) || 0, tipoEfetivo).toFixed(2)}
                    </p>
                  )}
                </div>
                <div className="pt-5">
                  <Button type="button" variant="outline" onClick={() => handleAddItem()} disabled={!canAct} className="h-9 px-4 gap-1.5">
                    <Plus className="h-4 w-4" /> Add
                  </Button>
                </div>
              </div>
              <div className="mt-2">
                <TaxaEntregaBairro
                  disabled={!canAct}
                  subtotal={items.filter(i => !i.description?.startsWith(PREFIXO_TAXA_ENTREGA)).reduce((s, i) => s + i.unit_price * i.quantity, 0)}
                  onAdicionar={lancarTaxaEntrega}
                />
              </div>
            </div>
          )}
        </div>

        {/* ── Totais ── */}
        <div className="border-t-2 border-border bg-muted/20">
          {economiaTipo > 0 && (
            <div className="flex items-center justify-between px-5 py-2 border-b border-border/50 bg-emerald-500/10">
              <span className="text-sm font-semibold text-emerald-500">Desconto {nomeTipoNota} (já nos preços)</span>
              <span className="text-sm font-semibold text-emerald-500">- R$ {economiaTipo.toFixed(2)}</span>
            </div>
          )}
          <div className="flex items-center justify-between px-5 py-2 border-b border-border/50">
            <span className="text-sm text-muted-foreground">Subtotal</span>
            <span className="text-sm font-medium">R$ {subtotal.toFixed(2)}</span>
          </div>

          <div className="flex items-center justify-between px-5 py-2 border-b border-border/50 gap-4">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm text-muted-foreground">Desconto</span>
              {isEditable && podeDesconto ? (
                <>
                  <div className="relative w-20">
                    <Input type="number" placeholder="0" value={discountPct}
                      onChange={e => handleChangePct(e.target.value)}
                      onBlur={handleBlurDiscount}
                      className="h-7 pr-5 text-sm text-right" min={0} max={100} />
                    <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">%</span>
                  </div>
                  <div className="relative w-24">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">R$</span>
                    <Input type="number" placeholder="0,00" value={discountVal}
                      onChange={e => handleChangeVal(e.target.value)}
                      onBlur={handleBlurDiscountVal}
                      className="h-7 pl-7 text-sm text-right" min={0} />
                  </div>
                </>
              ) : (
                <span className="text-sm">{order.discount_pct}%</span>
              )}
            </div>
            <span className="text-sm font-medium text-green-600">
              {discPct > 0 ? `- R$ ${discountAmount.toFixed(2)}` : '—'}
            </span>
          </div>

          <div className="flex items-center justify-between px-5 py-3">
            <span className="text-base font-bold uppercase tracking-wide">Total</span>
            <span className="text-xl font-bold text-primary">R$ {total.toFixed(2)}</span>
          </div>
        </div>

        {/* ── Pagamento e ações ── */}
        <div className="border-t-2 border-border px-5 py-4 space-y-3">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Formas de Pagamento
              </label>
              {canAct && (
                <button
                  type="button"
                  title="Dividir o pagamento em mais de uma forma"
                  onClick={handleAddPayment}
                  className="flex items-center gap-1 text-xs font-medium text-primary hover:text-primary/80 border border-dashed border-primary/40 hover:border-primary/60 rounded-md px-2 py-1 transition-colors"
                >
                  <Plus className="h-3 w-3" /> Outra forma de pagamento
                </button>
              )}
            </div>
            <div className="space-y-2">
              {paymentEntries.map((entry, idx) => (
                <div key={idx} className="flex gap-2 items-center">
                  <Select
                    value={entry.method}
                    onValueChange={v => handlePaymentMethodChange(idx, v)}
                    disabled={!canAct}
                  >
                    <SelectTrigger className="h-9 flex-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="dinheiro">Dinheiro</SelectItem>
                      <SelectItem value="pix">PIX</SelectItem>
                      <SelectItem value="cartao_credito">Cartão Crédito</SelectItem>
                      <SelectItem value="cartao_debito">Cartão Débito</SelectItem>
                      <SelectItem value="transferencia">Transferência</SelectItem>
                      {order.status !== 'cancelada' && total > 0 && (
                        <SelectItem value="asaas" className="text-sky-600 dark:text-sky-500 font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            <Link className="h-3.5 w-3.5" /> Cobrar Online
                          </span>
                        </SelectItem>
                      )}
                      {order.status !== 'cancelada' && total > 0 && (
                        <SelectItem value="fiado" className="text-amber-600 dark:text-amber-500 font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            <HandCoins className="h-3.5 w-3.5" /> Fiado
                          </span>
                        </SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                  {entry.method === 'cartao_credito' && (
                    <Select value={String(entry.parcelas ?? 1)} onValueChange={v => handleParcelasChange(idx, Number(v))} disabled={!canAct}>
                      <SelectTrigger className="h-9 w-24" title="Parcelas no crédito"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {Array.from({ length: 12 }, (_, i) => i + 1).map(n => (
                          <SelectItem key={n} value={String(n)}>{n === 1 ? 'À vista' : `${n}x`}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  {paymentEntries.length > 1 && (
                    <Input
                      type="text"
                      inputMode="decimal"
                      placeholder="R$ 0,00"
                      value={entry.amount > 0 ? String(entry.amount) : ''}
                      onChange={e => handlePaymentAmountChange(idx, e.target.value)}
                      disabled={!canAct}
                      className="h-9 w-28 text-right"
                    />
                  )}
                  {canAct && paymentEntries.length > 1 && (
                    <button
                      type="button"
                      title="Remover forma de pagamento"
                      onClick={() => handleRemovePayment(idx)}
                      className="text-destructive hover:text-destructive/80"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {paymentEntries.length > 1 && (() => {
              const pago = paymentEntries.reduce((s, e) => s + e.amount, 0);
              const restante = total - pago;
              return (
                <p className={`text-xs mt-1 ${Math.abs(restante) < 0.01 ? 'text-green-600' : 'text-orange-500'}`}>
                  {Math.abs(restante) < 0.01
                    ? '✓ Valor conferido'
                    : restante > 0
                      ? `Faltam R$ ${restante.toFixed(2)}`
                      : `Excede R$ ${Math.abs(restante).toFixed(2)}`}
                </p>
              );
            })()}

            {/* ── Cobrar Online (Asaas, abre ao escolher a opção acima) ── */}
            {asaasOpen && order.status !== 'cancelada' && total > 0 && (
              <div className="mt-2 rounded-lg border border-sky-200 dark:border-sky-800/60 bg-sky-50/60 dark:bg-sky-950/20 px-3 py-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-sm font-semibold text-sky-700 dark:text-sky-400">
                    <Link className="h-4 w-4" />
                    Cobrar Online
                  </span>
                  <button
                    type="button"
                    onClick={() => { setAsaasOpen(false); setAsaasShowInstallments(false); }}
                    className="text-xs text-sky-600/70 dark:text-sky-400/70 hover:underline"
                  >
                    Fechar
                  </button>
                </div>
                {(() => {
                  const cpfValid = editClientCpf.replace(/\D/g, '').length === 11;
                  return !cpfValid && (
                    <p className="text-xs text-amber-600 font-medium">⚠ Informe o CPF do cliente pra liberar PIX e Boleto. Preencha o campo CPF acima.</p>
                  );
                })()}
                {!asaasResult ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <label className="text-xs text-muted-foreground whitespace-nowrap">Valor (R$)</label>
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        placeholder={total.toFixed(2)}
                        value={asaasAmount}
                        onChange={e => setAsaasAmount(e.target.value)}
                        className="flex-1 h-9 rounded-md border border-input bg-background px-3 text-sm"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={asaasLoading || !canAct || editClientCpf.replace(/\D/g, '').length !== 11}
                        title={editClientCpf.replace(/\D/g, '').length !== 11 ? 'Informe o CPF do cliente para cobrar via PIX' : undefined}
                        onClick={() => handleCobrarAsaas('PIX')}
                        className="h-9 text-sm gap-1.5"
                      >
                        {asaasLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link className="h-4 w-4" />}
                        PIX
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={asaasLoading || !canAct || editClientCpf.replace(/\D/g, '').length !== 11}
                        title={editClientCpf.replace(/\D/g, '').length !== 11 ? 'Informe o CPF do cliente para cobrar via Boleto' : undefined}
                        onClick={() => handleCobrarAsaas('BOLETO')}
                        className="h-9 text-sm gap-1.5"
                      >
                        {asaasLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link className="h-4 w-4" />}
                        Boleto
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={asaasLoading || !canAct || editClientCpf.replace(/\D/g, '').length !== 11}
                        title={editClientCpf.replace(/\D/g, '').length !== 11 ? 'Informe o CPF do cliente para cobrar via PIX/Boleto' : undefined}
                        onClick={() => handleCobrarAsaas('UNDEFINED')}
                        className="h-9 text-sm gap-1.5"
                      >
                        {asaasLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link className="h-4 w-4" />}
                        PIX + Boleto
                      </Button>
                      <Button
                        type="button"
                        variant={asaasShowInstallments ? 'default' : 'outline'}
                        size="sm"
                        disabled={!canAct}
                        onClick={() => setAsaasShowInstallments(s => !s)}
                        className="h-9 text-sm gap-1.5"
                      >
                        <Link className="h-4 w-4" />
                        Cartão
                      </Button>
                    </div>
                    {asaasShowInstallments && (
                      <div className="flex items-center gap-2 pt-2 border-t border-sky-200/70 dark:border-sky-800/50">
                        <select
                          title="Parcelas do cartão de crédito"
                          value={asaasInstallments}
                          onChange={e => setAsaasInstallments(Number(e.target.value))}
                          className="flex-1 h-9 rounded-md border border-input bg-background px-3 text-sm"
                        >
                          <option value={1}>Crédito à vista</option>
                          {[2,3,4,5,6,7,8,9,10,11,12].filter(n => (total / n) >= 5).map(n => {
                            const pct = repassarJuros ? acrescimoParcela(tabelaJuros, n) : null;
                            const comJuros = pct != null ? valorComJuros(total, pct) : total;
                            return <option key={n} value={n}>{n}x de R$ {(comJuros / n).toFixed(2)}{pct != null ? ` (total R$ ${comJuros.toFixed(2)}, +${pct}%)` : ''}</option>;
                          })}
                        </select>
                        {temTabelaJuros && (
                          <label className="flex items-center gap-1.5 text-xs whitespace-nowrap" title="Soma o acréscimo da tabela da loja (Configurações > Cobrança online)">
                            <input type="checkbox" className="h-4 w-4" checked={repassarJuros} onChange={e => setRepassarJuros(e.target.checked)} />
                            Repassar juros
                          </label>
                        )}
                        <Button
                          type="button"
                          disabled={asaasLoading || !canAct}
                          onClick={() => handleCobrarAsaas('CREDIT_CARD')}
                          className="h-9 text-sm gap-1.5"
                        >
                          {asaasLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link className="h-4 w-4" />}
                          Cobrar
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-sm text-green-600 font-medium">
                      ✓ {linksDaCobranca(asaasResult).length > 1 ? 'Duas cobranças geradas' : 'Cobrança gerada'} — R$ {asaasResult.value?.toFixed(2)}
                    </p>
                    {linksDaCobranca(asaasResult).length > 1 && (
                      <div className="space-y-0.5 text-xs text-muted-foreground">
                        {linksDaCobranca(asaasResult).map((l) => (
                          <p key={l.url}>{l.rotulo}: R$ {(l.valor ?? 0).toFixed(2)} <span className="opacity-70">(conta de {l.rotulo === 'Serviço' ? 'serviços' : 'peças'})</span></p>
                        ))}
                      </div>
                    )}
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleCobrarAsaasCopy}
                        className="flex-1 h-9 text-sm gap-1.5"
                      >
                        {asaasCopied ? <CheckCheck className="h-4 w-4 text-green-500" /> : <Copy className="h-4 w-4" />}
                        {asaasCopied ? 'Copiado!' : 'Copiar link'}
                      </Button>
                      {editClientPhone && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={handleCobrarAsaasWhatsApp}
                          className="flex-1 h-9 text-sm gap-1.5 bg-green-600 hover:bg-green-700 text-white"
                        >
                          <Send className="h-4 w-4" />
                          WhatsApp
                        </Button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => { setAsaasResult(null); setAsaasShowInstallments(false); }}
                      className="text-xs text-muted-foreground hover:underline"
                    >
                      Nova cobrança
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {isAdmin && order.status !== 'cancelada' && (
            <div className="flex gap-2">
              {order.status === 'aberta' && (
                <Button type="button" onClick={handleFinalizar}
                  disabled={isFinalizing || items.length === 0 || !canAct}
                  title={!order.atendente_id ? 'Selecione o atendente antes de finalizar' : undefined}
                  className="flex-1 h-10 font-semibold gap-2">
                  <CheckCircle className="h-4 w-4" />
                  {isFinalizing ? 'Finalizando...' : `Finalizar · R$ ${total.toFixed(2)}`}
                </Button>
              )}
              {vazia && <Button type="button" variant="destructive" onClick={handleDescartar}
                disabled={isDiscarding} className="h-10 px-4">
                <XCircle className="h-4 w-4 mr-1.5" />
                {isDiscarding ? 'Descartando...' : 'Descartar venda'}
              </Button>}
              {!vazia && (order.status === 'aberta' || podeEstornar) && <Button type="button" variant="destructive" onClick={handleCancelar}
                disabled={isCancelling}
                className={order.status === 'aberta' ? 'h-10 px-4' : 'flex-1 h-10'}>
                <XCircle className="h-4 w-4 mr-1.5" />
                {isCancelling ? 'Cancelando...' : 'Cancelar Nota'}
              </Button>}
            </div>
          )}

          {/* ── Documentos (seletor Nota / Orçamento) — no final, depois de finalizar ── */}
          {items.length > 0 && (() => {
            const activeDoc: 'nota' | 'orcamento' = order.status === 'cancelada' ? 'nota' : docType;
            return (
              <div className="rounded-lg border border-border bg-muted/20 px-3 py-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Documentos</p>
                  {order.status !== 'cancelada' && (
                    <div className="inline-flex rounded-md border border-border bg-background p-0.5">
                      <button
                        type="button"
                        onClick={() => setDocType('nota')}
                        className={`px-3 py-1 text-xs font-semibold rounded-[5px] transition-colors ${
                          activeDoc === 'nota' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        Nota
                      </button>
                      <button
                        type="button"
                        onClick={() => setDocType('orcamento')}
                        className={`px-3 py-1 text-xs font-semibold rounded-[5px] transition-colors ${
                          activeDoc === 'orcamento' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        Orçamento
                      </button>
                    </div>
                  )}
                </div>

                {activeDoc === 'nota' ? (
                  <div>
                    <p className="text-[11px] text-muted-foreground mb-1.5">Documento final da venda, com forma de pagamento.</p>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handlePrint}
                        className="flex-1 h-9 gap-1.5 text-sm"
                      >
                        <Printer className="h-4 w-4" />
                        Imprimir
                      </Button>
                      {(editClientPhone || order.client_phone) && (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={handleSendWhatsApp}
                          disabled={isSendingWpp}
                          className="flex-1 h-9 gap-1.5 text-sm text-green-600 border-green-300 hover:bg-green-50 dark:text-green-400 dark:border-green-700 dark:hover:bg-green-950/30"
                        >
                          <Send className="h-4 w-4" />
                          {isSendingWpp ? 'Enviando...' : 'Enviar Nota'}
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div>
                    <p className="text-[11px] text-muted-foreground mb-1.5">Prévia sem valor fiscal, pro cliente aprovar antes de finalizar.</p>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleOrcamentoPdf}
                        className="flex-1 h-9 gap-1.5 text-sm"
                      >
                        <FileText className="h-4 w-4" />
                        Baixar PDF
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleOrcamentoWhatsApp}
                        disabled={isSendingOrc}
                        className="flex-1 h-9 gap-1.5 text-sm text-green-600 border-green-300 hover:bg-green-50 dark:text-green-400 dark:border-green-700 dark:hover:bg-green-950/30"
                      >
                        <Send className="h-4 w-4" />
                        {isSendingOrc ? 'Enviando...' : 'Enviar Orçamento'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {order.status === 'finalizada' && (
            <NotaFiscalVenda balcaoOrderId={order.id} clientCpf={editClientCpf || order.client_cpf} clientPhone={editClientPhone || order.client_phone}
              clientId={order.client_id ?? null} clientNome={editClientName || order.client_name} />
          )}
        </div>
      </div>

      {/* Dialog de motivo de cancelamento */}
      <Dialog open={showCancelDialog} onOpenChange={setShowCancelDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base text-destructive">
              <XCircle className="h-5 w-5" />
              Cancelar Nota #{order.numero}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-1">
            <p className="text-sm text-muted-foreground">
              {order.status === 'finalizada'
                ? 'O estoque será revertido e o valor estornado no caixa (fica registrado com o motivo).'
                : 'Esta ação não pode ser desfeita.'}
            </p>

            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Motivo do cancelamento *</p>
              {[
                { value: 'erro_lancamento', label: 'Erro de lançamento', desc: 'Nota aberta por engano' },
                { value: 'preco',           label: 'Preço',              desc: 'Cliente não aprovou o valor' },
                { value: 'insatisfacao',    label: 'Insatisfação',       desc: 'Cliente não ficou satisfeito' },
                { value: 'produto_indisponivel', label: 'Produto indisponível', desc: 'Item fora de estoque' },
                { value: 'outro',           label: 'Outro motivo',       desc: '' },
              ].map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setCancelReason(opt.value)}
                  className={`w-full text-left px-3 py-2.5 rounded-lg border text-sm transition-colors ${
                    cancelReason === opt.value
                      ? 'border-destructive bg-destructive/10 text-destructive'
                      : 'border-border bg-muted/20 hover:border-destructive/50'
                  }`}
                >
                  <span className="font-semibold">{opt.label}</span>
                  {opt.desc && <span className="text-muted-foreground ml-2 text-xs">— {opt.desc}</span>}
                </button>
              ))}
            </div>

            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">Observação (opcional)</p>
              <Textarea
                placeholder="Detalhe o motivo se necessário..."
                value={cancelNotes}
                onChange={e => setCancelNotes(e.target.value)}
                rows={2}
                className="text-sm resize-none"
              />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setShowCancelDialog(false)} className="flex-1">
              Voltar
            </Button>
            <Button variant="destructive" onClick={handleConfirmCancel} disabled={!cancelReason || isCancelling} className="flex-1">
              {isCancelling ? 'Cancelando...' : 'Confirmar Cancelamento'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Fiado Dialog ── */}
      {devolvendo && (
        <DevolverItemDialog item={devolvendo} restante={Number((devolvendo.quantity - (devolvidoPorItem.get(devolvendo.id) ?? 0)).toFixed(3))}
          descontoPct={Number(order.discount_pct) || 0} noFiado={order.status === 'fiado'} onClose={() => setDevolvendo(null)} />
      )}
      <Dialog open={showFiadoDialog} onOpenChange={open => !open && setShowFiadoDialog(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Registrar como Fiado</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Cliente: <strong>{editClientName || order.client_name || 'Cliente'}</strong>
              {' · '}Total: <strong>R$ {total.toFixed(2)}</strong>
            </p>
            <AvisoFiadoCliente clientId={clienteIdRef.current ?? order.client_id} valorNovo={Math.max(total - paymentEntries.reduce((s, e) => s + e.amount, 0), 0) || total} />
            <div>
              <label className="text-sm font-medium">Data de Vencimento *</label>
              <input
                type="date"
                title="Data de vencimento do fiado"
                placeholder="dd/mm/aaaa"
                value={fiadoDueDate}
                onChange={e => setFiadoDueDate(e.target.value)}
                className="mt-1 w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
              />
            </div>
            <div>
              <label className="text-sm font-medium">Juros/mês (%)</label>
              <input
                type="number"
                title="Taxa de juros mensal"
                placeholder="2"
                step="0.1"
                min="0"
                value={fiadoInterestRate}
                onChange={e => setFiadoInterestRate(e.target.value)}
                className="mt-1 w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
              />
            </div>
            <div>
              <label className="text-sm font-medium">Observações</label>
              <Textarea
                placeholder="Opcional"
                value={fiadoNotes}
                onChange={e => setFiadoNotes(e.target.value)}
                className="mt-1 resize-none"
                rows={2}
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setShowFiadoDialog(false)}>Cancelar</Button>
            <Button onClick={handleRegistrarFiado} disabled={fiadoLoading}>
              {fiadoLoading ? 'Salvando...' : 'Registrar Fiado'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
