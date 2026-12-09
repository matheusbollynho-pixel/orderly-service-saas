/**
 * _shared/database.ts
 * Helpers de banco de dados compartilhados entre Edge Functions da IA.
 */

import { accentPattern } from './textSearch.ts';
import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

export function getSupabaseClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')!;
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  return createClient(url, key);
}

// ============================================================
// CONVERSATION STATE
// ============================================================

export interface ConversationContext {
  client_id?: string;
  client_name?: string;
  apelido?: string;
  state?: string;
  history?: { role: 'user' | 'assistant'; text: string }[];
  pending_appointment?: {
    date?: string;
    shift?: string;
    equipment?: string;
    service?: string;
  };
  pending_orcamento_order_id?: string;
  escalada_motivo?: string;
  lembrete_agendamento_id?: string;
  os_id?: string;
  os_total_pendente?: number;
  os_total_pago?: number;
  os_materiais?: { descricao: string; valor: number; quantidade: number }[];
  cpf_pix_temp?: string;
  // Pix de OS com serviço e peças em contas separadas: total mostrado e valor que o cliente escolheu
  pix_total_duas_contas?: number;
  pix_valor_escolhido?: number;
  humano_assumiu_em?: string;
  loop_ultima_resposta_em?: string;
  loop_respostas_rapidas_seguidas?: number;
  loop_pausado_em?: string;
}

export async function getConversationState(
  sb: SupabaseClient,
  phone: string
): Promise<{ state: string; context: ConversationContext }> {
  const clean = phone.replace(/\D/g, '');
  // Gera variantes com/sem 55 e com/sem o 9 extra
  const variants = new Set<string>([clean]);
  const sem55 = clean.startsWith('55') ? clean.slice(2) : clean;
  variants.add(sem55);
  variants.add(`55${sem55}`);
  // Com e sem o 9 (após DDD de 2 dígitos)
  if (sem55.length === 11 && sem55[2] === '9') {
    const sem9 = sem55.slice(0, 2) + sem55.slice(3);
    variants.add(sem9);
    variants.add(`55${sem9}`);
  } else if (sem55.length === 10) {
    const com9 = sem55.slice(0, 2) + '9' + sem55.slice(2);
    variants.add(com9);
    variants.add(`55${com9}`);
  }

  const { data } = await sb
    .from('conversation_state')
    .select('state, context')
    .in('phone', [...variants])
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!data) return { state: 'novo', context: {} };
  return { state: data.state, context: (data.context as ConversationContext) || {} };
}

export async function saveConversationState(
  sb: SupabaseClient,
  phone: string,
  state: string,
  context: ConversationContext,
  storeId?: string
): Promise<void> {
  // Se não passou storeId, tenta buscar da tabela ou usar o primeiro disponível
  let resolvedStoreId = storeId;
  if (!resolvedStoreId) {
    // Tenta pegar o store_id existente para este phone
    const { data: existing } = await sb
      .from('conversation_state')
      .select('store_id')
      .eq('phone', phone)
      .maybeSingle();
    if (existing?.store_id) {
      resolvedStoreId = existing.store_id;
    } else {
      // Fallback: primeiro store disponível
      const { data: store } = await sb
        .from('store_settings')
        .select('id')
        .limit(1)
        .maybeSingle();
      resolvedStoreId = store?.id;
    }
  }

  const { error } = await sb.from('conversation_state').upsert(
    { phone, state, context, store_id: resolvedStoreId, updated_at: new Date().toISOString() },
    { onConflict: 'phone' }
  );
  if (error) console.error(`❌ saveConversationState error (state=${state}):`, error.message, error.hint);
}

export async function clearConversationState(sb: SupabaseClient, phone: string): Promise<void> {
  await sb.from('conversation_state').delete().eq('phone', phone);
}

// ============================================================
// CLIENTE
// ============================================================

export interface ClienteRow {
  id: string;
  name: string;
  apelido: string | null;
  phone: string | null;
  cpf: string | null;
  autoriza_lembretes: boolean | null;
}

