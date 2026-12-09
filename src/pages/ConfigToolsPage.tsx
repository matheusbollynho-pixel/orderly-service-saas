import { Button } from '@/components/ui/button';
import { useState, useEffect } from 'react';
import { useVehicleLabel } from '@/hooks/useVehicleLabel';
import { useServiceOrders } from '@/hooks/useServiceOrders';
import { useAuth } from '@/hooks/useAuth';
import { useStore } from '@/contexts/StoreContext';
import { useStoreSettings, StoreSettings, DEFAULT_INSPECTION_TERMS_TEXT, DEFAULT_DELIVERY_TERMS_TEXT } from '@/hooks/useStoreSettings';
import { usePlanFeatures } from '@/hooks/usePlanFeatures';
import { UpgradeModal } from '@/components/UpgradeModal';
import { WhatsappConexao } from '@/components/WhatsappConexao';
import { ChecklistEditor } from '@/components/ChecklistEditor';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Settings, Wallet, MessageSquare, CalendarCheck, Star, Cake, ShoppingCart, Store, Bot, Users, CreditCard, Send, Loader2, Lock, ArrowLeft } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { supabase } from '@/integrations/supabase/client';
import { Tags, ReceiptText } from 'lucide-react';
import { ConfigFiscal } from '@/components/fiscal/ConfigFiscal';
import { AVISO_LOJISTA_PADRAO, VARIAVEIS_AVISO_LOJISTA, montarAvisoLojista } from '../../supabase/functions/_shared/avisoLojista';
import { toast } from 'sonner';
import { TabelaJurosParcelas } from '@/components/cobranca/TabelaJurosParcelas';
import { ContasAsaas } from '@/components/cobranca/ContasAsaas';
import { MelhorEnvioConexao } from '@/components/config/MelhorEnvioConexao';
import { ConfigEntrega } from '@/components/config/ConfigEntrega';
import { EntregaBairros } from '@/components/config/EntregaBairros';

type MessageKey = 'whatsapp_confirmation_template' | 'whatsapp_satisfaction_template' | 'whatsapp_birthday_template' | 'whatsapp_balcao_followup_template' | 'whatsapp_lojista_aviso_template';

interface MessageConfig {
  key: MessageKey;
  label: string;
  icon: React.ElementType;
  variables: string[];
  preview: (template: string, company: string) => string;
}

