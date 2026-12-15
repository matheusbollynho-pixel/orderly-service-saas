import { matchesSearch, accentPattern, termoBuscaBanco } from '@/lib/textSearch';
import { useState, useEffect, useRef, useCallback } from 'react';
import { useServiceOrders } from '@/hooks/useServiceOrders';
import { useMechanics } from '@/hooks/useMechanics';
import { useAuth } from '@/hooks/useAuth';
import { useStore } from '@/contexts/StoreContext';
import { useClients } from '@/hooks/useClients';
import { ServiceOrder, OrderStatus, PaymentMethod } from '@/types/service-order';
import { DashboardStats } from '@/components/DashboardStats';
import { OrderCard } from '@/components/OrderCard';
import { OrderForm } from '@/components/OrderForm';
import { ThemeToggle } from '@/components/ThemeToggle';
import { OrderDetails } from '@/components/OrderDetails';
import { MaterialsPage } from './MaterialsPage';
import { ReportsPage } from './ReportsPage';
import { MechanicsPage } from './MechanicsPage';
import AfterSalesPage from './AfterSalesPage';
import { useStoreSettings } from '@/hooks/useStoreSettings';
import { CashFlowPage } from './CashFlowPage';
import { BoletosPage } from './BoletosPage';
import { ExpressCadastroPage } from './ExpressCadastroPage';
import { supabase } from '@/integrations/supabase/client';
import SatisfactionDashboardPage from './SatisfactionDashboardPage';
import InventoryPage from './InventoryPage';
import CotacaoPage from './CotacaoPage';
import EncomendasPage from './EncomendasPage';
import NotasFiscaisPage from './NotasFiscaisPage';
import ClientesPage from './ClientesPage';
import PagamentosEquipe from '@/components/equipe/PagamentosEquipe';
import VendaBalcaoPage from './VendaBalcaoPage';
import QuadroOficinaPage from './QuadroOficinaPage';
import AgendaPage from './AgendaPage';
import FiadosPage from './FiadosPage';
import { AgendaAlertModal } from '@/components/AgendaAlertModal';
import { PedidoSiteAlerta } from '@/components/PedidoSiteAlerta';
import { useQtdPedidosNovos } from '@/hooks/useLojaOnline';
import { AvisoMotoProntaDialog } from '@/components/AvisoMotoProntaDialog';
import { NavPrincipal } from '@/components/v2/NavPrincipal';
import { AbasArea } from '@/components/v2/AbasArea';
import { UpgradeModal } from '@/components/UpgradeModal';
import MaisPage from './MaisPage';
import InicioPage from './InicioPage';
import AReceberPage from './AReceberPage';
import PedidosSitePage from './PedidosSitePage';
import { usePlanFeatures } from '@/hooks/usePlanFeatures';
import { useNavigate } from 'react-router-dom';
import {
  TELAS, ABAS, acesso, telaDaArea, areaVisivel, lerTelaInicial, salvarTelaInicial, usarMenuNovo, salvarMenu,
  type View, type Area, type TelaInicial,
} from '@/lib/navegacao';
import { useInventory } from '@/hooks/useInventory';
import { BottomNav } from '@/components/BottomNav';
import { EmptyState } from '@/components/EmptyState';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Wrench, Search, Settings, Plus, Zap, ShoppingCart, ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';
import { getMaintenanceKeywords, findKeywordInText, rescheduleMaintenanceReminder } from '@/services/maintenanceReminderService';
import { quitarMarcaEntregue } from '@/lib/etapaOS';
import { pagaSemEntregar, saldoOS } from '@/lib/saldoOS';



