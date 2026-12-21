import type { RespostaCobranca } from '@/lib/cobrancasAsaas';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { sendWhatsAppText } from '@/lib/whatsappService';
import { useStore } from '@/contexts/StoreContext';
import { useStoreSettings } from '@/hooks/useStoreSettings';
import { ErroConferirFiscal, chamarFiscal, deveEmitirAuto, formasDaNotaAuto, type FiscalAuto } from '@/lib/fiscal';
import { notaDoFiadoNaVenda } from '@/lib/notaAuto';

export interface FiadoItem {
  desc: string;
  qty: number;
  value: number;
  inventory_product_id?: string;
  /** Item é serviço (loja com duas contas Asaas: serviço é cobrado na conta de serviços) */
  servico?: boolean;
}

export interface FiadoPayment {
  id: string;
  fiado_id: string;
  amount: number;
  method: string;
  notes?: string;
  received_by?: string;
  paid_at: string;
}

export interface FiadoMessage {
  id: string;
  fiado_id: string;
  level: number;
  message: string;
  sent_at: string;
  status: string;
}

export interface Fiado {
  id: string;
  origin_type: 'os' | 'balcao' | 'manual';
  origin_id?: string;
  client_name: string;
  client_phone?: string;
  client_cpf?: string;
  client_id?: string;
  items: FiadoItem[];
  original_amount: number;
  amount_paid: number;
  interest_accrued: number;
  due_date: string;
  interest_rate_monthly: number;
  status: 'pendente' | 'parcial' | 'pago' | 'juridico';
  last_reminder_level: number;
  last_reminder_at?: string;
  next_reminder_at?: string;
  asaas_payment_id?: string;
  asaas_payment_url?: string;
  /** Loja com duas contas Asaas: cobranças abertas, uma por conta */
  asaas_cobrancas?: { conta: 'servicos' | 'pecas'; valor: number; charge_id?: string; invoice_url: string | null }[] | null;
  notes?: string;
  created_at: string;
  /** Quem lançou (nome do colaborador ou e-mail do dono); vazio nos fiados de antes de 14/12/2026 */
  criado_por?: string | null;
  updated_at: string;
  fiado_payments?: FiadoPayment[];
  fiado_messages?: FiadoMessage[];
}

export type CreateFiadoInput = {
  origin_type: 'os' | 'balcao' | 'manual';
  origin_id?: string;
  client_name: string;
  client_phone?: string;
  client_cpf?: string;
  client_id?: string;
  items: FiadoItem[];
  original_amount: number;
  due_date: string;
  interest_rate_monthly?: number;
  notes?: string;
  /** Colaborador que lançou (o banco confere se é da loja e grava o nome em criado_por) */
  responsavel_staff_id?: string | null;
};