export async function buscarClientePorTelefone(
  sb: SupabaseClient,
  phone: string,
  storeId?: string
): Promise<ClienteRow | null> {
  const clean = phone.replace(/\D/g, '');
  const sem55 = clean.startsWith('55') ? clean.slice(2) : clean;

  // Tenta também sem o dígito 9 (formato antigo BR: área+9+8dígitos → área+8dígitos)
  // Ex: 75988388629 (11 dígitos) → 7588388629 (10 dígitos)
  const sem9 = (sem55.length === 11 && sem55[2] === '9')
    ? sem55.slice(0, 2) + sem55.slice(3)
    : sem55;

  // Últimos 8 dígitos — funciona independente de formato (com/sem 9, com/sem 55)
  const ultimos8 = sem55.slice(-8);

  const filtros = [
    `phone.ilike.%${sem55}%`,
    ...(sem9 !== sem55 ? [`phone.ilike.%${sem9}%`] : []),
    `phone.ilike.%${ultimos8}%`,
  ];

  let query = sb
    .from('clients')
    .select('id, name, apelido, phone, cpf, autoriza_lembretes')
    .or(filtros.join(','));

  if (storeId) query = query.eq('store_id', storeId);

  const { data, error } = await query.limit(1).maybeSingle();

  if (error) console.error('❌ buscarCliente error:', error.message);
  return data as ClienteRow | null;
}

export async function buscarMotosDoCliente(
  sb: SupabaseClient,
  clientId: string
): Promise<{ placa: string; marca: string; modelo: string; ano: string; cor: string }[]> {
  const { data } = await sb
    .from('motorcycles')
    .select('placa, marca, modelo, ano, cor')
    .eq('client_id', clientId)
    .order('created_at', { ascending: false });

  return (data as { placa: string; marca: string; modelo: string; ano: string; cor: string }[]) || [];
}

// ============================================================
// ORDENS DE SERVIÇO
// ============================================================

export interface OSRow {
  id: string;
  client_name: string;
  equipment: string | null;
  status: string | null;
  status_oficina: string | null;
  mechanic_id: string | null;
  mechanic_name: string | null;
  entry_date: string | null;
  conclusion_date: string | null;
  problem_description: string | null;
  satisfaction_survey_sent_at: string | null;
  aviso_retirada_enviado_em: string | null;
  total_pago: number | null;
  total_pendente: number | null;
  materiais: { descricao: string; valor: number; quantidade: number }[];
}

export async function buscarOSAtivaPorTelefone(
  sb: SupabaseClient,
  phone: string,
  storeId?: string
): Promise<OSRow | null> {
  const clean = phone.replace(/\D/g, '');
  const sem55 = clean.startsWith('55') ? clean.slice(2) : clean;

  const statusAtivos = ['aberta', 'em_andamento', 'concluida', 'concluida_entregue'];

  // Gera variantes com/sem o 9 após o DDD
  const extra9variants: string[] = [];
  if (sem55.length === 11 && sem55[2] === '9') {
    // Remove o 9: 11 → 10 dígitos
    extra9variants.push(sem55.slice(0, 2) + sem55.slice(3));
  } else if (sem55.length === 10) {
    // Adiciona o 9: 10 → 11 dígitos
    extra9variants.push(sem55.slice(0, 2) + '9' + sem55.slice(2));
  }

  const ultimos8os = sem55.slice(-8);

  const phoneVariants = [
    sem55,
    ...extra9variants,
    ultimos8os,
  ];

  let osId: string | null = null;

  for (const variant of phoneVariants) {
    let idQuery = sb
      .from('service_orders')
      .select('id, status')
      .eq('client_phone', variant);
    if (storeId) idQuery = idQuery.eq('store_id', storeId);
    const { data: idRows, error: idErr } = await idQuery.order('entry_date', { ascending: false }).limit(5);
    if (idErr) console.error('❌ buscarOS query error:', idErr.message);
    const activeRow = (idRows || []).find(r => statusAtivos.includes((r as Record<string,unknown>).status as string));
    if (activeRow) {
      osId = (activeRow as Record<string, unknown>).id as string;
      break;
    }
  }

  if (!osId) return null;

  // Busca dados completos da OS pelo ID
  const { data, error: osErr } = await sb
    .from('service_orders')
    .select('id, client_name, client_id, equipment, status, entry_date')
    .eq('id', osId)
    .maybeSingle();

  if (osErr) console.error('❌ buscarOS full data error:', osErr.message);
  if (!data) return null;

  const row = data as Record<string, unknown>;
  const osId2 = row.id as string;

  // Busca total pago na tabela payments
  const { data: paymentsData } = await sb
    .from('payments')
    .select('amount')
    .eq('order_id', osId2);
  const totalPago = ((paymentsData as { amount: number }[]) || [])
    .reduce((s, p) => s + (p.amount || 0), 0);

  return {
    id: osId2,
    client_name: row.client_name as string,
    equipment: row.equipment as string | null,
    status: row.status as string | null,
    status_oficina: null,
    mechanic_id: row.client_id as string | null,
    mechanic_name: null,
    entry_date: row.entry_date as string | null,
    conclusion_date: null,
    problem_description: null,
    satisfaction_survey_sent_at: null,
    aviso_retirada_enviado_em: null,
    total_pago: totalPago,
    total_pendente: 0,
    materiais: [],
  };
}

