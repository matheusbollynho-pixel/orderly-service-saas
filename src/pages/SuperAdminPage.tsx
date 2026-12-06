import { confirmar } from '@/components/v2/Confirmacao';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { useSuperAdmin } from '@/hooks/useSuperAdmin';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  Loader2, Users, CheckCircle, XCircle, ChevronRight, ArrowLeft, Plus,
  Wifi, WifiOff, Pencil, Save, Calendar, DollarSign, AlertTriangle,
  Ban, RefreshCw, Phone, Building2, CreditCard, FlaskConical, Bolt, LogIn, Cpu, Send, ListChecks
} from 'lucide-react';
import { toast } from 'sonner';

interface Subscription {
  id: string;
  asaas_payment_id: string | null;
  asaas_customer_id: string | null;
  plan: string;
  status: 'pending' | 'active' | 'overdue' | 'cancelled';
  owner_name: string;
  owner_email: string;
  owner_phone: string | null;
  amount: number | null;
  due_date: string | null;
  paid_at: string | null;
  created_at: string;
}

interface StoreClient {
  store_id: string;
  company_name: string | null;
  store_phone: string | null;
  plan: string | null;
  active: boolean | null;
  created_at: string;
  whatsapp_instance_url: string | null;
  whatsapp_instance_token: string | null;
  whatsapp_provider: string | null;
  subscription: Subscription | null;
  custom_features: string[] | null;
  ai_spend_month_brl: number;
  ai_monthly_budget_brl: number | null;
  ai_budget_avulso_desde: string | null;
  situacao: Situacao | null;
}

// Resposta de situacao_loja() no banco — a MESMA regra que trava o cliente
interface Situacao {
  situacao: 'liberada' | 'aviso' | 'bloqueada';
  motivo: string;
  plano: string;
  valor: number | null;
  vencimento: string | null;
  dias: number | null;
  bloqueia_em: string | null;
}

const MOTIVO_LABELS: Record<string, string> = {
  em_dia: 'em dia',
  vencendo: 'vence em breve',
  vencida_tolerancia: 'venceu, ainda na tolerância de 3 dias',
  vencida: 'assinatura vencida',
  cancelada: 'assinatura cancelada',
  desativada: 'bloqueada por você no painel',
  teste_acabou: 'teste grátis acabou',
  teste_acabando: 'teste grátis acabando',
  em_teste: 'em teste grátis',
  sem_assinatura: 'sem assinatura (não trava)',
  pendente: 'assinatura pendente (não trava)',
};

const SITUACAO_CORES: Record<string, string> = {
  liberada: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
  aviso: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
  bloqueada: 'bg-red-500/20 text-red-300 border-red-500/30',
};

const ALL_FEATURES = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'new', label: 'Nova OS' },
  { id: 'express', label: 'Express' },
  { id: 'orders', label: 'Ordens' },
  { id: 'agenda', label: 'Agenda' },
  { id: 'quadro', label: 'Oficina' },
  { id: 'fluxo-caixa', label: 'Caixa' },
  { id: 'balcao', label: 'Balcão' },
  { id: 'reports', label: 'Relatórios' },
  { id: 'boletos', label: 'Boletos' },
  { id: 'fiados', label: 'Fiados' },
  { id: 'estoque', label: 'Estoque' },
  { id: 'mechanics', label: 'Equipe' },
  { id: 'pos-venda', label: 'Pós-Venda' },
  { id: 'satisfacao', label: 'Satisfação' },
  { id: 'ia-atendimento', label: 'IA (Max 24h + Estoque)' },
];

const BASIC_FEATURES = ['dashboard', 'new', 'express', 'orders', 'agenda', 'quadro', 'mechanics'];
const ALL_FEATURE_IDS = ALL_FEATURES.map(f => f.id);
// Pro tem tudo, exceto IA — IA é exclusiva do Premium (e liberável manualmente aqui embaixo)
const PRO_FEATURES = ALL_FEATURE_IDS.filter(id => id !== 'ia-atendimento');
const PLAN_FEATURES_BY_PLAN: Record<string, string[]> = {
  trial: ALL_FEATURE_IDS,
  basic: BASIC_FEATURES,
  pro: PRO_FEATURES,
  premium: ALL_FEATURE_IDS,
  enterprise: ALL_FEATURE_IDS,
};

const PLAN_LABELS: Record<string, string> = {
  basic: 'Básico',
  pro: 'Profissional',
  premium: 'Premium',
};

// Cotação aproximada USD -> BRL, só pra exibir o gasto — manter igual à de supabase/functions/_shared/aiUsage.ts
const USD_TO_BRL = 5.3;

// Orçamento de IA incluído por mês, em R$, por plano — manter igual ao PLAN_BUDGET_BRL de supabase/functions/_shared/aiUsage.ts
// Básico e Pro não vendem IA (só Premium) — R$0 bloqueia de verdade no backend.
const AI_PLAN_BUDGET_BRL: Record<string, number> = {
  trial: 2,
  basic: 0,
  pro: 0,
  premium: 20,
  enterprise: Infinity,
};

const PLAN_COLORS: Record<string, string> = {
  basic: 'bg-slate-500/20 text-slate-300 border-slate-500/30',
  pro: 'bg-blue-500/20 text-blue-300 border-blue-500/30',
  premium: 'bg-amber-500/20 text-amber-300 border-amber-500/30',
};

// Recursos que enviam WhatsApp de verdade — usado pro painel "última vez que funcionou"
const WHATSAPP_FEATURES: { id: string; label: string }[] = [
  { id: 'max_atendimento', label: 'Max (IA 24h)' },
  { id: 'satisfacao', label: 'Pesquisa de Satisfação' },
  { id: 'agendamento_confirmacao', label: 'Confirmação de Agendamento' },
  { id: 'aniversario', label: 'Aniversário' },
  { id: 'fiado_cobranca', label: 'Cobrança de Fiado' },
  { id: 'balcao_followup', label: 'Follow-up Balcão' },
  { id: 'lembrete_manutencao', label: 'Lembrete de Manutenção' },
  { id: 'boleto_alerta', label: 'Alerta de Boleto' },
  { id: 'os_pronta', label: 'OS Pronta pra Retirada' },
];

function tempoRelativo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return 'agora mesmo';
  if (min < 60) return `há ${min} min`;
  const horas = Math.floor(min / 60);
  if (horas < 24) return `há ${horas}h`;
  const dias = Math.floor(horas / 24);
  if (dias < 30) return `há ${dias} dia${dias > 1 ? 's' : ''}`;
  const meses = Math.floor(dias / 30);
  return `há ${meses} mês${meses > 1 ? 'es' : ''}`;
}

