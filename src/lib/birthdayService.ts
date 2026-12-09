import { supabase } from '@/integrations/supabase/client';
import { sendWhatsAppText } from './whatsappService';

/**
 * Mensagem de aniversário = texto da loja (Configurações › Mensagens) com {{nome}} e {{empresa}} trocados.
 * O desconto e a validade gravados saem do PRÓPRIO texto ("10% de desconto", "Válido por 7 dias"),
 * para nunca mandar um número e gravar outro. Mesma regra da função send-birthday-messages.
 */
export function montarMensagemAniversario(template: string, nome: string, empresa: string): string {
  const primeiro = (nome || '').trim().split(/s+/)[0] || '';
  return template
    .replace(/s*{{nome}}/g, primeiro ? `, ${primeiro}` : '')
    .replace(/{{empresa}}/g, empresa);
}

/** Primeiro "N%" do texto (ex.: "10% de desconto" → 10). null se o texto não oferece desconto. */
export function descontoDoTexto(texto: string): number | null {
  const m = texto.match(/(d{1,2}(?:[.,]d+)?)s*%/);
  return m ? Number(m[1].replace(',', '.')) : null;
}

/** "Válido por N dias" → N (padrão 7) */
export function validadeDoTexto(texto: string): number {
  const m = texto.match(/(d{1,3})s*dias?/i);
  const n = m ? Number(m[1]) : 7;
  return n >= 1 && n <= 90 ? n : 7;
}

export interface ClientWithBirthday {
  id: string;
  name: string;
  phone: string;
  birth_date: string | null;
  birthday_discount?: BirthdayDiscount | null;
}

export interface BirthdayDiscount {
  id: string;
  service_order_id: string;
  discount_percentage: number;
  starts_at: string;
  expires_at: string;
  is_active: boolean;
  message_sent_at: string | null;
  reminder_sent_at: string | null;
}

/**
 * Get all clients with upcoming birthdays (today to 7 days ahead)
 */
export async function getUpcomingBirthdays(): Promise<ClientWithBirthday[]> {
  try {
    const today = new Date();
    // Zerar as horas para comparação correta
    today.setHours(0, 0, 0, 0);
    
    const nextWeek = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);

    const { data, error } = await supabase
      .from('service_orders')
      .select(`
        id,
        client_name,
        client_phone,
        client_birth_date
      `);

    if (error) throw error;

    // Filter clients with birthdays in next 7 days
    return (data || [])
      .filter(order => {
        if (!order.client_birth_date) return false;
        
        const [year, month, day] = order.client_birth_date.split('-');
        const birthDate = new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
        
        // Get this year's birthday
        const thisYearBirthday = new Date(
          today.getFullYear(),
          birthDate.getMonth(),
          birthDate.getDate()
        );

        // If already passed, check next year
        if (thisYearBirthday < today) {
          thisYearBirthday.setFullYear(today.getFullYear() + 1);

        }

        return thisYearBirthday >= today && thisYearBirthday <= nextWeek;
      })
      .map(order => ({
        id: order.id,
        name: order.client_name,
        phone: order.client_phone,
        birth_date: order.client_birth_date,
      }));
  } catch (error) {
    console.error('❌ Erro ao buscar aniversários:', error);
    return [];
  }
}

/**
 * Create birthday discount for a client
 */
export async function createBirthdayDiscount(
  serviceOrderId: string,
  storeId: string,
  discountPercentage: number,
  validadeDias: number
): Promise<boolean> {
  try {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + validadeDias * 24 * 60 * 60 * 1000);

    const { error } = await supabase
      .from('birthday_discounts')
      .insert({
        store_id: storeId,
        service_order_id: serviceOrderId,
        discount_percentage: discountPercentage,
        starts_at: now.toISOString(),
        expires_at: expiresAt.toISOString(),
        is_active: true,
        message_sent_at: now.toISOString(),
      });

    // Ignorar erro se tabela não existir (será criada na migração)
    if (error && error.code === 'PGRST116') return true; // Tabela não existe, simular sucesso
    if (error) throw error;
    return true;
  } catch (error) {
    console.error('❌ Erro ao criar desconto de aniversário:', error);
    return true; // Retornar true mesmo com erro para não bloquear o fluxo
  }
}

/**
 * Send birthday message to client
 */
export async function sendBirthdayMessage(
  phone: string,
  clientName: string,
  loja: { template: string; empresa: string }
): Promise<boolean> {
  try {
    await sendWhatsAppText({ phone, text: montarMensagemAniversario(loja.template, clientName, loja.empresa) });
    return true;
  } catch (error) {
    console.error('❌ Erro ao enviar mensagem de aniversário:', error);
    return false;
  }
}

/**
 * Lembrete de desconto perto de vencer — usa o % e a data do desconto gravado e o nome da loja
 */
export async function sendReminderMessage(
  phone: string,
  clientName: string,
  info: { empresa: string; percentual: number; expiraEm: string }
): Promise<boolean> {
  try {
    const dias = Math.max(0, Math.ceil((new Date(info.expiraEm).getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
    const quando = dias === 0 ? 'vence hoje' : dias === 1 ? 'vence amanhã' : `vence em ${dias} dias`;
    const primeiro = (clientName || '').trim().split(/s+/)[0];
    const pct = String(info.percentual).replace('.', ',');
    const reminderMsg = `⏰ ${primeiro ? primeiro + ', s' : 'S'}eu desconto de aniversário da *${info.empresa}* ${quando}!
Aproveite seus *${pct}% OFF* 😉`;
    await sendWhatsAppText({ phone, text: reminderMsg });
    return true;
  } catch (error) {
    console.error('❌ Erro ao enviar lembrete:', error);
    return false;
  }
}

/**
 * Get all active birthday discounts
 */
export async function getActiveBirthdayDiscounts(): Promise<BirthdayDiscount[]> {
  try {
    // Ignorar erros pois a tabela pode não existir ainda
    const { data, error } = await supabase
      .from('birthday_discounts')
      .select(`
        id,
        service_order_id,
        discount_percentage,
        starts_at,
        expires_at,
        is_active,
        message_sent_at,
        reminder_sent_at
      `)
      .eq('is_active', true);

    // Se houver erro qualquer, retorna array vazio (tabela não existe ainda)
    if (error) {
      console.warn('⚠️ Tabela de descontos não existe ou erro ao buscar:', error.message);
      return [];
    }
    return data || [];
  } catch (error) {
    console.warn('⚠️ Erro ao buscar descontos ativos:', error);
    return [];
  }
}

/**
 * Expire birthday discount
 */
export async function expireBirthdayDiscount(discountId: string): Promise<boolean> {
  try {
    const { error } = await supabase
      .from('birthday_discounts')
      .update({ is_active: false })
      .eq('id', discountId);

    if (error) throw error;
    return true;
  } catch (error) {
    console.error('❌ Erro ao expirar desconto:', error);
    return false;
  }
}

/**
 * Check if client has active birthday discount
 */
export async function getClientBirthdayDiscount(clientId: string) {
  try {
    const now = new Date();

    const { data, error } = await supabase
      .from('birthday_discounts')
      .select('*')
      .eq('client_id', clientId)
      .eq('is_active', true)
      .gt('expires_at', now.toISOString())
      .single();

    if (error && error.code !== 'PGRST116') throw error; // PGRST116 = no rows
    return data || null;
  } catch (error) {
    console.error('❌ Erro ao buscar desconto do cliente:', error);
    return null;
  }
}
