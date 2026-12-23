import { descricaoComTipo } from '@/lib/precoCliente';
import { confirmar, pedirTexto } from '@/components/v2/Confirmacao';
import { conferirPagamento, textoConferencia } from '@/lib/pagamentoOs';
import { pedirMotivoEstorno } from '@/lib/estorno';
import { usePlanFeatures } from '@/hooks/usePlanFeatures';
import { useRef, useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ServiceOrder, OrderStatus, STATUS_LABELS, PaymentMethod, Material, StatusOficina, ordenarChecklist, rotuloChecklist } from '@/types/service-order';
import { StatusBadge } from './StatusBadge';
import { Checklist } from './Checklist';
import { SignaturePad } from './SignaturePad';
import { MaterialsNote } from './MaterialsNote';
import type { InventoryProduct } from '@/hooks/useInventory';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { 
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  ArrowLeft,
  User,
  MapPin,
  Phone,
  Wrench,
  FileText,
  MessageCircle,
  Trash2,
  Undo2,
  Loader2,
  Printer,
  Download,
  UserCheck,
  Calendar,
  Eye,
  EyeOff,
  Edit2,
  Save,
  X,
  Link,
  Copy,
  CheckCheck,
} from 'lucide-react';
import { useMechanics } from '@/hooks/useMechanics';
import { useClients } from '@/hooks/useClients';
import { useTeamMembers } from '@/hooks/useTeamMembers';
import { useStoreSettings, DEFAULT_INSPECTION_TERMS_TEXT, DEFAULT_DELIVERY_TERMS_TEXT } from '@/hooks/useStoreSettings';
import { NotasDaOs } from '@/components/fiscal/NotasDaOs';
import { useStore } from '@/contexts/StoreContext';
import { notaDoFiadoNaVenda } from '@/lib/notaAuto';
import { sendWhatsAppText, sendWhatsAppDocument } from '@/lib/whatsappService';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';