export default function Index() {
  const { isAdmin, signOut } = useAuth();
  const { permissions, isOwner, vehicleType } = useStore();
  const { canAccess, getUpgradeLink, getRequiredPlan } = usePlanFeatures();
  const navigate = useNavigate();
  // v2: menu novo (5 áreas) é o padrão; o antigo fica como opção neste aparelho
  const [menuNovo, setMenuNovo] = useState<boolean>(() => usarMenuNovo());
  const [telaInicial, setTelaInicialState] = useState<TelaInicial>(() => {
    const v = lerTelaInicial(permissions);
    return v === 'orders' || v === 'quadro' ? v : 'dashboard';
  });
  const [upgrade, setUpgrade] = useState<{ feature: string; requiredPlan: string; upgradeLink: string } | null>(null);
  const canAccessCashFlow = permissions.caixa;
  const canAccessReports = permissions.relatorios;
  const [avisoPronta, setAvisoPronta] = useState<ServiceOrder | null>(null);
  // Quando a moto ficou pronta pelo Quadro, a janela do aviso também oferece Desfazer
  // Fiado clicado no "A receber": a tela de Fiado abre só nele
  const [fiadoFoco, setFiadoFoco] = useState<string | undefined>();
  const [caixaFoco, setCaixaFoco] = useState<{ data: string; id: string } | undefined>();
  const limparCaixaFoco = useCallback(() => setCaixaFoco(undefined), []);
  const [filtroQuadro, setFiltroQuadro] = useState<import('@/lib/etapaOS').Etapa | 'todas'>('todas');
  const [desfazerPronta, setDesfazerPronta] = useState<(() => Promise<boolean>) | null>(null);
  // v2: OS aberta pelo botão "Entregar e receber" do Quadro já abre a janela de entrega
  const [abrirEntrega, setAbrirEntrega] = useState(false);
  const { settings: storeSettings } = useStoreSettings();
  // Voltando da tela "Autorizar" do Melhor Envio: abre direto nos Pedidos do site (lá aparece o aviso)
  const [currentView, setCurrentView] = useState<View>(() =>
    new URLSearchParams(window.location.search).has('melhor_envio') ? 'pedidos-site' : lerTelaInicial(permissions));
  useEffect(() => { if (currentView !== 'fiados') setFiadoFoco(undefined); }, [currentView]);
  // Filtro com que Notas fiscais abre quando vem de um link (Check-up fiscal); some ao sair da tela.
  const [notasFiltro, setNotasFiltro] = useState<string | null>(null);
  useEffect(() => { if (currentView !== 'notas-fiscais') setNotasFiltro(null); }, [currentView]);
  const [selectedOrder, setSelectedOrder] = useState<ServiceOrder | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<OrderStatus | null>(null);
  const [dbSearchResults, setDbSearchResults] = useState<ServiceOrder[] | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [initialBalcaoOrderId, setInitialBalcaoOrderId] = useState<string | null>(null);
  const [orderFormInitialData, setOrderFormInitialData] = useState<{ client_name?: string; client_phone?: string; equipment?: string; service_description?: string; client_id?: string } | undefined>();

  // Redirecionar se usuário restrito tentar acessar caixa ou relatórios
  useEffect(() => {
    if (!canAccessCashFlow && currentView === 'fluxo-caixa') {
      setCurrentView('dashboard');
      toast.error('Você não tem acesso ao Fluxo de Caixa');
    }
    if (!canAccessReports && currentView === 'reports') {
      setCurrentView('dashboard');
      toast.error('Você não tem acesso aos Relatórios');
    }
  }, [currentView, canAccessCashFlow, canAccessReports]);

  // Limpar filtro quando sair da view de orders
  useEffect(() => {
    if (currentView !== 'orders') {
      setStatusFilter(null);
    }
  }, [currentView]);
  
  const {
    orders,
    isLoading,
    createOrder,
    updateOrder,
    updateChecklistItem,
    deleteOrder,
    createMaterial,
    updateMaterial,
    deleteMaterial,
    createPayment,
    deletePayment,
    isCreatingPayment,
    isDeletingPayment,
    isCreating,
    isUpdating,
    isCreatingMaterial,
    isUpdatingMaterial,
    isDeletingMaterial,
  } = useServiceOrders();

  const { mechanics } = useMechanics();
  const { products: inventoryProducts } = useInventory();
  const { upsertClient, upsertMotorcycle, getClientById } = useClients();

  // Mantém a OS selecionada sincronizada com o cache atualizado (PC/celular)
  useEffect(() => {
    if (!selectedOrder?.id) return;
    const updated = orders.find((o) => o.id === selectedOrder.id);
    if (updated) {
      setSelectedOrder((prev) => (prev?.id === updated.id ? updated : prev));
    }
  }, [orders, selectedOrder?.id]);

  const handleCreateOrder = async (formData: Record<string, unknown>) => {
    try {
      console.log('📝 FormData recebido:', formData);

      const toNoonISOString = (dateStr?: string | null) => {
        if (!dateStr) return null;
        const [year, month, day] = dateStr.split('-').map(Number);
        if (!year || !month || !day) return null;
        return new Date(year, month - 1, day, 12, 0, 0, 0).toISOString();
      };
      
      // Validar dados obrigatórios
      if (!formData?.client?.name) {
        console.error('❌ Nome do cliente vazio');
        toast.error('Nome do cliente é obrigatório');
        return;
      }
      if (!formData?.motos?.length) {
        console.error('❌ Nenhuma moto adicionada');
        toast.error('Adicione pelo menos uma moto');
        return;
      }
      if (!formData?.client?.cpf) {
        console.error('❌ CPF do cliente vazio');
        toast.error('CPF do cliente é obrigatório');
        return;
      }

      // 1️⃣ SALVAR CLIENTE
      // O formulário já manda o endereço montado (com o CEP, também em campos); o cálculo antigo fica de reserva
      const enderecoTexto = (formData.client.endereco_texto
        ?? `${formData.client.address || ''}${formData.client.numero ? ', ' + formData.client.numero : ''}`).trim();
      const clientData = {
        name: formData.client.name,
        cpf: formData.client.cpf.replace(/\D/g, ''), // Remove formatação
        phone: formData.client.phone?.replace(/\D/g, '') || null,
        apelido: formData.client.apelido || null,
        instagram: formData.client.instagram || null,
        autoriza_instagram: !!formData.client.autoriza_instagram,
        autoriza_lembretes: formData.client.autoriza_lembretes !== false,
        endereco: enderecoTexto || null,
        // Endereço em campos (veio pelo CEP): a NF-e deste cliente já abre preenchida. Sem CEP, não mexe nos campos do cadastro.
        ...(formData.client.endereco_campos ?? {}),
        birth_date: formData.client.birth_date || null,
      };

      console.log('💾 Salvando cliente:', clientData);
      const savedClient = await upsertClient(clientData);
      
      if (!savedClient) {
        toast.error('Erro ao salvar cliente');
        return;
      }
      
      console.log('✅ Cliente salvo:', savedClient);

      // 2️⃣ SALVAR MOTOS
      let primaryMotorcycleId: string | null = null;
      for (const moto of formData.motos) {
        if (moto.placa) {
          // Extrair marca do campo model (primeira palavra) ou usar a própria string se não tiver espaço
          const modelParts = moto.model?.trim().split(' ') || [];
          const marca = modelParts[0] || 'Não informado';
          const modelo = modelParts.slice(1).join(' ') || moto.moto_info || 'Não informado';
          
          const motoData = {
            client_id: savedClient.id,
            placa: moto.placa.toUpperCase().replace(/[^A-Z0-9]/g, ''),
            marca: marca,
            modelo: modelo,
            ano: moto.year ? parseInt(moto.year) : null,
            cor: moto.color || null,
            // Loja que atende carro e moto: grava o tipo (o checklist da OS usa).
            // Nas outras lojas o campo nem é enviado.
            ...(vehicleType === 'ambos' && (moto.tipo === 'moto' || moto.tipo === 'carro') ? { tipo: moto.tipo } : {}),
          };
          
          console.log('🏍️ Salvando moto:', motoData);
          const savedMoto = await upsertMotorcycle(motoData);
          
          if (savedMoto) {
            console.log('✅ Moto salva:', savedMoto);
            if (!primaryMotorcycleId) {
              primaryMotorcycleId = savedMoto.id;
            }
          }
        }
      }

      const equipmentArray = formData.motos
        .map((m: Record<string, unknown>) => {
          const base = (m?.equipment || '').trim() || m?.placa || '';
          const rawKm = String(m?.km || '').trim();
          const kmFormatted = rawKm
            ? /km/i.test(rawKm)
              ? rawKm
              : `${rawKm} km`
            : '';

          const withKm = [base, kmFormatted].filter(Boolean).join(' ');
          return withKm ? `${withKm} (${m.placa})` : m.placa;
        })
        .join(', ');
      
      // Montar informação de retirada
      let retiradaInfo = '';
      if (formData.servicos.quem_pega === 'cliente') {
        retiradaInfo = 'Cliente';
      } else {
        const nome = formData.servicos.nome_retirada || 'Não informado';
        const telefone = formData.servicos.telefone_retirada || 'Não informado';
        const cpf = formData.servicos.cpf_retirada || 'Não informado';
        retiradaInfo = `Outra pessoa - Nome: ${nome} | Tel: ${telefone} | CPF: ${cpf}`;
      }
      
      const problemDescription = `${formData.servicos.o_que_fazer || 'Sem descrição'}

Retirada: ${retiradaInfo}`;

      // 3️⃣ CRIAR ORDEM DE SERVIÇO
      const fullAddress = enderecoTexto;

      const orderData = {
        client_id: savedClient.id, // Vincular com o cliente salvo
        motorcycle_id: primaryMotorcycleId,
        atendimento_id: formData.servicos.atendimento_id || null,
        client_name: formData.client.name,
        client_cpf: formData.client.cpf || '',
        client_apelido: formData.client.apelido || '',
        client_instagram: formData.client.instagram || '',
        autoriza_instagram: !!formData.client.autoriza_instagram,
        client_phone: formData.client.phone || '',
        client_address: fullAddress || '',
        client_birth_date: formData.client.birth_date || null,
        entry_date: toNoonISOString(formData.servicos.entry_date),
        equipment: equipmentArray,
        problem_description: problemDescription,
      };

      console.log('📤 Enviando orderData:', orderData);
      
      createOrder(orderData, {
        onSuccess: async (newOrder: { id: string; entry_date?: string }) => {
          console.log('✅ OS criada com sucesso:', newOrder);
          
          toast.success('Cliente, motos e OS salvos com sucesso! 🎉');
          setOrderFormInitialData(undefined);
          // Redirecionar para a OS criada
          setSelectedOrder(newOrder);
          setCurrentView('details');
        },
        onError: (error: Error | unknown) => {
          console.error('❌ Erro na mutation:', error);
          toast.error('Erro ao criar ordem de serviço');
        }
      });
    } catch (error) {
      console.error('❌ Erro na transformação:', error);
    }
  };

  const handleOrderClick = (order: ServiceOrder) => {
    setAbrirEntrega(false);
    setSelectedOrder(order);
    setCurrentView('details');
  };

  const handleBackFromDetails = () => {
    setSelectedOrder(null);
    setCurrentView('orders');
  };

  const handleOpenMaterials = () => {
    setCurrentView('materials');
  };

  const handleBackFromMaterials = () => {
    setCurrentView('details');
  };

  const handleStatusChange = (status: OrderStatus) => {
    if (selectedOrder) {
      // Virou Concluída agora: pergunta se avisa o cliente que está pronta (Concluída e Entregue não avisa)
      if (status === 'concluida' && selectedOrder.status !== 'concluida' && !selectedOrder.aviso_retirada_enviado_em) {
        setAvisoPronta({ ...selectedOrder, status });
      }
      const updatePayload: any = { id: selectedOrder.id, status };
      // Concluída grava quando ficou pronta. Entregue não apaga essa data (só preenche se faltar);
      // a data de entrega (exit_date) o banco grava sozinho ao virar entregue.
      if (status === 'concluida' || (status === 'concluida_entregue' && !selectedOrder.conclusion_date)) {
        updatePayload.conclusion_date = new Date().toISOString();
      }
      updateOrder(updatePayload);
      setSelectedOrder(prev => prev ? { ...prev, status, conclusion_date: updatePayload.conclusion_date ?? prev.conclusion_date } : null);
    }
  };

  // Listener para atualização de mecânico/data emitida pelo OrderDetails
  useEffect(() => {
    const handleUpdateMechanic = (e: Event) => {
      const customEvent = e as CustomEvent;
      const { id, mechanic_id } = customEvent.detail || {};
      if (!id) return;

      updateOrder({ id, mechanic_id });
      setSelectedOrder(prev => prev && prev.id === id ? { ...prev, mechanic_id } as ServiceOrder : prev);
    };

    const handleUpdateExitDate = (e: Event) => {
      const customEvent = e as CustomEvent;
      const { id, exit_date } = customEvent.detail || {};
      if (!id) return;

      updateOrder({ id, exit_date });
      setSelectedOrder(prev => prev && prev.id === id ? { ...prev, exit_date } as ServiceOrder : prev);
    };

    window.addEventListener('order:updateMechanic', handleUpdateMechanic as EventListener);
    window.addEventListener('order:updateExitDate', handleUpdateExitDate as EventListener);

    return () => {
      window.removeEventListener('order:updateMechanic', handleUpdateMechanic as EventListener);
      window.removeEventListener('order:updateExitDate', handleUpdateExitDate as EventListener);
    };
  }, [updateOrder]);

  const handleChecklistToggle = (id: string, completed: boolean) => {
    updateChecklistItem({ id, completed });
    setSelectedOrder(prev => {
      if (!prev) return null;
      return {
        ...prev,
        checklist_items: prev.checklist_items?.map(item =>
          item.id === id ? { ...item, completed } : item
        ),
      };
    });
  };
  
  const handleChecklistRating = (id: string, rating: number) => {
    // Update the checklist item with rating (sem marcar como completed)
    updateChecklistItem({ id, rating });
    setSelectedOrder(prev => {
      if (!prev) return null;
      return {
        ...prev,
        checklist_items: prev.checklist_items?.map(item =>
          item.id === id ? { ...item, rating } : item
        ) ?? [],
      };
    });
  };

  const handleChecklistObservations = (id: string, observations: string) => {
    updateChecklistItem({ id, observations });
    setSelectedOrder(prev => {
      if (!prev) return null;
      return {
        ...prev,
        checklist_items: prev.checklist_items?.map(item =>
          item.id === id ? { ...item, observations } : item
        ),
      };
    });
  };

  const handleSignatureSave = (signature: string) => {
    if (selectedOrder) {
      updateOrder({ id: selectedOrder.id, signature_data: signature });
      setSelectedOrder(prev => prev ? { ...prev, signature_data: signature } : null);
    }
  };

  const handleDeleteOrder = () => {
    if (selectedOrder) {
      // Só sai da tela se o banco deixou excluir (OS com pagamento é bloqueada).
      deleteOrder(selectedOrder.id, {
        onSuccess: () => {
          setSelectedOrder(null);
          setCurrentView('orders');
        },
      });
    }
  };

  const handleAddMaterial = (material: Record<string, unknown>) => {
    if (!selectedOrder) return;
    // Envia direto ao servidor; atualiza UI apenas com retorno real (sem temporários)
    createMaterial(
      { ...material, order_id: selectedOrder.id },
      {
        onSuccess: async (saved: Record<string, unknown>) => {
          setSelectedOrder(prev => {
            if (!prev) return null;
            const current = prev.materials || [];
            const nova = { ...prev, materials: [...current, saved] } as ServiceOrder;
            // OS que já estava paga e ganhou item novo: avisa a equipe quanto falta agora
            if (pagaSemEntregar(prev) && !pagaSemEntregar(nova)) {
              toast.warning(`Essa OS já estava paga. Com o item novo, falta R$ ${saldoOS(nova).falta.toFixed(2).replace('.', ',')}.`, { duration: 8000 });
            }
            return nova;
          });

          // Criar ou reprogramar lembrete baseado na descrição do item (Peças e Serviços)
          try {
            const keywords = await getMaintenanceKeywords();
            const detectedKeyword = findKeywordInText(
              saved?.descricao || material?.descricao || '',
              keywords
            );

            if (detectedKeyword && selectedOrder?.client_id) {
              const client = await getClientById(selectedOrder.client_id);
              if (client?.autoriza_lembretes === false) return;

              const serviceDate = new Date(saved?.created_at || selectedOrder?.entry_date || new Date());
              
              // Automatically cancel old pending reminder and create new one
              const result = await rescheduleMaintenanceReminder(
                selectedOrder.id,
                selectedOrder.client_id,
                selectedOrder.client_phone || '',
                detectedKeyword.id,
                serviceDate
              );

              if (result.created) {
                const message = result.cancelled > 0 
                  ? `✅ Lembrete anterior cancelado. Novo agendado para "${detectedKeyword.keyword}" em ${detectedKeyword.reminder_days} dias! 🔔`
                  : `✅ Lembrete criado para "${detectedKeyword.keyword}" em ${detectedKeyword.reminder_days} dias! 🔔`;
                toast.success(message);
              }
            }
          } catch (reminderError) {
            console.error('⚠️ Erro ao criar/reprogramar lembrete (Peças e Serviços):', reminderError);
          }
        },
        onError: (error: Error | unknown) => {
          toast.error(`Erro ao adicionar material: ${error?.message || 'Erro desconhecido'}`);
        }
      }
    );
  };

  const handleRemoveMaterial = (id: string) => {
    // Server-first: só remove da UI após sucesso no servidor
    deleteMaterial(id, {
      onSuccess: () => {
        setSelectedOrder(prev => {
          if (!prev) return null;
          return {
            ...prev,
            materials: (prev.materials || []).filter(m => m.id !== id),
          } as ServiceOrder;
        });
      },
      onError: (error: Error | unknown) => {
        toast.error(`Erro ao remover material: ${error?.message || 'Erro desconhecido'}`);
      }
    });
  };

  const handleUpdateMaterial = (id: string, field: string, value: string) => {
    const updates: Record<string, unknown> = {};
    if (field === 'valor') {
      updates[field] = parseFloat(value) || 0;
      // Valor mexido à mão deixa de ser o preço do tipo de cliente (Lojista etc.)
      const atual = selectedOrder?.materials?.find(m => m.id === id) as { tipo_preco?: string | null } | undefined;
      if (atual?.tipo_preco) { updates.preco_tabela = null; updates.tipo_preco = null; }
    } else {
      updates[field] = value;
    }

    // Server-first: atualiza UI somente após sucesso no servidor
    updateMaterial(
      { id, ...updates },
      {
        onSuccess: (saved: Record<string, unknown>) => {
          setSelectedOrder(prev => {
            if (!prev) return null;
            return {
              ...prev,
              materials: (prev.materials || []).map(m => (m.id === id ? { ...m, ...saved } : m)),
            } as ServiceOrder;
          });
        },
        onError: (error: Error | unknown) => {
          toast.error(`Erro ao atualizar material: ${error?.message || 'Erro desconhecido'}`);
        }
      }
    );
  };

  const handleAddPayment = (payload: { order_id: string; amount: number; discount_amount?: number | null; method: PaymentMethod; notes?: string | null; finalized_by_staff_id?: string | null }) => {
    createPayment(payload, {
      onSuccess: (saved: Record<string, unknown>) => {
        setSelectedOrder(prev => {
          if (!prev) return null;
          const current = prev.payments || [];
          const updatedPayments = [...current, saved];
          // Calcular total pago e desconto
          const totalOS = prev.materials?.reduce((acc, m) => acc + ((m.valor || 0) * (parseFloat(m.quantidade) || 0)), 0) || 0;
          const totalPaid = updatedPayments.reduce((acc, p) => acc + (p.amount || 0), 0);
          const totalDiscount = updatedPayments.reduce((acc, p) => acc + (p.discount_amount || 0), 0);
          const totalSettled = totalPaid + totalDiscount;
          // Quitou: vira Entregue só se a moto já está Pronta ou se é Express (decisão 3 da v2).
          // Em serviço continua na oficina e ganha o selo "Pago".
          if (totalOS > 0 && totalSettled >= totalOS && prev.status !== 'concluida_entregue' && quitarMarcaEntregue(prev)) {
            const now = new Date().toISOString();
            updateOrder({
              id: prev.id,
              status: 'concluida_entregue',
              exit_date: now,
              conclusion_date: now,
            });
            return { ...prev, payments: updatedPayments, status: 'concluida_entregue', exit_date: now, conclusion_date: now } as ServiceOrder;
          }
          return { ...prev, payments: updatedPayments } as ServiceOrder;
        });
      },
      onError: (error: Error | unknown) => {
        toast.error(`Erro ao adicionar pagamento: ${error?.message || 'Erro desconhecido'}`);
      }
    });
  };

  const handleDeletePayment = (id: string, motivo: string) => {
    deletePayment({ id, motivo }, {
      onSuccess: () => {
        setSelectedOrder(prev => {
          if (!prev) return null;
          return { ...prev, payments: (prev.payments || []).filter(p => p.id !== id) } as ServiceOrder;
        });
      },
      onError: (error: Error | unknown) => {
        toast.error(`Erro ao remover pagamento: ${error?.message || 'Erro desconhecido'}`);
      }
    });
  };

  const navView = currentView === 'details' || currentView === 'materials' ? 'orders' : currentView as string;

  // ---- v2: porta única de navegação (confere permissão e plano antes de abrir)
  // Notas fiscais só existe para loja com o módulo fiscal ligado
  const fiscalAtivo = !!(storeSettings as { fiscal_ativo?: boolean } | null)?.fiscal_ativo;
  // Pedidos do site só para loja com a loja online ligada
  const lojaOnlineAtiva = !!(storeSettings as { loja_online_ativa?: boolean } | null)?.loja_online_ativa;
  const acessoDe = (v: View) => (
    (v === 'notas-fiscais' && !fiscalAtivo) || (v === 'pedidos-site' && !lojaOnlineAtiva)
      ? 'sem_permissao' : acesso(v, permissions, canAccess));
  // Aviso de venda do site: dono e quem trabalha no balcão
  const avisoSiteLigado = lojaOnlineAtiva && !!permissions.balcao;
  const qtdPedidosNovos = useQtdPedidosNovos(avisoSiteLigado);
  const abrirVendaDoSite = (balcaoOrderId: string) => { setInitialBalcaoOrderId(balcaoOrderId); setCurrentView('balcao'); };
  // Abre uma OS só pelo id (ex.: selo "Ver OS" do fiado). A lista carregada não tem as
  // OS antigas, então busca no banco quando não acha (RLS limita à loja).
  const abrirOSPorId = async (osId: string) => {
    const naLista = orders.find((o) => o.id === osId);
    if (naLista) { setSelectedOrder(naLista); setCurrentView('details'); return; }
    const { data, error } = await supabase
      .from('service_orders')
      .select('*, checklist_items(*), materials(*), payments(*)')
      .eq('id', osId)
      .maybeSingle();
    if (error || !data) { toast.error('Não achei essa OS (pode ter sido apagada).'); return; }
    setSelectedOrder(data as unknown as ServiceOrder);
    setCurrentView('details');
  };
  const goTo = (v: View) => {
    const a = acessoDe(v);
    if (a === 'sem_permissao') { toast.error('Você não tem acesso a esta tela.'); return; }
    if (a === 'plano') {
      const recurso = TELAS[v].recurso!;
      setUpgrade({ feature: TELAS[v].nome, requiredPlan: getRequiredPlan(recurso), upgradeLink: getUpgradeLink(recurso) });
      return;
    }
    setCurrentView(v);
  };
  // Link de outra página para uma tela daqui (ex.: Check-up fiscal → /?tela=notas-fiscais&filtro=problema).
  // Espera as configurações da loja (Notas fiscais depende do módulo fiscal ligado) e abre pelo goTo, que confere permissão e plano.
  const telaDoLinkFeita = useRef(false);
  useEffect(() => {
    if (telaDoLinkFeita.current || !storeSettings) return;
    const q = new URLSearchParams(window.location.search);
    const tela = q.get('tela');
    if (!tela) return;
    telaDoLinkFeita.current = true;
    if (tela in TELAS) {
      if (tela === 'notas-fiscais') setNotasFiltro(q.get('filtro'));
      goTo(tela as View);
    }
    q.delete('tela'); q.delete('filtro');
    navigate({ search: q.toString() ? `?${q}` : '' }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeSettings]);
  const areaAtual: Area = TELAS[currentView].area;
  const abrirArea = (area: Area) => {
    const v = telaDaArea(area, permissions, canAccess);
    if (v) goTo(v);
  };
  const areaBloqueada = (area: Area) => {
    const abas = ABAS[area];
    return !!abas && abas.filter((v) => acessoDe(v) !== 'sem_permissao').every((v) => acessoDe(v) === 'plano');
  };
  // ---- v2: voltar. Cada tela entra no histórico do navegador, então o "voltar" do celular
  // volta para a tela anterior em vez de fechar o sistema.
  const vindoDoVoltar = useRef(false);
  const primeiraTela = useRef(true);
  const profundidade = useRef(0);
  const selectedOrderRef = useRef<ServiceOrder | null>(null);
  selectedOrderRef.current = selectedOrder;
  useEffect(() => {
    if (primeiraTela.current) {
      primeiraTela.current = false;
      window.history.replaceState({ ...(window.history.state || {}), v2: currentView }, '');
      return;
    }
    if (vindoDoVoltar.current) { vindoDoVoltar.current = false; return; }
    window.history.pushState({ v2: currentView }, '');
    profundidade.current += 1;
  }, [currentView]);
  useEffect(() => {
    const aoVoltar = (e: PopStateEvent) => {
      let v = (e.state as { v2?: View } | null)?.v2;
      if (!v) return;
      if ((v === 'details' || v === 'materials') && !selectedOrderRef.current) v = 'orders';
      vindoDoVoltar.current = true;
      profundidade.current = Math.max(0, profundidade.current - 1);
      setCurrentView(v);
    };
    window.addEventListener('popstate', aoVoltar);
    return () => window.removeEventListener('popstate', aoVoltar);
  }, []);
  const voltar = () => {
    if (profundidade.current > 0) window.history.back();
    else if (currentView !== 'dashboard') setCurrentView('dashboard');
  };
  // Telas que já têm o próprio botão de voltar
  const temVoltarProprio = ['dashboard', 'details', 'materials', 'express', 'new'].includes(currentView);

  const trocarMenu = (novo: boolean) => { salvarMenu(novo); setMenuNovo(novo); if (!novo && currentView === 'mais') setCurrentView('dashboard'); };
  const abasDaArea = menuNovo ? ABAS[areaAtual] : undefined;
  const mostrarAbas = !!abasDaArea && abasDaArea.includes(currentView);

  // Filtrar ordens por busca
  // Busca no banco quando query não está nos 200 resultados em memória
  useEffect(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);

    const q = searchQuery.trim();
    if (!q) {
      setDbSearchResults(null);
      return;
    }

    // Sempre busca no banco para garantir que OS antigas apareçam
    searchDebounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        const { data } = await supabase
          .from('service_orders')
          .select(`
            id, client_id, motorcycle_id, atendimento_id, client_name, client_cpf,
            client_apelido, client_instagram, autoriza_instagram, client_phone,
            client_address, client_birth_date, equipment, problem_description,
            status, terms_accepted, delivery_terms_accepted, entry_date, exit_date,
            conclusion_date, previsao_entrega, status_oficina, created_at, updated_at,
            mechanic_id, checklist_items(*), materials(*), payments(*)
          `)
          .or(`client_name.imatch."${accentPattern(termoBuscaBanco(q))}",equipment.imatch."${accentPattern(termoBuscaBanco(q))}",client_phone.imatch."${accentPattern(termoBuscaBanco(q))}"`)
          .order('created_at', { ascending: false })
          .limit(100);

        setDbSearchResults((data as ServiceOrder[]) || []);
      } catch {
        setDbSearchResults(null);
      } finally {
        setIsSearching(false);
      }
    }, 400);
  }, [searchQuery, orders]);

  const filteredOrders = searchQuery.trim()
    ? (dbSearchResults !== null
        ? dbSearchResults
        : orders.filter((order) => {
            return matchesSearch(searchQuery, order.client_name, order.client_phone, order.equipment, order.id);
          }))
    : orders;

  // Filtrar por status se selecionado
  const displayedOrders = statusFilter
    ? filteredOrders.filter(order => order.status === statusFilter)
    : filteredOrders;

  return (
    <div className="min-h-screen bg-background pb-24">
      {/* Header com Logo */}
      <header className="sticky top-0 z-10 bg-background/95 backdrop-blur border-b border-border shadow-md">
        <div className="container max-w-lg md:max-w-3xl lg:max-w-6xl mx-auto px-4 py-2">
          <div className="flex items-center justify-between">
            <div className="flex-1"></div>
            <div className="flex items-center justify-center flex-1">
              {/* Logos são quadrados com o desenho numa faixa no meio: mostra a faixa e corta a borda vazia (topo baixo no celular) */}
              <div className="h-14 overflow-hidden flex items-center justify-center">
                <img src={import.meta.env.VITE_LOGO_PATH || '/bandara-logo.png'} alt="Logo" className="h-24 w-auto max-w-none" />
              </div>
            </div>
            <div className="flex-1 flex justify-end items-center gap-2">
              {isAdmin && (
                <a href="/config" title="Configurações">
                  <Settings className="h-5 w-5 text-muted-foreground hover:text-foreground transition-colors" />
                </a>
              )}
              <ThemeToggle />
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="container max-w-lg md:max-w-3xl lg:max-w-6xl mx-auto px-4 py-5">
        {!temVoltarProprio && (
          <button type="button" onClick={voltar}
            className="mb-3 -ml-1 flex h-10 items-center gap-1 rounded-lg px-1 text-sm font-medium text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-5 w-5" /> Voltar
          </button>
        )}
        {mostrarAbas && (
          <AbasArea
            abas={abasDaArea!}
            atual={currentView}
            acessoDe={acessoDe}
            contagem={{ 'pedidos-site': qtdPedidosNovos }}
            onAba={(v) => { if (v === 'quadro') setFiltroQuadro('todas'); goTo(v); }}
            acoes={currentView === 'orders' && (acessoDe('new') === 'ok' || acessoDe('express') === 'ok') ? (
              <>
                {acessoDe('new') === 'ok' && <Button className="flex-1 h-11" onClick={() => goTo('new')}><Plus className="h-4 w-4" /> Nova OS</Button>}
                {acessoDe('express') === 'ok' && <Button variant="outline" className="flex-1 h-11" onClick={() => goTo('express')}><Zap className="h-4 w-4" /> Express</Button>}
              </>
            ) : undefined}
          />
        )}
        {currentView === 'mais' && (
          <MaisPage
            acessoDe={acessoDe}
            goTo={goTo}
            abrirRota={(rota) => navigate(rota)}
            isOwner={isOwner}
            telaInicial={telaInicial}
            setTelaInicial={(t) => { salvarTelaInicial(t); setTelaInicialState(t); toast.success('Este aparelho vai abrir nessa tela.'); }}
            onMenuAntigo={() => trocarMenu(false)}
            onSair={async () => { await signOut(); toast.success('Saiu do sistema'); }}
          />
        )}
        {currentView === 'dashboard' && menuNovo && (
          <InicioPage
            orders={orders}
            carregando={isLoading}
            acessoDe={acessoDe}
            goTo={goTo}
            abrirOficina={(etapa) => { setFiltroQuadro(etapa); goTo('quadro'); }}
            abrirReceber={() => setCurrentView('receber')}
            recentes={orders.length > 0 ? (
              <div>
                <h3 className="mb-3 text-sm font-medium text-muted-foreground">Últimas OS</h3>
                <div className="space-y-3">
                  {orders.slice(0, 3).map((order) => (
                    <OrderCard key={order.id} order={order} onClick={() => handleOrderClick(order)} />
                  ))}
                </div>
              </div>
            ) : undefined}
          />
        )}
        {currentView === 'receber' && (
          <AReceberPage
            abrirOS={(os) => { setSelectedOrder(os); setCurrentView('details'); }}
            abrirFiados={(id) => { setFiadoFoco(id); goTo('fiados'); }}
            abrirNota={(id) => { setInitialBalcaoOrderId(id); goTo('balcao'); }}
            mostrarFiados={acessoDe('fiados') === 'ok'}
            mostrarNotas={acessoDe('balcao') === 'ok'}
          />
        )}
        {currentView === 'dashboard' && !menuNovo && (
          <div className="space-y-5 animate-fade-in">
            <div>
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-foreground">Dashboard</h2>
              </div>
              {isLoading ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {[...Array(4)].map((_, i) => (
                    <Skeleton key={i} className="h-24 rounded-xl" />
                  ))}
                </div>
              ) : (
                <DashboardStats 
                  orders={orders} 
                  onStatusClick={(status) => {
                    setStatusFilter(status || null);
                    setCurrentView('orders');
                  }}
                  activeFilter={statusFilter}
                />
              )}
            </div>

            {orders.length > 0 && (
              <div>
                <h3 className="text-sm font-medium text-muted-foreground mb-3">Recentes</h3>
                <div className="space-y-3">
                  {orders.slice(0, 3).map((order) => (
                    <OrderCard
                      key={order.id}
                      order={order}
                      onClick={() => handleOrderClick(order)}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {currentView === 'reports' && (
          <ReportsPage
            onOpenOrder={(id) => {
              const order = orders.find(o => o.id === id);
              if (order) { setSelectedOrder(order); setCurrentView('details'); }
            }}
            onOpenBalcaoOrder={(id) => {
              setInitialBalcaoOrderId(id);
              setCurrentView('balcao');
            }}
            onOpenCaixa={canAccessCashFlow ? (data, id) => {
              setCaixaFoco({ data, id });
              setCurrentView('fluxo-caixa');
            } : undefined}
          />
        )}

        {currentView === 'mechanics' && (
          <MechanicsPage />
        )}

        {currentView === 'pos-venda' && (
          <AfterSalesPage />
        )}

        {currentView === 'boletos' && <BoletosPage />}

        {currentView === 'fiados' && (
          <FiadosPage
            key={fiadoFoco ?? 'todos'}
            fiadoId={fiadoFoco}
            onVerTodos={() => setFiadoFoco(undefined)}
            abrirOS={acessoDe('orders') === 'ok' ? abrirOSPorId : undefined}
            abrirNota={acessoDe('balcao') === 'ok' ? abrirVendaDoSite : undefined}
          />
        )}

        {currentView === 'pagar-equipe' && <PagamentosEquipe />}

        {currentView === 'cotacao' && <CotacaoPage />}

        {currentView === 'encomendas' && <EncomendasPage />}

        {currentView === 'pedidos-site' && lojaOnlineAtiva && <PedidosSitePage onAbrirVenda={permissions.balcao ? abrirVendaDoSite : undefined} />}

        {currentView === 'notas-fiscais' && fiscalAtivo && (
          <NotasFiscaisPage filtroInicial={notasFiltro} onAbrirVenda={permissions.balcao ? (id) => { setInitialBalcaoOrderId(id); setCurrentView('balcao'); } : undefined} />
        )}

        {currentView === 'clientes' && (
          <ClientesPage
            onOpenOrder={async (id) => {
              // A lista em memória tem só as OS recentes: OS antiga do cliente é buscada aqui
              let order = orders.find(o => o.id === id);
              if (!order) {
                const { data } = await supabase.from('service_orders').select('*, checklist_items(*), materials(*), payments(*)').eq('id', id).maybeSingle();
                order = data as unknown as typeof order;
              }
              if (order) { setSelectedOrder(order); setCurrentView('details'); }
            }}
            onOpenBalcaoOrder={permissions.balcao ? (id) => { setInitialBalcaoOrderId(id); setCurrentView('balcao'); } : undefined}
            onOpenFiado={permissions.fiados ? (id) => { setFiadoFoco(id); goTo('fiados'); } : undefined}
          />
        )}

        {currentView === 'fluxo-caixa' && (
          <CashFlowPage
            foco={caixaFoco}
            onFocoUsado={limparCaixaFoco}
            onSelectOrder={(orderId) => {
              const order = orders.find(o => o.id === orderId);
              if (order) { setSelectedOrder(order); setCurrentView('details'); }
            }}
            onSelectBalcaoOrder={(balcaoOrderId) => {
              setInitialBalcaoOrderId(balcaoOrderId);
              setCurrentView('balcao');
            }}
          />
        )}

        {currentView === 'satisfacao' && (
          <SatisfactionDashboardPage />
        )}

        {currentView === 'balcao' && (
          <VendaBalcaoPage
            initialOrderId={initialBalcaoOrderId}
            onInitialOrderConsumed={() => setInitialBalcaoOrderId(null)}
          />
        )}

        {currentView === 'estoque' && (
          <InventoryPage />
        )}

        {currentView === 'agenda' && (
          <AgendaPage
            onConvertToOS={(appt) => {
              setOrderFormInitialData({
                client_name: appt.client_name,
                client_phone: appt.client_phone,
                equipment: appt.equipment,
                service_description: appt.service_description,
                client_id: appt.client_id ?? undefined,
              });
              setCurrentView('new');
            }}
          />
        )}

        {currentView === 'quadro' && (
          <QuadroOficinaPage
            key={filtroQuadro}
            filtroInicial={filtroQuadro}
            onSelectOrder={(order) => {
              setAbrirEntrega(false);
              setSelectedOrder(order);
              setCurrentView('details');
            }}
            onPronta={(nova, voltar) => { setDesfazerPronta(() => voltar); setAvisoPronta(nova); }}
            onEntregar={(order) => {
              setAbrirEntrega(true);
              setSelectedOrder(order);
              setCurrentView('details');
            }}
          />
        )}

        {currentView === 'new' && (
          <OrderForm
            onSubmit={handleCreateOrder}
            onCancel={() => { setOrderFormInitialData(undefined); setCurrentView('dashboard'); }}
            isSubmitting={isCreating}
            initialData={orderFormInitialData}
          />
        )}

        {currentView === 'express' && (
          <ExpressCadastroPage 
            onBack={voltar} 
            onOrderCreated={async (orderId) => {
              // Buscar a OS criada e redirecionar para detalhes
              let createdOrder = orders.find(o => o.id === orderId);
              if (!createdOrder) {
                // Buscar diretamente no Supabase
                const { data, error } = await supabase
                  .from('service_orders')
                  .select('*')
                  .eq('id', orderId)
                  .single();
                if (error) {
                  toast.error('Erro ao buscar OS criada');
                  setCurrentView('dashboard');
                  return;
                }
                createdOrder = data;
              }
              if (createdOrder) {
                setSelectedOrder(createdOrder);
                setCurrentView('details');
                toast.success('OS criada com sucesso!');
              } else {
                setCurrentView('dashboard');
              }
            }}
          />
        )}

        {currentView === 'orders' && (
          <div className="space-y-4 animate-fade-in">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-foreground">
                {statusFilter ? `${statusFilter === 'aberta' ? '🟢 Abertas' : statusFilter === 'em_andamento' ? '🔵 Em Andamento' : '✅ Concluídas'}` : 'Todas as OS'}
              </h2>
              {statusFilter && (
                <button
                  onClick={() => setStatusFilter(null)}
                  className="text-xs font-medium text-blue-600 hover:text-blue-700 underline"
                >
                  Limpar filtro
                </button>
              )}
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
              <Input
                placeholder="Buscar por nome, telefone, placa ou ID..."
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setDbSearchResults(null); }}
                className="pl-10 h-11"
              />
              {isSearching && (
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground animate-pulse">buscando...</span>
              )}
            </div>
            
            {isLoading ? (
              <div className="space-y-3">
                {[...Array(3)].map((_, i) => (
                  <Skeleton key={i} className="h-32 rounded-xl" />
                ))}
              </div>
            ) : orders.length === 0 ? (
              <EmptyState onCreateNew={() => setCurrentView('new')} />
            ) : displayedOrders.length === 0 ? (
              <div className="text-center py-12">
                <Search className="h-12 w-12 text-muted-foreground mx-auto mb-3 opacity-50" />
                <p className="text-muted-foreground">
                  {statusFilter ? `Nenhuma OS ${statusFilter === 'aberta' ? 'aberta' : statusFilter === 'em_andamento' ? 'em andamento' : 'concluída'}` : `Nenhuma OS encontrada com "${searchQuery}"`}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {displayedOrders.map((order) => (
                  <OrderCard
                    key={order.id}
                    order={order}
                    onClick={() => handleOrderClick(order)}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {currentView === 'details' && selectedOrder && (
          <OrderDetails
            order={selectedOrder}
            onBack={handleBackFromDetails}
            onOpenMaterials={handleOpenMaterials}
            onStatusChange={handleStatusChange}
            onUpdateOrder={updateOrder}
            onChecklistItemToggle={handleChecklistToggle}
            onChecklistItemRating={handleChecklistRating}
            onChecklistItemObservations={handleChecklistObservations}
            onSignatureSave={handleSignatureSave}
            onDelete={handleDeleteOrder}
            onAddMaterial={handleAddMaterial}
            onRemoveMaterial={handleRemoveMaterial}
            onUpdateMaterial={handleUpdateMaterial}
            inventoryProducts={inventoryProducts}
            onAddPayment={handleAddPayment}
            onDeletePayment={handleDeletePayment}
            isCreatingPayment={isCreatingPayment}
            isDeletingPayment={isDeletingPayment}
            isUpdating={isUpdating}
            isAdmin={isAdmin}
            canAccessPayments={canAccessReports}
            onEtapaMudou={(os) => setSelectedOrder(prev => prev && prev.id === os.id ? { ...prev, ...os } : prev)}
            onPronta={(nova, voltar) => { setDesfazerPronta(() => voltar); setAvisoPronta(nova); }}
            abrirEntregaInicial={abrirEntrega}
          />
        )}

        {currentView === 'materials' && selectedOrder && isAdmin && (
          <MaterialsPage
            order={selectedOrder}
            mecanicos={mechanics}
            inventoryProducts={inventoryProducts}
            onBack={handleBackFromMaterials}
            onAddMaterial={handleAddMaterial}
            onRemoveMaterial={handleRemoveMaterial}
            onUpdateMaterial={handleUpdateMaterial}
            isUpdating={isUpdating}
            disabledAll={isCreatingMaterial || isUpdatingMaterial || isDeletingMaterial}
            isCreatingMaterial={isCreatingMaterial}
            isUpdatingMaterial={isUpdatingMaterial}
            isDeletingMaterial={isDeletingMaterial}
          />
        )}
      </main>

      {/* Bottom Navigation */}
      {currentView !== 'details' && currentView !== 'materials' && (
        menuNovo ? (
          <NavPrincipal
            ativa={areaAtual}
            visivel={(area) => areaVisivel(area, permissions, canAccess)}
            bloqueada={areaBloqueada}
            onArea={(area) => area === 'mais' ? setCurrentView('mais') : abrirArea(area)}
          />
        ) : (
          <BottomNav
            activeView={navView}
            onViewChange={(view) => setCurrentView(view)}
            isAdmin={isAdmin}
            onMenuNovo={() => trocarMenu(true)}
          />
        )
      )}

      <AgendaAlertModal onGoToAgenda={() => setCurrentView('agenda')} />
      <PedidoSiteAlerta ligado={avisoSiteLigado} onAbrirVenda={abrirVendaDoSite} onVerPedidos={() => setCurrentView('pedidos-site')} />
      {upgrade && <UpgradeModal {...upgrade} onClose={() => setUpgrade(null)} />}
      {avisoPronta && (
        <AvisoMotoProntaDialog
          order={avisoPronta}
          onDesfazer={desfazerPronta ? async () => { const ok = await desfazerPronta(); if (ok) { setDesfazerPronta(null); setAvisoPronta(null); } } : undefined}
          empresa={storeSettings?.company_name || ''}
          onFechar={() => {
            const marcada = { aviso_retirada_enviado_em: new Date().toISOString() };
            setSelectedOrder(prev => prev && prev.id === avisoPronta.id ? { ...prev, ...marcada } : prev);
            setAvisoPronta(null);
            setDesfazerPronta(null);
          }}
        />
      )}
    </div>
  );
}