export async function buscarOSPorNome(
  sb: SupabaseClient,
  nome: string,
  storeId?: string
): Promise<OSRow[]> {
  const nomeLimpo = nome.trim();
  if (!nomeLimpo) return [];

  let query = sb
    .from('service_orders')
    .select(`id, client_name, equipment, status, status_oficina, mechanic_id, entry_date, conclusion_date, problem_description, satisfaction_survey_sent_at`)
    .filter('client_name', 'imatch', accentPattern(nomeLimpo));

  if (storeId) query = query.eq('store_id', storeId);

  const { data, error: nomeErr } = await query.order('entry_date', { ascending: false }).limit(3);
  if (nomeErr) console.error('❌ buscarOSPorNome error:', nomeErr.message);

  if (!data) return [];

  return (data as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    client_name: row.client_name as string,
    equipment: row.equipment as string | null,
    status: row.status as string | null,
    status_oficina: row.status_oficina as string | null,
    mechanic_id: row.mechanic_id as string | null,
    mechanic_name: null,
    entry_date: row.entry_date as string | null,
    conclusion_date: row.conclusion_date as string | null,
    problem_description: row.problem_description as string | null,
    satisfaction_survey_sent_at: row.satisfaction_survey_sent_at as string | null,
    aviso_retirada_enviado_em: null,
    total_pago: 0,
    total_pendente: 0,
    materiais: [],
  }));
}

export async function buscarHistoricoOS(
  sb: SupabaseClient,
  clientId: string,
  limite = 3
): Promise<{ equipment: string | null; status: string | null; entry_date: string | null; materials_summary: string }[]> {
  const { data: ordens } = await sb
    .from('service_orders')
    .select('id, equipment, status, entry_date')
    .eq('client_id', clientId)
    .order('entry_date', { ascending: false })
    .limit(limite);

  if (!ordens) return [];

  const result = [];
  for (const os of ordens as { id: string; equipment: string | null; status: string | null; entry_date: string | null }[]) {
    const { data: mats } = await sb
      .from('materials')
      .select('descricao')
      .eq('order_id', os.id)
      .limit(5);

    const summary = (mats as { descricao: string }[] | null)
      ?.map((m) => m.descricao)
      .filter(Boolean)
      .join(', ') || '';

    result.push({ ...os, materials_summary: summary });
  }

  return result;
}

export async function buscarMateriaisOS(
  sb: SupabaseClient,
  orderId: string
): Promise<{ descricao: string; quantidade: number; valor: number | null; is_service: boolean }[]> {
  const { data } = await sb
    .from('materials')
    .select('descricao, quantidade, valor, is_service')
    .eq('order_id', orderId);

  return (data as { descricao: string; quantidade: number; valor: number | null; is_service: boolean }[]) || [];
}

// ============================================================
// ESTOQUE
// ============================================================

/** O que a IA recebe de cada produto: só dado do cadastro, preço igual ao do site (promoção só se for menor). */
export interface ProdutoEstoque {
  id: string;
  nome: string;
  quantidade: number;
  preco: number | null;
  preco_sem_promocao?: number;
  categoria: string | null;
  link_site?: string;          // só para produto que aparece no site da loja
}