const MESSAGE_CONFIGS: MessageConfig[] = [
  {
    key: 'whatsapp_confirmation_template',
    label: 'Confirmação de Agendamento',
    icon: CalendarCheck,
    variables: ['{{nome}}', '{{empresa}}', '{{data}}', '{{turno}}', '{{moto}}', '{{servico}}'],
    preview: (t, c) => t
      .replace(/\{\{nome\}\}/g, ', João')
      .replace(/\{\{empresa\}\}/g, c)
      .replace(/\{\{data\}\}/g, 'quarta-feira, 19/03/2026')
      .replace(/\{\{turno\}\}/g, 'Manhã')
      .replace(/\{\{moto\}\}/g, `Civic 2022`)
      .replace(/\{\{servico\}\}/g, 'Troca de óleo'),
  },
  {
    key: 'whatsapp_satisfaction_template',
    label: 'Pesquisa de Satisfação',
    icon: Star,
    variables: ['{{nome}}', '{{empresa}}', '{{link}}'],
    preview: (t, c) => t
      .replace(/\{\{nome\}\}/g, 'João')
      .replace(/\{\{empresa\}\}/g, c)
      .replace(/\{\{link\}\}/g, 'https://seusite.com/avaliar/abc123'),
  },
  {
    key: 'whatsapp_birthday_template',
    label: 'Aniversário',
    icon: Cake,
    variables: ['{{nome}}', '{{empresa}}'],
    preview: (t, c) => t
      .replace(/\{\{nome\}\}/g, ', João')
      .replace(/\{\{empresa\}\}/g, c),
  },
  {
    key: 'whatsapp_balcao_followup_template',
    label: 'Follow-up Balcão',
    icon: ShoppingCart,
    variables: ['{{nome}}', '{{empresa}}', '{{numero}}', '{{atendente}}', '{{link}}'],
    preview: (t, c) => t
      .replace(/\{\{nome\}\}/g, ', João')
      .replace(/\{\{empresa\}\}/g, c)
      .replace(/\{\{numero\}\}/g, '42')
      .replace(/\{\{atendente\}\}/g, `*Carlos* - ${c}`)
      .replace(/\{\{link\}\}/g, 'https://seusite.com/avaliar/loja'),
  },
  {
    key: 'whatsapp_lojista_aviso_template',
    label: 'Preço especial vencendo',
    icon: Tags,
    variables: VARIAVEIS_AVISO_LOJISTA,
    preview: (t, c) => {
      const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
      const d = new Date(`${hoje}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 3);
      return montarAvisoLojista(t, { nome: 'João', grupo: 'Lojista', loja: c, validoAte: d.toISOString().slice(0, 10), hoje, compraMinima: 300, validadeDias: 30 });
    },
  },
];

export default function ConfigToolsPage() {
  const { user } = useAuth();
  const { isOwner, role, loading: storeLoading, storeId, vehicleType } = useStore();
  const [salvandoTipo, setSalvandoTipo] = useState(false);
  const [usaAlmox, setUsaAlmox] = useState<boolean | null>(null);
  const [fiadoAprov, setFiadoAprov] = useState<boolean | null>(null);
  const [usaTurno, setUsaTurno] = useState<boolean | null>(null);

  // Abertura e fechamento do caixa (conferência da gaveta). Desligado por padrão.
  async function mudarTurnoCaixa(ligar: boolean) {
    if (!storeId) return;
    setUsaTurno(ligar);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase as any).from('store_settings').update({ usa_abertura_caixa: ligar }).eq('id', storeId);
    if (error) { setUsaTurno(!ligar); toast.error('Não consegui salvar: ' + error.message); return; }
    toast.success(ligar ? 'Abertura e fechamento do caixa ligados. Aparece no topo do Caixa.' : 'Abertura e fechamento do caixa desligados.');
  }

  // Almoxarifado: estoque de uso interno (ex.: estofaria). Desligado por padrão.
  async function mudarAlmoxarifado(ligar: boolean) {
    if (!storeId) return;
    setUsaAlmox(ligar);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase as any).from('store_settings').update({ usa_almoxarifado: ligar }).eq('id', storeId);
    if (error) { setUsaAlmox(!ligar); toast.error('Não consegui salvar: ' + error.message); return; }
    toast.success(ligar ? 'Almoxarifado ligado. A peça lançada na OS passa a sair do almoxarifado.' : 'Almoxarifado desligado. A peça lançada na OS volta a sair da loja.');
  }

  // Fiado só para cliente aprovado pelo dono/gerente. Desligado por padrão.
  async function mudarFiadoAprovacao(ligar: boolean) {
    if (!storeId) return;
    setFiadoAprov(ligar);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase as any).from('store_settings').update({ fiado_exige_aprovacao: ligar }).eq('id', storeId);
    if (error) { setFiadoAprov(!ligar); toast.error('Não consegui salvar: ' + error.message); return; }
    toast.success(ligar ? 'Fiado só para cliente aprovado. Libere cada cliente na ficha dele (Clientes).' : 'Fiado liberado para qualquer cliente.');
  }

  // Tipo de veículo da loja (moto, carro ou os dois). Muda rótulos e o checklist
  // das OS novas; recarrega a página para todo o sistema pegar o valor novo.
  async function mudarTipoVeiculo(novo: 'moto' | 'carro' | 'ambos') {
    if (!storeId || novo === vehicleType) return;
    setSalvandoTipo(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase as any).from('store_settings').update({ vehicle_type: novo }).eq('id', storeId);
    setSalvandoTipo(false);
    if (error) { toast.error('Não consegui salvar o tipo de veículo: ' + error.message); return; }
    toast.success('Tipo de veículo salvo. Recarregando...');
    setTimeout(() => window.location.reload(), 800);
  }
  const isRestrictedUser = !!user && role !== null && role !== 'owner';
  const { VEHICLE_CAP } = useVehicleLabel();
  const { canAccess, getUpgradeLink, getRequiredPlan } = usePlanFeatures();
  const iaLocked = !canAccess('ia-atendimento');
  const [showIaUpgrade, setShowIaUpgrade] = useState(false);
  const [showWppUpgrade, setShowWppUpgrade] = useState(false);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [removeOsId, setRemoveOsId] = useState('');
  const { settings, loading: loadingSettings, saving, saveSettings } = useStoreSettings();
  const [companyName, setCompanyName] = useState('');
  const [storePhone, setStorePhone] = useState('');
  const [storeAddress, setStoreAddress] = useState('');
  const [storeCnpj, setStoreCnpj] = useState('');
  const [storeInstagram, setStoreInstagram] = useState('');
  const [storeOwner, setStoreOwner] = useState('');
  // CNPJ de serviços (opcional): nota de serviço feita na prefeitura por outro CNPJ
  const [servicosCnpj, setServicosCnpj] = useState('');
  const [servicosRazao, setServicosRazao] = useState('');
  const [aiEnabled, setAiEnabled] = useState(true);
  const [aiNotes, setAiNotes] = useState('');
  const [instagramUrl, setInstagramUrl] = useState('');
  const [googleMapsUrl, setGoogleMapsUrl] = useState('');
  const [openingHours, setOpeningHours] = useState('');
  const [paymentMethods, setPaymentMethods] = useState('');
  const [iaRamo, setIaRamo] = useState('');
  const [iaOQueVende, setIaOQueVende] = useState('');
  const [iaServicos, setIaServicos] = useState('');
  const [iaNaoFaz, setIaNaoFaz] = useState('');
  const [siteUrl, setSiteUrl] = useState('');
  const [inspectionTermsText, setInspectionTermsText] = useState('');
  const [deliveryTermsText, setDeliveryTermsText] = useState('');
  const [templates, setTemplates] = useState<Record<MessageKey, string>>({
    whatsapp_confirmation_template: '',
    whatsapp_satisfaction_template: '',
    whatsapp_birthday_template: '',
    whatsapp_balcao_followup_template: '',
    whatsapp_lojista_aviso_template: '',
  });
  const [selectedMessage, setSelectedMessage] = useState<MessageKey>('whatsapp_confirmation_template');
  const [initialized, setInitialized] = useState(false);
  const [chatMessages, setChatMessages] = useState<{ role: 'user' | 'assistant'; content: string; suggestion?: string | null; applied?: boolean }[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [showRawNotes, setShowRawNotes] = useState(false);

  const { updateOrder, isUpdating } = useServiceOrders();

  useEffect(() => {
    if (settings && !initialized) {
      setCompanyName(settings.company_name);
      setStorePhone(settings.store_phone || '');
      setStoreAddress(settings.store_address || '');
      setStoreCnpj(settings.store_cnpj || '');
      setStoreInstagram(settings.store_instagram || '');
      setStoreOwner(settings.store_owner || '');
      setServicosCnpj((settings as { servicos_cnpj?: string | null }).servicos_cnpj || '');
      setServicosRazao((settings as { servicos_razao_social?: string | null }).servicos_razao_social || '');
      setAiEnabled(settings.ai_enabled ?? true);
      setAiNotes(settings.ai_notes || '');
      setInstagramUrl(settings.instagram_url || '');
      setGoogleMapsUrl(settings.google_maps_url || '');
      setOpeningHours(settings.opening_hours || '');
      setPaymentMethods(settings.payment_methods || '');
      setIaRamo(settings.ia_ramo || '');
      setIaOQueVende(settings.ia_o_que_vende || '');
      setIaServicos(settings.ia_servicos || '');
      setIaNaoFaz(settings.ia_nao_faz || '');
      setSiteUrl(settings.site_url || '');
      setInspectionTermsText(settings.inspection_terms_text || DEFAULT_INSPECTION_TERMS_TEXT);
      setDeliveryTermsText(settings.delivery_terms_text || DEFAULT_DELIVERY_TERMS_TEXT);
      setTemplates({
        whatsapp_confirmation_template: settings.whatsapp_confirmation_template,
        whatsapp_satisfaction_template: settings.whatsapp_satisfaction_template,
        whatsapp_birthday_template: settings.whatsapp_birthday_template,
        whatsapp_balcao_followup_template: settings.whatsapp_balcao_followup_template,
        whatsapp_lojista_aviso_template: settings.whatsapp_lojista_aviso_template || AVISO_LOJISTA_PADRAO,
      });
      setInitialized(true);
    }
  }, [settings, initialized]);

  function handleAlterarParaAberta(osId: string) {
    // Aceita colar com texto junto ("ID da OS: 800cd4b9-..."): pega só o código.
    const sanitizedId = osId.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0]?.toLowerCase();
    if (!sanitizedId) {
      toast.error('Não achei um ID de OS válido. Copie o ID que aparece no fim da OS.');
      return;
    }
    if (!updateOrder || typeof updateOrder !== 'function') return;
    updateOrder({ id: sanitizedId, status: 'aberta' }, { onSuccess: () => { setRemoveOsId(''); toast.success('OS voltou para "Aberta".'); } });
  }

  function handleSave() {
    // Site: aceita "www.loja.com.br" e completa o https://
    const site = siteUrl.trim().replace(/\s+/g, '');
    const siteFinal = site ? (/^https?:\/\//i.test(site) ? site : `https://${site}`) : null;
    saveSettings({
      company_name: companyName,
      store_phone: storePhone,
      store_address: storeAddress,
      store_cnpj: storeCnpj,
      store_instagram: storeInstagram,
      store_owner: storeOwner,
      servicos_cnpj: servicosCnpj.trim() || null,
      servicos_razao_social: servicosRazao.trim() || null,
      ai_enabled: aiEnabled,
      ai_notes: aiNotes,
      instagram_url: instagramUrl || null,
      google_maps_url: googleMapsUrl || null,
      opening_hours: openingHours || null,
      payment_methods: paymentMethods || null,
      ia_ramo: iaRamo.trim() || null,
      ia_o_que_vende: iaOQueVende.trim() || null,
      ia_servicos: iaServicos.trim() || null,
      ia_nao_faz: iaNaoFaz.trim() || null,
      site_url: siteFinal,
      inspection_terms_text: inspectionTermsText || DEFAULT_INSPECTION_TERMS_TEXT,
      delivery_terms_text: deliveryTermsText || DEFAULT_DELIVERY_TERMS_TEXT,
      ...templates,
    } as Partial<StoreSettings>);
  }

  async function handleChatSend() {
    const msg = chatInput.trim();
    if (!msg || chatLoading) return;
    const priorHistory = chatMessages;
    setChatInput('');
    setChatMessages(h => [...h, { role: 'user', content: msg }]);
    setChatLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke('ai-notes-assistant', {
        body: { message: msg, history: priorHistory, vehicle_label: VEHICLE_CAP },
      });
      if (error) throw error;
      setChatMessages(h => [...h, { role: 'assistant', content: data?.reply || 'Sem resposta.', suggestion: data?.suggestion || null }]);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Erro ao falar com a IA');
      setChatMessages(h => h.slice(0, -1));
      setChatInput(msg);
    } finally {
      setChatLoading(false);
    }
  }

  function handleApplySuggestion(index: number, suggestion: string) {
    setAiNotes(prev => (prev.trim() ? prev.trim() + '\n' + suggestion : suggestion));
    setChatMessages(h => h.map((m, i) => i === index ? { ...m, applied: true } : m));
    toast.success('Adicionado às notas! Clique em "Salvar" no fim da página pra confirmar.');
  }

  if (!user || (role !== null && isRestrictedUser)) {
    return <div className="p-8 text-center text-red-500">Acesso restrito.</div>;
  }

  if (storeLoading) {
    return <div className="p-8 text-center text-muted-foreground">Carregando configurações...</div>;
  }

  const currentConfig = MESSAGE_CONFIGS.find(m => m.key === selectedMessage)!;
  const currentTemplate = templates[selectedMessage];

  return (
    <div className="max-w-2xl mx-auto p-6">
      <div className="flex items-center gap-3 mb-6">
        <button
          type="button"
          title="Voltar"
          onClick={() => navigate('/')}
          className="text-muted-foreground hover:text-foreground transition-colors flex-shrink-0"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Settings size={24} /> Configurações
        </h1>
      </div>

      <Tabs defaultValue={['mensagens', 'ia', 'cobranca', 'ferramentas', 'fiscal', 'loja-online'].includes(searchParams.get('aba') || '') ? searchParams.get('aba')! : 'loja'}>
        {/* Abas que não cabem descem para a linha de baixo (antes rolavam para o lado com a barra escondida
            e "Equipe"/"Assinatura" ficavam fora da tela sem nenhum sinal de que existiam) */}
        <TabsList className="w-full mb-6 h-auto flex-wrap justify-start gap-1">
          <TabsTrigger value="loja" className="flex-1 shrink-0 flex items-center gap-2">
            <Store size={15} /> Loja
          </TabsTrigger>
          <TabsTrigger value="mensagens" className="flex-1 shrink-0 flex items-center gap-2">
            <MessageSquare size={15} /> Mensagens
          </TabsTrigger>
          <TabsTrigger value="ia" className="flex-1 shrink-0 flex items-center gap-2">
            <Bot size={15} /> IA
          </TabsTrigger>
          <TabsTrigger value="cobranca" className="flex-1 shrink-0 flex items-center gap-2">
            <Wallet size={15} /> Cobrança online
          </TabsTrigger>
          {isOwner && (settings as { fiscal_ativo?: boolean } | null)?.fiscal_ativo && (
            <TabsTrigger value="fiscal" className="flex-1 shrink-0 flex items-center gap-2">
              <ReceiptText size={15} /> Nota fiscal
            </TabsTrigger>
          )}
          {isOwner && (settings as { loja_online_ativa?: boolean } | null)?.loja_online_ativa && (
            <TabsTrigger value="loja-online" className="flex-1 shrink-0 flex items-center gap-2">
              <ShoppingCart size={15} /> Loja online
            </TabsTrigger>
          )}
          <TabsTrigger value="ferramentas" className="flex-1 shrink-0 flex items-center gap-2">
            <Settings size={15} /> Ferramentas
          </TabsTrigger>
          {isOwner && (
            <TabsTrigger value="colaboradores" className="flex-1 shrink-0 flex items-center gap-2" onClick={() => navigate('/colaboradores')}>
              <Users size={15} /> Equipe
            </TabsTrigger>
          )}
          {isOwner && (
            <TabsTrigger value="minha-conta" className="flex-1 shrink-0 flex items-center gap-2" onClick={() => navigate('/minha-conta')}>
              <CreditCard size={15} /> Assinatura
            </TabsTrigger>
          )}
        </TabsList>

        {/* ABA LOJA */}
        <TabsContent value="loja" className="space-y-4">
          {loadingSettings ? (
            <p className="text-sm text-neutral-400">Carregando...</p>
          ) : (
            <>
              {[
                { label: 'Nome da empresa', value: companyName, set: setCompanyName, placeholder: 'Ex: SpeedSeek Auto Center' },
                { label: 'Telefone / WhatsApp', value: storePhone, set: setStorePhone, placeholder: 'Ex: (75) 98804-6356' },
                { label: 'Endereço', value: storeAddress, set: setStoreAddress, placeholder: 'Ex: Rua das Oficinas, 123 - Cidade-BA' },
                { label: 'CNPJ', value: storeCnpj, set: setStoreCnpj, placeholder: 'Ex: 00.000.000/0001-00' },
                { label: 'Instagram (@handle)', value: storeInstagram, set: setStoreInstagram, placeholder: 'Ex: @speedseekos' },
                { label: 'Link Instagram (URL completa)', value: instagramUrl, set: setInstagramUrl, placeholder: 'Ex: https://www.instagram.com/speedseekos/' },
                { label: 'Link Google Maps (URL completa)', value: googleMapsUrl, set: setGoogleMapsUrl, placeholder: 'Ex: https://maps.app.goo.gl/...' },
                { label: 'Razão Social', value: storeOwner, set: setStoreOwner, placeholder: 'Ex: João da Silva ME' },
                { label: 'CNPJ de serviços (opcional — se a mão de obra sai por outro CNPJ)', value: servicosCnpj, set: setServicosCnpj, placeholder: 'Vazio = o mesmo CNPJ da loja' },
                { label: 'Razão social de serviços (opcional)', value: servicosRazao, set: setServicosRazao, placeholder: 'Vazio = a mesma razão social' },
              ].map(({ label, value, set, placeholder }) => (
                <div key={label} className="space-y-1">
                  <label className="text-xs text-neutral-400 font-medium">{label}</label>
                  <input
                    type="text"
                    value={value}
                    onChange={e => set(e.target.value)}
                    placeholder={placeholder}
                    className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200"
                  />
                </div>
              ))}

              {/* Tipo de veículo atendido */}
              <div className="space-y-1">
                <label className="text-xs text-neutral-400 font-medium">A loja atende</label>
                <select
                  title="Tipo de veículo"
                  value={vehicleType}
                  disabled={salvandoTipo}
                  onChange={e => mudarTipoVeiculo(e.target.value as 'moto' | 'carro' | 'ambos')}
                  className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200"
                >
                  <option value="moto">Motos</option>
                  <option value="carro">Carros</option>
                  <option value="ambos">Motos e carros</option>
                </select>
                <p className="text-xs text-neutral-500">Em "Motos e carros", cada veículo é marcado como moto ou carro e a OS usa o checklist certo. Vale para as OS novas.</p>
              </div>

              {/* Almoxarifado */}
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm text-neutral-200">
                  <input
                    type="checkbox"
                    checked={usaAlmox ?? !!settings?.usa_almoxarifado}
                    onChange={e => mudarAlmoxarifado(e.target.checked)}
                    className="h-4 w-4"
                  />
                  Usar almoxarifado (estoque de uso interno)
                </label>
                <p className="text-xs text-neutral-500">O produto passa a ter saldo na loja e no almoxarifado, com transferência entre os dois. A peça lançada na OS sai do almoxarifado. Bom para estofaria e oficina que usam material da loja.</p>
              </div>

              {/* Fiado só para cliente aprovado */}
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm text-neutral-200">
                  <input
                    type="checkbox"
                    checked={fiadoAprov ?? !!(settings as { fiado_exige_aprovacao?: boolean } | null)?.fiado_exige_aprovacao}
                    onChange={e => mudarFiadoAprovacao(e.target.checked)}
                    className="h-4 w-4"
                  />
                  Fiado só para cliente aprovado
                </label>
                <p className="text-xs text-neutral-500">Só vende fiado para cliente cadastrado e liberado na ficha dele (Clientes). Quem libera: o dono ou quem tiver a permissão "Aprovar fiado". O limite de fiado do cliente vale mesmo com esta opção desligada.</p>
              </div>

              {/* Abertura e fechamento do caixa */}
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-sm text-neutral-200">
                  <input
                    type="checkbox"
                    checked={usaTurno ?? !!(settings as { usa_abertura_caixa?: boolean } | null)?.usa_abertura_caixa}
                    onChange={e => mudarTurnoCaixa(e.target.checked)}
                    className="h-4 w-4"
                  />
                  Abrir e fechar o caixa (conferir a gaveta)
                </label>
                <p className="text-xs text-neutral-500">Abre o dia com o troco e, no fechamento, conta o dinheiro da gaveta e mostra se sobrou ou faltou. Bom quando mais de uma pessoa mexe no caixa.</p>
              </div>

              {/* Checklist da OS personalizado */}
              {storeId && settings && (
                <div className="space-y-2">
                  <label className="text-xs text-neutral-400 font-medium">Checklist da OS</label>
                  <p className="text-xs text-neutral-500">Monte o checklist do jeito que a loja usa. Vale para as OS novas; as já abertas não mudam.</p>
                  {vehicleType !== 'carro' && <ChecklistEditor storeId={storeId} tipo="moto" salvo={settings.checklist_moto} />}
                  {vehicleType !== 'moto' && <ChecklistEditor storeId={storeId} tipo="carro" salvo={settings.checklist_carro} />}
                </div>
              )}

              {/* Horário de Funcionamento */}
              <div className="space-y-1">
                <label className="text-xs text-neutral-400 font-medium">Horário de Funcionamento</label>
                <textarea
                  rows={3}
                  value={openingHours}
                  onChange={e => setOpeningHours(e.target.value)}
                  placeholder={`Ex:\nSeg a Sex: 08h às 18h\nSábados: 08h às 12h\nDomingos: Fechado`}
                  className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200"
                />
                <p className="text-xs text-neutral-500">Usado pela IA para informar clientes sobre o funcionamento</p>
              </div>

              {/* Formas de Pagamento */}
              <div className="space-y-1">
                <label className="text-xs text-neutral-400 font-medium">Formas de Pagamento Aceitas</label>
                <input
                  type="text"
                  value={paymentMethods}
                  onChange={e => setPaymentMethods(e.target.value)}
                  placeholder="Ex: PIX, Dinheiro, Cartão de crédito/débito"
                  className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200"
                />
                <p className="text-xs text-neutral-500">Usado pela IA para informar clientes sobre pagamento</p>
              </div>

              {/* Como a IA apresenta a loja (perfil público: só estes campos e os de cima vão para as IAs) */}
              <div className="border border-white/10 rounded-lg p-3 space-y-3 bg-black/20">
                <div>
                  <p className="text-xs text-neutral-400 font-semibold uppercase tracking-wide">Como a IA apresenta sua loja</p>
                  <p className="text-xs text-neutral-500">A IA só fala da loja o que estiver escrito aqui e nos campos acima. O que ficar vazio, ela responde que vai confirmar com a equipe. Chaves, telefone do dono e dados fiscais nunca vão para a IA.</p>
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-neutral-400 font-medium">Ramo da loja</label>
                  <input type="text" value={iaRamo} maxLength={200} onChange={e => setIaRamo(e.target.value)}
                    placeholder="Ex: Oficina de motos / Acessórios automotivos e estofaria"
                    className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200" />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-neutral-400 font-medium">O que vendemos</label>
                  <textarea rows={2} value={iaOQueVende} maxLength={1000} onChange={e => setIaOQueVende(e.target.value)}
                    placeholder="Ex: Peças e acessórios para carros e motos, produtos de limpeza automotiva (Vonixx), tapetes, capas de banco"
                    className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200" />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-neutral-400 font-medium">Serviços que fazemos</label>
                  <textarea rows={2} value={iaServicos} maxLength={1000} onChange={e => setIaServicos(e.target.value)}
                    placeholder="Ex: Higienização de bancos, reforma de estofado, solda"
                    className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200" />
                  <p className="text-xs text-neutral-500">A IA só confirma serviço que estiver aqui.</p>
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-neutral-400 font-medium">O que NÃO fazemos</label>
                  <textarea rows={2} value={iaNaoFaz} maxLength={1000} onChange={e => setIaNaoFaz(e.target.value)}
                    placeholder="Ex: Remendo de pneu, retífica de motor"
                    className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200" />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-neutral-400 font-medium">Site da loja (se tiver)</label>
                  <input type="text" value={siteUrl} onChange={e => setSiteUrl(e.target.value)}
                    placeholder="Ex: www.minhaloja.com.br"
                    className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200" />
                  <p className="text-xs text-neutral-500">Com a loja online ligada, a IA manda o link do site e de cada produto.</p>
                </div>
              </div>

              {/* Termos de Assinatura (Inspeção e Entrega) */}
              <div className="border border-white/10 rounded-lg p-3 space-y-3 bg-black/20">
                <p className="text-xs text-neutral-400 font-semibold uppercase tracking-wide">Termos de Assinatura (OS)</p>

                <div className="space-y-1">
                  <label className="text-xs text-neutral-400 font-medium">Termo de Inspeção do Veículo</label>
                  <textarea
                    rows={5}
                    value={inspectionTermsText}
                    onChange={e => setInspectionTermsText(e.target.value)}
                    placeholder={DEFAULT_INSPECTION_TERMS_TEXT}
                    className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs text-neutral-400 font-medium">Termo de Entrega do Veículo</label>
                  <textarea
                    rows={4}
                    value={deliveryTermsText}
                    onChange={e => setDeliveryTermsText(e.target.value)}
                    placeholder={DEFAULT_DELIVERY_TERMS_TEXT}
                    className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200"
                  />
                </div>

                <p className="text-xs text-neutral-500">Texto que o cliente confirma antes de assinar na tela e que sai impresso no PDF da Ordem de Serviço.</p>
              </div>

              <Button className="w-full" disabled={saving} onClick={handleSave}>
                {saving ? 'Salvando...' : 'Salvar informações'}
              </Button>

              {isOwner && <EntregaBairros />}
            </>
          )}
        </TabsContent>

        {/* ABA IA */}
        <TabsContent value="ia" className="space-y-4">
          {showIaUpgrade && (
            <UpgradeModal
              feature="IA 24h"
              requiredPlan={getRequiredPlan('ia-atendimento')}
              upgradeLink={getUpgradeLink('ia-atendimento')}
              onClose={() => setShowIaUpgrade(false)}
            />
          )}
          {iaLocked ? (
            <div className="border border-white/10 rounded-lg p-6 bg-black/20 flex flex-col items-center text-center gap-3">
              <div className="bg-primary/10 p-3 rounded-full">
                <Lock className="h-6 w-6 text-primary" />
              </div>
              <div>
                <p className="text-sm font-semibold text-neutral-200">IA de atendimento é exclusiva do plano Premium</p>
                <p className="text-xs text-neutral-500 mt-1 max-w-sm">Assistente virtual 24h no WhatsApp (Max) e preenchimento de produtos por IA no estoque. Assine o Premium pra liberar.</p>
              </div>
              <Button onClick={() => setShowIaUpgrade(true)} className="gap-1.5">
                <Star className="h-4 w-4" /> Ver plano Premium
              </Button>
            </div>
          ) : loadingSettings ? (
            <p className="text-sm text-neutral-400">Carregando...</p>
          ) : (
            <>
              <div className="flex items-center justify-between p-3 border border-white/10 rounded-lg bg-black/20">
                <div>
                  <p className="text-sm font-medium text-neutral-200">Assistente Virtual (WhatsApp)</p>
                  <p className="text-xs text-neutral-500">Ativa ou desativa o atendimento automático por IA</p>
                </div>
                <button
                  type="button"
                  onClick={() => setAiEnabled(v => !v)}
                  title={aiEnabled ? 'Desativar IA' : 'Ativar IA'}
                  className={cn(
                    'relative w-11 h-6 rounded-full transition-colors',
                    aiEnabled ? 'bg-primary' : 'bg-white/20'
                  )}
                >
                  <span className={cn(
                    'absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform',
                    aiEnabled ? 'translate-x-5' : 'translate-x-0'
                  )} />
                </button>
              </div>

              <div className="border border-white/10 rounded-lg bg-black/20 overflow-hidden">
                <div className="px-3 pt-3 pb-2 flex items-start gap-2">
                  <Bot className="h-4 w-4 text-primary mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-neutral-200">Ensine a IA sobre sua oficina</p>
                    <p className="text-xs text-neutral-500">Conte preços, restrições, horários, promoções e tom de atendimento — ela guarda como regra e usa pra atender seus clientes no WhatsApp.</p>
                  </div>
                </div>

                {chatMessages.length === 0 && (
                  <div className="mx-3 mb-2 border border-white/10 rounded-lg p-2.5 bg-black/20 space-y-1">
                    <p className="text-xs text-neutral-500">Exemplos do que contar:</p>
                    <ul className="text-xs text-neutral-500 space-y-0.5">
                      <li>🔧 "Fazemos funilaria, pintura e customização"</li>
                      <li>💰 "Troca de óleo a partir de R$ 45, revisão completa R$ 120"</li>
                      <li>🚫 {VEHICLE_CAP === 'Carro' ? '"Não atendemos carros acima de 2.0"' : '"Não atendemos motos acima de 600cc"'}</li>
                      <li>⏰ {`"Deixar ${VEHICLE_CAP === 'Moto' ? 'a moto' : 'o ' + VEHICLE_CAP.toLowerCase()} o dia todo pra serviços grandes"`}</li>
                    </ul>
                  </div>
                )}

                {chatMessages.length > 0 && (
                  <div className="max-h-72 overflow-y-auto px-3 space-y-2 pb-2">
                    {chatMessages.map((m, i) => (
                      <div key={i} className={cn('flex flex-col gap-1.5', m.role === 'user' ? 'items-end' : 'items-start')}>
                        <div className={cn('text-xs rounded-lg px-3 py-2 max-w-[85%] whitespace-pre-wrap', m.role === 'user' ? 'bg-primary/20 text-neutral-100' : 'bg-white/5 text-neutral-300')}>
                          {m.content}
                        </div>
                        {m.suggestion && (
                          <div className="max-w-[85%] border border-primary/40 rounded-lg p-2 bg-primary/10 space-y-1.5">
                            <p className="text-[11px] text-neutral-400">Regra sugerida:</p>
                            <p className="text-xs text-neutral-200">"{m.suggestion}"</p>
                            <Button
                              size="sm"
                              variant={m.applied ? 'outline' : 'default'}
                              disabled={m.applied}
                              onClick={() => handleApplySuggestion(i, m.suggestion!)}
                              className="h-7 text-xs w-full"
                            >
                              {m.applied ? '✓ Adicionado' : '+ Adicionar às notas'}
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                    {chatLoading && (
                      <div className="text-xs text-neutral-500 flex items-center gap-1.5">
                        <Loader2 className="h-3 w-3 animate-spin" /> pensando...
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-2 p-3 border-t border-white/10">
                  <input
                    type="text"
                    value={chatInput}
                    onChange={e => setChatInput(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && !e.shiftKey && handleChatSend()}
                    placeholder={VEHICLE_CAP === 'Carro' ? 'Ex: não atendemos carro acima de 2.0 turbo' : 'Ex: não atendemos moto acima de 600cc'}
                    disabled={chatLoading}
                    className="flex-1 h-9 px-3 rounded-md border border-white/20 bg-black/30 text-sm text-neutral-200 placeholder:text-neutral-600"
                  />
                  <Button size="icon" className="h-9 w-9 flex-shrink-0" disabled={chatLoading || !chatInput.trim()} onClick={handleChatSend}>
                    {chatLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  </Button>
                </div>

                <div className="border-t border-white/10 px-3 py-2">
                  <button type="button" onClick={() => setShowRawNotes(v => !v)} className="text-xs text-neutral-500 hover:text-neutral-300">
                    {showRawNotes ? '▲ Ocultar' : '▼ Ver/editar'} notas salvas {aiNotes.trim() ? '' : '(vazio)'}
                  </button>
                  {showRawNotes && (
                    <textarea
                      rows={6}
                      value={aiNotes}
                      onChange={e => setAiNotes(e.target.value)}
                      placeholder="Nenhuma nota ainda — converse com a IA acima pra começar a adicionar."
                      className="w-full mt-2 p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200"
                    />
                  )}
                </div>
              </div>

              <Button className="w-full" disabled={saving} onClick={handleSave}>
                {saving ? 'Salvando...' : 'Salvar configurações da IA'}
              </Button>
            </>
          )}
        </TabsContent>

        {/* ABA COBRANÇA ONLINE (Asaas) */}
        <TabsContent value="cobranca" className="space-y-4">
          <ContasAsaas />
          <TabelaJurosParcelas />
        </TabsContent>

        {/* ABA LOJA ONLINE (só o dono): conta do Melhor Envio + entrega e pagamento do site */}
        <TabsContent value="loja-online" className="space-y-4">
          {isOwner ? <><MelhorEnvioConexao /><ConfigEntrega /></> : <p className="text-sm text-muted-foreground">Só o dono da loja mexe aqui.</p>}
        </TabsContent>

        {/* ABA NOTA FISCAL (só com o módulo fiscal ligado) */}
        <TabsContent value="fiscal" className="space-y-4">
          <ConfigFiscal />
        </TabsContent>

        {/* ABA FERRAMENTAS */}
        <TabsContent value="ferramentas" className="space-y-6">
          <div className="w-full flex flex-col gap-2">
            <label htmlFor="removeOsId" className="text-xs text-neutral-400 mb-1 font-medium">
              ID da OS para tirar de Concluída e Entregue:
            </label>
            <input
              id="removeOsId"
              type="text"
              value={removeOsId}
              onChange={e => setRemoveOsId(e.target.value)}
              placeholder="Cole o ID da OS aqui"
              className="w-full p-2 border border-white/20 rounded text-xs bg-black/30 text-neutral-200 mb-2"
            />
            <Button
              variant="default"
              className="w-full flex items-center gap-2"
              disabled={!removeOsId.trim() || isUpdating}
              onClick={() => handleAlterarParaAberta(removeOsId)}
            >
              <Settings size={18} /> Alterar OS para "Aberta"
            </Button>
          </div>

        </TabsContent>

        {/* ABA MENSAGENS */}
        <TabsContent value="mensagens" className="space-y-4">
          {showWppUpgrade && (
            <UpgradeModal
              feature="WhatsApp automático"
              requiredPlan={getRequiredPlan('pos-venda')}
              upgradeLink={getUpgradeLink('pos-venda')}
              onClose={() => setShowWppUpgrade(false)}
            />
          )}
          {isOwner && <WhatsappConexao bloqueadoPlano={!canAccess('pos-venda')} onUpgrade={() => setShowWppUpgrade(true)} />}
          {loadingSettings ? (
            <p className="text-sm text-neutral-400">Carregando...</p>
          ) : (
            <>
              {/* Nome da empresa (global) */}
              <div className="space-y-1">
                <label className="text-xs text-neutral-400 font-medium">Nome da empresa (usado em todas as mensagens)</label>
                <input
                  type="text"
                  value={companyName}
                  onChange={e => setCompanyName(e.target.value)}
                  placeholder="Ex: SpeedSeek Auto Center"
                  className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200"
                />
              </div>

              {/* Seletor de mensagem */}
              <div className="grid grid-cols-2 gap-2">
                {MESSAGE_CONFIGS.map(cfg => {
                  const Icon = cfg.icon;
                  return (
                    <button
                      key={cfg.key}
                      type="button"
                      onClick={() => setSelectedMessage(cfg.key)}
                      className={cn(
                        'flex items-center gap-2 p-3 rounded-lg border text-sm font-medium transition-colors text-left',
                        selectedMessage === cfg.key
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-white/10 bg-black/20 text-neutral-300 hover:border-white/30'
                      )}
                    >
                      <Icon size={16} className="flex-shrink-0" />
                      {cfg.label}
                    </button>
                  );
                })}
              </div>

              {/* Editor da mensagem selecionada */}
              <div className="border border-white/10 rounded-lg p-4 space-y-3">
                <h3 className="text-sm font-semibold text-neutral-200 flex items-center gap-2">
                  <currentConfig.icon size={15} />
                  {currentConfig.label}
                </h3>

                <div className="flex flex-wrap gap-1">
                  {currentConfig.variables.map(v => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setTemplates(prev => ({ ...prev, [selectedMessage]: prev[selectedMessage] + v }))}
                      className="text-xs bg-white/10 hover:bg-white/20 text-neutral-300 px-2 py-0.5 rounded font-mono transition-colors"
                    >
                      {v}
                    </button>
                  ))}
                </div>

                <textarea
                  rows={10}
                  value={currentTemplate}
                  onChange={e => setTemplates(prev => ({ ...prev, [selectedMessage]: e.target.value }))}
                  placeholder="Digite a mensagem..."
                  className="w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200 font-mono"
                />

                <div className="border border-white/10 rounded p-3 bg-black/20">
                  <p className="text-xs text-neutral-500 mb-2 font-medium">Pré-visualização</p>
                  <pre className="text-xs text-neutral-300 whitespace-pre-wrap font-sans">
                    {currentConfig.preview(currentTemplate, companyName || 'Minha Oficina')}
                  </pre>
                </div>
              </div>

              <Button className="w-full" disabled={saving} onClick={handleSave}>
                {saving ? 'Salvando...' : 'Salvar todas as mensagens'}
              </Button>
            </>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
