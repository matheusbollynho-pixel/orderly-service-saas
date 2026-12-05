// src/services/whatsappService.ts

import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';

// Lazy init para evitar quebrar o app se variáveis faltarem em produção
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

function getSupabase() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error('Configuração do WhatsApp indisponível. Verifique as variáveis VITE_SUPABASE_URL e VITE_SUPABASE_PUBLISHABLE_KEY.');
  }
  return supabase;
}
function formatPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  // Precisa ter código do país (55) + DDD + número
  const numero = digits.length < 12 ? (digits.length >= 10 ? `55${digits}` : null) : digits;
  if (!numero) return null;
  // Telefone de enfeite que a equipe digita quando o cliente não tem ("00000000000", "9999999999")
  const local = numero.startsWith('55') ? numero.slice(2) : numero;
  if (local.startsWith('0') || /^(\d)\1+$/.test(local)) return null;
  return numero;
}
function sanitizeFileName(fileName: string): string {
  const safe = fileName
    .replace(/[\s]+/g, '_')
    .replace(/[^a-zA-Z0-9_.-]/g, '');
  return safe || 'documento.pdf';
}

let cachedStoreId: string | null | undefined;

// Resolve a loja do usuário logado quando quem chamou não informou store_id
// explicitamente — garante que TODO envio (mesmo pontos antigos que não
// passavam store_id) seja checado contra a config da própria loja, em vez
// de cair silenciosamente na instância global (Bandara Motos).
async function resolveCurrentStoreId(): Promise<string | undefined> {
  if (cachedStoreId !== undefined) return cachedStoreId ?? undefined;
  try {
    const supabase = getSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { cachedStoreId = null; return undefined; }
    const { data } = await supabase
      .from('store_members')
      .select('store_id')
      .eq('user_id', user.id)
      .eq('active', true)
      .maybeSingle();
    cachedStoreId = data?.store_id ?? null;
    return cachedStoreId ?? undefined;
  } catch {
    cachedStoreId = null;
    return undefined;
  }
}