/** Perfil público da loja (função loja_perfil_publico): lista permitida, sem chave nem dado do dono. */
export interface PerfilPublico {
  nome?: string; ramo?: string; atende?: string; o_que_vende?: string; servicos?: string; nao_faz?: string;
  endereco?: string; telefone?: string; horario?: string; formas_pagamento?: string; instagram?: string;
  mapa?: string; site?: string;
  site_compra?: { retirada_na_loja?: boolean; entrega_na_cidade?: boolean; envio_correios?: boolean; desconto_pix_pct?: number; parcelas_cartao_max?: number };
}

export async function buscarPerfilPublico(sb: SupabaseClient, storeId?: string | null): Promise<PerfilPublico> {
  if (!storeId) return {};
  const { data, error } = await sb.rpc('loja_perfil_publico', { p_store_id: storeId });
  if (error) console.error('❌ loja_perfil_publico:', error.message);
  return (data as PerfilPublico | null) ?? {};
}

/**
 * Busca de produto para a IA. resultado:
 *  - 'encontrado': o nome tem todas as palavras pedidas
 *  - 'parecidos' : nada exato; produtos parecidos (inclusive com erro de digitação) para a IA perguntar "você quis dizer...?"
 *  - 'nada'      : nada parecido
 */
export async function buscarProdutoEstoque(
  sb: SupabaseClient,
  descricao: string,
  storeId?: string,
  siteUrl?: string | null,
): Promise<{ resultado: 'encontrado' | 'parecidos' | 'nada'; produtos: ProdutoEstoque[] }> {
  const palavras = descricao.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  if (palavras.length === 0) return { resultado: 'nada', produtos: [] };

  // Só produto ativo, que não é de uso interno e tem estoque
  const base = () => {
    let q = sb
      .from('inventory_products')
      .select('id, name, site_nome, stock_current, sale_price, promotional_price, category, site_visivel')
      .eq('active', true)
      .neq('uso', 'interno')
      .gt('stock_current', 0);
    if (storeId) q = q.eq('store_id', storeId);
    return q;
  };
  // 1º: nome com TODAS as palavras ("tapete gol" não traz qualquer coisa com "gol");
  // se não achar nada, qualquer palavra (a IA mostra e o cliente confirma).
  let todas = base();
  for (const p of palavras) todas = todas.filter('name', 'imatch', accentPattern(p));
  let { data } = await todas.limit(5);
  let resultado: 'encontrado' | 'parecidos' | 'nada' = data?.length ? 'encontrado' : 'nada';
  if (!data?.length && storeId) {
    // Parecidos por semelhança de texto (pega erro de digitação). Migração 20261208002.
    const { data: par, error } = await sb.rpc('loja_produtos_parecidos', { p_store_id: storeId, p_texto: descricao, p_limite: 5 });
    if (error) {
      console.error('❌ loja_produtos_parecidos:', error.message);
      ({ data } = await base().or(palavras.map((p) => `name.imatch."${accentPattern(p)}"`).join(',')).limit(5));
    } else {
      // deno-lint-ignore no-explicit-any
      data = ((par as any[]) || []).map((p) => ({ ...p, name: p.nome, site_nome: null, stock_current: p.quantidade }));
    }
    if (data?.length) resultado = 'parecidos';
  }
  const site = (siteUrl || '').replace(/\/+$/, '');
  // deno-lint-ignore no-explicit-any
  const produtos = ((data as any[]) || []).map((p) => {
    const normal = p.sale_price != null ? Number(p.sale_price) : null;
    const promo = p.promotional_price != null ? Number(p.promotional_price) : null;
    const temPromo = normal != null && promo != null && promo > 0 && promo < normal;
    const r: ProdutoEstoque = {
      id: p.id,
      nome: (p.site_nome && String(p.site_nome).trim()) || p.name,
      quantidade: Number(p.stock_current) || 0,
      preco: temPromo ? promo : (normal && normal > 0 ? normal : null),
      categoria: p.category ?? null,
    };
    if (temPromo) r.preco_sem_promocao = normal!;
    if (site && p.site_visivel && r.preco) r.link_site = `${site}/#produto=${p.id}`;
    return r;
  });
  return { resultado, produtos };
}