import { formatDistanceToNow, format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { useVehicleLabel } from '@/hooks/useVehicleLabel';
import { AvisoFiadoCliente } from '@/components/fiado/AvisoFiadoCliente';
import { acrescimoParcela, valorComJuros } from '../../supabase/functions/_shared/jurosParcelamento';
import { ETAPAS, acoesDa, etapaDe, type Etapa } from '@/lib/etapaOS';
import { useExecutarEtapa } from '@/components/oficina/useExecutarEtapa';
import { SeloPago } from '@/components/oficina/SeloPago';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { linksDaCobranca, textoDosLinks, type RespostaCobranca } from '@/lib/cobrancasAsaas';

interface OrderDetailsProps {
  order: ServiceOrder;
  onBack: () => void;
  onOpenMaterials?: () => void;
  onStatusChange: (status: OrderStatus) => void;
  onUpdateOrder?: (data: Partial<ServiceOrder> & { id: string }) => void;
  onChecklistItemToggle: (id: string, completed: boolean) => void;
  onChecklistItemRating?: (id: string, rating: number) => void;
  onChecklistItemObservations?: (id: string, observations: string) => void;
  onSignatureSave: (signature: string) => void;
  onDelete: () => void;
  onAddMaterial?: (material: Omit<Material, 'id' | 'created_at' | 'updated_at'>) => void;
  onRemoveMaterial?: (id: string) => void;
  onUpdateMaterial?: (id: string, field: string, value: string) => void;
  inventoryProducts?: InventoryProduct[];
  onAddPayment?: (payload: { order_id: string; amount: number; discount_amount?: number | null; method: PaymentMethod; reference?: string | null; notes?: string | null; finalized_by_staff_id?: string | null }) => void;
  onDeletePayment?: (id: string, motivo: string) => void;
  isCreatingPayment?: boolean;
  isDeletingPayment?: boolean;
  isUpdating?: boolean;
  isAdmin?: boolean;
  canAccessPayments?: boolean;
  /** v2: a etapa mudou pelos botões (ou voltou no desfazer) — atualizar a OS aberta. */
  onEtapaMudou?: (os: ServiceOrder) => void;
  /** v2: ficou Pronta pelos botões — abrir "Avisar o cliente?" com o desfazer. */
  onPronta?: (nova: ServiceOrder, desfazer: () => Promise<boolean>) => void;
  /** v2: abrir já com a janela "Entregar e receber" (veio do botão do Quadro). */
  abrirEntregaInicial?: boolean;
}

export function OrderDetails({
  order,
  onBack,
  onOpenMaterials,
  onStatusChange,
  onUpdateOrder,
  onChecklistItemToggle,
  onChecklistItemRating,
  onChecklistItemObservations,
  onSignatureSave,
  onDelete,
  onAddMaterial,
  onRemoveMaterial,
  onUpdateMaterial,
  inventoryProducts = [],
  onAddPayment,
  onDeletePayment,
  isCreatingPayment = false,
  isDeletingPayment = false,
  isUpdating = false,
  isAdmin = false,
  canAccessPayments = true,
  onEtapaMudou,
  onPronta,
  abrirEntregaInicial = false,
}: OrderDetailsProps) {
  const navigate = useNavigate();
  const { members: teamMembers } = useTeamMembers();
  const { mechanics } = useMechanics();
  const { getClientById, getMotorcycleById, updateClientById, updateMotorcycleById } = useClients();
  const { settings: storeSettings } = useStoreSettings();
  const { VEHICLE_CAP } = useVehicleLabel();
  const { storeId, permissions } = useStore();
  const podeExcluirOS = permissions.excluir_os !== false;
  const podeEstornar = permissions.estornar !== false;
  const podeDesconto = permissions.dar_desconto !== false;
  const printRef = useRef<HTMLDivElement>(null);
  // Corrigido: declarar isExpress apenas uma vez, usando problem_description
  const isExpress = (order.problem_description || '').toLowerCase().includes('cadastro express');
  const [showSignature, setShowSignature] = useState(false);
  const [showDeliverySignature, setShowDeliverySignature] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(order.terms_accepted ?? false);
  const [deliveryTermsAccepted, setDeliveryTermsAccepted] = useState(order.delivery_terms_accepted ?? false);
  const [deliverySignatureData, setDeliverySignatureData] = useState(order.delivery_signature_data ?? null);
  const [deliveryPersonType, setDeliveryPersonType] = useState<'cliente' | 'outro'>(
    (order as any).delivery_person_type === 'outro' ? 'outro' : 'cliente'
  );
  const [deliveryPersonName, setDeliveryPersonName] = useState((order as any).delivery_person_name || '');
  const [deliveryPersonPhone, setDeliveryPersonPhone] = useState((order as any).delivery_person_phone || '');
  const [deliveryPersonCpf, setDeliveryPersonCpf] = useState((order as any).delivery_person_cpf || '');
  // Campo para persistir a primeira assinatura de entrega
  const [firstDeliverySignatureData, setFirstDeliverySignatureData] = useState(order.first_delivery_signature_data ?? order.delivery_signature_data ?? null);
  const [signatureData, setSignatureData] = useState(order.signature_data ?? null);
  // Campo para persistir a primeira assinatura
  const [firstSignatureData, setFirstSignatureData] = useState(order.first_signature_data ?? order.signature_data ?? null);
  // Aba inicial sempre 'checklist', exceto se for express
  const [activeTab, setActiveTab] = useState<'checklist' | 'materiais'>(
    isExpress ? 'materiais' : 'checklist'
  );  const [isSendingPDF, setIsSendingPDF] = useState(false);
  const [isSendingText, setIsSendingText] = useState(false);
  const [isEditingServicesTodo, setIsEditingServicesTodo] = useState(false);
  const [editedServicesTodo, setEditedServicesTodo] = useState(order.problem_description || '');

  // Debug datas
  console.log('order.exit_date:', order.exit_date, 'order.status:', order.status);

  // Sincronizar com dados da OS
  useEffect(() => {
    console.log('🔄 Sincronizando dados da OS:', order.id);
    setSignatureData(order.signature_data ?? null);
    setDeliverySignatureData(order.delivery_signature_data ?? null);
    setTermsAccepted(order.terms_accepted ?? false);
    setEditedServicesTodo(order.problem_description || '');
    setEditedPhone(order.client_phone || '');
    // Persistir a primeira assinatura se não existir
    if (!order.first_signature_data && order.signature_data) {
      setFirstSignatureData(order.signature_data);
    } else if (order.first_signature_data) {
      setFirstSignatureData(order.first_signature_data);
    }
    if (!order.first_delivery_signature_data && order.delivery_signature_data) {
      setFirstDeliverySignatureData(order.delivery_signature_data);
    } else if (order.first_delivery_signature_data) {
      setFirstDeliverySignatureData(order.first_delivery_signature_data);
    }
    // Removido: não puxar aba 'materiais' automaticamente
  }, [order.id, order.terms_accepted, order.signature_data, order.first_signature_data, order.delivery_signature_data, order.first_delivery_signature_data, order.problem_description, order.client_phone]);

  // Função para atualizar termsAccepted e salvar no Supabase
  const handleTermsChange = (checked: boolean) => {
    console.log('✅ Termos alterados para:', checked);
    setTermsAccepted(checked);
    // Abrir automaticamente a janela de assinatura quando aceitar os termos
    if (checked) {
      setShowSignature(true);
    }
    // Salvar os termos no banco de dados (se o campo existir)
    if (onUpdateOrder && order.id) {
      try {
        // Apenas tenta salvar se o campo terms_accepted existir no objeto order
        console.log('💾 Salvando termsAccepted no banco:', { id: order.id, terms_accepted: checked });
        onUpdateOrder({ 
          id: order.id, 
          terms_accepted: checked
        });
      } catch (e) {
        console.warn('❌ Não foi possível salvar terms_accepted:', e);
        // Continua mesmo se falhar
      }
    }
  };

  // Função para atualizar deliveryTermsAccepted e salvar no Supabase
  const handleDeliveryTermsChange = (checked: boolean) => {
    console.log('✅ Termos de entrega alterados para:', checked);
    setDeliveryTermsAccepted(checked);
    if (checked) {
      setShowDeliverySignature(true);
    }
    if (onUpdateOrder && order.id) {
      try {
        onUpdateOrder({
          id: order.id,
          delivery_terms_accepted: checked,
        });
      } catch (e) {
        console.warn('❌ Não foi possível salvar delivery_terms_accepted:', e);
      }
    }
  };

  // Função para salvar assinatura de entrega
  const handleDeliverySignatureSave = (signature: string) => {
    console.log('✅ Assinatura de entrega coletada');
    setDeliverySignatureData(signature);
    setShowDeliverySignature(false);
    if (onUpdateOrder && order.id) {
      try {
        onUpdateOrder({
          id: order.id,
          delivery_signature_data: signature,
        });
      } catch (e) {
        console.warn('❌ Não foi possível salvar delivery_signature_data:', e);
      }
    }
  };

  const [usarAutorizacao, setUsarAutorizacao] = useState<boolean>(() => {
    const retiradaInfo = order.problem_description?.match(/Retirada: (.+?)(?:\n|$)/)?.[1] || 'Cliente';
    return retiradaInfo !== 'Cliente';
  });
  const [retiradaNome, setRetiradaNome] = useState('');
  const [retiradaTelefone, setRetiradaTelefone] = useState('');
  const [retiradaCPF, setRetiradaCPF] = useState('');
  const [retiradaDocumento, setRetiradaDocumento] = useState('');
  
  // Função para formatar data para yyyy-MM-dd sem problemas de timezone
  const formatDateToInput = (dateStr: string | null) => {
    if (!dateStr) return '';
    try {
      // Se já está no formato yyyy-MM-dd, retorna direto
      if (dateStr.match(/^\d{4}-\d{2}-\d{2}$/)) {
        return dateStr;
      }
      // Pega apenas a parte da data (antes do T ou espaço)
      const datePart = dateStr.split('T')[0].split(' ')[0];
      if (datePart.match(/^\d{4}-\d{2}-\d{2}$/)) {
        return datePart;
      }
      // Fallback: tenta converter normalmente
      const date = new Date(dateStr);
      const year = date.getFullYear();
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    } catch {
      return '';
    }
  };
  
  const [exitDate, setExitDate] = useState(formatDateToInput(order.exit_date));
  const [showExitDateEditor, setShowExitDateEditor] = useState(false);
  const [previsaoEntrega, setPrevisaoEntrega] = useState(order.previsao_entrega ?? '');

  // Função para salvar a edição do campo "O que fazer"
  const handleSaveServicesTodo = () => {
    if (onUpdateOrder && order.id) {
      onUpdateOrder({
        id: order.id,
        problem_description: editedServicesTodo,
      });
      setIsEditingServicesTodo(false);
      toast.success('Descrição do serviço atualizada com sucesso!');
    }
  };

  // Função para cancelar a edição
  const handleCancelEditServicesTodo = () => {
    setEditedServicesTodo(order.problem_description || '');
    setIsEditingServicesTodo(false);
  };

  // Função para salvar o telefone corrigido do cliente
  const handleSavePhone = () => {
    const cleanPhone = editedPhone.replace(/\D/g, '');
    if (order.client_id) {
      updateClientById(order.client_id, { phone: cleanPhone });
    }
    if (onUpdateOrder && order.id) {
      onUpdateOrder({ id: order.id, client_phone: cleanPhone });
    }
    setEditedPhone(cleanPhone);
    setIsEditingPhone(false);
    toast.success('Telefone atualizado com sucesso!');
  };

  // Função para cancelar a edição do telefone
  const handleCancelEditPhone = () => {
    setEditedPhone(order.client_phone || '');
    setIsEditingPhone(false);
  };
  const { canAccess: canAccessPlano } = usePlanFeatures();
  // Cartão parcelado no crédito: vai junto na observação do pagamento ("crédito 3x")
  const [parcelasCartao, setParcelasCartao] = useState(1);
  // Link do Asaas no cartão parcelado: repassar ao cliente os juros (acréscimo da tabela da loja)
  const [repassarJuros, setRepassarJuros] = useState(false);
  const tabelaJuros = (storeSettings as { asaas_acrescimo_parcelas?: Record<string, number> } | null)?.asaas_acrescimo_parcelas ?? null;
  const temTabelaJuros = !!tabelaJuros && Object.keys(tabelaJuros).length > 0;
  const [paymentForm, setPaymentForm] = useState<{ amount: string; discount_amount: string; method: PaymentMethod; notes: string; finalized_by_staff_id: string }>(() => ({
    amount: '',
    discount_amount: '',
    method: 'dinheiro',
    notes: '',
    finalized_by_staff_id: '',
  }));
  const [asaasLoading, setAsaasLoading] = useState(false);
  const [asaasAmount, setAsaasAmount] = useState<string>('');
  const [asaasResult, setAsaasResult] = useState<(RespostaCobranca & { error?: string }) | null>(null);
  const [asaasCopied, setAsaasCopied] = useState(false);
  const [asaasInstallments, setAsaasInstallments] = useState(1);
  const [asaasCpf, setAsaasCpf] = useState(() => {
    const c = (order.client_cpf || '').replace(/\D/g, '');
    return c.length === 11 ? order.client_cpf! : '';
  });
  const [showFiadoDialog, setShowFiadoDialog] = useState(false);
  const [showAsaasSection, setShowAsaasSection] = useState(false);
  const [showAsaasInstallments, setShowAsaasInstallments] = useState(false);
  const [fiadoDueDate, setFiadoDueDate] = useState('');
  const [fiadoNotes, setFiadoNotes] = useState('');
  const [fiadoInterestRate, setFiadoInterestRate] = useState('2');
  const [fiadoLoading, setFiadoLoading] = useState(false);
  const [fiadoAlertLines, setFiadoAlertLines] = useState<string[]>([]);
  const [showFiadoAlert, setShowFiadoAlert] = useState(false);
  const [showFullClient, setShowFullClient] = useState(false);
  const [autorizaInstagram, setAutorizaInstagram] = useState(!!order.autoriza_instagram);
  const [autorizaLembretes, setAutorizaLembretes] = useState(order.autoriza_lembretes !== false ? true : false);
  const [isEditingPhone, setIsEditingPhone] = useState(false);
  const [editedPhone, setEditedPhone] = useState(order.client_phone || '');
  const stripExpressMarker = (text?: string | null) =>
    (text || '').replace(/serviço rápido \(cadastro express\)/i, '').replace(/cadastro express/gi, '').trim();
  const parseRetirada = (text?: string | null) => {
    const info = (text || '').match(/Retirada:\s*(.+?)(?:\n|$)/)?.[1] || 'Cliente';
    if (info === 'Cliente') {
      return { quemPega: 'cliente' as const, nome: '', telefone: '', cpf: '' };
    }
    const nome = info.match(/Nome:\s*([^|]+)/)?.[1]?.trim() || '';
    const telefone = info.match(/Tel:\s*([^|]+)/)?.[1]?.trim() || '';
    const cpf = info.match(/CPF:\s*([^|]+)/)?.[1]?.trim() || '';
    return { quemPega: 'outro' as const, nome, telefone, cpf };
  };
  const [expressDescription, setExpressDescription] = useState(stripExpressMarker(order.problem_description));
  const [expressPhone, setExpressPhone] = useState(order.client_phone || '');
  const [expressAddress, setExpressAddress] = useState(order.client_address || '');
  const [expressClientName, setExpressClientName] = useState(order.client_name || '');
  const [expressClientCpf, setExpressClientCpf] = useState(order.client_cpf || '');
  const [expressClientApelido, setExpressClientApelido] = useState(order.client_apelido || '');
  const [expressClientInstagram, setExpressClientInstagram] = useState(order.client_instagram || '');
  const [expressClientAutorizaInstagram, setExpressClientAutorizaInstagram] = useState(!!order.autoriza_instagram);
  const [expressClientAutorizaLembretes, setExpressClientAutorizaLembretes] = useState(order.autoriza_lembretes !== false ? true : false);
  const [expressClientBirthDate, setExpressClientBirthDate] = useState(formatDateToInput(order.client_birth_date || null));
  const [expressMotoPlaca, setExpressMotoPlaca] = useState('');
  const [expressMotoMarca, setExpressMotoMarca] = useState('');
  const [expressMotoModelo, setExpressMotoModelo] = useState('');
  const [expressMotoAno, setExpressMotoAno] = useState('');
  const [expressMotoCor, setExpressMotoCor] = useState('');
  const [showCompleteForm, setShowCompleteForm] = useState(false);
  const [expressFormInitialized, setExpressFormInitialized] = useState(false);
  const retiradaInicial = parseRetirada(order.problem_description);
  const [expressQuemPega, setExpressQuemPega] = useState<'cliente' | 'outro'>(retiradaInicial.quemPega);
  const [expressNomeRetirada, setExpressNomeRetirada] = useState(retiradaInicial.nome);
  const [expressTelefoneRetirada, setExpressTelefoneRetirada] = useState(retiradaInicial.telefone);
  const [expressCpfRetirada, setExpressCpfRetirada] = useState(retiradaInicial.cpf);
  const [expressEntryDate, setExpressEntryDate] = useState(formatDateToInput(order.entry_date));
  const [expressAtendimentoId, setExpressAtendimentoId] = useState(order.atendimento_id || '');
  const handleExpressAtendimentoChange = (value: string) => {
    setExpressAtendimentoId(value);
    if (onUpdateOrder) {
      onUpdateOrder({
        id: order.id,
        atendimento_id: value || null,
      });
    }
  };
  const toNoonISOString = (dateStr?: string) => {
    if (!dateStr) return null;
    const [year, month, day] = dateStr.split('-').map(Number);
    if (!year || !month || !day) return null;
    return new Date(year, month - 1, day, 12, 0, 0, 0).toISOString();
  };

  useEffect(() => {
    setExitDate(formatDateToInput(order.exit_date));
    setShowExitDateEditor(false);
    setAutorizaInstagram(!!order.autoriza_instagram);
    setAutorizaLembretes(order.autoriza_lembretes !== false ? true : false);
    setPrevisaoEntrega(order.previsao_entrega ?? '');
  }, [order.id, order.exit_date, order.autoriza_instagram, order.autoriza_lembretes, order.previsao_entrega]);

  useEffect(() => {
    if (isExpress && !showCompleteForm) {
      setActiveTab('materiais');
    }
  }, [isExpress, showCompleteForm]);

  useEffect(() => {
    setExpressDescription(stripExpressMarker(order.problem_description));
    setExpressPhone(order.client_phone || '');
    setExpressAddress(order.client_address || '');
    setExpressClientName(order.client_name || '');
    setExpressClientCpf(order.client_cpf || '');
    setExpressClientApelido(order.client_apelido || '');
    setExpressClientInstagram(order.client_instagram || '');
    setExpressClientAutorizaInstagram(!!order.autoriza_instagram);
    setExpressClientAutorizaLembretes(!!order.autoriza_lembretes);
    setExpressClientBirthDate(formatDateToInput(order.client_birth_date || null));
    const retirada = parseRetirada(order.problem_description);
    setExpressQuemPega(retirada.quemPega);
    setExpressNomeRetirada(retirada.nome);
    setExpressTelefoneRetirada(retirada.telefone);
    setExpressCpfRetirada(retirada.cpf);
    setExpressEntryDate(formatDateToInput(order.entry_date));
    setExpressAtendimentoId(order.atendimento_id || '');
    setExpressFormInitialized(false);
  }, [order.id, order.problem_description, order.client_phone, order.client_address, order.atendimento_id, order.autoriza_instagram, order.autoriza_lembretes, order.client_apelido, order.client_birth_date, order.client_cpf, order.client_instagram, order.client_name, order.entry_date]);

  useEffect(() => {
    const loadClientMoto = async () => {
      if (!isExpress) return;
      if (expressFormInitialized) return;
      if (order.client_id) {
        const client = await getClientById(order.client_id);
        if (client) {
          setExpressClientName(client.name || '');
          setExpressClientCpf(client.cpf || '');
          setExpressPhone(client.phone || '');
          setExpressClientApelido(client.apelido || '');
          setExpressClientInstagram(client.instagram || '');
          setExpressClientAutorizaInstagram(!!client.autoriza_instagram);
          setExpressClientAutorizaLembretes(!!client.autoriza_lembretes);
          setExpressClientBirthDate(formatDateToInput(client.birth_date || null));
          setExpressAddress(client.endereco || '');
        }
      }
      if (order.motorcycle_id) {
        const moto = await getMotorcycleById(order.motorcycle_id);
        if (moto) {
          setExpressMotoPlaca(moto.placa || '');
          setExpressMotoMarca(moto.marca || '');
          setExpressMotoModelo(moto.modelo || '');
          setExpressMotoAno(moto.ano ? String(moto.ano) : '');
          setExpressMotoCor(moto.cor || '');
        }
      }

      setExpressFormInitialized(true);
    };

    loadClientMoto();
  }, [isExpress, order.client_id, order.motorcycle_id, getClientById, getMotorcycleById, expressFormInitialized]);

  const toSafeDate = (value?: string | null) => {
    if (!value) return null;
    const normalized = value.includes('T') ? value : `${value}T00:00:00`;
    const date = new Date(normalized);
    return Number.isNaN(date.getTime()) ? null : date;
  };

  const formatDateDisplay = (dateStr?: string | null) => {
    const safeDate = toSafeDate(dateStr);
    if (!safeDate) return '';
    try {
      return format(safeDate, 'dd/MM/yyyy', { locale: ptBR });
    } catch {
      return '';
    }
  };

  const dispatchExitDateUpdate = (dateStr: string) => {
    const timestamp = toNoonISOString(dateStr);
    if (!timestamp) return;
    const ev = new CustomEvent('order:updateExitDate', {
      detail: { id: order.id, exit_date: timestamp }
    });
    window.dispatchEvent(ev);
  };

  const totalOS = (order.materials || []).reduce((acc, m) => acc + ((m.valor || 0) * (parseFloat(m.quantidade) || 0)), 0);
  const totalPaid = (order.payments || []).reduce((acc, p) => acc + (p.amount || 0), 0);
  const totalDiscount = (order.payments || []).reduce((acc, p) => acc + (p.discount_amount || 0), 0);
  const receivers = Array.from(
    new Set(
      (order.payments || [])
        .map((p) => p.finalized_by_staff_id)
        .filter((id): id is string => Boolean(id))
    )
  )
    .map((id) => teamMembers.find((m) => m.id === id)?.name || 'Colaborador removido')
    .join(', ');
  const totalSettled = totalPaid + totalDiscount;

  // Fiados desta OS: aparecem na lista de Pagamentos com "Lançado por" (o fiado não é um pagamento)
  const [fiadosDaOS, setFiadosDaOS] = useState<{ id: string; original_amount: number; status: string; criado_por: string | null; created_at: string }[]>([]);
  const [versaoFiados, setVersaoFiados] = useState(0);
  useEffect(() => {
    let ativo = true;
    supabase.from('fiados').select('id, original_amount, status, criado_por, created_at')
      .eq('origin_type', 'os').eq('origin_id', order.id).order('created_at')
      .then(({ data }) => { if (ativo) setFiadosDaOS((data as typeof fiadosDaOS) || []); });
    return () => { ativo = false; };
  }, [order.id, versaoFiados]);
  const temFiado = canAccessPlano('fiados');
  const pending = Math.max(totalOS - totalSettled, 0);

  // v2: etapa da moto com os mesmos botões de 1 toque do Quadro (lib/etapaOS + useExecutarEtapa)
  const etapa = etapaDe(order);
  const { executar: executarEtapa, mexendo: mexendoEtapa, dialogo: dialogoEtapa } = useExecutarEtapa({ onPronta, onMudou: onEtapaMudou });
  // Entregue: mesmas travas de antes — quitada (ou resto no Fiado), assinatura de entrega (menos Express) e mecânico
  const marcarEntregue = () => {
    if (order.status === 'concluida_entregue') return;
    if (totalOS - totalSettled > 0.01) {
      toast.error(`Falta R$ ${(totalOS - totalSettled).toFixed(2).replace('.', ',')} nesta OS. ${temFiado ? 'Receba tudo ou mande o restante pro Fiado' : 'Receba tudo'} antes de marcar Concluída e Entregue.`, { duration: 7000 });
      return;
    }
    if (!deliverySignatureData && !isExpress) {
      toast.error('É necessário coletar a assinatura de entrega do veículo antes de marcar como Concluída e Pago.');
      return;
    }
    if (!order.mechanic_id) {
      toast.error('Selecione o mecânico responsável antes de avançar o status da OS.');
      return;
    }
    setShowExitDateEditor(false);
    onStatusChange('concluida_entregue');
  };

  // v2: "Entregar e receber" — receber o que falta, quem retira e assinatura (Express pula), numa janela só
  const podeAbrirEntrega = order.status !== 'concluida_entregue' && (etapa === 'pronta' || isExpress);
  const [entregarAberto, setEntregarAberto] = useState(false);
  const abrirEntrega = () => {
    setPaymentForm((prev) => ({ ...prev, amount: prev.amount || (pending > 0.009 ? pending.toFixed(2) : '') }));
    setEntregarAberto(true);
  };
  useEffect(() => {
    if (abrirEntregaInicial && podeAbrirEntrega) abrirEntrega();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abrirEntregaInicial, order.id]);
  const confirmarEntrega = async () => {
    if (!order.mechanic_id) { toast.error('Selecione o mecânico responsável antes de entregar.'); return; }
    if (!isExpress && !deliverySignatureData) { toast.error('Falta a assinatura de quem está retirando a moto.'); return; }
    if (pending > 0.009) {
      if (!paymentForm.finalized_by_staff_id) { toast.error('Escolha quem está recebendo.'); return; }
      const valor = parseFloat(paymentForm.amount || '') || 0;
      const desconto = parseFloat(paymentForm.discount_amount || '0') || 0;
      const conf = conferirPagamento(valor, desconto, pending);
      if (conf.descontoDemais) { toast.error('O desconto é igual ou maior que o valor.'); return; }
      if (conf.quita < pending - 0.009) {
        toast.error(`Falta R$ ${(pending - conf.quita).toFixed(2).replace('.', ',')}. Receba tudo${temFiado ? ' ou mande o resto pro Fiado' : ''}.`, { duration: 7000 });
        return;
      }
      if (conf.passou && !(await confirmar({
        titulo: 'O valor passa do que falta',
        descricao: `Falta R$ ${pending.toFixed(2).replace('.', ',')} e você está quitando R$ ${conf.quita.toFixed(2).replace('.', ',')}. Salvar mesmo assim?`,
        verbo: 'Salvar mesmo assim',
      }))) return;
      // Quitou com a moto Pronta (ou Express): a tela principal já marca Entregue sozinha
      onAddPayment?.({
        order_id: order.id,
        amount: conf.noCaixa,
        discount_amount: desconto,
        method: paymentForm.method,
        notes: [paymentForm.method === 'cartao' && parcelasCartao > 1 ? `crédito ${parcelasCartao}x` : '', paymentForm.notes?.trim() ?? ''].filter(Boolean).join(' · ') || null,
        finalized_by_staff_id: paymentForm.finalized_by_staff_id || null,
      });
      setPaymentForm((prev) => ({ ...prev, amount: '', discount_amount: '' }));
      setParcelasCartao(1);
    } else {
      setShowExitDateEditor(false);
      onStatusChange('concluida_entregue');
    }
    setEntregarAberto(false);
    toast.success('Moto entregue!');
  };
  const methodOptions: Array<{ value: PaymentMethod; label: string }> = [
    { value: 'dinheiro', label: 'Dinheiro' },
    { value: 'pix', label: 'Pix' },
    { value: 'cartao', label: 'Cartão' },
    // Fiado só pra plano que tem a tela de Fiado
    ...(temFiado ? [{ value: 'fiado' as PaymentMethod, label: 'Fiado' }] : []),
  ];

  const handleCobrarAsaas = async (billingType: 'PIX' | 'BOLETO' | 'UNDEFINED' | 'CREDIT_CARD', installments = 1) => {
    const chargeAmount = asaasAmount !== '' ? parseFloat(asaasAmount.replace(',', '.')) : pending;
    if (!chargeAmount || chargeAmount <= 0) { toast.error('Informe um valor válido'); return; }
    setAsaasLoading(true);
    setAsaasResult(null);
    try {
      // Se Express sem CPF salvo mas o usuário digitou no campo, persiste antes de cobrar
      const cpfToUse = asaasCpf.replace(/\D/g, '');
      if (isExpress && !order.client_cpf && cpfToUse.length === 11) {
        await supabase.from('service_orders').update({ client_cpf: cpfToUse }).eq('id', order.id);
        if (order.client_id) {
          await supabase.from('clients').update({ cpf: cpfToUse }).eq('id', order.client_id);
        }
      }
      const { data, error } = await supabase.functions.invoke('asaas-cobranca', {
        body: {
          order_id: order.id,
          billing_type: billingType,
          due_days: 3,
          installment_count: installments,
          amount: chargeAmount,
          repassar_juros: repassarJuros && billingType === 'CREDIT_CARD' && installments > 1,
          ...(cpfToUse.length === 11 ? { client_cpf: cpfToUse } : {}),
        },
      });
      if (data?.error) throw new Error(data.error);
      if (error) {
        const body = await (error as any)?.context?.json?.().catch(() => null);
        throw new Error(body?.error || error.message || 'Erro desconhecido');
      }
      setAsaasResult(data as RespostaCobranca);
      // Loja com duas contas: parte que não deu para cobrar (abaixo do mínimo, falha numa das contas)
      for (const a of (data as RespostaCobranca)?.avisos ?? []) toast.warning(a, { duration: 12000 });
    } catch (e: Error | unknown) {
      setAsaasResult({ error: (e as Error)?.message || 'Erro ao gerar cobrança' });
    } finally {
      setAsaasLoading(false);
    }
  };

  const handleCobrarAsaasCopy = () => {
    const texto = textoDosLinks(asaasResult);
    if (!texto) return;
    navigator.clipboard.writeText(texto);
    setAsaasCopied(true);
    setTimeout(() => setAsaasCopied(false), 2000);
  };

  const handleRegistrarFiado = async () => {
    if (!order.mechanic_id) { toast.error('Atribua um mecânico à OS antes de registrar como fiado.'); return; }
    if (!fiadoDueDate) { toast.error('Informe a data de vencimento'); return; }
    if (!order.client_phone) { toast.error('Telefone do cliente é obrigatório pra registrar fiado'); return; }
    // CPF (11) ou CNPJ (14): empresa também compra fiado
    if (![11, 14].includes((order.client_cpf || '').replace(/\D/g, '').length)) { toast.error('CPF ou CNPJ do cliente é obrigatório pra registrar fiado'); return; }
    setFiadoLoading(true);

    const alertas: string[] = [];

    const { data: existing } = await supabase
      .from('fiados').select('id, status').eq('origin_type', 'os').eq('origin_id', order.id);
    const abertosOS = (existing || []).filter(f => ['pendente', 'parcial', 'juridico'].includes(f.status));
    if (abertosOS.length > 0) {
      alertas.push(`Esta OS já possui ${abertosOS.length > 1 ? abertosOS.length + ' fiados' : '1 fiado'} em aberto.`);
    }

    const cpf = (order.client_cpf || '').replace(/\D/g, '');
    if (cpf.length >= 11) {
      const { data: fiadosCpf } = await supabase
        .from('fiados').select('id, status, origin_id').eq('client_cpf', cpf)
        .in('status', ['pendente', 'parcial', 'juridico']);
      const outros = (fiadosCpf || []).filter(f => f.origin_id !== order.id);
      if (outros.length > 0) {
        alertas.push(`Este cliente já tem ${outros.length > 1 ? outros.length + ' fiados' : '1 fiado'} em aberto em outras notas!`);
      }
    }

    if (alertas.length > 0) {
      setFiadoAlertLines(alertas);
      setFiadoLoading(false);
      setShowFiadoAlert(true);
      return;
    }

    await _confirmarFiado();
  };

  const _confirmarFiado = async () => {
    setFiadoLoading(true);
    setShowFiadoAlert(false);

    const items = (order.materials || []).map(m => ({
      desc: m.descricao || '',
      qty: parseFloat(String(m.quantidade)) || 1,
      value: parseFloat(String(m.valor)) || 0,
      // Liga o item ao produto do estoque (relatório "Fiado em aberto")
      ...((m as { product_id?: string | null }).product_id ? { inventory_product_id: (m as { product_id?: string }).product_id } : {}),
    })).filter(i => i.desc);

    const { data: fiadoNovo, error: fiadoErr } = await supabase.from('fiados').insert([{
      store_id: storeId!,
      origin_type: 'os',
      origin_id: order.id,
      client_name: order.client_name,
      client_phone: order.client_phone || null,
      client_cpf: order.client_cpf || null,
      client_id: order.client_id || null,
      items,
      original_amount: pending,
      amount_paid: 0,
      interest_accrued: 0,
      due_date: fiadoDueDate,
      interest_rate_monthly: parseFloat(fiadoInterestRate) || 2,
      notes: fiadoNotes || null,
      status: 'pendente',
      // Quem foi escolhido em "Quem vai finalizar o pagamento?" (aparece no card do Fiado)
      responsavel_staff_id: paymentForm.finalized_by_staff_id || null,
    }]).select('id').single();

    if (fiadoErr) {
      toast.error('Erro ao registrar fiado: ' + fiadoErr.message);
      setFiadoLoading(false);
      return;
    }
    // "Fiado (crediário)" marcado na nota automática: NFC-e na hora da venda (o pago antes + resto em crediário)
    if (fiadoNovo?.id) void notaDoFiadoNaVenda(storeId, fiadoNovo.id);

    const { error: osErr } = await supabase.from('service_orders').update({
      status: 'concluida_entregue',
      exit_date: new Date().toISOString(),
    }).eq('id', order.id);

    if (osErr) {
      toast.error('Fiado criado, mas erro ao atualizar OS: ' + osErr.message);
    }

    setFiadoLoading(false);
    setShowFiadoDialog(false);
    setFiadoDueDate('');
    setFiadoNotes('');
    setFiadoInterestRate('2');
    onStatusChange('concluida_entregue');
    setVersaoFiados((v) => v + 1);
    toast.success('Fiado registrado! OS marcada como concluída e entregue.');
  };

  const handleCobrarAsaasWhatsApp = async () => {
    const links = textoDosLinks(asaasResult);
    if (!links || !order.client_phone) return;
    const phone = order.client_phone.replace(/\D/g, '');
    // Moto ainda na oficina: avisa que o valor pode mudar se precisar incluir algo
    const aviso = ['fila', 'servico', 'peca'].includes(etapa) ? '\n\n⚠️ O serviço ainda não foi concluído: se for preciso incluir algo, o valor pode mudar.' : '';
    const msg = `Olá${order.client_name ? ', ' + order.client_name.split(' ')[0] : ''}! 👋\n\n${linksDaCobranca(asaasResult).length > 1 ? 'Seguem os links' : 'Segue o link'} para pagamento da sua OS:\n\n${links}${aviso}\n\n_${storeSettings?.company_name || 'Oficina'}_`;
    await sendWhatsAppText({ phone, text: msg, store_id: order.store_id });
  };

  const handleAddPayment = async () => {
    if (!onAddPayment) return;
    if (!deliverySignatureData && !isExpress) {
      toast.error(podeAbrirEntrega ? 'Pra receber na entrega, use o botão "Entregar e receber" lá em cima (a assinatura fica nele).' : 'É necessário coletar a assinatura do Termo de Entrega do Veículo antes de registrar o pagamento.');
      return;
    }
    const amount = parseFloat(paymentForm.amount || '');
    const discountAmount = parseFloat(paymentForm.discount_amount || '0') || 0;
    if (!amount || amount <= 0) return;
    if (discountAmount < 0) return;
    // Valor digitado = CHEIO (sem tirar o desconto). Grava como recebido "cheio − desconto" (o que entra no caixa).
    const conf = conferirPagamento(amount, discountAmount, pending);
    if (conf.descontoDemais) { toast.error('O desconto é igual ou maior que o valor: não sobra nada para entrar no caixa.'); return; }
    if (conf.passou && !(await confirmar({
      titulo: 'O valor passa do que falta',
      descricao: `Falta R$ ${pending.toFixed(2).replace('.', ',')} e você está quitando R$ ${conf.quita.toFixed(2).replace('.', ',')}. Salvar mesmo assim?`,
      verbo: 'Salvar mesmo assim',
    }))) return;
    if (!paymentForm.finalized_by_staff_id) {
      toast.error('Selecione quem finalizou/recebeu o pagamento.');
      return;
    }
    onAddPayment({
      order_id: order.id,
      amount: conf.noCaixa,
      discount_amount: discountAmount,
      method: paymentForm.method,
      notes: [paymentForm.method === 'cartao' && parcelasCartao > 1 ? `crédito ${parcelasCartao}x` : '', paymentForm.notes?.trim() ?? '']
        .filter(Boolean).join(' · ') || null,
      finalized_by_staff_id: paymentForm.finalized_by_staff_id || null,
    });
    setPaymentForm((prev) => ({ ...prev, amount: '', discount_amount: '' }));
    setParcelasCartao(1);
  };

  // Busca logo como base64 redimensionada (máx 200px) para enviar ao gerador de PDF
  const fetchLogoBase64 = async (): Promise<string | null> => {
    const rawUrl = storeSettings?.logo_url || `${window.location.origin}${import.meta.env.VITE_LOGO_PATH || '/client-logo.png'}`;
    const url = rawUrl.split('?')[0];
    return new Promise<string | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const MAX = 200;
          const scale = Math.min(1, MAX / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/png'));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  };

  const buildPDFPayload = () => ({
    ...order,
    // Item com preço de tipo de cliente (Lojista etc.): o PDF mostra "(Lojista: de R$ 100,00)"
    materials: (order.materials || []).map(m => ({ ...m, descricao: descricaoComTipo(m.descricao, m, Number(m.valor) || 0) })),
    // PDF (serviço no Render) desenha os itens na ordem recebida.
    checklist_items: ordenarChecklist(order.checklist_items).map(i => ({ ...i, label: rotuloChecklist(i.label) })),
    // order.signature_data/delivery_signature_data só chegam depois do
    // round-trip com o banco (refetch). O estado local já tem o valor certo
    // no instante em que a assinatura é coletada — usa ele pra nunca gerar
    // um PDF sem a assinatura que acabou de ser assinada na tela.
    signature_data: signatureData,
    delivery_signature_data: deliverySignatureData,
    mechanic_name: mechanics.find(m => m.id === order.mechanic_id)?.name || '',
    created_by: teamMembers.find(m => m.id === order.atendimento_id)?.name || '',
    delivery_person_type: deliveryPersonType,
    delivery_person_name: deliveryPersonType === 'outro' ? deliveryPersonName : order.client_name,
    delivery_person_phone: deliveryPersonType === 'outro' ? deliveryPersonPhone : order.client_phone,
    delivery_person_cpf: deliveryPersonType === 'outro' ? deliveryPersonCpf : order.client_cpf,
    logo_url: storeSettings?.logo_url || `${window.location.origin}${import.meta.env.VITE_LOGO_PATH || '/bandara-logo.png'}`,
    inspection_terms_text: storeSettings?.inspection_terms_text || DEFAULT_INSPECTION_TERMS_TEXT,
    delivery_terms_text: storeSettings?.delivery_terms_text || DEFAULT_DELIVERY_TERMS_TEXT,
  });

  const handleSendWhatsAppPDF = async () => {
    if (!signatureData && !isExpress) {
      toast.error('É necessário coletar a assinatura do cliente antes de enviar o PDF.');
      return;
    }
    try {
      setIsSendingPDF(true);
      const response = await fetch('https://bandara-os-api.onrender.com/gerar-os', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPDFPayload()),
      });
      if (!response.ok) throw new Error('Erro ao gerar PDF na API');
      const blob = await response.blob();
      const arrayBuffer = await blob.arrayBuffer();
      const uint8Array = new Uint8Array(arrayBuffer);
      let binary = '';
      for (let i = 0; i < uint8Array.length; i++) {
        binary += String.fromCharCode(uint8Array[i]);
      }
      const base64 = btoa(binary);
      const cleanPhone = order.client_phone?.replace(/\D/g, '') || '';
      if (cleanPhone.length < 10 || cleanPhone.length > 11) {
        toast.error('Telefone do cliente inválido para WhatsApp.');
        return;
      }
      const enviouDireto = await sendWhatsAppDocument({
        phone: cleanPhone,
        base64,
        fileName: `ordem_servico_${order.id.slice(0, 8)}.pdf`,
        caption: `Olá, ${order.client_name}! Sua Ordem de Serviço está pronta. Segue em anexo. Obrigado pela preferência!`,
        store_id: order.store_id,
      });
      if (enviouDireto) {
        toast.success('PDF enviado para WhatsApp com sucesso!');
      }
    } catch (error: unknown) {
      console.error('Erro ao enviar WhatsApp:', error);
      toast.error(error instanceof Error ? error.message : 'Erro ao enviar PDF. Tente novamente.');
    } finally {
      setIsSendingPDF(false);
    }
  };

  const handleSignatureSave = (signature: string) => {
    if (!termsAccepted) {
      toast.error('Por favor, confirme que leu e concorda com os termos da Ordem de Serviço antes de assinar.');
      return;
    }
    onSignatureSave(signature);
    setShowSignature(false);
    setSignatureData(signature);
    // Salva assinatura no banco
    if (onUpdateOrder && order.id) {
      try {
        onUpdateOrder({
          id: order.id,
          signature_data: signature,
        });
      } catch (e) {
        console.warn('❌ Não foi possível salvar signature_data:', e);
      }
    }
    // Mudar para aba de Peças e Serviços após salvar assinatura
    setActiveTab('materiais');
  };

  const handleSendWhatsAppTest = async () => {
    const cleanPhone = order.client_phone?.replace(/\D/g, '') || '';
    if (cleanPhone.length < 10 || cleanPhone.length > 11) {
      toast.error('Telefone do cliente inválido para WhatsApp.');
      return;
    }

    // Buscar satisfactionToken no Supabase
    let satisfactionToken = null;
    try {
      const { data: satisfactionData, error } = await supabase
        .from('satisfaction_ratings')
        .select('public_token')
        .eq('order_id', order.id)
        .order('created_at', { ascending: false })
        .limit(1);
      satisfactionToken = satisfactionData && satisfactionData.length > 0 ? satisfactionData[0].public_token : null;
    } catch (err) {
      console.warn('Erro ao buscar token de satisfação:', err);
    }

    const satisfactionLink = satisfactionToken
      ? `${window.location.origin}/avaliar/${satisfactionToken}`
      : '';
    console.log('link satisfação:', satisfactionLink);

    const customText = await pedirTexto({
      titulo: 'Mensagem para o cliente (WhatsApp)',
      descricao: 'Pode editar antes de mandar.',
      valorInicial: `Olá, ${order.client_name.split(' ')[0]}! Sua moto está em serviço conosco. OS #${order.id} ✅\n\nAvalie nosso atendimento: ${satisfactionLink}`,
      multilinha: true,
      obrigatorio: true,
      verbo: 'Enviar',
    });

    if (!customText) {
      return; // usuário cancelou
    }

    try {
      setIsSendingText(true);
      const enviouDireto = await sendWhatsAppText({
        phone: cleanPhone,
        text: customText,
        store_id: order.store_id,
      });
      if (enviouDireto) {
        toast.success('Mensagem de teste enviada com sucesso!');
      }
    } catch (error: unknown) {
      console.error('Erro ao enviar mensagem:', error);
      if (error instanceof Error) {
        toast.error(error.message || 'Erro ao enviar mensagem. Tente novamente.');
      } else {
        toast.error('Erro ao enviar mensagem. Tente novamente.');
      }
    } finally {
      setIsSendingText(false);
    }
  };

  const handleDownloadPDF = async () => {
    if (!signatureData && !isExpress) {
      toast.error('É necessário coletar a assinatura do cliente antes de gerar o PDF.');
      return;
    }
    try {
      const response = await fetch('https://bandara-os-api.onrender.com/gerar-os', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPDFPayload()),
      });
      if (!response.ok) throw new Error('Erro ao gerar PDF na API');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ordem_servico_${order.id.slice(0, 8)}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error: unknown) {
      console.error('Erro ao baixar PDF:', error);
      toast.error('Erro ao gerar PDF. Tente novamente.');
    }
  };

  const renderSignatureSection = () => (
    <div className="space-y-3 pt-4 border-t border-border/50 mt-4">
      <h3 className="font-semibold text-foreground text-base">📋 Inspeção do Veículo</h3>
      
      <div className="rounded-lg border border-border/50 p-3 bg-muted/20">
        <div className="flex items-start gap-3">
          <Checkbox
            id="terms-checkbox"
            checked={termsAccepted}
            onCheckedChange={handleTermsChange}
            className="mt-1"
            disabled={order.status === 'concluida_entregue'}
          />
          <label htmlFor="terms-checkbox" className="text-sm text-foreground leading-relaxed cursor-pointer">
            {storeSettings?.inspection_terms_text || DEFAULT_INSPECTION_TERMS_TEXT}
          </label>
        </div>
      </div>

      <p className="text-xs text-muted-foreground text-center">
        Após 90 dias sem retirada e sem contato do proprietário, o veículo poderá ser considerado abandonado.
      </p>

      {/* Nunca exigir assinatura para OS Express */}
      {!isExpress && termsAccepted && (
        <>
          {showSignature && order.status !== 'concluida_entregue' ? (
            <SignaturePad
              onSave={handleSignatureSave}
              initialValue={signatureData || firstSignatureData}
            />
          ) : signatureData ? (
            <>
              <label className="text-sm font-medium text-foreground">Assinatura do Cliente</label>
              <div className="rounded-lg border border-border overflow-hidden bg-white">
                <img
                  src={signatureData || firstSignatureData}
                  alt="Assinatura do cliente"
                  className="w-full h-32 object-contain"
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowSignature(true)}
                className="w-full"
                disabled={order.status === 'concluida_entregue'}
              >
                Nova Assinatura
              </Button>
            </>
          ) : (
            <Button
              variant="outline"
              onClick={() => setShowSignature(true)}
              className="w-full"
              disabled={order.status === 'concluida_entregue'}
            >
              Coletar Assinatura
            </Button>
          )}
        </>
      )}
      {isExpress && (
        <p className="text-sm text-muted-foreground text-center">Cadastro Express não exige assinatura do cliente.</p>
      )}
    </div>
  );
  