function openWaMeFallback(phone: string, text: string) {
  const waPhone = phone.startsWith('55') ? phone : `55${phone}`;
  window.open(`https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`, '_blank');
  toast.warning('Não consegui enviar direto pelo WhatsApp da loja — abri o WhatsApp Web com a mensagem pronta. Confirme o envio na aba que abriu.');
}
async function callEdgeFunction(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const supabase = getSupabase();
  const {
    data: { session },
  } = await supabase.auth.getSession();

  const token = session?.access_token;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  // Chama a Edge Function
  const res = await fetch(`${SUPABASE_URL}/functions/v1/enviar-documento-whatsapp`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  let json: Record<string, unknown>;
  try {
    json = await res.json();
  } catch {
    json = { raw: await res.text() };
  }

  // success:false com status 200 = sem WhatsApp configurado (fallback para wa.me)
  if (res.ok && json?.success === false && json?.error === 'WhatsApp não configurado para esta loja') {
    return json;
  }
  if (!res.ok || json?.success === false) {
    const details = json && json.z_api_error ? ' | Detalhes: ' + JSON.stringify(json.z_api_error) : '';
    const statusInfo = (json && json.z_api_status) ? ' | Z-API status: ' + json.z_api_status : '';
    const msg = (json && (json.error || json.message) ? (json.error || json.message) : 'Falha na função (status ' + res.status + ')') + statusInfo + details;
    throw new Error(msg);
  }

  return json;
}

export type SendWhatsAppOptions = {
  to: string;           // ex: "5511999999999"
  message?: string;
  fileUrl?: string;     // URL pública do arquivo (preferível para a Edge Function)
  fileName?: string;    // nome do arquivo que o cliente vê (ex.: "NFC-e-2.pdf")
  caption?: string;
  store_id?: string;    // ID da loja para usar credenciais próprias
};

/**
 * Envia uma requisição para a Edge Function "enviar-documento-whatsapp".
 * Regras:
 * - Deve estar autenticado no Supabase (session.access_token).
 * - O corpo enviado à função contém: to, message?, fileUrl?, caption?
 *
 * Retorna o JSON de resposta da função ou lança erro.
 */
export async function sendWhatsApp(opts: SendWhatsAppOptions) {
  const { to, message, fileUrl, fileName, caption, store_id } = opts;

  if (!to) throw new Error('Campo "to" é obrigatório');
  if (!message && !fileUrl) throw new Error('É necessário enviar "message" ou "fileUrl"');

  const resolvedStoreId = store_id ?? await resolveCurrentStoreId();

  const payload: Record<string, unknown> = { to };
  if (message) payload.message = message;
  if (fileUrl) {
    payload.fileUrl = fileUrl;
    if (fileName) payload.fileName = fileName;
    if (caption) payload.caption = caption;
  }
  if (resolvedStoreId) payload.store_id = resolvedStoreId;

  return callEdgeFunction(payload);
}

export async function sendWhatsAppText(params: { phone: string; text: string; store_id?: string }): Promise<boolean> {
  const phone = formatPhone(params.phone);
  if (!phone) throw new Error('Telefone do cliente inválido.');
  if (!params.text?.trim()) throw new Error('Texto da mensagem é obrigatório.');

  const storeId = params.store_id ?? await resolveCurrentStoreId();

  try {
    const res = await callEdgeFunction({ to: phone, message: params.text, ...(storeId ? { store_id: storeId } : {}) });
    // Loja sem instância própria configurada (ou envio real falhou) — abre WhatsApp Web pro usuário mandar na mão
    if ((res as { success?: boolean }).success === false) {
      openWaMeFallback(phone, params.text);
      return false;
    }
    return !!res;
  } catch {
    openWaMeFallback(phone, params.text);
    return false;
  }
}

export async function sendWhatsAppDocument(params: {
  phone: string;
  base64: string;
  fileName: string;
  caption?: string;
  store_id?: string;
}): Promise<boolean> {
  const phone = formatPhone(params.phone);
  if (!phone) throw new Error('Telefone do cliente inválido.');

  const caption = params.caption || 'Ordem de Serviço';
  const safeFileName = sanitizeFileName(params.fileName);
  const storeId = params.store_id ?? await resolveCurrentStoreId();

  if (!storeId) throw new Error('Não identifiquei a loja para enviar o documento. Recarregue a página e tente de novo.');

  // Guarda numa pasta fechada da loja só para o WhatsApp baixar e mandar como anexo
  const fileUrl = await uploadBase64PdfToSupabaseStorage(params.base64, storeId);

  // Envia SÓ como anexo (documento) pela instância da loja. Se falhar, avisa o
  // erro — não cola link de PDF na conversa (link do Storage é temporário e o
  // cliente abria depois de expirado, virava "InvalidJWT" feio na tela dele).
  let res: Record<string, unknown>;
  try {
    res = await callEdgeFunction({ to: phone, fileUrl, caption, fileName: safeFileName, ...(storeId ? { store_id: storeId } : {}) });
  } catch (err) {
    throw new Error(
      'Não consegui enviar a OS como anexo pelo WhatsApp da loja. ' +
      (err instanceof Error ? err.message : String(err))
    );
  }
  if ((res as { success?: boolean }).success === false) {
    throw new Error(
      (res?.error as string) ||
      'WhatsApp da loja não está configurado/conectado — não foi possível enviar a OS como anexo.'
    );
  }
  return !!res;
}

/** Bucket privado: um arquivo por envio, na pasta da loja, com nome aleatório. */
const BUCKET_DOCUMENTOS = 'documentos-whatsapp';

/**
 * Guarda o PDF (base64) na pasta fechada da loja e devolve um link assinado curto.
 * O link só serve para o WhatsApp da loja baixar o arquivo na hora e mandar como anexo;
 * o nome que o cliente vê (ex.: orcamento-0119.pdf) vai separado, no fileName da Edge Function.
 */
export async function uploadBase64PdfToSupabaseStorage(base64Data: string, storeId: string): Promise<string> {
  if (typeof base64Data !== 'string') {
    throw new Error(`Base64 inválido: esperado string, recebido ${typeof base64Data}`);
  }
  if (!base64Data.startsWith('data:')) {
    base64Data = `data:application/pdf;base64,${base64Data}`;
  }

  const [cabecalho, b64] = base64Data.split(',');
  if (!b64) throw new Error('Base64 inválido');
  const mime = cabecalho.match(/data:(.*);base64/)?.[1] || 'application/pdf';
  const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: mime });

  const supabase = getSupabase();
  const caminho = `${storeId}/${crypto.randomUUID()}.pdf`;
  const { error } = await supabase.storage.from(BUCKET_DOCUMENTOS).upload(caminho, blob, { contentType: mime });
  if (error) {
    console.error('Erro ao enviar para storage:', error);
    throw error;
  }

  // 1 dia: o WhatsApp baixa na hora; a folga cobre fila/instabilidade do provedor
  const { data: assinado, error: erroAssinado } = await supabase.storage
    .from(BUCKET_DOCUMENTOS)
    .createSignedUrl(caminho, 60 * 60 * 24);
  if (erroAssinado || !assinado?.signedUrl) throw erroAssinado ?? new Error('Não consegui gerar o link do documento');
  return assinado.signedUrl;
}