export async function buscarHistoricoBalcao(
  sb: SupabaseClient,
  descricao: string,
  storeId?: string
): Promise<{ descricao: string; preco_min: number; preco_max: number; ultima_venda: string | null }[]> {
  const palavras = descricao.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  if (palavras.length === 0) return [];

  const filtros = palavras.map((p) => `descricao.imatch."${accentPattern(p)}"`).join(',');

  let query = sb
    .from('balcao_items')
    .select('descricao, preco_unit, created_at')
    .or(filtros);

  if (storeId) query = (query as any).eq('store_id', storeId);

  const { data } = await query.order('created_at', { ascending: false }).limit(50);

  if (!data || data.length === 0) return [];

  // Agrupa por descricao similar e calcula min/max
  const agrupado = new Map<string, { precos: number[]; ultima: string | null }>();

  for (const item of data as { descricao: string; preco_unit: number; created_at: string }[]) {
    const key = item.descricao.toLowerCase().trim();
    const existing = agrupado.get(key);
    if (existing) {
      existing.precos.push(item.preco_unit);
    } else {
      agrupado.set(key, { precos: [item.preco_unit], ultima: item.created_at });
    }
  }

  return Array.from(agrupado.entries()).slice(0, 3).map(([desc, val]) => ({
    descricao: desc,
    preco_min: Math.min(...val.precos),
    preco_max: Math.max(...val.precos),
    ultima_venda: val.ultima,
  }));
}

// ============================================================
// AGENDAMENTOS
// ============================================================

export async function buscarHorariosDisponiveis(
  sb: SupabaseClient,
  diasAdiante = 7,
  storeId?: string
): Promise<{ date: string; dia_semana: string; turnos_livres: string[]; horarios_ocupados: string[] }[]> {
  // Buscar capacidade máxima configurada
  let storeQuery = sb.from('store_settings').select('max_agendamentos_dia, max_por_horario');
  if (storeId) storeQuery = storeQuery.eq('id', storeId);
  const { data: storeData } = await storeQuery.limit(1).maybeSingle();
  const maxDia: number = (storeData as { max_agendamentos_dia?: number } | null)?.max_agendamentos_dia ?? 10;
  const maxPorHorario: number = (storeData as { max_por_horario?: number } | null)?.max_por_horario ?? 1;
  const maxPorTurno = Math.ceil(maxDia / 2);

  // "Hoje" no horário de Brasília (o servidor roda em UTC: depois das 21h já seria amanhã)
  const hojeBR = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const resultado: { date: string; dia_semana: string; turnos_livres: string[]; horarios_ocupados: string[] }[] = [];

  for (let i = 1; i <= diasAdiante; i++) {
    const d = new Date(hojeBR);
    d.setUTCDate(d.getUTCDate() + i);
    // Pular domingos (0)
    if (d.getUTCDay() === 0) continue;

    const dateStr = d.toISOString().split('T')[0];

    let apptQuery = sb
      .from('appointments')
      .select('shift, appointment_time')
      .eq('appointment_date', dateStr)
      .neq('status', 'cancelado');
    if (storeId) apptQuery = apptQuery.eq('store_id', storeId);
    const { data: agendados } = await apptQuery;

    const lista = (agendados as { shift: string; appointment_time: string | null }[] | null) || [];
    const countManha = lista.filter((a) => a.shift === 'manha').length;
    const countTarde = lista.filter((a) => a.shift === 'tarde').length;
    const totalDia = lista.length;

    const livres: string[] = [];
    if (totalDia < maxDia) {
      if (countManha < maxPorTurno) livres.push('manha');
      if (countTarde < maxPorTurno) livres.push('tarde');
    }

    if (livres.length > 0) {
      // Só horários que já bateram o limite de motos por horário da loja
      const porHorario = new Map<string, number>();
      for (const a of lista) {
        if (!a.appointment_time) continue;
        const h = a.appointment_time.slice(0, 5);
        porHorario.set(h, (porHorario.get(h) || 0) + 1);
      }
      const ocupados = [...porHorario.entries()]
        .filter(([, n]) => n >= maxPorHorario)
        .map(([h]) => h)
        .sort();
      resultado.push({ date: dateStr, dia_semana: DIAS[d.getUTCDay()], turnos_livres: livres, horarios_ocupados: ocupados });
    }
  }

  return resultado;
}