const STATUS_CONFIG: Record<string, { label: string; color: string; icon: React.ElementType }> = {
  active:    { label: 'Ativo',      color: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30', icon: CheckCircle },
  pending:   { label: 'Pendente',   color: 'bg-yellow-500/20 text-yellow-300 border-yellow-500/30',   icon: AlertTriangle },
  overdue:   { label: 'Vencido',    color: 'bg-red-500/20 text-red-300 border-red-500/30',             icon: AlertTriangle },
  cancelled: { label: 'Cancelado',  color: 'bg-slate-500/20 text-slate-400 border-slate-500/30',       icon: XCircle },
};

function fmt(dateStr: string | null) {
  if (!dateStr) return '—';
  const [year, month, day] = dateStr.split('T')[0].split('-');
  return `${day}/${month}/${year}`;
}

function fmtMoney(val: number | null) {
  if (!val) return '—';
  return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function daysUntil(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const diff = new Date(dateStr).getTime() - Date.now();
  return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

// Update que falha alto: se o RLS barrar, o Supabase não dá erro, só altera 0 linhas.
// Sem isso a tela mostrava "salvo" e nada mudava no banco.
async function atualizar(table: string, values: Record<string, any>, id: string) {
  const { data, error } = await (supabase as any).from(table).update(values).eq('id', id).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('O banco recusou a alteração (sem permissão de super admin)');
}

export default function SuperAdminPage() {
  const navigate = useNavigate();
  const { isSuperAdmin, loading: authLoading } = useSuperAdmin();
  const [clients, setClients] = useState<StoreClient[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<StoreClient | null>(null);
  const [testingWpp, setTestingWpp] = useState(false);
  const [wppStatus, setWppStatus] = useState<string | null>(null);
  const [showNewClient, setShowNewClient] = useState(false);
  const [showDemo, setShowDemo] = useState(false);
  const [creating, setCreating] = useState(false);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const [demoClient, setDemoClient] = useState({ company_name: '', owner_email: '', owner_password: '', store_phone: '' });
  const [saving, setSaving] = useState(false);
  const [editWpp, setEditWpp] = useState(false);
  const [editPlan, setEditPlan] = useState(false);
  const [editSub, setEditSub] = useState(false);
  const [editFeatures, setEditFeatures] = useState(false);
  const [customFeatures, setCustomFeatures] = useState<string[] | null>(null);
  const [wppUrl, setWppUrl] = useState('');
  const [wppToken, setWppToken] = useState('');
  const [testPhone, setTestPhone] = useState('');
  const [sendingTest, setSendingTest] = useState(false);
  const [sendLog, setSendLog] = useState<Record<string, { created_at: string; success: boolean }>>({});
  const [loadingSendLog, setLoadingSendLog] = useState(false);
  const [editAiBudget, setEditAiBudget] = useState(false);
  const [aiBudgetInput, setAiBudgetInput] = useState('');
  const [aiAvulso, setAiAvulso] = useState(false);
  const [savingAiBudget, setSavingAiBudget] = useState(false);
  const [globalErrorsByStore, setGlobalErrorsByStore] = useState<{ storeId: string; nome: string; recursos: { feature: string; count: number; last: string; lastError: string }[] }[]>([]);
  const [failedCronsGlobal, setFailedCronsGlobal] = useState<{ jobname: string; count: number; last: string; lastError: string }[]>([]);
  const [loadingGlobalErrors, setLoadingGlobalErrors] = useState(false);
  const [wppProvider, setWppProvider] = useState('uazapi');
  const [newPlan, setNewPlan] = useState('basic');
  const [subAmount, setSubAmount] = useState('');
  const [liberarAte, setLiberarAte] = useState('');
  const [valorPago, setValorPago] = useState('');
  const [acaoLoja, setAcaoLoja] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [impersonating, setImpersonating] = useState(false);

  const [newClient, setNewClient] = useState({
    company_name: '',
    store_phone: '',
    owner_name: '',
    owner_email: '',
    owner_password: '',
    plan: 'basic',
    amount: '',
    due_date: '',
    whatsapp_instance_url: '',
    whatsapp_instance_token: '',
  });

  useEffect(() => {
    if (!authLoading && !isSuperAdmin) navigate('/');
  }, [authLoading, isSuperAdmin]);

  useEffect(() => {
    if (!isSuperAdmin) return;
    loadClients();
    loadGlobalErrors();
  }, [isSuperAdmin]);

  useEffect(() => {
    if (selected) {
      setWppUrl(selected.whatsapp_instance_url || '');
      setWppToken(selected.whatsapp_instance_token || '');
      setWppProvider(selected.whatsapp_provider || 'uazapi');
      setTestPhone('');
      setEditAiBudget(false);
      setAiBudgetInput(selected.ai_monthly_budget_brl != null ? String(selected.ai_monthly_budget_brl) : '');
      setAiAvulso(!!selected.ai_budget_avulso_desde);
      loadSendLog(selected.store_id);
      setNewPlan(selected.plan || 'basic');
      setSubAmount(selected.subscription?.amount?.toString() || '');
      setCustomFeatures(selected.custom_features ?? null);
      setValorPago(selected.subscription?.amount?.toString() || '');
      // Data LOCAL (toISOString é UTC: à noite pulava um dia)
      const umMes = new Date();
      umMes.setMonth(umMes.getMonth() + 1);
      setLiberarAte(`${umMes.getFullYear()}-${String(umMes.getMonth() + 1).padStart(2, '0')}-${String(umMes.getDate()).padStart(2, '0')}`);
      setWppStatus(null);
      setEditWpp(false);
      setEditPlan(false);
      setEditSub(false);
      setEditFeatures(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.store_id]);

  // silencioso = recarrega sem trocar a tela inteira pelo spinner (usado depois
  // de salvar algo no detalhe). Também atualiza a loja aberta com o dado novo —
  // antes, depois de Liberar/Dar baixa, o quadro Assinatura ficava com a data velha.
  const loadClients = async (silencioso = false) => {
    if (!silencioso) setLoading(true);
    const sb = supabase as any;

    const { data: stores } = await sb
      .from('store_settings')
      .select('id, company_name, store_phone, plan, active, created_at, whatsapp_instance_url, whatsapp_provider, custom_features, ai_monthly_budget_brl, ai_budget_avulso_desde')
      .order('created_at', { ascending: false });

    if (!stores) { setLoading(false); return; }

    // Token do WhatsApp não é lido direto da tabela (fica escondido do navegador): função só para super admin
    const { data: tokensWpp, error: wppErr } = await sb.rpc('admin_lojas_whatsapp');
    if (wppErr) toast.error('Não consegui ler os tokens do WhatsApp: ' + wppErr.message);
    const tokenPorLoja: Record<string, string | null> = {};
    (tokensWpp || []).forEach((r: any) => { tokenPorLoja[r.store_id] = r.whatsapp_instance_token; });

    const { data: subs } = await sb
      .from('saas_subscriptions')
      .select('*')
      .order('created_at', { ascending: false });

    const subsByStore: Record<string, Subscription> = {};
    (subs || []).forEach((s: any) => {
      if (s.store_id && !subsByStore[s.store_id]) subsByStore[s.store_id] = s;
    });

    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);
    // Cada loja conta o gasto a partir do seu início: dia 1º (limite mensal)
    // ou a data em que o saldo avulso foi definido (mesma regra do aiUsage.ts).
    const inicioPorLoja: Record<string, number> = {};
    let inicioMaisAntigo = startOfMonth.getTime();
    stores.forEach((s: any) => {
      const ini = s.ai_budget_avulso_desde && s.ai_monthly_budget_brl != null
        ? new Date(s.ai_budget_avulso_desde).getTime()
        : startOfMonth.getTime();
      inicioPorLoja[s.id] = ini;
      if (ini < inicioMaisAntigo) inicioMaisAntigo = ini;
    });
    const { data: aiUsage } = await sb
      .from('ai_usage_log')
      .select('store_id, cost_usd, created_at')
      .gte('created_at', new Date(inicioMaisAntigo).toISOString());
    const aiSpendUsdByStore: Record<string, number> = {};
    (aiUsage || []).forEach((r: any) => {
      if (new Date(r.created_at).getTime() < (inicioPorLoja[r.store_id] ?? startOfMonth.getTime())) return;
      aiSpendUsdByStore[r.store_id] = (aiSpendUsdByStore[r.store_id] || 0) + (r.cost_usd || 0);
    });

    const { data: situacoes, error: sitErr } = await sb.rpc('situacao_todas_lojas');
    if (sitErr) toast.error('Não consegui ler a situação das lojas: ' + sitErr.message);
    const situacaoByStore: Record<string, Situacao> = {};
    (situacoes || []).forEach((r: any) => { situacaoByStore[r.store_id] = r.situacao; });

    const result: StoreClient[] = stores.map((s: any) => ({
      store_id: s.id,
      company_name: s.company_name,
      store_phone: s.store_phone,
      plan: s.plan,
      active: s.active,
      created_at: s.created_at,
      whatsapp_instance_url: s.whatsapp_instance_url,
      whatsapp_instance_token: tokenPorLoja[s.id] ?? null,
      whatsapp_provider: s.whatsapp_provider,
      custom_features: s.custom_features ?? null,
      subscription: subsByStore[s.id] ?? null,
      ai_spend_month_brl: (aiSpendUsdByStore[s.id] || 0) * USD_TO_BRL,
      ai_monthly_budget_brl: s.ai_monthly_budget_brl ?? null,
      ai_budget_avulso_desde: s.ai_budget_avulso_desde ?? null,
      situacao: situacaoByStore[s.id] ?? null,
    }));

    setClients(result);
    setSelected(prev => prev ? (result.find(c => c.store_id === prev.store_id) ?? prev) : null);
    setLoading(false);
  };

  const loadGlobalErrors = async () => {
    setLoadingGlobalErrors(true);
    const sb = supabase as any;
    const since = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();

    const { data: sends } = await sb
      .from('whatsapp_send_log')
      .select('store_id, feature, created_at, error_message, store_settings(company_name)')
      .eq('success', false)
      .gte('created_at', since)
      .order('created_at', { ascending: false });

    const byStore = new Map<string, { nome: string; recursos: Map<string, { count: number; last: string; lastError: string }> }>();
    (sends || []).forEach((row: any) => {
      const nome = row.store_settings?.company_name || 'Loja desconhecida';
      if (!byStore.has(row.store_id)) byStore.set(row.store_id, { nome, recursos: new Map() });
      const entry = byStore.get(row.store_id)!;
      const existing = entry.recursos.get(row.feature);
      if (existing) existing.count += 1;
      else entry.recursos.set(row.feature, { count: 1, last: row.created_at, lastError: row.error_message || '' });
    });
    setGlobalErrorsByStore(Array.from(byStore.entries()).map(([storeId, v]) => ({
      storeId,
      nome: v.nome,
      recursos: Array.from(v.recursos.entries()).map(([feature, d]) => ({ feature, count: d.count, last: d.last, lastError: d.lastError })),
    })));

    const { data: crons } = await sb.rpc('get_failed_cron_runs', { since });
    const cronMap = new Map<string, { count: number; last: string; lastError: string }>();
    (crons || []).forEach((c: any) => {
      const existing = cronMap.get(c.jobname);
      if (existing) existing.count += 1;
      else cronMap.set(c.jobname, { count: 1, last: c.start_time, lastError: c.return_message || '' });
    });
    setFailedCronsGlobal(Array.from(cronMap.entries()).map(([jobname, d]) => ({ jobname, count: d.count, last: d.last, lastError: d.lastError })));

    setLoadingGlobalErrors(false);
  };

  const entrarComoCliente = async () => {
    if (!selected?.subscription?.owner_email) {
      toast.error('Email do cliente não encontrado');
      return;
    }
    setImpersonating(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/admin-impersonate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session?.access_token}`,
        },
        body: JSON.stringify({ email: selected.subscription.owner_email }),
      });
      const data = await res.json();
      if (!res.ok || !data.link) {
        toast.error(data.error || 'Erro ao gerar link');
        return;
      }
      window.open(data.link, '_blank');
      toast.success('Link gerado — abra em aba anônima se precisar manter sua sessão');
    } catch (e) {
      toast.error('Erro: ' + String(e));
    } finally {
      setImpersonating(false);
    }
  };

  // Comandos de bloqueio: RPCs no banco (tudo ou nada) que devolvem a
  // situação nova — a mesma que o cliente passa a ver.
  const comandoLoja = async (nome: string, fn: string, args: Record<string, any>, msg: string) => {
    if (!selected) return;
    setAcaoLoja(nome);
    const { data, error } = await (supabase as any).rpc(fn, { p_store_id: selected.store_id, ...args });
    setAcaoLoja(null);
    if (error) { toast.error(error.message); return; }
    const sit = data as Situacao;
    toast.success(`${msg} — cliente vê: ${sit.situacao} (${MOTIVO_LABELS[sit.motivo] ?? sit.motivo})`);
    setSelected(prev => prev ? { ...prev, situacao: sit } : null);
    await loadClients(true);
  };

  const liberarLoja = async () => {
    if (!liberarAte) { toast.error('Escolha até quando liberar'); return; }
    // O campo de data é fácil de errar digitando — confirma por extenso
    const [y, m, d] = liberarAte.split('-').map(Number);
    const trava = new Date(y, m - 1, d + 4).toLocaleDateString('pt-BR');
    if (!(await confirmar({ titulo: `Liberar até ${fmt(liberarAte)}?`, descricao: `Se não pagar, trava em ${trava}.`, verbo: 'Liberar' }))) return;
    comandoLoja('liberar', 'admin_liberar_loja', { p_ate: liberarAte }, `Liberada até ${fmt(liberarAte)}`);
  };

  const bloquearLoja = async () => {
    if (!(await confirmar({ titulo: 'Bloquear o acesso desta loja agora?', descricao: 'Ela volta quando você liberar ou o cliente pagar.', verbo: 'Bloquear', perigo: true }))) return;
    comandoLoja('bloquear', 'admin_bloquear_loja', {}, 'Loja bloqueada');
  };

  const registrarPagamento = async () => {
    const valor = parseFloat(valorPago.replace(',', '.'));
    if (!valor || valor <= 0) { toast.error('Informe o valor recebido'); return; }
    if (!(await confirmar({ titulo: `Registrar pagamento de R$ ${valor.toFixed(2)}?`, descricao: 'O vencimento anda 1 mês.', verbo: 'Registrar' }))) return;
    comandoLoja('pagamento', 'admin_registrar_pagamento', { p_valor: valor }, 'Pagamento registrado');
  };

  const cancelSubscription = async () => {
    if (!selected?.subscription) return;
    if (!(await confirmar({ titulo: 'Cancelar a assinatura?', descricao: 'O cliente perde o acesso.', verbo: 'Cancelar assinatura', cancelar: 'Voltar', perigo: true }))) return;
    try {
      await atualizar('saas_subscriptions', { status: 'cancelled' }, selected.subscription.id);
      await atualizar('store_settings', { active: false }, selected.store_id);
    } catch (e: any) { toast.error(e.message); return; }
    toast.success('Assinatura cancelada');
    loadClients();
    setSelected(null);
  };

  const testWhatsApp = async () => {
    if (!wppUrl || !wppToken) return;
    setTestingWpp(true);
    setWppStatus(null);
    try {
      const base = wppUrl.replace(/\/$/, '');
      const headers = { token: wppToken, 'Content-Type': 'application/json' };

      const res = await fetch(`${base}/instance/status`, { headers }).catch(() => null);

      if (!res || res.status === 404) {
        toast.error('Endpoint não encontrado — verifique a URL');
        setWppStatus('erro');
        return;
      }

      const raw = await res.text().catch(() => '{}');
      let data: any = {};
      try { data = JSON.parse(raw); } catch { /* ignore */ }

      // UazAPI pode retornar data.state como objeto {connected, jid, loggedIn, resetting}
      const stateRaw = data?.instance?.state ?? data?.state ?? data?.status ?? data?.connectionState;
      let state: string;
      if (typeof stateRaw === 'object' && stateRaw !== null) {
        state = stateRaw.connected ? 'connected' : 'disconnected';
      } else if (typeof stateRaw === 'boolean') {
        state = stateRaw ? 'connected' : 'disconnected';
      } else {
        state = String(stateRaw ?? (res.ok ? 'connected' : 'desconhecido'));
      }

      setWppStatus(state);
      if (state === 'open' || state === 'connected') {
        toast.success(`WhatsApp conectado ✅`);
      } else {
        toast.warning(`Status: ${state}`);
      }
    } catch {
      toast.error('Erro ao conectar na instância');
      setWppStatus('erro');
    } finally {
      setTestingWpp(false);
    }
  };

  const sendRealTestMessage = async () => {
    if (!wppUrl || !wppToken || !testPhone.trim()) return;
    setSendingTest(true);
    try {
      const base = wppUrl.replace(/\/$/, '');
      const digits = testPhone.replace(/\D/g, '');
      const number = digits.startsWith('55') ? digits : `55${digits}`;
      const res = await fetch(`${base}/send/text`, {
        method: 'POST',
        headers: { token: wppToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number, text: `✅ Teste do SpeedSeek OS — ${selected?.company_name || 'loja'}. Se você recebeu essa mensagem, o WhatsApp está funcionando de ponta a ponta.` }),
      });
      if (res.ok) {
        toast.success('Mensagem de teste enviada! Confere no número informado.');
      } else {
        const raw = await res.text().catch(() => '');
        toast.error(`Falha ao enviar (${res.status}): ${raw.slice(0, 150)}`);
      }
    } catch {
      toast.error('Erro ao enviar mensagem de teste');
    } finally {
      setSendingTest(false);
    }
  };

  const loadSendLog = async (storeId: string) => {
    setLoadingSendLog(true);
    const sb = supabase as any;
    const { data } = await sb
      .from('whatsapp_send_log')
      .select('feature, created_at, success')
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(200);
    const latest: Record<string, { created_at: string; success: boolean }> = {};
    (data || []).forEach((row: any) => {
      if (!latest[row.feature]) latest[row.feature] = { created_at: row.created_at, success: row.success };
    });
    setSendLog(latest);
    setLoadingSendLog(false);
  };

  const saveAiBudget = async () => {
    if (!selected) return;
    setSavingAiBudget(true);
    const trimmed = aiBudgetInput.trim();
    const value = trimmed === '' ? null : Number(trimmed.replace(',', '.'));
    if (value != null && (isNaN(value) || value < 0)) { setSavingAiBudget(false); toast.error('Valor inválido'); return; }
    const avulso = aiAvulso && value != null;
    if (aiAvulso && value == null) { setSavingAiBudget(false); toast.error('Saldo avulso precisa de um valor'); return; }
    // Saldo avulso: o gasto passa a contar do zero a partir de agora
    const desde = avulso ? new Date().toISOString() : null;
    try { await atualizar('store_settings', { ai_monthly_budget_brl: value, ai_budget_avulso_desde: desde }, selected.store_id); }
    catch (e: any) { setSavingAiBudget(false); toast.error('Erro ao salvar orçamento de IA: ' + e.message); return; }
    setSavingAiBudget(false);
    toast.success(value == null ? 'Voltou pro padrão do plano'
      : avulso ? `Saldo avulso de R$ ${value.toFixed(2)} a partir de agora — não renova no mês que vem`
      : `Limite de IA: R$ ${value.toFixed(2)}/mês`);
    setEditAiBudget(false);
    await loadClients(true);
  };

  const saveWpp = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      await atualizar('store_settings', {
        whatsapp_instance_url: wppUrl || null,
        whatsapp_instance_token: wppToken || null,
        whatsapp_provider: wppProvider || null,
      }, selected.store_id);
    } catch (e: any) { setSaving(false); toast.error(e.message); return; }
    setSaving(false);
    toast.success('WhatsApp salvo!');
    setSelected(prev => prev ? { ...prev, whatsapp_instance_url: wppUrl, whatsapp_instance_token: wppToken, whatsapp_provider: wppProvider } : null);
    setClients(prev => prev.map(c => c.store_id === selected.store_id ? { ...c, whatsapp_instance_url: wppUrl, whatsapp_instance_token: wppToken, whatsapp_provider: wppProvider } : c));
    setEditWpp(false);
  };

  // Trocar plano NÃO mexe no valor cobrado (pode ser preço combinado, ex: BAMOTOS
  // Premium a R$149). Valor só muda pelo Editar da Assinatura.
  const savePlan = async () => {
    if (!selected) return;
    if (selected.custom_features !== null && !(await confirmar({ titulo: 'Trocar o plano?', descricao: 'Essa loja tem funcionalidades personalizadas. Trocar o plano volta as funcionalidades para o padrão do plano novo.', verbo: 'Trocar plano' }))) return;
    setSaving(true);
    try {
      await atualizar('store_settings', { plan: newPlan, custom_features: null }, selected.store_id);
      if (selected.subscription) {
        await atualizar('saas_subscriptions', { plan: newPlan }, selected.subscription.id);
      }
    } catch (e: any) { setSaving(false); toast.error(e.message); return; }
    setSaving(false);
    toast.success(`Plano atualizado! Valor cobrado continua ${fmtMoney(selected.subscription?.amount ?? null)} — mude no Editar da Assinatura se precisar.`);
    setCustomFeatures(null);
    const newAmount = selected.subscription?.amount ?? null;
    setSelected(prev => prev ? { ...prev, plan: newPlan, custom_features: null, subscription: prev.subscription ? { ...prev.subscription, plan: newPlan, amount: newAmount } : null } : null);
    setClients(prev => prev.map(c => c.store_id === selected.store_id ? { ...c, plan: newPlan, custom_features: null, subscription: c.subscription ? { ...c.subscription, plan: newPlan, amount: newAmount } : null } : c));
    setEditPlan(false);
  };

  const saveCustomFeatures = async () => {
    if (!selected) return;
    setSaving(true);
    try { await atualizar('store_settings', { custom_features: customFeatures }, selected.store_id); }
    catch (e: any) { setSaving(false); toast.error(e.message); return; }
    setSaving(false);
    toast.success('Funcionalidades salvas!');
    setSelected(prev => prev ? { ...prev, custom_features: customFeatures } : null);
    setClients(prev => prev.map(c => c.store_id === selected.store_id ? { ...c, custom_features: customFeatures } : c));
    setEditFeatures(false);
  };

  // Editar assinatura agora só muda o valor mensal. Status e vencimento
  // mudam pelos comandos Liberar / Bloquear / Dar baixa (quadro Acesso).
  const saveSubscription = async () => {
    if (!selected?.subscription) return;
    const valor = subAmount ? parseFloat(subAmount.replace(',', '.')) : null;
    setSaving(true);
    try {
      await atualizar('saas_subscriptions', { amount: valor }, selected.subscription.id);
    } catch (e: any) { setSaving(false); toast.error(e.message); return; }
    setSaving(false);
    toast.success('Valor atualizado!');
    setSelected(prev => prev && prev.subscription ? { ...prev, subscription: { ...prev.subscription, amount: valor } } : prev);
    loadClients(true);
    setEditSub(false);
  };

  const provisionClient = async (payload: Record<string, any>) => {
    const { data, error } = await supabase.functions.invoke('provision-client', { body: payload });
    if (error) throw new Error(error.message);
    if (data?.error) throw new Error(data.error);
    return data;
  };

  const createDemo = async () => {
    if (!demoClient.company_name || !demoClient.owner_email || !demoClient.owner_password) {
      toast.error('Preencha nome da loja, e-mail e senha');
      return;
    }
    setCreatingDemo(true);
    try {
      const data = await provisionClient({
        company_name: demoClient.company_name,
        store_phone: demoClient.store_phone || null,
        owner_email: demoClient.owner_email,
        owner_password: demoClient.owner_password,
        is_trial: true,
      });
      const trialEndsAt = data.trial_ends_at;
      toast.success(`Demo criado! Expira em 5 dias (${new Date(trialEndsAt).toLocaleDateString('pt-BR')})`);
      setShowDemo(false);
      setDemoClient({ company_name: '', owner_email: '', owner_password: '', store_phone: '' });
      loadClients();
    } catch (e: any) {
      toast.error(`Erro: ${e.message}`);
    } finally {
      setCreatingDemo(false);
    }
  };

  const createClient = async () => {
    if (!newClient.company_name || !newClient.owner_email || !newClient.owner_password) {
      toast.error('Preencha nome da loja, e-mail e senha');
      return;
    }
    setCreating(true);
    try {
      await provisionClient({
        company_name: newClient.company_name,
        store_phone: newClient.store_phone || null,
        owner_name: newClient.owner_name || null,
        owner_email: newClient.owner_email,
        owner_password: newClient.owner_password,
        plan: newClient.plan,
        is_trial: false,
        due_date: newClient.due_date || null,
        amount: newClient.amount || null,
        whatsapp_instance_url: newClient.whatsapp_instance_url || null,
        whatsapp_instance_token: newClient.whatsapp_instance_token || null,
      });
      toast.success(`${newClient.company_name} criado!`);
      setShowNewClient(false);
      setNewClient({ company_name: '', store_phone: '', owner_name: '', owner_email: '', owner_password: '', plan: 'basic', amount: '', due_date: '', whatsapp_instance_url: '', whatsapp_instance_token: '' });
      loadClients();
    } catch (e: any) {
      toast.error(`Erro: ${e.message}`);
    } finally {
      setCreating(false);
    }
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!isSuperAdmin) return null;

  // ---- Detalhe ----
  if (selected) {
    const sub = selected.subscription;
    const days = daysUntil(sub?.due_date ?? null);
    // Status mostrado segue a MESMA regra que trava o cliente (situacao_loja),
    // não só a coluna status da assinatura — senão aparecia "Ativo" vencida.
    const sit = selected.situacao;
    const statusCfg = sub?.status === 'active' && sit?.situacao === 'bloqueada'
      ? { ...STATUS_CONFIG.overdue, label: 'Bloqueado' }
      : sub?.status === 'active' && sit?.motivo === 'vencida_tolerancia'
        ? { ...STATUS_CONFIG.pending, label: 'No prazo de 3 dias' }
        : STATUS_CONFIG[sub?.status ?? 'pending'];
    const StatusIcon = statusCfg?.icon ?? AlertTriangle;

    return (
      <div className="min-h-screen bg-background p-4 md:p-8 max-w-3xl mx-auto space-y-4">
        <Button variant="ghost" onClick={() => setSelected(null)} className="gap-2">
          <ArrowLeft className="h-4 w-4" /> Voltar
        </Button>

        {/* Cabeçalho */}
        <Card className="glass-card border-border/50">
          <CardHeader className="pb-2">
            <div className="flex items-start justify-between">
              <div>
                <CardTitle className="text-foreground text-xl">{selected.company_name || 'Sem nome'}</CardTitle>
                {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub.owner_name} · {sub.owner_email}</p>}
              </div>
              <div className="flex flex-col items-end gap-1">
                <Badge className={PLAN_COLORS[selected.plan ?? 'basic']}>
                  {PLAN_LABELS[selected.plan ?? 'basic'] ?? selected.plan}
                </Badge>
                <Badge className={SITUACAO_CORES[selected.situacao?.situacao ?? 'liberada']}>
                  {selected.situacao?.situacao === 'bloqueada' ? 'Bloqueado' : selected.situacao?.situacao === 'aviso' ? 'Aviso' : 'Liberado'}
                </Badge>
                <Button size="sm" variant="outline" onClick={entrarComoCliente} disabled={impersonating} className="gap-1 h-7 text-xs border-blue-500/50 text-blue-400 hover:bg-blue-500/10 mt-1">
                  {impersonating ? <Loader2 className="h-3 w-3 animate-spin" /> : <LogIn className="h-3 w-3" />}
                  Entrar como cliente
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-3 text-sm">
            <div className="flex items-center gap-2">
              <Phone className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-foreground">{selected.store_phone || '—'}</span>
            </div>
            <div className="flex items-center gap-2">
              <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-foreground">Cliente desde {fmt(selected.created_at)}</span>
            </div>
            <div className="flex items-center gap-2 col-span-2">
              <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-foreground font-mono text-xs text-muted-foreground">{selected.store_id}</span>
            </div>
          </CardContent>
        </Card>

        {/* Assinatura */}
        <Card className="glass-card border-border/50">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <CreditCard className="h-4 w-4" /> Assinatura
              </CardTitle>
              {sub && (
                <Button size="sm" variant="ghost" onClick={() => setEditSub(v => !v)} className="gap-1 h-7 text-xs">
                  <Pencil className="h-3 w-3" /> {editSub ? 'Cancelar' : 'Editar'}
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {!sub ? (
              <p className="text-sm text-muted-foreground">Nenhuma assinatura registrada.</p>
            ) : editSub ? (
              <div className="space-y-3">
                <div>
                  <label className="text-xs text-muted-foreground">Valor mensal (R$)</label>
                  <Input value={subAmount} onChange={e => setSubAmount(e.target.value)} placeholder="ex: 99.90" className="h-8 text-sm" />
                  <p className="text-[11px] text-muted-foreground mt-1">Pra liberar, bloquear ou dar baixa use o quadro "Acesso" abaixo.</p>
                </div>
                <Button size="sm" onClick={saveSubscription} disabled={saving} className="gap-1 h-8 w-full">
                  {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />} Salvar
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <p className="text-xs text-muted-foreground">Status</p>
                    <div className="flex items-center gap-1.5 mt-0.5">
                      <StatusIcon className="h-3.5 w-3.5" />
                      <Badge className={`text-xs ${statusCfg?.color}`}>{statusCfg?.label}</Badge>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Valor</p>
                    <p className="text-foreground font-medium">{fmtMoney(sub.amount)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Último pagamento</p>
                    <p className="text-foreground">{fmt(sub.paid_at)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Próximo vencimento</p>
                    <div>
                      <p className="text-foreground">{fmt(sub.due_date)}</p>
                      {days !== null && (
                        <p className={`text-xs font-medium ${days < 0 ? 'text-red-400' : days <= 5 ? 'text-amber-400' : 'text-emerald-400'}`}>
                          {days < 0 ? `Venceu há ${Math.abs(days)} dia${Math.abs(days) > 1 ? 's' : ''}` : days === 0 ? 'Vence hoje' : `${days} dias restantes`}
                          {sit?.bloqueia_em && sit.situacao !== 'bloqueada' && days <= 0 && ` · trava em ${fmt(sit.bloqueia_em)}`}
                        </p>
                      )}
                    </div>
                  </div>
                  {sub.asaas_payment_id && (
                    <div className="col-span-2">
                      <p className="text-xs text-muted-foreground">ID Asaas</p>
                      <p className="text-foreground font-mono text-xs">{sub.asaas_payment_id}</p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Plano */}
        <Card className="glass-card border-border/50">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <DollarSign className="h-4 w-4" /> Plano
              </CardTitle>
              <Button size="sm" variant="ghost" onClick={() => setEditPlan(v => !v)} className="gap-1 h-7 text-xs">
                <Pencil className="h-3 w-3" /> {editPlan ? 'Cancelar' : 'Editar'}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {editPlan ? (
              <div className="flex gap-2">
                <Select value={newPlan} onValueChange={setNewPlan}>
                  <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="basic">Básico</SelectItem>
                    <SelectItem value="pro">Profissional</SelectItem>
                    <SelectItem value="premium">Premium</SelectItem>
                  </SelectContent>
                </Select>
                <Button size="sm" onClick={savePlan} disabled={saving} className="gap-1 h-8">
                  {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />} Salvar
                </Button>
              </div>
            ) : (
              <Badge className={PLAN_COLORS[selected.plan ?? 'basic']}>
                {PLAN_LABELS[selected.plan ?? 'basic'] ?? selected.plan}
              </Badge>
            )}
          </CardContent>
        </Card>

        {/* Uso de IA */}
        <Card className="glass-card border-border/50">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <Cpu className="h-4 w-4" /> {selected.ai_budget_avulso_desde ? `Uso de IA (saldo avulso desde ${fmt(selected.ai_budget_avulso_desde)})` : 'Uso de IA (este mês)'}
              </CardTitle>
              <Button size="sm" variant="ghost" onClick={() => setEditAiBudget(v => !v)} className="gap-1 h-7 text-xs">
                <Pencil className="h-3 w-3" /> {editAiBudget ? 'Cancelar' : 'Editar'}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {editAiBudget && (
              <div className="space-y-2 pb-2 border-b border-border/40">
                <div className="flex items-center gap-2">
                  <Switch checked={aiAvulso} onCheckedChange={setAiAvulso} />
                  <span className="text-xs font-medium text-foreground">Saldo avulso (não renova todo mês)</span>
                </div>
                <label className="text-xs text-muted-foreground">
                  {aiAvulso
                    ? 'Saldo de IA a partir de agora (R$). O gasto começa do zero ao salvar; bateu no teto, corta até você mudar aqui.'
                    : `Limite de IA por mês (R$), renova todo dia 1º — deixe vazio pra usar o padrão do plano (${selected.plan ? PLAN_LABELS[selected.plan] ?? selected.plan : '—'})`}
                </label>
                <div className="flex gap-2">
                  <Input value={aiBudgetInput} onChange={e => setAiBudgetInput(e.target.value)} placeholder={`padrão: R$ ${(AI_PLAN_BUDGET_BRL[selected.plan ?? 'basic'] ?? AI_PLAN_BUDGET_BRL.basic) === Infinity ? '∞' : (AI_PLAN_BUDGET_BRL[selected.plan ?? 'basic'] ?? AI_PLAN_BUDGET_BRL.basic).toFixed(2)}`} className="h-8 text-sm flex-1" type="number" step="0.01" min="0" />
                  <Button size="sm" onClick={saveAiBudget} disabled={savingAiBudget} className="gap-1 h-8">
                    {savingAiBudget ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />} Salvar
                  </Button>
                </div>
              </div>
            )}
            {(() => {
              const budget = selected.ai_monthly_budget_brl ?? AI_PLAN_BUDGET_BRL[selected.plan ?? 'basic'] ?? AI_PLAN_BUDGET_BRL.basic;
              const spent = selected.ai_spend_month_brl;
              const pct = budget === Infinity ? 0 : Math.min(100, Math.round((spent / budget) * 100));
              const over = budget !== Infinity && spent > budget;
              return (
                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between">
                    <span className={`text-lg font-semibold ${over ? 'text-red-400' : 'text-foreground'}`}>
                      R$ {spent.toFixed(2)} {budget !== Infinity && <span className="text-sm text-muted-foreground font-normal">/ R$ {budget.toFixed(2)} {selected.ai_budget_avulso_desde ? 'de saldo' : 'incluídos'}{selected.ai_monthly_budget_brl != null && !selected.ai_budget_avulso_desde ? ' (override)' : ''}</span>}
                    </span>
                    {budget === Infinity && <span className="text-xs text-muted-foreground">sem limite (enterprise)</span>}
                  </div>
                  {budget !== Infinity && (
                    <div className="h-1.5 rounded-full bg-muted/40 overflow-hidden">
                      <div className={`h-full ${over ? 'bg-red-500' : 'bg-primary'}`} style={{ width: `${pct}%` }} />
                    </div>
                  )}
                  {budget === 0 && (
                    <p className="text-xs text-amber-400">Orçamento R$ 0 — o Max dessa loja está desligado, mesmo com a IA marcada nas funcionalidades.</p>
                  )}
                  {over && budget > 0 && (
                    <p className="text-xs text-red-400">{selected.ai_budget_avulso_desde ? 'Saldo acabou — a IA dessa loja está cortada até você colocar mais saldo.' : 'Passou do orçamento do plano — a IA dessa loja já está bloqueada até o próximo mês (ou até liberar mais acima).'}</p>
                  )}
                </div>
              );
            })()}
          </CardContent>
        </Card>

        {/* Funcionalidades */}
        <Card className="glass-card border-border/50">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <Bolt className="h-4 w-4" /> Funcionalidades
              </CardTitle>
              <div className="flex items-center gap-2">
                {customFeatures !== null && (
                  <Badge className="text-xs bg-amber-500/20 text-amber-300 border-amber-500/30">override ativo</Badge>
                )}
                <Button size="sm" variant="ghost" onClick={() => setEditFeatures(v => !v)} className="gap-1 h-7 text-xs">
                  <Pencil className="h-3 w-3" /> {editFeatures ? 'Cancelar' : 'Editar'}
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {editFeatures ? (
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  Quando ativo, o override substitui as permissões do plano. Desative o override para voltar ao comportamento padrão do plano.
                </p>
                <div className="flex items-center gap-2 mb-2">
                  <Switch
                    checked={customFeatures !== null}
                    onCheckedChange={(v) => setCustomFeatures(v ? (PLAN_FEATURES_BY_PLAN[selected.plan ?? 'basic'] ?? BASIC_FEATURES).slice() : null)}
                  />
                  <span className="text-xs font-medium text-foreground">Usar override de funcionalidades</span>
                </div>
                {customFeatures !== null && (
                  <div className="grid grid-cols-2 gap-2">
                    {ALL_FEATURES.map(f => (
                      <div key={f.id} className="flex items-center justify-between rounded-md border border-border/40 bg-muted/20 px-3 py-2">
                        <span className="text-xs text-foreground">{f.label}</span>
                        <Switch
                          checked={customFeatures.includes(f.id)}
                          onCheckedChange={(v) => setCustomFeatures(prev =>
                            v ? [...(prev ?? []), f.id] : (prev ?? []).filter(x => x !== f.id)
                          )}
                        />
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-2 pt-1">
                  {customFeatures !== null && (
                    <>
                      <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setCustomFeatures(ALL_FEATURES.map(f => f.id))}>
                        Tudo ON
                      </Button>
                      <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setCustomFeatures(BASIC_FEATURES.slice())}>
                        Resetar para Básico
                      </Button>
                    </>
                  )}
                  <Button size="sm" onClick={saveCustomFeatures} disabled={saving} className="gap-1 h-8 ml-auto">
                    {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />} Salvar
                  </Button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-1.5">
                {ALL_FEATURES.map(f => {
                  const active = customFeatures !== null
                    ? customFeatures.includes(f.id)
                    : (PLAN_FEATURES_BY_PLAN[selected.plan ?? 'basic'] ?? BASIC_FEATURES).includes(f.id);
                  return (
                    <div key={f.id} className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded-md ${active ? 'text-emerald-300' : 'text-muted-foreground line-through'}`}>
                      {active ? <CheckCircle className="h-3 w-3 shrink-0" /> : <XCircle className="h-3 w-3 shrink-0" />}
                      {f.label}
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* WhatsApp */}
        <Card className="glass-card border-border/50">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <Wifi className="h-4 w-4" /> WhatsApp
              </CardTitle>
              <Button size="sm" variant="ghost" onClick={() => setEditWpp(v => !v)} className="gap-1 h-7 text-xs">
                <Pencil className="h-3 w-3" /> {editWpp ? 'Cancelar' : 'Editar'}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {editWpp ? (
              <div className="space-y-2">
                <div>
                  <label className="text-xs text-muted-foreground">Provider</label>
                  <Select value={wppProvider} onValueChange={setWppProvider}>
                    <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="uazapi">UazAPI</SelectItem>
                      <SelectItem value="zapi">Z-API</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">URL da instância</label>
                  <Input value={wppUrl} onChange={e => setWppUrl(e.target.value)} placeholder="https://uazapi.speedseekos.com.br" className="h-8 text-sm" />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">Token</label>
                  <Input value={wppToken} onChange={e => setWppToken(e.target.value)} placeholder="token da UazAPI" className="h-8 text-sm" />
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={testWhatsApp} disabled={testingWpp || !wppUrl || !wppToken} className="gap-1 h-8 flex-1">
                    {testingWpp ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wifi className="h-3 w-3" />} Testar
                  </Button>
                  <Button size="sm" onClick={saveWpp} disabled={saving} className="gap-1 h-8 flex-1">
                    {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />} Salvar
                  </Button>
                </div>
                {wppStatus && (
                  <p className={`text-xs font-medium ${wppStatus === 'open' ? 'text-emerald-400' : 'text-amber-400'}`}>
                    Status: {wppStatus}
                  </p>
                )}
                <div className="pt-2 border-t border-border/40 space-y-1.5">
                  <label className="text-xs text-muted-foreground">Mandar mensagem de teste real pra confirmar ponta a ponta</label>
                  <div className="flex gap-2">
                    <Input value={testPhone} onChange={e => setTestPhone(e.target.value)} placeholder="Seu número (DDD + número)" className="h-8 text-sm flex-1" />
                    <Button size="sm" variant="outline" onClick={sendRealTestMessage} disabled={sendingTest || !wppUrl || !wppToken || !testPhone.trim()} className="gap-1 h-8">
                      {sendingTest ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />} Enviar teste
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-1 text-sm">
                <div className="flex items-center gap-2">
                  {selected.whatsapp_instance_url
                    ? <Wifi className="h-4 w-4 text-emerald-400" />
                    : <WifiOff className="h-4 w-4 text-amber-400" />}
                  <span className="text-foreground font-mono text-xs">
                    {selected.whatsapp_instance_url || 'Não configurado'}
                  </span>
                </div>
                {selected.whatsapp_instance_token && (
                  <p className="text-muted-foreground font-mono text-xs">
                    Token: {selected.whatsapp_instance_token.slice(0, 28)}...
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Status por tipo de mensagem */}
        <Card className="glass-card border-border/50">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <ListChecks className="h-4 w-4" /> Status dos recursos de WhatsApp
            </CardTitle>
          </CardHeader>
          <CardContent>
            {loadingSendLog ? (
              <p className="text-xs text-muted-foreground">Carregando...</p>
            ) : (
              <div className="space-y-1.5">
                {WHATSAPP_FEATURES.map(f => {
                  const log = sendLog[f.id];
                  return (
                    <div key={f.id} className="flex items-center justify-between text-xs py-1 border-b border-border/20 last:border-0">
                      <span className="text-foreground">{f.label}</span>
                      {log ? (
                        <span className={`flex items-center gap-1 ${log.success ? 'text-emerald-400' : 'text-red-400'}`}>
                          {log.success ? <CheckCircle className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                          {tempoRelativo(log.created_at)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">nunca enviado</span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <p className="text-[11px] text-muted-foreground mt-2">Mostra a última vez que cada recurso tentou enviar algo pra essa loja — verde é sucesso, vermelho é falha.</p>
          </CardContent>
        </Card>

        {/* Acesso: o que o cliente vê + comandos */}
        <Card className={`glass-card ${selected.situacao?.situacao === 'bloqueada' ? 'border-red-500/40' : selected.situacao?.situacao === 'aviso' ? 'border-amber-500/40' : 'border-emerald-500/30'}`}>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <AlertTriangle className="h-4 w-4" /> Acesso
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {selected.situacao ? (
              <div className="text-sm space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-muted-foreground">O cliente está vendo:</span>
                  <Badge className={SITUACAO_CORES[selected.situacao.situacao]}>
                    {selected.situacao.situacao === 'liberada' ? 'Liberado' : selected.situacao.situacao === 'aviso' ? 'Aviso de pagamento' : 'BLOQUEADO'}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  Motivo: {MOTIVO_LABELS[selected.situacao.motivo] ?? selected.situacao.motivo}
                  {selected.situacao.bloqueia_em && selected.situacao.situacao !== 'bloqueada' && ` · se não pagar, trava em ${fmt(selected.situacao.bloqueia_em)}`}
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Situação indisponível (falta rodar a migration situacao_loja no banco).</p>
            )}

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Liberar até</label>
              <div className="flex gap-2">
                <Input type="date" value={liberarAte} onChange={e => setLiberarAte(e.target.value)} className="h-8 text-sm" />
                <Button size="sm" onClick={liberarLoja} disabled={!!acaoLoja} className="h-8 gap-1 shrink-0">
                  {acaoLoja === 'liberar' ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Liberar
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">Destrava e coloca esse dia como vencimento. Não volta a travar antes disso.</p>
            </div>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Recebi pagamento fora do Asaas (R$)</label>
              <div className="flex gap-2">
                <Input value={valorPago} onChange={e => setValorPago(e.target.value)} placeholder="149.00" className="h-8 text-sm" />
                <Button size="sm" variant="outline" onClick={registrarPagamento} disabled={!!acaoLoja} className="h-8 gap-1 shrink-0">
                  {acaoLoja === 'pagamento' ? <Loader2 className="h-3 w-3 animate-spin" /> : <DollarSign className="h-3 w-3" />} Dar baixa
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">Registra o pagamento e joga o vencimento 1 mês pra frente.</p>
            </div>

            <div className="flex flex-col gap-2 pt-3 border-t border-border/50">
              {selected.situacao?.situacao !== 'bloqueada' && (
                <Button variant="destructive" onClick={bloquearLoja} disabled={!!acaoLoja}>
                  {acaoLoja === 'bloquear' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Ban className="h-4 w-4 mr-2" />}Bloquear agora
                </Button>
              )}
              {selected.subscription?.status !== 'cancelled' && (
                <Button variant="outline" className="border-red-500/50 text-red-400 hover:bg-red-500/10" onClick={cancelSubscription}>
                  <XCircle className="h-4 w-4 mr-2" /> Cancelar assinatura
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ---- Lista ----
  const filtered = filterStatus === 'all'
    ? clients
    : filterStatus === 'no_sub'
      ? clients.filter(c => !c.subscription)
      : filterStatus === 'active'
        ? clients.filter(c => c.situacao?.situacao !== 'bloqueada')
        : filterStatus === 'overdue'
          ? clients.filter(c => c.situacao?.situacao === 'bloqueada')
          : clients.filter(c => c.subscription?.status === filterStatus);

  const active = clients.filter(c => c.situacao?.situacao !== 'bloqueada');
  const overdue = clients.filter(c => c.situacao?.situacao === 'bloqueada');
  const noSub = clients.filter(c => !c.subscription);

  return (
    <div className="min-h-screen bg-background p-4 md:p-8 max-w-4xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Painel Admin</h1>
          <p className="text-muted-foreground text-sm">SpeedSeekOS — Gestão de clientes</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => loadClients()} size="sm" className="gap-1">
            <RefreshCw className="h-3.5 w-3.5" /> Atualizar
          </Button>
          <Button size="sm" variant="outline" onClick={() => setShowDemo(true)} className="gap-2 border-amber-500/50 text-amber-400 hover:bg-amber-500/10">
            <FlaskConical className="h-4 w-4" /> Demo
          </Button>
          <Button size="sm" onClick={() => setShowNewClient(true)} className="gap-2">
            <Plus className="h-4 w-4" /> Novo Cliente
          </Button>
        </div>
      </div>

      {/* Resumo */}
      <div className="grid grid-cols-4 gap-3">
        <Card className="glass-card border-border/50 cursor-pointer hover:bg-muted/20" onClick={() => setFilterStatus('all')}>
          <CardContent className="pt-4 pb-3">
            <p className="text-2xl font-bold text-foreground">{clients.length}</p>
            <p className="text-xs text-muted-foreground">Total</p>
          </CardContent>
        </Card>
        <Card className="glass-card border-border/50 bg-emerald-500/10 cursor-pointer hover:bg-emerald-500/20" onClick={() => setFilterStatus('active')}>
          <CardContent className="pt-4 pb-3">
            <p className="text-2xl font-bold text-emerald-400">{active.length}</p>
            <p className="text-xs text-muted-foreground">Liberados</p>
          </CardContent>
        </Card>
        <Card className="glass-card border-border/50 bg-red-500/10 cursor-pointer hover:bg-red-500/20" onClick={() => setFilterStatus('overdue')}>
          <CardContent className="pt-4 pb-3">
            <p className="text-2xl font-bold text-red-400">{overdue.length}</p>
            <p className="text-xs text-muted-foreground">Bloqueados</p>
          </CardContent>
        </Card>
        <Card className="glass-card border-border/50 bg-yellow-500/10 cursor-pointer hover:bg-yellow-500/20" onClick={() => setFilterStatus('no_sub')}>
          <CardContent className="pt-4 pb-3">
            <p className="text-2xl font-bold text-yellow-400">{noSub.length}</p>
            <p className="text-xs text-muted-foreground">Sem assinatura</p>
          </CardContent>
        </Card>
      </div>

      {/* Central de Erros */}
      <Card className={`glass-card ${(globalErrorsByStore.length > 0 || failedCronsGlobal.length > 0) ? 'border-red-500/40' : 'border-emerald-500/30'}`}>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base flex items-center gap-2">
              <ListChecks className="h-4 w-4" /> Central de Erros (últimas 48h)
            </CardTitle>
            <Button size="sm" variant="ghost" onClick={loadGlobalErrors} disabled={loadingGlobalErrors} className="gap-1 h-7 text-xs">
              {loadingGlobalErrors ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Atualizar
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {globalErrorsByStore.length === 0 && failedCronsGlobal.length === 0 ? (
            <p className="text-sm text-emerald-400 flex items-center gap-1.5">
              <CheckCircle className="h-4 w-4" /> Tudo funcionando normal — nenhum erro nas últimas 48h.
            </p>
          ) : (
            <div className="space-y-3">
              {failedCronsGlobal.length > 0 && (
                <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-2.5">
                  <p className="text-xs font-semibold text-red-400 mb-1">🔧 Tarefas automáticas quebradas</p>
                  {failedCronsGlobal.map(c => (
                    <div key={c.jobname} className="mb-1.5 last:mb-0">
                      <p className="text-xs text-foreground">
                        {c.jobname} — <span className="text-red-400">falhou {c.count}x</span>, última {tempoRelativo(c.last)}
                      </p>
                      {c.lastError && (
                        <p className="text-[11px] text-muted-foreground font-mono break-all pl-2 border-l-2 border-red-500/30 mt-0.5">{c.lastError.slice(0, 300)}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {globalErrorsByStore.map(loja => (
                <div key={loja.storeId} className="rounded-lg border border-red-500/30 bg-red-500/5 p-2.5">
                  <p className="text-xs font-semibold text-foreground mb-1">🔴 {loja.nome}</p>
                  {loja.recursos.map(r => (
                    <div key={r.feature} className="mb-1.5 last:mb-0">
                      <p className="text-xs text-muted-foreground">
                        {WHATSAPP_FEATURES.find(f => f.id === r.feature)?.label || r.feature} — <span className="text-red-400">{r.count}x</span>, última {tempoRelativo(r.last)}
                      </p>
                      {r.lastError && (
                        <p className="text-[11px] text-muted-foreground font-mono break-all pl-2 border-l-2 border-red-500/30 mt-0.5">{r.lastError.slice(0, 300)}</p>
                      )}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Lista */}
      <Card className="glass-card border-border/50">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-foreground flex items-center gap-2">
              <Users className="h-5 w-5" /> Clientes
              {filterStatus !== 'all' && (
                <Badge className="text-xs bg-primary/20 text-primary border-primary/30 cursor-pointer" onClick={() => setFilterStatus('all')}>
                  filtro ativo ×
                </Badge>
              )}
            </CardTitle>
            <p className="text-xs text-muted-foreground">{filtered.length} resultado(s)</p>
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          {filtered.length === 0 && <p className="text-muted-foreground text-sm">Nenhum cliente encontrado.</p>}
          {filtered.map(c => {
            const sub = c.subscription;
            const days = daysUntil(sub?.due_date ?? null);
            const subStatusCfg = STATUS_CONFIG[sub?.status ?? 'pending'];

            return (
              <div
                key={c.store_id}
                className="flex items-center justify-between rounded-md border border-border/50 bg-muted/30 p-3 cursor-pointer hover:bg-muted/50 transition-colors"
                onClick={() => setSelected(c)}
              >
                <div className="flex items-center gap-3 min-w-0">
                  {c.situacao?.situacao === 'bloqueada'
                    ? <XCircle className="h-4 w-4 text-red-400 shrink-0" />
                    : c.situacao?.situacao === 'aviso'
                      ? <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
                      : <CheckCircle className="h-4 w-4 text-emerald-400 shrink-0" />}
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">{c.company_name || 'Sem nome'}</p>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      {sub ? (
                        <>
                          <span>{fmtMoney(sub.amount)}/mês</span>
                          {days !== null && (
                            <span className={days < 0 ? 'text-red-400' : days <= 5 ? 'text-amber-400' : ''}>
                              · vence {fmt(sub.due_date)}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-yellow-400">sem assinatura</span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge className={`text-xs ${PLAN_COLORS[c.plan ?? 'basic']}`}>
                    {PLAN_LABELS[c.plan ?? 'basic'] ?? c.plan}
                  </Badge>
                  {sub && (
                    <Badge className={`text-xs ${subStatusCfg?.color}`}>
                      {subStatusCfg?.label}
                    </Badge>
                  )}
                  <div title={c.whatsapp_instance_url ? 'WhatsApp configurado' : 'Sem WhatsApp'}>
                    {c.whatsapp_instance_url
                      ? <Wifi className="h-3.5 w-3.5 text-emerald-400" />
                      : <WifiOff className="h-3.5 w-3.5 text-amber-400" />}
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      {/* Dialog demo */}
      <Dialog open={showDemo} onOpenChange={setShowDemo}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FlaskConical className="h-4 w-4 text-amber-400" /> Criar Demo — 5 dias grátis
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-300">
              Acesso completo por 5 dias. Após isso o app é desativado automaticamente.
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Nome da loja *</label>
              <Input value={demoClient.company_name} onChange={e => setDemoClient(p => ({ ...p, company_name: e.target.value }))} placeholder="Ex: Oficina do João" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Telefone</label>
              <Input value={demoClient.store_phone} onChange={e => setDemoClient(p => ({ ...p, store_phone: e.target.value }))} placeholder="75999999999" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">E-mail *</label>
              <Input type="email" value={demoClient.owner_email} onChange={e => setDemoClient(p => ({ ...p, owner_email: e.target.value }))} placeholder="cliente@email.com" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Senha *</label>
              <Input type="password" value={demoClient.owner_password} onChange={e => setDemoClient(p => ({ ...p, owner_password: e.target.value }))} placeholder="Mínimo 8 caracteres" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowDemo(false)}>Cancelar</Button>
            <Button onClick={createDemo} disabled={creatingDemo} className="gap-2 bg-amber-600 hover:bg-amber-700">
              {creatingDemo && <Loader2 className="h-4 w-4 animate-spin" />}
              Criar Demo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog novo cliente */}
      <Dialog open={showNewClient} onOpenChange={setShowNewClient}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Novo Cliente</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 max-h-[70vh] overflow-y-auto pr-1">
            <p className="text-xs font-semibold text-muted-foreground uppercase">Loja</p>
            <div>
              <label className="text-xs text-muted-foreground">Nome da loja *</label>
              <Input value={newClient.company_name} onChange={e => setNewClient(p => ({ ...p, company_name: e.target.value }))} placeholder="Ex: Bandara Motos" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Telefone</label>
              <Input value={newClient.store_phone} onChange={e => setNewClient(p => ({ ...p, store_phone: e.target.value }))} placeholder="75999999999" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Plano</label>
              <Select value={newClient.plan} onValueChange={v => setNewClient(p => ({ ...p, plan: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="basic">Básico</SelectItem>
                  <SelectItem value="pro">Profissional</SelectItem>
                  <SelectItem value="premium">Premium</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs font-semibold text-muted-foreground uppercase pt-1">Dono</p>
            <div>
              <label className="text-xs text-muted-foreground">Nome do dono</label>
              <Input value={newClient.owner_name} onChange={e => setNewClient(p => ({ ...p, owner_name: e.target.value }))} placeholder="João da Silva" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">E-mail *</label>
              <Input type="email" value={newClient.owner_email} onChange={e => setNewClient(p => ({ ...p, owner_email: e.target.value }))} placeholder="dono@email.com" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Senha inicial *</label>
              <Input type="password" value={newClient.owner_password} onChange={e => setNewClient(p => ({ ...p, owner_password: e.target.value }))} placeholder="Mínimo 8 caracteres" />
            </div>
            <p className="text-xs font-semibold text-muted-foreground uppercase pt-1">Assinatura</p>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs text-muted-foreground">Valor (R$)</label>
                <Input value={newClient.amount} onChange={e => setNewClient(p => ({ ...p, amount: e.target.value }))} placeholder="99.90" />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Vencimento</label>
                <Input type="date" value={newClient.due_date} onChange={e => setNewClient(p => ({ ...p, due_date: e.target.value }))} />
              </div>
            </div>
            <p className="text-xs font-semibold text-muted-foreground uppercase pt-1">WhatsApp</p>
            <div>
              <label className="text-xs text-muted-foreground">URL da instância</label>
              <Input value={newClient.whatsapp_instance_url} onChange={e => setNewClient(p => ({ ...p, whatsapp_instance_url: e.target.value }))} placeholder="https://uazapi.speedseekos.com.br" />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Token</label>
              <Input value={newClient.whatsapp_instance_token} onChange={e => setNewClient(p => ({ ...p, whatsapp_instance_token: e.target.value }))} placeholder="token da UazAPI" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNewClient(false)}>Cancelar</Button>
            <Button onClick={createClient} disabled={creating} className="gap-2">
              {creating && <Loader2 className="h-4 w-4 animate-spin" />}
              Criar Cliente
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