const renderDeliverySection = () => {
  const matchTerceiro = order.problem_description?.match(
    /Retirada: Outra pessoa - Nome: (.+?) \| Tel: (.+?) \| CPF: (.+?)(?:\n|$)/
  );
  const terceiroCadastrado = matchTerceiro
    ? { nome: matchTerceiro[1], tel: matchTerceiro[2], cpf: matchTerceiro[3] }
    : null;

  const handleSaveDeliveryPerson = () => {
    if (deliveryPersonType === 'outro') {
      if (!deliveryPersonName.trim()) { toast.error('Informe o nome de quem vai retirar.'); return; }
      if (!deliveryPersonPhone.trim()) { toast.error('Informe o telefone de quem vai retirar.'); return; }
      if (!deliveryPersonCpf.trim()) { toast.error('Informe o CPF de quem vai retirar.'); return; }
    }
    if (onUpdateOrder) {
      onUpdateOrder({
        id: order.id,
        delivery_person_type: deliveryPersonType,
        delivery_person_name: deliveryPersonType === 'outro' ? deliveryPersonName.trim() : order.client_name,
        delivery_person_phone: deliveryPersonType === 'outro' ? deliveryPersonPhone.trim() : order.client_phone,
        delivery_person_cpf: deliveryPersonType === 'outro' ? deliveryPersonCpf.trim() : order.client_cpf,
      } as any);
    }
    toast.success('Dados de retirada salvos!');
  };

  return (
    <div className="space-y-3 pt-4 border-t border-border/50 mt-4">
      <h3 className="font-semibold text-foreground text-base">📋 Termo de Entrega do Veículo</h3>

      <div className="rounded-lg border border-border/50 p-3 bg-muted/20 space-y-3">
        <p className="text-sm font-semibold text-foreground">👤 Quem está retirando o veículo?</p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setDeliveryPersonType('cliente')}
            disabled={order.status === 'concluida_entregue'}
            className={`px-4 py-1.5 rounded text-sm font-medium transition-colors ${
              deliveryPersonType === 'cliente'
                ? 'bg-[#C1272D] text-white'
                : 'bg-muted text-muted-foreground border border-border/50 hover:bg-muted/80'
            }`}
          >
            Dono
          </button>
          <button
            type="button"
            onClick={() => setDeliveryPersonType('outro')}
            disabled={order.status === 'concluida_entregue'}
            className={`px-4 py-1.5 rounded text-sm font-medium transition-colors ${
              deliveryPersonType === 'outro'
                ? 'bg-[#C1272D] text-white'
                : 'bg-muted text-muted-foreground border border-border/50 hover:bg-muted/80'
            }`}
          >
            Outra pessoa
          </button>
        </div>

        {deliveryPersonType === 'outro' && (
          <div className="space-y-2">
            {terceiroCadastrado && (
              <div className="text-xs text-muted-foreground bg-muted/30 border border-border/30 rounded p-2 flex items-center justify-between">
                <span>{terceiroCadastrado.nome} | {terceiroCadastrado.tel} | {terceiroCadastrado.cpf}</span>
                <button
                  type="button"
                  className="text-xs text-[#C1272D] hover:underline ml-2 whitespace-nowrap"
                  onClick={() => {
                    setDeliveryPersonName(terceiroCadastrado.nome);
                    setDeliveryPersonPhone(terceiroCadastrado.tel);
                    setDeliveryPersonCpf(terceiroCadastrado.cpf);
                  }}
                  disabled={order.status === 'concluida_entregue'}
                >
                  Usar estes dados
                </button>
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Nome *</Label>
                <Input
                  value={deliveryPersonName}
                  onChange={(e) => setDeliveryPersonName(e.target.value)}
                  placeholder="Nome completo"
                  className="h-8 text-sm"
                  disabled={order.status === 'concluida_entregue'}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Telefone *</Label>
                <Input
                  value={deliveryPersonPhone}
                  onChange={(e) => setDeliveryPersonPhone(e.target.value)}
                  placeholder="(xx) xxxxx-xxxx"
                  className="h-8 text-sm"
                  disabled={order.status === 'concluida_entregue'}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">CPF *</Label>
                <Input
                  value={deliveryPersonCpf}
                  onChange={(e) => setDeliveryPersonCpf(e.target.value)}
                  placeholder="000.000.000-00"
                  className="h-8 text-sm"
                  disabled={order.status === 'concluida_entregue'}
                />
              </div>
            </div>
          </div>
        )}

        <Button
          size="sm"
          onClick={handleSaveDeliveryPerson}
          disabled={order.status === 'concluida_entregue'}
          className="w-full bg-[#C1272D] hover:bg-[#a01f24] text-white"
        >
          Salvar quem retirou
        </Button>
      </div>

      <div className="rounded-lg border border-border/50 p-3 bg-muted/20">
        <div className="flex items-start gap-3">
          <Checkbox
            id="delivery-terms-checkbox"
            checked={deliveryTermsAccepted}
            onCheckedChange={handleDeliveryTermsChange}
            className="mt-1"
            disabled={order.status === 'concluida_entregue'}
          />
          <label htmlFor="delivery-terms-checkbox" className="text-sm text-foreground leading-relaxed cursor-pointer">
            {storeSettings?.delivery_terms_text || DEFAULT_DELIVERY_TERMS_TEXT}
          </label>
        </div>
      </div>

      <label className="text-sm font-medium text-foreground">Assinatura do Cliente (Entrega)</label>
      {showDeliverySignature && order.status !== 'concluida_entregue' ? (
        <SignaturePad
          onSave={handleDeliverySignatureSave}
          initialValue={deliverySignatureData || firstDeliverySignatureData}
        />
      ) : deliverySignatureData ? (
        <>
          <div className="rounded-lg border border-border overflow-hidden bg-white">
            <img
              src={deliverySignatureData || firstDeliverySignatureData}
              alt="Assinatura de entrega do cliente"
              className="w-full h-32 object-contain"
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowDeliverySignature(true)}
            className="w-full"
            disabled={order.status === 'concluida_entregue'}
          >
            Nova Assinatura de Entrega
          </Button>
        </>
      ) : (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (!deliveryTermsAccepted) {
              toast.error('Por favor, confirme que leu e concorda com o termo de entrega do veículo antes de coletar a assinatura.');
              return;
            }
            setShowDeliverySignature(true);
          }}
          disabled={order.status === 'concluida_entregue'}
          className="w-full"
        >
          Coletar Assinatura de Entrega
        </Button>
      )}
    </div>
  );
};

  return (
    <>
      <div className="pb-24">
        <div ref={printRef} className="space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button 
            variant="ghost" 
            size="icon" 
            onClick={onBack}
            className="h-9 w-9"
          >
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <div>
            <h2 className="text-xl font-semibold text-foreground">{order.client_name}</h2>
            <p className="text-xs text-muted-foreground">
              Criada {formatDistanceToNow(new Date(order.created_at), { addSuffix: true, locale: ptBR })}
            </p>
          </div>
        </div>
        
        {isAdmin && (
          <div className="flex items-center gap-2">
            <Button 
              variant="ghost" 
              size="icon" 
              onClick={handleDownloadPDF}
              className="h-9 w-9 text-primary hover:text-primary"
              title="Baixar PDF da Ordem de Serviço completa"
            >
              <Download className="h-5 w-5" />
            </Button>
            {podeExcluirOS && <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="ghost" size="icon" className="h-9 w-9 text-destructive hover:text-destructive">
                  <Trash2 className="h-5 w-5" />
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Excluir ordem de serviço?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Esta ação não pode ser desfeita. A ordem de serviço será permanentemente excluída.
                    Se a OS já recebeu pagamento, estorne os pagamentos antes (fica registrado no caixa).
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancelar</AlertDialogCancel>
                  <AlertDialogAction onClick={onDelete} className="border-2 border-destructive bg-transparent text-destructive hover:bg-destructive/10">
                    Excluir
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>}
          </div>
        )}
        </div>

      {/* Status + Mecânico */}
      <Card className="card-elevated">
        <CardContent className="p-4 space-y-3">
          {/* ...existing code... */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium text-foreground whitespace-nowrap">Etapa</span>
              <div className="flex items-center gap-2">
                <SeloPago os={order} />
                <span className={cn('rounded-full border px-2.5 py-1 text-xs font-semibold', ETAPAS[etapa].fundo, ETAPAS[etapa].cor)}>
                  {ETAPAS[etapa].nome}
                </span>
                {order.status !== 'concluida_entregue' && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="sm" className="h-8 px-2 text-xs text-muted-foreground" disabled={isUpdating || mexendoEtapa === order.id}>
                        Mudar etapa…
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {(['fila', 'servico', 'peca', 'pronta'] as Exclude<Etapa, 'entregue'>[]).filter((e) => e !== etapa).map((e) => (
                        <DropdownMenuItem key={e} onClick={() => { void executarEtapa(order, e); }}>{ETAPAS[e].nome}</DropdownMenuItem>
                      ))}
                      <DropdownMenuItem onClick={podeAbrirEntrega ? abrirEntrega : marcarEntregue}>Concluída e Entregue</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            </div>
            {order.status !== 'concluida_entregue' && (acoesDa(etapa).length > 0 || etapa === 'pronta') && (
              <div className="flex gap-2">
                {acoesDa(etapa).map((a, i) => (
                  <Button key={a.destino} disabled={isUpdating || mexendoEtapa === order.id} onClick={() => { void executarEtapa(order, a.destino); }}
                    variant={i === 0 ? 'default' : 'outline'} className={cn('h-11 flex-1', i > 0 && 'flex-none px-4')}>
                    {a.rotulo}
                  </Button>
                ))}
                {etapa === 'pronta' && (
                  <Button className="h-11 flex-1" disabled={isUpdating} onClick={abrirEntrega}>
                    Entregar e receber
                  </Button>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-medium text-foreground whitespace-nowrap">Mecânico</span>
            <Select
              value={order.mechanic_id || 'none'}
              onValueChange={(value) => {
                const ev = new CustomEvent('order:updateMechanic', { detail: { id: order.id, mechanic_id: value === 'none' ? null : value } });
                window.dispatchEvent(ev);
              }}
              disabled={order.status === 'concluida_entregue'}
            >
              <SelectTrigger className="w-[160px] h-8 text-sm" disabled={order.status === 'concluida_entregue'}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Sem mecânico</SelectItem>
                {mechanics.filter(m => m.active).map(m => (
                  <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-medium text-foreground whitespace-nowrap">Criador O.S</span>
            <span className="text-sm">
              {(() => {
                const atendente = teamMembers.find(tm => tm.id === order.atendimento_id);
                if (!atendente) return 'Não definido';
                if (atendente.name === 'Matheus') {
                  return <span className="text-red-500">{atendente.name}</span>;
                }
                return atendente.name;
              })()}
            </span>
          </div>
          
          {/* Data de Saída */}
          {order.entry_date && (
            <div className="flex flex-col gap-2 pt-2 border-t">
              <span className="text-sm font-medium text-foreground">📅 Data de Entrada</span>
              <span className="text-sm text-muted-foreground">{formatDateDisplay(order.entry_date)}</span>
            </div>
          )}
          {(order.status === 'concluida' || order.status === 'concluida_entregue') && (
            <div className="flex flex-col gap-2 pt-2">
              <Label className="text-sm font-medium">📅 Data de Conclusão</Label>
              {showExitDateEditor ? (
                <div className="flex items-center gap-2">
                  <Input
                    type="date"
                    value={exitDate}
                    onChange={(e) => {
                      const dateStr = e.target.value;
                      setExitDate(dateStr);
                      dispatchExitDateUpdate(dateStr);
                    }}
                    className="h-8 text-sm"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setShowExitDateEditor(false)}
                  >
                    Fechar
                  </Button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-muted-foreground">
                    {order.exit_date ? formatDateDisplay(order.exit_date) : 'Não definida'}
                  </span>
                </div>
              )}
            </div>
          )}

          {order.status === 'concluida_entregue' && (
            <div className="flex flex-col gap-2 pt-2">
              <Label className="text-sm font-medium">📅 Data de Entrega</Label>
              <span className="text-sm text-muted-foreground">
                {order.exit_date ? formatDateDisplay(order.exit_date) : 'Não definida'}
              </span>
              {/* Reabrir OS entregue: só em Configurações → Ferramentas, colando este ID */}
              <span className="text-center text-xs text-neutral-400 tracking-wider mt-2">ID da OS: {order.id}</span>
            </div>
          )}

        </CardContent>
              {/* Rodapé com ID da OS removido para evitar duplicidade */}
      </Card>

      {/* Quadro da Oficina — Card próprio, visível logo após status */}
      {order.status !== 'concluida_entregue' && (
        <Card className="card-elevated border-primary/20">
          <CardContent className="p-4 space-y-3">
            <span className="text-sm font-semibold text-foreground flex items-center gap-2">
              🔧 Oficina
            </span>

            {/* Previsão de Entrega */}
            <div className="flex items-center justify-between gap-3">
              <Label className="text-sm font-medium text-foreground whitespace-nowrap">📅 Previsão de entrega</Label>
              <Input
                type="date"
                value={previsaoEntrega}
                onChange={(e) => setPrevisaoEntrega(e.target.value)}
                onBlur={() => {
                  onUpdateOrder?.({
                    id: order.id,
                    previsao_entrega: previsaoEntrega || null,
                  });
                }}
                className="h-8 text-sm w-[160px]"
              />
            </div>

          </CardContent>
        </Card>
      )}

      {/* ID da OS movido para dentro da caixa de datas - duplicidade removida */}

      {isExpress && (
        <Card className="card-elevated">
          <CardContent className="p-4 space-y-4">
            <div>
              <h3 className="font-medium text-foreground">Ordem de Serviço completa</h3>
              <p className="text-xs text-muted-foreground">Preencha os dados restantes e remova o selo Express.</p>
            </div>

            <Button
              type="button"
              variant="outline"
              onClick={() => setShowCompleteForm((prev) => !prev)}
            >
              {showCompleteForm ? 'Ocultar formulário' : 'Preencher dados da OS completa'}
            </Button>

            {showCompleteForm && (
              <>
            <div className="space-y-3">
              <h4 className="text-sm font-semibold">Cliente</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label>Nome</Label>
                  <Input value={expressClientName} onChange={(e) => setExpressClientName(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>CPF</Label>
                  <Input value={expressClientCpf} onChange={(e) => setExpressClientCpf(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Telefone</Label>
                  <Input value={expressPhone} onChange={(e) => setExpressPhone(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Apelido</Label>
                  <Input value={expressClientApelido} onChange={(e) => setExpressClientApelido(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Instagram</Label>
                  <Input value={expressClientInstagram} onChange={(e) => setExpressClientInstagram(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Data de nascimento</Label>
                  <Input type="date" value={expressClientBirthDate} onChange={(e) => setExpressClientBirthDate(e.target.value)} className="bg-muted/50 border-border/50 text-foreground" />
                </div>
              </div>
              <div className="space-y-2">
                <Label>Endereço</Label>
                <Input value={expressAddress} onChange={(e) => setExpressAddress(e.target.value)} />
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  id="express-autoriza-instagram"
                  checked={expressClientAutorizaInstagram}
                  onCheckedChange={(checked) => setExpressClientAutorizaInstagram(checked)}
                />
                <Label htmlFor="express-autoriza-instagram" className="text-sm">
                  Autoriza Instagram
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  id="express-autoriza-lembretes"
                  checked={expressClientAutorizaLembretes}
                  onCheckedChange={(checked) => setExpressClientAutorizaLembretes(checked)}
                />
                <Label htmlFor="express-autoriza-lembretes" className="text-sm">
                  Autoriza Lembretes
                </Label>
              </div>
            </div>

            <div className="space-y-3">
              <h4 className="text-sm font-semibold">{VEHICLE_CAP}</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label>Placa</Label>
                  <Input value={expressMotoPlaca} onChange={(e) => setExpressMotoPlaca(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Marca</Label>
                  <Input value={expressMotoMarca} onChange={(e) => setExpressMotoMarca(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Modelo</Label>
                  <Input value={expressMotoModelo} onChange={(e) => setExpressMotoModelo(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Ano</Label>
                  <Input value={expressMotoAno} onChange={(e) => setExpressMotoAno(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label>Cor</Label>
                  <Input value={expressMotoCor} onChange={(e) => setExpressMotoCor(e.target.value)} />
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <Label>Data de Entrada</Label>
              <Input
                type="date"
                value={expressEntryDate}
                onChange={(e) => setExpressEntryDate(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              <Label>O que fazer n{VEHICLE_CAP === 'Moto' ? 'a moto' : 'o ' + VEHICLE_CAP.toLowerCase()}?</Label>
              <Textarea
                value={expressDescription}
                onChange={(e) => setExpressDescription(e.target.value)}
                placeholder="Descreva o serviço"
                rows={4}
              />
            </div>

            <div className="space-y-2">
              <Label>Quem vai pegar {VEHICLE_CAP === 'Moto' ? 'a moto' : 'o ' + VEHICLE_CAP.toLowerCase()}?</Label>
              <Select value={expressQuemPega} onValueChange={(v) => setExpressQuemPega(v as 'cliente' | 'outro')}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cliente">Cliente</SelectItem>
                  <SelectItem value="outro">Outra pessoa</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {expressQuemPega === 'outro' && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="space-y-2">
                  <Label>Nome</Label>
                  <Input
                    value={expressNomeRetirada}
                    onChange={(e) => setExpressNomeRetirada(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Telefone</Label>
                  <Input
                    value={expressTelefoneRetirada}
                    onChange={(e) => setExpressTelefoneRetirada(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label>CPF</Label>
                  <Input
                    value={expressCpfRetirada}
                    onChange={(e) => setExpressCpfRetirada(e.target.value)}
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>Telefone</Label>
                <Input
                  value={expressPhone}
                  onChange={(e) => setExpressPhone(e.target.value)}
                  placeholder="(xx) xxxxx-xxxx"
                />
              </div>
              <div className="space-y-2">
                <Label>Endereço</Label>
                <Input
                  value={expressAddress}
                  onChange={(e) => setExpressAddress(e.target.value)}
                  placeholder="Rua, número, bairro"
                />
              </div>
            </div>

            <Button
              type="button"
              onClick={() => {
                if (!onUpdateOrder) return;
                const cleanCpf = (value: string) => value.replace(/\D/g, '');
                const cleanPhone = (value: string) => value.replace(/\D/g, '');
                const cleanPlate = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
                const retiradaInfo = expressQuemPega === 'cliente'
                  ? 'Cliente'
                  : `Outra pessoa - Nome: ${expressNomeRetirada || 'Não informado'} | Tel: ${expressTelefoneRetirada || 'Não informado'} | CPF: ${expressCpfRetirada || 'Não informado'}`;
                const nextDescription = `${expressDescription.trim() || 'Sem descrição'}\n\nRetirada: ${retiradaInfo}`;
                const equipmentParts = [expressMotoMarca, expressMotoModelo, expressMotoAno, expressMotoCor].filter(Boolean).join(' ').trim();
                const equipment = expressMotoPlaca ? `${equipmentParts} (${cleanPlate(expressMotoPlaca)})`.trim() : equipmentParts;

                if (order.client_id) {
                  updateClientById(order.client_id, {
                    name: expressClientName.trim(),
                    cpf: cleanCpf(expressClientCpf),
                    phone: cleanPhone(expressPhone),
                    apelido: expressClientApelido.trim() || null,
                    instagram: expressClientInstagram.trim() || null,
                    autoriza_instagram: !!expressClientAutorizaInstagram,
                    autoriza_lembretes: !!expressClientAutorizaLembretes,
                    birth_date: expressClientBirthDate || null,
                    endereco: expressAddress.trim() || null,
                  });
                }

                if (order.motorcycle_id) {
                  updateMotorcycleById(order.motorcycle_id, {
                    placa: cleanPlate(expressMotoPlaca),
                    marca: expressMotoMarca.trim(),
                    modelo: expressMotoModelo.trim(),
                    ano: expressMotoAno ? parseInt(expressMotoAno, 10) : null,
                    cor: expressMotoCor.trim() || null,
                  });
                }

                onUpdateOrder({
                  id: order.id,
                  atendimento_id: expressAtendimentoId || null,
                  problem_description: nextDescription,
                  client_name: expressClientName.trim(),
                  client_cpf: cleanCpf(expressClientCpf),
                  client_phone: cleanPhone(expressPhone),
                  client_address: expressAddress.trim(),
                  client_apelido: expressClientApelido.trim() || '',
                  client_instagram: expressClientInstagram.trim() || '',
                  autoriza_instagram: !!expressClientAutorizaInstagram,
                  autoriza_lembretes: !!expressClientAutorizaLembretes,
                  client_birth_date: expressClientBirthDate || null,
                  equipment: equipment || order.equipment,
                  entry_date: toNoonISOString(expressEntryDate),
                });
              }}
            >
              Salvar e remover Express
            </Button>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* Client Info */}
      <Card className="card-elevated">
        <CardContent className="p-4 space-y-3">
          {/* Cliente com fiado atrasado: continua sendo atendido, só o aviso */}
          <AvisoFiadoCliente clientId={order.client_id} />
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-medium text-foreground">Informações do Cliente</h3>
            {/* Botão de alternância para visualizar detalhes do cliente */}
            <Button
              type="button"
              variant="ghost"
              className="h-8 w-8"
              onClick={() => setShowFullClient(v => !v)}
            >
              {showFullClient ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </Button>
          </div>
          
          <div className="flex items-start gap-3">
            <User className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <div>
              <p className="text-sm font-medium text-foreground">{order.client_name}</p>
            </div>
          </div>

          {order.client_apelido && (
            <div className="flex items-start gap-3">
              <UserCheck className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
              <p className="text-sm text-foreground">Apelido: {order.client_apelido}</p>
            </div>
          )}

          {showFullClient && order.client_cpf && (order.client_cpf.replace(/\D/g, '').length === 11) && (
            <div className="flex items-start gap-3">
              <FileText className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
              <p className="text-sm text-foreground">CPF: {order.client_cpf}</p>
            </div>
          )}

          {/* Campo CPF para Express — visível independente de valor pendente */}
          {isExpress && !showCompleteForm && (
            <div className="flex items-start gap-3">
              <FileText className="h-4 w-4 text-amber-500 mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                {asaasCpf && asaasCpf.replace(/\D/g, '').length === 11 ? (
                  <div className="flex items-center gap-2">
                    <p className="text-sm text-foreground">CPF: {asaasCpf}</p>
                    <button type="button" onClick={() => setAsaasCpf('')} className="text-xs text-muted-foreground underline">editar</button>
                  </div>
                ) : (
                  <input
                    type="text"
                    placeholder="CPF do cliente (necessário para PIX/Boleto)"
                    value={asaasCpf}
                    onChange={e => setAsaasCpf(e.target.value)}
                    className="w-full h-8 text-xs rounded border border-amber-500/50 bg-background px-2 placeholder:text-muted-foreground/60"
                    maxLength={14}
                  />
                )}
              </div>
            </div>
          )}
          
          <div className="flex items-start gap-3">
            <Phone className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <div className="flex-1">
              {!isEditingPhone ? (
                <div className="flex items-center gap-2">
                  <a
                    href={`tel:${order.client_phone}`}
                    className="text-sm text-primary hover:underline"
                  >
                    {order.client_phone}
                  </a>
                  <button
                    type="button"
                    onClick={() => setIsEditingPhone(true)}
                    className="text-xs text-muted-foreground underline"
                  >
                    editar
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <Input
                    value={editedPhone}
                    onChange={(e) => setEditedPhone(e.target.value)}
                    placeholder="(xx) xxxxx-xxxx"
                    className="h-8 text-sm"
                    autoFocus
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2 text-green-600 hover:text-green-700"
                    onClick={handleSavePhone}
                    disabled={isUpdating}
                  >
                    <Save className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2"
                    onClick={handleCancelEditPhone}
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </div>
          </div>

          {showFullClient && (
            <div className="flex items-start gap-3">
              <MapPin className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
              <p className="text-sm text-foreground">{order.client_address}</p>
            </div>
          )}

          {showFullClient && order.client_instagram && (
            <div className="flex items-start gap-3">
              <MessageCircle className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
              <p className="text-sm text-foreground">Instagram: {order.client_instagram}</p>
            </div>
          )}

          {showFullClient && order.client_birth_date && (
            <div className="flex items-start gap-3">
              <Calendar className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
              <p className="text-sm text-foreground">Nascimento: {formatDateDisplay(order.client_birth_date)}</p>
            </div>
          )}

          {showFullClient && order.equipment && (
            <div className="flex items-start gap-3">
              <Wrench className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
              <p className="text-sm text-foreground">{VEHICLE_CAP}: {order.equipment}</p>
            </div>
          )}

          <div className="border-t pt-3 space-y-2">
            <div className="flex items-center gap-2">
              <Checkbox
                id="cliente-autoriza-instagram"
                checked={autorizaInstagram}
                onCheckedChange={(checked) => {
                  if (!order.client_id) return;
                  const novoValor = checked === true;
                  setAutorizaInstagram(novoValor);
                  updateClientById(order.client_id, { autoriza_instagram: novoValor });
                  // Notificar o pai para atualizar o order
                  if (onUpdateOrder) {
                    onUpdateOrder({ id: order.id, autoriza_instagram: novoValor });
                  }
                }}
              />
              <Label htmlFor="cliente-autoriza-instagram" className="text-sm font-normal cursor-pointer">
                Autoriza Instagram
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="cliente-autoriza-lembretes"
                checked={autorizaLembretes}
                onCheckedChange={(checked) => {
                  if (!order.client_id) return;
                  const novoValor = checked === true;
                  setAutorizaLembretes(novoValor);
                  updateClientById(order.client_id, { autoriza_lembretes: novoValor });
                  // Notificar o pai para atualizar o order
                  if (onUpdateOrder) {
                    onUpdateOrder({ id: order.id, autoriza_lembretes: novoValor });
                  }
                }}
              />
              <Label htmlFor="cliente-autoriza-lembretes" className="text-sm font-normal cursor-pointer">
                Autoriza Lembretes de Manutenção
              </Label>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Equipment Info */}
      <Card className="card-elevated">
        <CardContent className="p-4 space-y-3">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-medium text-foreground">Detalhes do Serviço</h3>
            <Button
              variant="outline"
              size="sm"
              title="Imprime só o equipamento e o serviço a fazer — não é a Ordem de Serviço completa"
              onClick={() => {
                if (!signatureData) {
                  toast.error('É necessário coletar a assinatura do cliente antes de imprimir.');
                  return;
                }
                const retiradaInfo = order.problem_description?.match(/Retirada: (.+?)(?:\n|$)/)?.[1] || 'Cliente';
                const usar = usarAutorizacao && retiradaInfo !== 'Cliente';
                const printContent = `
                  <html>
                    <head>
                      <title>Detalhes do Serviço</title>
                      <style>
                        body { font-family: Arial, sans-serif; padding: 20px; }
                        h1 { color: #1e40af; border-bottom: 2px solid #1e40af; padding-bottom: 10px; }
                        .section { margin: 20px 0; }
                        .label { font-weight: bold; color: #666; font-size: 12px; }
                        .value { margin-top: 5px; font-size: 14px; }
                        .warn { background: #fee2e2; padding: 12px; border-radius: 8px; }
                      </style>
                    </head>
                    <body>
                      <h1>Detalhes do Serviço</h1>
                      <div class="section">
                        <div class="label">${VEHICLE_CAP.toUpperCase()}</div>
                        <div class="value">${order.equipment}</div>
                      </div>
                      <div class="section">
                        <div class="label">O que fazer n${VEHICLE_CAP === 'Moto' ? 'a moto' : 'o ' + VEHICLE_CAP.toLowerCase()}?</div>
                        <div class="value">${order.problem_description?.split('\n\nRetirada:')[0] || order.problem_description}</div>
                      </div>
                    </body>
                  </html>
                `;
                const printWindow = window.open('', '', 'width=800,height=600');
                if (printWindow) {
                  printWindow.document.write(printContent);
                  printWindow.document.close();
                  printWindow.focus();
                  printWindow.print();
                  printWindow.close();
                }
              }}
            >
              <Printer className="h-4 w-4 mr-2" />
              Imprimir Ficha de Serviço
            </Button>
          </div>
          
          <div className="flex items-start gap-3">
            <Wrench className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <div>
              <p className="text-xs text-muted-foreground">{VEHICLE_CAP.toUpperCase()}</p>
              <p className="text-sm text-foreground">{order.equipment}</p>
            </div>
          </div>
          
          <div className="flex items-start gap-3">
            <FileText className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <div className="flex-1">
              <div className="flex items-center justify-between mb-1">
                <p className="text-xs text-muted-foreground">O que fazer n{VEHICLE_CAP === 'Moto' ? 'a moto' : 'o ' + VEHICLE_CAP.toLowerCase()}?</p>
                {!isEditingServicesTodo ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2"
                    onClick={() => setIsEditingServicesTodo(true)}
                    disabled={order.status === 'concluida_entregue'}
                  >
                    <Edit2 className="h-3.5 w-3.5 mr-1" />
                    Editar
                  </Button>
                ) : (
                  <div className="flex gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-green-600 hover:text-green-700"
                      onClick={handleSaveServicesTodo}
                      disabled={isUpdating || order.status === 'concluida_entregue'}
                    >
                      {isUpdating ? (
                        <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5 mr-1" />
                      )}
                      Salvar
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2"
                      onClick={handleCancelEditServicesTodo}
                    >
                      <X className="h-3.5 w-3.5 mr-1" />
                      Cancelar
                    </Button>
                  </div>
                )}
              </div>
              {isEditingServicesTodo ? (
                <Textarea
                  value={editedServicesTodo}
                  onChange={(e) => setEditedServicesTodo(e.target.value)}
                  placeholder={`Descreva o que fazer n${VEHICLE_CAP === 'Moto' ? 'a moto' : 'o ' + VEHICLE_CAP.toLowerCase()}`}
                  rows={4}
                  className="mt-2"
                />
              ) : (
                <p className="text-sm text-foreground">{order.problem_description?.split('\n\nRetirada:')[0] || order.problem_description}</p>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Tabs for Checklist */}
      <Card className="card-elevated">
        <CardContent className="p-0">
          <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as 'checklist' | 'materiais')} className="w-full">
            <TabsList className="w-full rounded-none border-b bg-transparent p-0">
              {!isExpress || showCompleteForm ? (
                <TabsTrigger value="checklist" className="flex-1 rounded-none border-b-2 border-transparent data-[state=active]:border-blue-600 data-[state=active]:bg-transparent">
                  Checklist
                </TabsTrigger>
              ) : null}
              <TabsTrigger
                value="materiais"
                className="flex-1 rounded-none border-b-2 border-transparent data-[state=active]:border-blue-600 data-[state=active]:bg-transparent"
                disabled={!signatureData}
                style={!signatureData ? { opacity: 0.5, cursor: 'not-allowed' } : {}}
                title={!signatureData ? 'Só libera após assinatura de inspeção do veículo' : ''}
              >
                Peças e Serviços
              </TabsTrigger>
            </TabsList>

            {!isExpress || showCompleteForm ? (
              <TabsContent value="checklist" className="p-4">
                {order.checklist_items && (
                  <Checklist
                    items={order.checklist_items}
                    onItemToggle={onChecklistItemToggle}
                    onRatingChange={onChecklistItemRating}
                    onObservationsChange={onChecklistItemObservations}
                    disabled={order.status === 'concluida_entregue'}
                    orderId={order.id}
                  />
                )}
                {!isExpress && renderSignatureSection()}
              </TabsContent>
            ) : null}

            <TabsContent value="materiais" className="p-4">
              {!signatureData && (
                <div className="text-center py-4">
                  <Button className="w-full" disabled>
                    Só libera após assinatura de inspeção do veículo
                  </Button>
                </div>
              )}
              <MaterialsNote
                materiais={order.materials || []}
                mecanicos={mechanics}
                inventoryProducts={inventoryProducts}
                onAddMaterial={onAddMaterial}
                onRemoveMaterial={onRemoveMaterial}
                onUpdateMaterial={onUpdateMaterial}
                clientId={order.client_id}
                orderId={order.id}
                disabled={order.status === 'concluida_entregue'}
                loadingAdd={isUpdating}
                loadingUpdate={isUpdating}
                loadingDelete={isUpdating}
              />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      

      {/* Pagamentos */}
      {canAccessPayments !== false && (
        <Card className="card-elevated">
          <CardContent className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="font-medium text-foreground">Pagamentos</h3>
              <p className="text-xs text-muted-foreground">Controle de recebimento e formas de pagamento</p>
            </div>
            <div className="text-right text-sm">
              <p>Total OS</p>
              <p className="font-semibold">R$ {totalOS.toFixed(2)}</p>
              <p className="mt-1 text-emerald-500">Recebido: R$ {totalPaid.toFixed(2)}</p>
              <p className="mt-1 text-xs text-muted-foreground">Recebido por: {receivers || 'Não informado'}</p>
              <p className="mt-1 text-[#C1272D]">Desconto: R$ {totalDiscount.toFixed(2)}</p>
              <p className={`mt-1 font-semibold ${pending > 0 ? 'text-[#C1272D]' : 'text-muted-foreground'}`}>Pendente: R$ {pending.toFixed(2)}</p>
            </div>
          </div>

          <div className="space-y-2">
            {(order.payments || []).length === 0 && fiadosDaOS.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhum pagamento registrado.</p>
            ) : (
              <div className="space-y-2">
                {order.payments?.map((p) => (
                  <div key={p.id} className="flex items-center justify-between text-sm">
                    <div>
                      <p className="font-medium">R$ {Number(p.amount || 0).toFixed(2)} <span className="text-muted-foreground">• {methodOptions.find(m => m.value === p.method)?.label || p.method}</span></p>
                      <p className="text-xs text-muted-foreground">Recebido por: {p.finalized_by_staff_id ? (teamMembers.find(m => m.id === p.finalized_by_staff_id)?.name || 'Colaborador removido') : 'Não informado'}</p>
                      {(p.discount_amount || 0) > 0 ? <p className="text-xs text-[#C1272D]">Desconto: R$ {Number(p.discount_amount || 0).toFixed(2)}</p> : null}
                      {p.notes ? <p className="text-xs text-muted-foreground">Obs: {p.notes}</p> : null}
                    </div>
                    {onDeletePayment && podeEstornar && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 px-2 text-xs text-muted-foreground"
                        onClick={async () => {
                          const motivo = await pedirMotivoEstorno(`o pagamento de R$ ${Number(p.amount || 0).toFixed(2)}`);
                          if (motivo) onDeletePayment(p.id, motivo);
                        }}
                        disabled={isDeletingPayment || order.status === 'concluida_entregue'}
                      >
                        <Undo2 className="h-4 w-4 mr-1" /> Estornar
                      </Button>
                    )}
                  </div>
                ))}
                {fiadosDaOS.map((f) => (
                  <div key={f.id} className="text-sm">
                    <p className="font-medium">R$ {Number(f.original_amount || 0).toFixed(2)} <span className="text-muted-foreground">• Fiado{f.status === 'pago' ? ' (quitado)' : ''}</span></p>
                    <p className="text-xs text-muted-foreground">Lançado por: {f.criado_por && f.criado_por !== 'sistema' ? f.criado_por : 'Não informado'} · {new Date(f.created_at).toLocaleDateString('pt-BR')}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {onAddPayment && (
            <div className="space-y-3 pt-2 border-t border-border/30">
              {/* Quem vai finalizar o pagamento */}
              <div className="p-3 glass-card-elevated border border-border/50 rounded-lg">
                <Label className="text-sm font-semibold text-foreground">💰 Quem vai finalizar o pagamento?</Label>
                <Select value={paymentForm.finalized_by_staff_id || ''} onValueChange={(v) => setPaymentForm((prev) => ({ ...prev, finalized_by_staff_id: v }))} disabled={order.status === 'concluida_entregue'}>
                  <SelectTrigger className="h-9 mt-2 bg-muted/50 border-border/50" disabled={order.status === 'concluida_entregue'}>
                    <SelectValue placeholder="Selecione o responsável" />
                  </SelectTrigger>
                  <SelectContent>
                    {teamMembers.map((member) => (
                      <SelectItem key={member.id} value={member.id}>
                        {member.name} - {member.role === 'balconista' ? 'Balconista' : 'Outro'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Aviso quando pagamento bloqueado */}
              {order.status !== 'concluida_entregue' && (!order.mechanic_id || !paymentForm.finalized_by_staff_id) && (
                <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-orange-500/10 border border-orange-500/30 text-orange-400 text-xs">
                  <span className="mt-0.5">⚠️</span>
                  <span>
                    Para registrar o pagamento, selecione:
                    {!order.mechanic_id && <strong> o Mecânico</strong>}
                    {!order.mechanic_id && !paymentForm.finalized_by_staff_id && ' e'}
                    {!paymentForm.finalized_by_staff_id && <strong> quem está recebendo</strong>}
                  </span>
                </div>
              )}

              {/* Formulário de pagamento */}
              <div className="grid grid-cols-1 sm:grid-cols-7 gap-2">
                {(() => {
                  const pb = order.status === 'concluida_entregue' || !paymentForm.finalized_by_staff_id || !order.mechanic_id;
                  return (<>
                  <Input placeholder="Valor (sem tirar o desconto)" title="Valor cheio, sem tirar o desconto. O desconto vai no campo ao lado; no caixa entra valor − desconto." value={paymentForm.amount} onChange={(e) => setPaymentForm((prev) => ({ ...prev, amount: e.target.value }))} className="h-9 sm:col-span-2" type="number" min="0" step="0.01" disabled={pb} />
                  {podeDesconto && <Input placeholder="Desconto (R$)" value={paymentForm.discount_amount} onChange={(e) => setPaymentForm((prev) => ({ ...prev, discount_amount: e.target.value }))} className="h-9" type="number" min="0" step="0.01" disabled={pb} />}
                  <Select
                    value={paymentForm.method}
                    onValueChange={(v) => {
                      if (v === 'asaas') { setShowAsaasSection(true); return; }
                      setPaymentForm((prev) => ({ ...prev, method: v as PaymentMethod }));
                    }}
                    disabled={pb}
                  >
                    <SelectTrigger className="h-9 sm:col-span-2" disabled={pb}><SelectValue placeholder="Forma" /></SelectTrigger>
                    <SelectContent>
                      {methodOptions.map((opt) => (<SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>))}
                      {pending > 0 && (
                        <SelectItem value="asaas" className="text-sky-600 dark:text-sky-500 font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            <Link className="h-3.5 w-3.5" /> Cobrar Online
                          </span>
                        </SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                  {paymentForm.method === 'cartao' && (
                    <Select value={String(parcelasCartao)} onValueChange={(v) => setParcelasCartao(Number(v))} disabled={pb}>
                      <SelectTrigger className="h-9" title="Parcelas (crédito)"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                          <SelectItem key={n} value={String(n)}>{n === 1 ? 'À vista' : `${n}x`}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  <Input placeholder="Obs." value={paymentForm.notes} onChange={(e) => setPaymentForm((prev) => ({ ...prev, notes: e.target.value }))} className="h-9" disabled={pb} />
                  <Button className="h-9" onClick={paymentForm.method === 'fiado' ? () => setShowFiadoDialog(true) : handleAddPayment} disabled={pb || (paymentForm.method !== 'fiado' && (isCreatingPayment || !paymentForm.amount))}>
                    {paymentForm.method === 'fiado' ? 'Registrar' : 'Adicionar'}
                  </Button>
                  </>);
                })()}
              </div>
              {(() => {
                // Conferência na hora: o que entra no caixa e se passou do que falta
                const valor = parseFloat(paymentForm.amount || '') || 0;
                const desc = parseFloat(paymentForm.discount_amount || '0') || 0;
                if (!valor || paymentForm.method === 'fiado') return null;
                const conf = conferirPagamento(valor, desc, pending);
                return (
                  <div className={`rounded-md px-2.5 py-1.5 text-xs ${conf.passou || conf.descontoDemais ? 'bg-amber-500/15 text-amber-600' : 'bg-muted/40 text-muted-foreground'}`}>
                    {textoConferencia(conf, desc, pending)}
                    {conf.passou && <span className="block font-medium">⚠️ O valor passa do que falta na OS.</span>}
                  </div>
                );
              })()}

              {/* ── Cobrar Online (Asaas, abre ao escolher a opção acima) ── */}
              {showAsaasSection && pending > 0 && (
                <div className="rounded-lg border border-sky-200 dark:border-sky-800/60 bg-sky-50/60 dark:bg-sky-950/20 px-3 py-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-sm font-semibold text-sky-700 dark:text-sky-400">
                      <Link className="h-4 w-4" />
                      Cobrar Online
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAsaasSection(false)}
                      className="text-xs text-sky-600/70 dark:text-sky-400/70 hover:underline"
                    >
                      Fechar
                    </button>
                  </div>
                  {(() => {
                    const cpfValid = asaasCpf.replace(/\D/g, '').length === 11;
                    if (cpfValid) return null;
                    return (
                      <p className="text-xs text-amber-600 font-medium">
                        ⚠ Informe o CPF do cliente pra liberar PIX e Boleto.
                        {isExpress && !showCompleteForm ? ' Preencha no card do cliente acima.' : ' Cadastre o CPF no Express.'}
                      </p>
                    );
                  })()}
                  <div className="flex items-center gap-2">
                    <label className="text-xs text-muted-foreground whitespace-nowrap">Valor (R$)</label>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      placeholder={pending.toFixed(2)}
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
                      className="h-9 gap-1.5"
                      disabled={asaasLoading || !paymentForm.finalized_by_staff_id || asaasCpf.replace(/\D/g, '').length !== 11}
                      title={asaasCpf.replace(/\D/g, '').length !== 11 ? 'Informe o CPF do cliente para cobrar via PIX' : undefined}
                      onClick={() => handleCobrarAsaas('PIX')}
                    >
                      {asaasLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link className="h-4 w-4" />} PIX
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 gap-1.5"
                      disabled={asaasLoading || !paymentForm.finalized_by_staff_id || asaasCpf.replace(/\D/g, '').length !== 11}
                      title={asaasCpf.replace(/\D/g, '').length !== 11 ? 'Informe o CPF do cliente para cobrar via Boleto' : undefined}
                      onClick={() => handleCobrarAsaas('BOLETO')}
                    >
                      {asaasLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link className="h-4 w-4" />} Boleto
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 gap-1.5"
                      disabled={asaasLoading || !paymentForm.finalized_by_staff_id || asaasCpf.replace(/\D/g, '').length !== 11}
                      title={asaasCpf.replace(/\D/g, '').length !== 11 ? 'Informe o CPF do cliente para cobrar via PIX/Boleto' : undefined}
                      onClick={() => handleCobrarAsaas('UNDEFINED')}
                    >
                      {asaasLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link className="h-4 w-4" />} PIX + Boleto
                    </Button>
                    <Button
                      type="button"
                      variant={showAsaasInstallments ? 'default' : 'outline'}
                      size="sm"
                      className="h-9 gap-1.5"
                      disabled={!paymentForm.finalized_by_staff_id}
                      onClick={() => setShowAsaasInstallments(s => !s)}
                    >
                      <Link className="h-4 w-4" /> Cartão
                    </Button>
                  </div>
                  {showAsaasInstallments && (
                    <div className="flex items-center gap-2 pt-2 border-t border-sky-200/70 dark:border-sky-800/50">
                      <select
                        title="Parcelas do cartão de crédito"
                        value={asaasInstallments}
                        onChange={e => setAsaasInstallments(Number(e.target.value))}
                        className="flex-1 h-9 rounded-md border border-input bg-background px-3 text-sm"
                        disabled={asaasLoading}
                      >
                        <option value={1}>Crédito à vista</option>
                        {[2,3,4,5,6,7,8,9,10,11,12].filter(n => (pending / n) >= 5).map(n => {
                          const pct = repassarJuros ? acrescimoParcela(tabelaJuros, n) : null;
                          const total = pct != null ? valorComJuros(pending, pct) : pending;
                          return <option key={n} value={n}>{n}x de R$ {(total / n).toFixed(2)}{pct != null ? ` (total R$ ${total.toFixed(2)}, +${pct}%)` : ''}</option>;
                        })}
                      </select>
                      {temTabelaJuros && (
                        <label className="flex items-center gap-1.5 text-xs whitespace-nowrap" title="Soma o acréscimo da tabela da loja (Configurações > Cobrança online)">
                          <input type="checkbox" className="h-4 w-4" checked={repassarJuros} onChange={e => setRepassarJuros(e.target.checked)} />
                          Repassar juros
                        </label>
                      )}
                      <Button type="button" className="h-9 gap-1.5" disabled={asaasLoading || !paymentForm.finalized_by_staff_id} onClick={() => handleCobrarAsaas('CREDIT_CARD', asaasInstallments)}>
                        {asaasLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link className="h-4 w-4" />} Cobrar
                      </Button>
                    </div>
                  )}
                  {asaasResult?.error && (
                    <p className="text-xs text-destructive">{asaasResult.error}</p>
                  )}
                  {asaasResult?.invoice_url && (
                    <div className="p-2 bg-muted/30 rounded-lg space-y-2">
                      {linksDaCobranca(asaasResult).map((l) => (
                        <p key={l.url} className="text-xs text-muted-foreground break-all">
                          {l.rotulo && <span className="font-semibold text-foreground">{l.rotulo} · R$ {(l.valor ?? 0).toFixed(2)} (conta de {l.rotulo === 'Serviço' ? 'serviços' : 'peças'}): </span>}
                          {l.url}
                        </p>
                      ))}
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" className="gap-1 text-xs h-7" onClick={handleCobrarAsaasCopy}>
                          {asaasCopied ? <CheckCheck className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                          {asaasCopied ? 'Copiado!' : 'Copiar'}
                        </Button>
                        {order.client_phone && (
                          <Button size="sm" variant="outline" className="gap-1 text-xs h-7 text-emerald-500 border-emerald-500/30" onClick={handleCobrarAsaasWhatsApp}>
                            <MessageCircle className="h-3 w-3" /> WhatsApp
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      )}

      {/* Notas fiscais da OS: peças e, se a loja usa, a de serviço (só com módulo fiscal ligado e OS pronta/entregue) */}
      {(order.status === 'concluida' || order.status === 'concluida_entregue') && (
        <NotasDaOs orderId={order.id} materials={order.materials || []} clientCpf={order.client_cpf} clientPhone={order.client_phone}
          clientId={(order as { client_id?: string | null }).client_id ?? null} clientNome={order.client_name} />
      )}

      {/* Termo de Entrega do Veículo */}
      {canAccessPayments && !isExpress && (order.status === 'concluida_entregue' || !podeAbrirEntrega) && (
        <Card className="card-elevated">
          <CardContent className="p-4">
            {renderDeliverySection()}
          </CardContent>
        </Card>
      )}
      {/* Termos incorporados à seção de assinatura */}

      </div>

      </div>

      {/* Alerta de débitos existentes */}
      <AlertDialog open={showFiadoAlert} onOpenChange={setShowFiadoAlert}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>⚠️ Cliente com débito em aberto</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                {fiadoAlertLines.map((line, i) => (
                  <p key={i} className="text-orange-600 font-medium">{line}</p>
                ))}
                <p className="text-muted-foreground pt-1">Deseja registrar mesmo assim?</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setShowFiadoAlert(false)}>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => _confirmarFiado()}>Registrar mesmo assim</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Fiado Dialog */}
      <Dialog open={showFiadoDialog} onOpenChange={open => !open && setShowFiadoDialog(false)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Registrar como Fiado</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Cliente: <strong>{order.client_name}</strong>
              {' · '}Valor pendente: <strong className="text-red-600">R$ {pending.toFixed(2)}</strong>
            </p>
            <AvisoFiadoCliente clientId={order.client_id} valorNovo={pending} />
            {!order.mechanic_id && (
              <p className="text-sm text-red-600 font-medium">
                ⚠️ Nenhum mecânico atribuído à OS. Volte e selecione o mecânico antes de registrar o fiado.
              </p>
            )}
            <div>
              <Label>Data de Vencimento *</Label>
              <Input
                type="date"
                value={fiadoDueDate}
                onChange={e => setFiadoDueDate(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label>Juros/mês (%)</Label>
              <Input
                type="number"
                step="0.1"
                min="0"
                value={fiadoInterestRate}
                onChange={e => setFiadoInterestRate(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label>Observações</Label>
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
            <Button type="button" variant="outline" onClick={() => setShowFiadoDialog(false)}>Cancelar</Button>
            <Button type="button" onClick={handleRegistrarFiado} disabled={fiadoLoading}>
              {fiadoLoading ? 'Salvando...' : 'Registrar Fiado'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Botão fixo para envio via WhatsApp */}
      <div className="fixed bottom-0 left-0 right-0 p-4 bg-background border-t border-border">
        <div className="grid grid-cols-1 gap-2">
          <Button
            onClick={handleSendWhatsAppTest}
            disabled={isSendingText}
            variant="outline"
            className="w-full h-12 border-[#25D366] text-[#1f2937]"
          >
            {isSendingText ? (
              <Loader2 className="h-5 w-5 mr-2 animate-spin" />
            ) : (
              <MessageCircle className="h-5 w-5 mr-2" />
            )}
            Enviar mensagem
          </Button>

          <Button
            onClick={handleSendWhatsAppPDF}
            disabled={isSendingPDF}
            className="w-full h-12 bg-[#25D366] hover:bg-[#20BD5A] text-white font-medium"
          >
            {isSendingPDF ? (
              <Loader2 className="h-5 w-5 mr-2 animate-spin" />
            ) : (
              <FileText className="h-5 w-5 mr-2" />
            )}
            Enviar OS Completa pelo WhatsApp
          </Button>
        </div>
      </div>
      {dialogoEtapa}
      <Dialog open={entregarAberto} onOpenChange={setEntregarAberto}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Entregar a moto de {order.client_name.split(' ')[0]}</DialogTitle></DialogHeader>
          <p className={cn('text-sm font-semibold', pending > 0.009 ? 'text-amber-500' : 'text-green-500')}>
            {pending > 0.009 ? `Falta R$ ${pending.toFixed(2).replace('.', ',')}` : 'Já está pago ✓'}
          </p>
          {pending > 0.009 && (
            <section className="space-y-2 rounded-lg border border-border p-3">
              <p className="text-sm font-semibold">1. Receber</p>
              <Select value={paymentForm.finalized_by_staff_id || ''} onValueChange={(v) => setPaymentForm((prev) => ({ ...prev, finalized_by_staff_id: v }))}>
                <SelectTrigger className="h-10"><SelectValue placeholder="Quem está recebendo?" /></SelectTrigger>
                <SelectContent>
                  {teamMembers.map((m) => (<SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>))}
                </SelectContent>
              </Select>
              <div className="grid grid-cols-2 gap-2">
                <Input type="number" min="0" step="0.01" className="h-10" placeholder="Valor (sem tirar o desconto)" value={paymentForm.amount}
                  onChange={(e) => setPaymentForm((prev) => ({ ...prev, amount: e.target.value }))} />
                <Select value={paymentForm.method === 'fiado' ? 'dinheiro' : paymentForm.method} onValueChange={(v) => setPaymentForm((prev) => ({ ...prev, method: v as PaymentMethod }))}>
                  <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {methodOptions.filter((o) => o.value !== 'fiado').map((o) => (<SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>))}
                  </SelectContent>
                </Select>
                {podeDesconto && (
                  <Input type="number" min="0" step="0.01" className="h-10" placeholder="Desconto (R$)" value={paymentForm.discount_amount}
                    onChange={(e) => setPaymentForm((prev) => ({ ...prev, discount_amount: e.target.value }))} />
                )}
                {paymentForm.method === 'cartao' && (
                  <Select value={String(parcelasCartao)} onValueChange={(v) => setParcelasCartao(Number(v))}>
                    <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (<SelectItem key={n} value={String(n)}>{n === 1 ? 'Crédito à vista' : `Crédito ${n}x`}</SelectItem>))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              {(() => {
                const valor = parseFloat(paymentForm.amount || '') || 0;
                const desc = parseFloat(paymentForm.discount_amount || '0') || 0;
                if (!valor) return null;
                return <p className="text-xs text-muted-foreground">{textoConferencia(conferirPagamento(valor, desc, pending), desc, pending)}</p>;
              })()}
              {temFiado && (
                <Button variant="outline" className="w-full" onClick={() => { setEntregarAberto(false); setShowFiadoDialog(true); }}>
                  Mandar o resto pro Fiado
                </Button>
              )}
            </section>
          )}
          {isExpress ? (
            <p className="text-xs text-muted-foreground">Express: não precisa de assinatura.</p>
          ) : (
            <section className="rounded-lg border border-border p-3">
              <p className="text-sm font-semibold">{pending > 0.009 ? '2' : '1'}. Quem retira e assinatura</p>
              {renderDeliverySection()}
            </section>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setEntregarAberto(false)}>Cancelar</Button>
            <Button onClick={() => { void confirmarEntrega(); }} disabled={isCreatingPayment || isUpdating}>Confirmar entrega</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