// Horário "HH:MM" válido (24h)
export function horarioValido(time: string | null | undefined): boolean {
  return !!time && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

// Antes de 12h = manhã, depois = tarde
export function turnoDoHorario(time: string): 'manha' | 'tarde' {
  return Number(time.slice(0, 2)) < 12 ? 'manha' : 'tarde';
}

// Quantos agendamentos (não cancelados) já existem nesse dia e horário
export async function contarNoHorario(
  sb: SupabaseClient,
  date: string,
  time: string,
  storeId?: string | null
): Promise<number> {
  let q = sb
    .from('appointments')
    .select('id', { count: 'exact', head: true })
    .eq('appointment_date', date)
    .eq('appointment_time', time)
    .neq('status', 'cancelado');
  if (storeId) q = q.eq('store_id', storeId);
  const { count } = await q;
  return count ?? 0;
}

export async function criarAgendamento(
  sb: SupabaseClient,
  dados: {
    client_name: string;
    client_phone: string;
    client_id?: string | null;
    store_id?: string | null;
    status?: string;
    appointment_date: string;
    shift: string;
    appointment_time?: string | null;
    equipment: string;
    service_description: string;
    mechanic_id?: string | null;
  }
): Promise<{ id: string } | null> {
  const { data, error } = await sb
    .from('appointments')
    .insert({
      client_name: dados.client_name,
      client_phone: dados.client_phone,
      client_id: dados.client_id || null,
      store_id: dados.store_id || null,
      appointment_date: dados.appointment_date,
      shift: dados.shift,
      appointment_time: dados.appointment_time || null,
      equipment: dados.equipment,
      service_description: dados.service_description,
      mechanic_id: dados.mechanic_id || null,
      status: dados.status || 'confirmado',
    })
    .select('id')
    .single();

  if (error) {
    console.error('Erro ao criar agendamento:', error);
    return null;
  }

  return data as { id: string };
}

// ============================================================
// STORE SETTINGS
// ============================================================

export interface StoreInfo {
  id: string | null;
  company_name: string;
  store_address: string | null;
  store_phone: string | null;
  store_instagram: string | null;
  store_hours: string | null;
  accepted_payments: string | null;
  opening_hours: string | null;
  payment_methods: string | null;
  ai_notes: string | null;
  ai_enabled: boolean | null;
  max_agendamentos_dia: number;
  max_por_horario: number;
  asaas_api_key: string | null;
  asaas_api_key_servicos: string | null;
  asaas_notificar_cliente: boolean;
  boleto_notify_phone_1: string | null;
  boleto_notify_phone_2: string | null;
  tem_estoque: boolean;
  vehicle_type: string | null;      // 'moto' | 'carro' | 'ambos' (Configurações)
}

export async function buscarStoreSettings(sb: SupabaseClient, storeId?: string): Promise<StoreInfo> {
  let query = sb
    .from('store_settings')
    .select('id, company_name, store_address, store_phone, opening_hours, payment_methods, ai_notes, max_agendamentos_dia, max_por_horario, google_maps_url, asaas_api_key, asaas_api_key_servicos, asaas_notificar_cliente, boleto_notify_phone_1, boleto_notify_phone_2, ai_stock_search_enabled, vehicle_type');

  if (storeId) {
    query = query.eq('id', storeId);
  }

  const { data, error: storeErr } = await query.limit(1).maybeSingle();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = data as Record<string, any> | null;
  if (storeErr) console.error('❌ buscarStoreSettings error:', storeErr.message);

  // Busca de estoque pro Max:
  //  - ai_stock_search_enabled = true/false → configuração explícita (SuperAdmin) manda
  //  - null → comportamento antigo: liga só se a loja de fato cadastra produtos,
  //    senão ele fica prometendo/negando peças com base numa tabela quase vazia
  //    (caso da Bandara Motos, que não usa esse módulo).
  let temEstoque = false;
  const resolvedId = d?.id as string | undefined;
  const stockFlag = d?.ai_stock_search_enabled as boolean | null | undefined;
  if (stockFlag === true || stockFlag === false) {
    temEstoque = stockFlag;
  } else if (resolvedId) {
    const { count } = await sb
      .from('inventory_products')
      .select('id', { count: 'exact', head: true })
      .eq('store_id', resolvedId);
    temEstoque = !!count && count > 0;
  }

  return {
    id: d?.id || null,
    company_name: d?.company_name || 'Bandara Motos',
    store_address: d?.store_address || null,
    store_phone: d?.store_phone || null,
    store_instagram: d?.store_instagram || null,
    store_hours: d?.store_hours || null,
    accepted_payments: d?.accepted_payments || null,
    opening_hours: d?.opening_hours || null,
    payment_methods: d?.payment_methods || null,
    ai_notes: d?.ai_notes || null,
    ai_enabled: null,
    max_agendamentos_dia: d?.max_agendamentos_dia ?? 10,
    max_por_horario: d?.max_por_horario ?? 1,
    asaas_api_key: d?.asaas_api_key || null,
    asaas_api_key_servicos: d?.asaas_api_key_servicos || null,
    asaas_notificar_cliente: d?.asaas_notificar_cliente === true,
    boleto_notify_phone_1: d?.boleto_notify_phone_1 || null,
    boleto_notify_phone_2: d?.boleto_notify_phone_2 || null,
    tem_estoque: temEstoque,
    vehicle_type: d?.vehicle_type || null,
  };
}

// ============================================================
// LEMBRETES DE MANUTENÇÃO
// ============================================================

export async function buscarUltimoServicoKeyword(
  sb: SupabaseClient,
  clientId: string,
  keyword: string
): Promise<{ service_date: string; reminder_days: number; reminder_message: string | null } | null> {
  // Normaliza keyword para comparação (sem acento, minúsculo)
  const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const kwNorm = normalize(keyword);

  const { data: rows } = await sb
    .from('maintenance_reminders')
    .select('service_date, keyword:maintenance_keywords(keyword, reminder_days, reminder_message)')
    .eq('client_id', clientId)
    .order('service_date', { ascending: false })
    .limit(20);

  if (!rows || rows.length === 0) return null;

  // Filtra pelo keyword mais específico que contenha o termo buscado
  type ReminderRow = { service_date: string; keyword: { keyword: string; reminder_days: number; reminder_message: string | null } | null };
  const matched = (rows as ReminderRow[]).find(r => normalize(r.keyword?.keyword || '').includes(kwNorm) || kwNorm.includes(normalize(r.keyword?.keyword || '')));
  const data = matched || null;

  if (!data) return null;

  const row = data as { service_date: string; keyword: { keyword: string; reminder_days: number; reminder_message: string | null } | null };
  return {
    service_date: row.service_date,
    reminder_days: row.keyword?.reminder_days || 90,
    reminder_message: row.keyword?.reminder_message || null,
  };
}

// ============================================================
// SATISFAÇÃO
// ============================================================

export async function buscarLinkSatisfacao(
  sb: SupabaseClient,
  orderId: string
): Promise<string | null> {
  const { data } = await sb
    .from('satisfaction_ratings')
    .select('public_token')
    .eq('order_id', orderId)
    .maybeSingle();

  if (!data) return null;

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  // Monta a URL base do site a partir do projeto
  const projectRef = supabaseUrl.replace('https://', '').split('.')[0];
  const row = data as { public_token: string };
  return `https://${projectRef}.vercel.app/avaliar/${orderId}`;
}

// ============================================================
// FIADOS
// ============================================================

const FIADO_COLUNAS = 'id, client_name, original_amount, amount_paid, interest_accrued, due_date, status, asaas_payment_url, asaas_cobrancas, created_at, origin_type, items'

export type FiadoDetalhado = {
  id: string; client_name: string; original_amount: number; amount_paid: number; interest_accrued: number
  due_date: string; status: string; asaas_payment_url: string | null
  asaas_cobrancas?: { conta: string; valor: number; charge_id?: string; invoice_url: string | null }[] | null
  created_at: string; origin_type: string | null
  items: { desc?: string; qty?: number; value?: number }[]
  pagamentos: { valor: number; forma: string | null; data: string }[]
}

export async function buscarFiadoPorTelefone(
  sb: SupabaseClient,
  phone: string,
  cpf?: string,
  storeId?: string
): Promise<{ fiados: FiadoDetalhado[]; total_aberto: number; encontrado_por: 'telefone' | 'cpf' } | null> {
  type FiadoRow = Omit<FiadoDetalhado, 'pagamentos'>

  let rows: FiadoRow[] = []
  let encontrado_por: 'telefone' | 'cpf' = 'telefone'

  const clean = (phone || '').replace(/\D/g, '')

  if (clean) {
    const sem55 = clean.startsWith('55') ? clean.slice(2) : clean
    const sem9 = (sem55.length === 11 && sem55[2] === '9')
      ? sem55.slice(0, 2) + sem55.slice(3)
      : sem55
    const ultimos8 = sem55.slice(-8)

    const filtros = [
      `client_phone.ilike.%${sem55}%`,
      ...(sem9 !== sem55 ? [`client_phone.ilike.%${sem9}%`] : []),
      `client_phone.ilike.%${ultimos8}%`,
    ]

    let fiadoQuery = sb
      .from('fiados')
      .select(FIADO_COLUNAS)
      .neq('status', 'pago')
      .or(filtros.join(','));

    if (storeId) fiadoQuery = fiadoQuery.eq('store_id', storeId);

    const { data } = await fiadoQuery.order('due_date', { ascending: true })

    if (data && data.length > 0) rows = data as FiadoRow[]

    // Também pelo telefone ATUAL do cadastro do cliente: pega fiados ligados a ele
    // (client_id) mesmo que a cópia do telefone no fiado seja a antiga.
    // Só com loja definida, para nunca cruzar clientes de lojas diferentes.
    if (storeId) {
      const { data: clientes } = await sb
        .from('clients')
        .select('id')
        .eq('store_id', storeId)
        .or(filtros.map(f => f.replace('client_phone.', 'phone.')).join(','))
        .limit(5)

      const ids = (clientes || []).map((c: { id: string }) => c.id)
      if (ids.length > 0) {
        const { data: porCliente } = await sb
          .from('fiados')
          .select(FIADO_COLUNAS)
          .neq('status', 'pago')
          .eq('store_id', storeId)
          .in('client_id', ids)
          .order('due_date', { ascending: true })

        const jaTem = new Set(rows.map(r => r.id))
        for (const f of (porCliente || []) as FiadoRow[]) if (!jaTem.has(f.id)) rows.push(f)
        rows.sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''))
      }
    }
  }

  // Fallback: busca por CPF se não encontrou por telefone
  if (rows.length === 0 && cpf) {
    const cpfClean = cpf.replace(/\D/g, '')
    if (cpfClean.length >= 11) {
      let cpfQuery = sb
        .from('fiados')
        .select(FIADO_COLUNAS)
        .neq('status', 'pago')
        .eq('client_cpf', cpfClean);

      if (storeId) cpfQuery = cpfQuery.eq('store_id', storeId);

      const { data } = await cpfQuery.order('due_date', { ascending: true })

      if (data && data.length > 0) { rows = data as FiadoRow[]; encontrado_por = 'cpf' }
    }
  }

  if (rows.length === 0) return null

  // Remove fiados com saldo zerado (criados incorretamente com original_amount = 0)
  const comSaldo = rows.filter(f =>
    ((f.original_amount || 0) + (f.interest_accrued || 0) - (f.amount_paid || 0)) > 0
  )

  if (comSaldo.length === 0) return null

  const total_aberto = comSaldo.reduce((sum, f) =>
    sum + Math.max((f.original_amount || 0) + (f.interest_accrued || 0) - (f.amount_paid || 0), 0), 0)

  // Pagamentos já feitos de cada fiado (data, valor, forma) — para o cliente
  // ver o que já abateu, não só o saldo.
  const { data: pags } = await sb
    .from('fiado_payments')
    .select('fiado_id, amount, method, paid_at')
    .in('fiado_id', comSaldo.map(f => f.id))
    .order('paid_at', { ascending: true })

  const fiados: FiadoDetalhado[] = comSaldo.map(f => ({
    ...f,
    items: Array.isArray(f.items) ? f.items : [],
    pagamentos: ((pags || []) as { fiado_id: string; amount: number; method: string | null; paid_at: string }[])
      .filter(p => p.fiado_id === f.id)
      .map(p => ({ valor: p.amount, forma: p.method, data: p.paid_at })),
  }))

  return { fiados, total_aberto, encontrado_por }
}