export async function sendTestSatisfactionSurvey(): Promise<{ success: boolean; message: string; orderName?: string; phone?: string }> {
  try {
    const supabase = getSupabase();

    // Buscar token público da satisfação
    const { data: satisfactionData, error: satisfactionError } = await supabase
      .from('satisfaction_ratings')
      .select('public_token')
      .eq('order_id', order.id)
      .order('created_at', { ascending: false })
      .limit(1);

    let satisfactionToken = satisfactionData && satisfactionData.length > 0 ? satisfactionData[0].public_token : null;
    let satisfactionLink = satisfactionToken ? `${window.location.origin}/avaliar/${satisfactionToken}` : '';

      const SATISFACTION_MESSAGE = `Olá, [Nome do Cliente]! 🏍️\n\nSua opinião vale muito para a BANDARA MOTO! ⭐\n\nConsegue nos dar uma nota rapidinho sobre o serviço de hoje?\n\nÉ só clicar aqui: ${satisfactionLink}\nValeu!`;

    const { data: orders, error } = await supabase
      .from('service_orders')
      .select('id, client_name, client_phone, status')
      .eq('status', 'concluida_entregue')
      .ilike('client_name', '%Matheus%')
      .order('created_at', { ascending: false })
      .limit(1);

    if (error || !orders || orders.length === 0) {
      return { success: false, message: 'Ordem de Matheus não encontrada' };
    }

    const order = orders[0];
    if (!order.client_phone) {
      return { success: false, message: 'Ordem de Matheus não tem telefone cadastrado' };
    }

    await sendWhatsAppText({
      phone: order.client_phone,
      text: SATISFACTION_MESSAGE
    });

    await supabase
      .from('service_orders')
      .update({ satisfaction_survey_sent_at: new Date().toISOString() })
      .eq('id', order.id);

    return {
      success: true,
      message: 'Mensagem enviada para ' + order.client_name,
      orderName: order.client_name,
      phone: order.client_phone
    };
  } catch (error) {
    return { success: false, message: 'Erro: ' + error.message };
  }
}

export async function testSatisfactionSurveyWith4SecondDelay(): Promise<{ success: boolean; message: string }> {
  try {
    const supabase = getSupabase();

    // Call RPC function to create payment
    const { data, error } = await supabase.rpc('test_satisfaction_survey_4seconds');

    if (error) {
      return { success: false, message: 'Erro na RPC: ' + error.message };
    }

    if (!data?.success) {
      return { success: false, message: data?.message || 'Erro desconhecido na RPC' };
    }
    // Now send the satisfaction message
    const SATISFACTION_MESSAGE = `Olá, [Nome do Cliente]! 🏍️\n\nSua opinião vale muito para nós! ⭐\n\nConsegue nos dar uma nota rapidinho sobre o nosso serviço?\n\nÉ só clicar aqui: ${window.location.origin}/avaliar/[token]\nValeu!`;
    try {
      await sendWhatsAppText({
        phone: data.order_phone,
        text: SATISFACTION_MESSAGE
      });
    } catch (whatsappError) {
      console.error('Erro ao enviar WhatsApp:', whatsappError);
      // Don't fail completely, RPC was successful
      return {
        success: true,
        message: 'Erro ao enviar mensagem: ' + whatsappError.message
      };
    }

    return {
      success: true,
      message: 'Mensagem enviada.'
    };
  } catch (error) {
    return { success: false, message: 'Erro: ' + error.message };
  }
}