export function useFiados() {
  const [fiados, setFiados] = useState<Fiado[]>([]);
  const [loading, setLoading] = useState(true);
  const { storeId } = useStore();
  const { settings: storeSettings } = useStoreSettings();
  const queryClient = useQueryClient();

  // "Carregando" só na primeira vez. Antes toda atualização (voltar pra janela, aviso do tempo real,
  // conferência de 5 em 5 min) trocava a lista pelo carregando e a tela parecia recarregar sozinha.
  const carregou = useRef(false);
  const load = useCallback(async () => {
    if (!carregou.current) setLoading(true);
    const { data, error } = await supabase
      .from('fiados')
      .select('*, fiado_payments(*), fiado_messages(*)')
      .order('created_at', { ascending: false });
    // Falha de rede numa atualização por baixo não apaga a lista que já está na tela
    if (!error || !carregou.current) setFiados((data as Fiado[]) || []);
    carregou.current = true;
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // Voltar pra janela confere de novo, no máximo 1 vez a cada 2 min (o tempo real já avisa mudanças)
  useEffect(() => {
    let ultimoFoco = Date.now();
    const onFocus = () => {
      if (Date.now() - ultimoFoco < 2 * 60 * 1000) return;
      ultimoFoco = Date.now();
      load();
    };
    const onSync = () => load(); // mudança feita em outro aparelho (tempo real)
    window.addEventListener('focus', onFocus);
    window.addEventListener('sync:fiados', onSync);
    return () => { window.removeEventListener('focus', onFocus); window.removeEventListener('sync:fiados', onSync); };
  }, [load]);

  const createFiado = async (input: CreateFiadoInput) => {
    if (!storeId) { toast.error('Aguarde o sistema carregar e tente novamente.'); return null; }
    const { data, error } = await supabase.from('fiados').insert([{
      ...input,
      store_id: storeId,
      items: input.items,
      interest_rate_monthly: input.interest_rate_monthly ?? 2.0,
    }]).select('*, fiado_payments(*), fiado_messages(*)').single();
    if (error) { toast.error(/aprovad|limite|cliente cadastrado/i.test(error.message) ? error.message : 'Erro ao criar fiado'); return null; }

    // OS vai para concluída e entregue imediatamente — moto já foi entregue ao cliente
    if (input.origin_type === 'os' && input.origin_id) {
      await supabase.from('service_orders').update({
        status: 'concluida_entregue',
        exit_date: new Date().toISOString(),
      }).eq('id', input.origin_id);
    }

    setFiados(prev => [data as Fiado, ...prev]);
    toast.success('Fiado registrado!');
    // "Fiado (crediário)" marcado na nota automática: NFC-e na hora da venda, resto em crediário
    void notaDoFiadoNaVenda(storeId, (data as unknown as Fiado).id);
    return data as Fiado;
  };

  const addPayment = async (fiado_id: string, amount: number, method: string, received_by: string, notes?: string) => {
    const { error: pe } = await supabase.from('fiado_payments').insert([{
      store_id: storeId!,
      fiado_id, amount, method, notes, received_by,
    }]);
    if (pe) { toast.error('Erro ao registrar pagamento'); return false; }

    const { data: fiado } = await supabase.from('fiados').select('amount_paid, original_amount, interest_accrued, client_name, origin_type, origin_id').eq('id', fiado_id).single();
    if (!fiado) return false;

    const newAmountPaid = (fiado.amount_paid || 0) + amount;
    const totalOwed = (fiado.original_amount || 0) + (fiado.interest_accrued || 0);
    const newStatus = newAmountPaid >= totalOwed ? 'pago' : newAmountPaid > 0 ? 'parcial' : 'pendente';

    await supabase.from('fiados').update({ amount_paid: newAmountPaid, status: newStatus, updated_at: new Date().toISOString() }).eq('id', fiado_id);

    // Quando origem é OS: registra em payments (trigger cria cash_flow automaticamente)
    // Quando origem é balcão/manual: insere no cash_flow direto
    if (fiado.origin_type === 'os' && fiado.origin_id) {
      // "Recebido por" da tela de Fiado (nome) vira o recebedor do pagamento na OS (id do colaborador)
      const { data: recebedor } = received_by
        ? await supabase.from('staff_members').select('id').eq('store_id', storeId!).eq('name', received_by).limit(1).maybeSingle()
        : { data: null };
      // Registra o valor parcial ou total pago na OS (trigger cria cash_flow)
      const { error: payErr } = await supabase.from('payments').insert({
        store_id: storeId!,
        order_id: fiado.origin_id,
        finalized_by_staff_id: (recebedor as { id?: string } | null)?.id ?? null,
        amount,
        discount_amount: 0,
        method,
        notes: notes || `Fiado recebido - ${fiado.client_name || 'Cliente'}`,
      });
      if (payErr) toast.error(`Pagamento anotado no fiado, mas NÃO entrou na OS/caixa: ${payErr.message}`);
      // Só marca como concluída e entregue quando o fiado estiver totalmente quitado
      if (newStatus === 'pago') {
        await supabase.from('service_orders')
          .update({ status: 'concluida_entregue', exit_date: new Date().toISOString() })
          .eq('id', fiado.origin_id)
          .neq('status', 'concluida_entregue');
      }
    } else {
      // Balcão ou manual: finaliza balcão se quitado e lança no caixa
      if (newStatus === 'pago' && fiado.origin_type === 'balcao' && fiado.origin_id) {
        await supabase.from('balcao_orders').update({ status: 'finalizada' }).eq('id', fiado.origin_id);
      }
      // Antes gravava type 'devolucao', que o caixa não aceita: o lançamento sumia sem aviso.
      const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza' }).format(new Date());
      // Fiado de nota vendida online: o recebimento também conta como online
      let online = false;
      const origem = fiado as unknown as { origin_type?: string | null; origin_id?: string | null };
      if (origem.origin_type === 'balcao' && origem.origin_id) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: nota } = await (supabase as any).from('balcao_orders').select('venda_online').eq('id', origem.origin_id).maybeSingle();
        online = !!nota?.venda_online;
      }
      const { error: caixaErr } = await supabase.from('cash_flow').insert([{
        ...(online ? { venda_online: true } : {}),
        store_id: storeId!,
        type: 'entrada',
        category: 'Fiado',
        description: `Fiado recebido - ${fiado.client_name || 'Cliente'}`,
        amount,
        payment_method: method,
        date: hoje,
        notes: notes || null,
      }]);
      if (caixaErr) toast.error(`Pagamento anotado no fiado, mas NÃO entrou no caixa: ${caixaErr.message}`);
    }

    toast.success('Pagamento registrado!');
    // Nota fiscal do que este pagamento cobriu: só se a forma estiver marcada em Configurações › Nota fiscal.
    // Com "Fiado (crediário)" marcado, o fiado já teve nota na venda: o servidor informa este recebimento nela (ECONF).
    const cfgFiscal = storeSettings as { fiscal_ativo?: boolean; fiscal_auto?: FiscalAuto; fiscal_auto_formas?: string[] | null } | null;
    const formasAuto = cfgFiscal ? formasDaNotaAuto(cfgFiscal) : [];
    if (cfgFiscal?.fiscal_ativo && (deveEmitirAuto(formasAuto, [method]) || formasAuto.includes('fiado'))) {
      chamarFiscal<{ status?: string; motivo?: string | null; valor?: number; sobra?: number; pulou?: string; conciliacao?: { valor: number; status: string; motivo: string | null }[] }>({ acao: 'emitir_nfce_fiado', fiado_id, auto: true, forma: method })
        .then((r) => {
          if (r.conciliacao) {
            const ruim = r.conciliacao.find((x) => x.status === 'rejeitado' || x.status === 'erro');
            if (ruim) toast.error(`Recebimento não foi informado na nota da venda: ${ruim.motivo ?? 'tente de novo pelo menu do fiado'}`);
            else if (r.conciliacao.length) toast.success(`Recebimento de R$ ${r.conciliacao.reduce((s, x) => s + x.valor, 0).toFixed(2)} informado à SEFAZ na nota da venda.`);
            return;
          }
          if (r.pulou) return; // fiado sem peça (só serviço, avulso sem produto) ou que já teve nota normal
          if (!r.status) {
            if ((r.sobra ?? 0) > 0) toast.info(`Sem nota fiscal ainda: R$ ${(r.sobra ?? 0).toFixed(2)} de crédito, não fecha uma peça inteira.`);
            return;
          }
          if (r.status === 'autorizada') toast.success(`Nota fiscal do fiado emitida (R$ ${(r.valor ?? 0).toFixed(2)}).`);
          else if (r.status === 'rejeitada') toast.error(`Nota fiscal do fiado recusada: ${r.motivo ?? 'veja em Notas fiscais'}`);
          else toast.success('Nota fiscal do fiado enviada. Aguardando a SEFAZ...');
        })
        .catch((e) => !(e instanceof ErroConferirFiscal) && toast.error(`Nota fiscal do fiado não saiu: ${(e as Error).message}. Use "Nota fiscal" no menu do fiado.`))
        .finally(() => queryClient.invalidateQueries({ queryKey: ['resumo-nota-fiado', fiado_id] }));
    }
    await load();
    return true;
  };

  const updateStatus = async (fiado_id: string, status: Fiado['status']) => {
    await supabase.from('fiados').update({ status, updated_at: new Date().toISOString() }).eq('id', fiado_id);
    await load();
  };

  const deleteFiado = async (fiado_id: string) => {
    const fiado = fiados.find(f => f.id === fiado_id);
    if (fiado) {
      if (fiado.origin_type === 'balcao' && fiado.origin_id) {
        // Fiado de balcão: restaura estoque via inventory_movements
        const { data: movements } = await supabase
          .from('inventory_movements')
          .select('id, product_id, quantity, unit_price')
          .eq('balcao_order_id', fiado.origin_id)
          .in('type', ['saida_balcao', 'saida_venda']);

        console.log('🔄 Restaurando estoque fiado balcão:', { origin_id: fiado.origin_id, movements });
        for (const mov of (movements ?? [])) {
          const { error: movErr } = await supabase.from('inventory_movements').insert({
            store_id: storeId!,
            product_id: mov.product_id,
            type: 'devolucao',
            quantity: mov.quantity,
            unit_price: mov.unit_price ?? 0,
            notes: `Devolução - fiado excluído (${fiado.client_name})`,
          });
          if (movErr) console.error('❌ Erro ao restaurar estoque:', movErr);
        }
      } else {
        // Fiado de OS: lógica original por inventory_product_id nos itens
        const itemsWithProduct = (fiado.items || []).filter(i => i.inventory_product_id);
        for (const item of itemsWithProduct) {
          // Só a movimentação: o gatilho do banco soma o saldo (antes somava 2x)
          {
            await supabase.from('inventory_movements').insert([{
              store_id: storeId!,
              product_id: item.inventory_product_id!,
              type: 'devolucao',
              quantity: item.qty,
              notes: `Devolução - fiado excluído (${fiado.client_name})`,
            }]);
          }
        }
      }
    }

    const { error } = await supabase.from('fiados').delete().eq('id', fiado_id);
    if (error) { toast.error('Erro ao excluir'); return; }
    setFiados(prev => prev.filter(f => f.id !== fiado_id));
    queryClient.invalidateQueries({ queryKey: ['inventory-products'] });
    toast.success('Fiado removido');
  };

  const sendReminder = async (fiado: Fiado, level: number) => {
    const name = fiado.client_name.split(' ')[0];
    const totalOwed = Math.max(fiado.original_amount + fiado.interest_accrued - fiado.amount_paid, 0).toFixed(2);
    const { data: settings } = await supabase.from('store_settings').select('company_name').limit(1).maybeSingle();
    const store = settings?.company_name || 'Bandara Motos';

    const messages: Record<number, string> = {
      1: `Olá ${name}! 😊 Passando para lembrar que você tem um valor pendente de *R$ ${totalOwed}* com a *${store}*. Qualquer dúvida estamos à disposição!`,
      2: `Olá ${name}, tudo bem?\n\nIdentificamos que seu débito de *R$ ${totalOwed}* com a *${store}* ainda está em aberto.\n\nPedimos que regularize o quanto antes para evitar maiores inconvenientes. Qualquer dúvida entre em contato!`,
      3: `Prezado(a) *${fiado.client_name}*,\n\nSeu débito de *R$ ${totalOwed}* com a *${store}* está em atraso.\n\n⚠️ Informamos que o valor está sujeito a acréscimo de juros mensais. Caso não haja regularização em breve, o caso poderá ser encaminhado para cobrança extrajudicial.\n\nPor favor, entre em contato para regularizar sua situação.`,
      4: `*NOTIFICAÇÃO EXTRAJUDICIAL*\n\nPrezado(a) ${fiado.client_name},\n\nV.Sa. encontra-se em débito com a *${store}* no valor de *R$ ${totalOwed}*, vencido em ${fiado.due_date}.\n\nCaso não ocorra o pagamento em *48 horas*, seu nome será encaminhado ao *SERASA/SPC* e o crédito será remetido ao setor jurídico para propositura de ação de cobrança, com acréscimo de honorários advocatícios.\n\nRegularize sua situação imediatamente.`,
    };

    const message = messages[level] || messages[1];

    await supabase.from('fiado_messages').insert([{ store_id: storeId!, fiado_id: fiado.id, level, message, status: 'sent' }]);
    await supabase.from('fiados').update({ last_reminder_level: level, last_reminder_at: new Date().toISOString() }).eq('id', fiado.id);

    if (fiado.client_phone) {
      await sendWhatsAppText({ phone: fiado.client_phone, text: message }).catch(() => null);
    }

    // IA agenda próximo envio automático
    supabase.functions.invoke('fiado-ia-agenda', { body: { fiado_id: fiado.id } }).catch(() => null);

    toast.success(`Mensagem nível ${level} enviada! IA vai agendar a próxima.`);
    await load();
  };

  const createAsaasCharge = async (
    fiado_id: string,
    billing_type: 'PIX' | 'BOLETO' | 'CREDIT_CARD',
    cartao?: { parcelas: number; repassarJuros: boolean },
    valor?: number,
  ) => {
    const { data, error } = await supabase.functions.invoke('fiado-asaas-cobranca', {
      body: {
        fiado_id, billing_type,
        ...(valor && valor > 0 ? { valor } : {}),
        ...(billing_type === 'CREDIT_CARD' && cartao
          ? { installment_count: cartao.parcelas, repassar_juros: cartao.repassarJuros && cartao.parcelas > 1 }
          : {}),
      },
    });

    if (error) {
      let msg = 'Erro ao gerar cobrança';
      try { const e = await (error as { context: Response }).context.json(); msg = e.error || msg; } catch { /* noop */ }
      toast.error(msg);
      return null;
    }

    if (!data?.ok) {
      toast.error(data?.error || 'Erro ao gerar cobrança');
      return null;
    }

    const n = Array.isArray(data.cobrancas) ? data.cobrancas.length : 1;
    toast.success(n > 1 ? `Duas cobranças ${billing_type === 'CREDIT_CARD' ? 'no cartão' : billing_type} geradas (serviço e peças).` : `Cobrança ${billing_type === 'CREDIT_CARD' ? 'no cartão' : billing_type} gerada!`);
    for (const a of (data.avisos ?? []) as string[]) toast.warning(a, { duration: 12000 });
    await load();
    return data as RespostaCobranca & { invoice_url: string; bank_slip_url?: string; value: number; parcelas?: number; due_date: string; charge_id: string };
  };

  return { fiados, loading, createFiado, addPayment, updateStatus, deleteFiado, sendReminder, createAsaasCharge, reload: load };
}
