import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useStore } from '@/contexts/StoreContext';

/**
 * Colunas que o app lê de store_settings. NUNCA usar select('*'): as chaves do Asaas (asaas_api_key,
 * asaas_api_key_servicos) e o token do WhatsApp não são liberadas para o navegador (migration 20261206007).
 * Coluna nova em store_settings: acrescentar aqui E dar GRANT SELECT (coluna) TO authenticated na migration.
 */
export const COLUNAS_STORE_SETTINGS =
  'id, company_name, whatsapp_confirmation_template, created_at, updated_at, whatsapp_satisfaction_template, whatsapp_birthday_template, whatsapp_balcao_followup_template, store_phone, store_address, store_cnpj, store_instagram, store_owner, logo_url, opening_hours, payment_methods, ai_notes, ai_enabled, max_agendamentos_dia, boleto_notify_phone_1, boleto_notify_phone_2, instagram_url, google_maps_url, subdomain, custom_domain, active, plan, trial_ends_at, asaas_customer_id, owner_email, custom_features, whatsapp_instance_url, whatsapp_provider, vehicle_type, onboarded, ai_monthly_limit, ai_monthly_budget_brl, whatsapp_bulk_paused, ai_stock_search_enabled, inspection_terms_text, delivery_terms_text, whatsapp_instance_auto, ai_budget_avulso_desde, max_por_horario, dia_acerto, checklist_moto, checklist_carro, usa_almoxarifado, dias_aviso_validade, alerta_validade_whatsapp, alerta_validade_enviado_em, usa_abertura_caixa, whatsapp_lojista_aviso_template, servicos_cnpj, servicos_razao_social, fiscal_ativo, fiscal_ambiente, fiscal_ncm_padrao, fiscal_cfop_padrao, fiscal_csosn_padrao, fiscal_origem_padrao, fiscal_regime, fiscal_icms_aliquota, fiscal_pis_cofins_cst, fiscal_pis_aliquota, fiscal_cofins_aliquota, fiscal_fcp_aliquota, fiscal_auto, fiscal_contador_doc, financeiro_resumo_diario, financeiro_resumo_semanal, financeiro_diario_enviado_em, financeiro_semanal_enviado_em, financeiro_resumo_mensal, financeiro_hora_diario, financeiro_hora_manha, financeiro_resumo_no_fechamento, financeiro_whatsapp, fiado_exige_aprovacao, asaas_acrescimo_parcelas, loja_online_ativa, fiscal_auto_formas, asaas_notificar_cliente, ia_ramo, ia_o_que_vende, ia_servicos, ia_nao_faz, site_url, ia_desligadas, fiscal_nfse_ativo, fiscal_nfse_item_lc116, fiscal_nfse_cod_municipal, fiscal_nfse_cnae, fiscal_nfse_nbs, fiscal_nfse_cod_nacional, fiscal_nfse_aliquota_iss, fiscal_nfse_tributacao, fiscal_nfse_ind_op, fiscal_encaixe_auto';

export interface StoreSettings {
  id: string;
  company_name: string;
  store_phone: string;
  store_address: string;
  store_cnpj: string;
  store_instagram: string;
  store_owner: string;
  whatsapp_confirmation_template: string;
  whatsapp_satisfaction_template: string;
  whatsapp_birthday_template: string;
  whatsapp_balcao_followup_template: string;
  /** CNPJ e razão social de serviços (nota de serviço na prefeitura); vazio = os da loja */
  servicos_cnpj?: string | null;
  servicos_razao_social?: string | null;
  /** Aviso de preço especial (Lojista etc.) vencendo; vazio = texto padrão */
  whatsapp_lojista_aviso_template?: string | null;
  max_agendamentos_dia: number;
  max_por_horario: number; // motos aceitas no mesmo horário
  ai_enabled: boolean;
  ai_notes: string;
  boleto_notify_phone_1?: string | null;
  boleto_notify_phone_2?: string | null;
  instagram_url?: string | null;
  google_maps_url?: string | null;
  opening_hours?: string | null;
  payment_methods?: string | null;
  /** Como a IA apresenta a loja (perfil público, migração 20261208001) */
  ia_ramo?: string | null;
  ia_o_que_vende?: string | null;
  ia_servicos?: string | null;
  ia_nao_faz?: string | null;
  site_url?: string | null;
  /** IAs que a loja desligou em Configurações › IAs (ids em supabase/functions/_shared/iasCatalogo.ts) */
  ia_desligadas?: string[] | null;
  inspection_terms_text?: string | null;
  delivery_terms_text?: string | null;
  usa_almoxarifado?: boolean;
  checklist_moto?: { label: string; type: 'yesno' | 'rating' | 'textarea' }[] | null;
  checklist_carro?: { label: string; type: 'yesno' | 'rating' | 'textarea' }[] | null;
}

export const DEFAULT_INSPECTION_TERMS_TEXT = 'Declaro que o checklist de inspeção do veículo foi realizado e conferido no ato do atendimento, estando ciente das condições registradas e autorizando a execução dos serviços descritos nesta Ordem de Serviço. Estou ciente do prazo de até 30 dias para retirada da motocicleta após a conclusão do serviço. Após esse período, será cobrada taxa de estadia no valor de R$ 6,00 por dia. O não comparecimento para retirada poderá caracterizar abandono do veículo, nos termos da legislação vigente.';

export const DEFAULT_DELIVERY_TERMS_TEXT = 'Declaro que recebi nesta data a motocicleta referente a esta Ordem de Serviço, após a execução dos serviços descritos. Confirmo que o veículo foi entregue, conferido e encontra-se em condições de uso, não constatando irregularidades aparentes no ato da entrega.';

const DEFAULTS: Omit<StoreSettings, 'id'> = {
  company_name: import.meta.env.VITE_COMPANY_NAME || 'Minha Oficina',
  store_phone: '',
  store_address: '',
  store_cnpj: '',
  store_instagram: '',
  store_owner: '',
  whatsapp_confirmation_template: `Olá{{nome}}! 👋

Seu agendamento na *{{empresa}}* foi confirmado! ✅

📅 *Data:* {{data}}
🕐 *Horário:* {{turno}}
🏍️ *Moto:* {{moto}}
🔧 *Serviço:* {{servico}}

Qualquer dúvida, é só chamar. Te esperamos! 😊

*{{empresa}}* 🏍️🔧`,
  whatsapp_satisfaction_template: `Olá, {{nome}}! 👋

Aqui é da *{{empresa}}*.

Sua opinião é muito importante para melhorarmos sempre.
Pode avaliar seu atendimento em menos de 1 minuto? ⭐

{{link}}

Obrigado pela confiança! 🏍️🔧`,
  whatsapp_birthday_template: `🎉 *Feliz aniversário!* 🎂🥳

A equipe da *{{empresa}}* deseja muitas conquistas e bons quilômetros pela frente! 🏍️💨

Pra comemorar, você ganhou:
🎁 *15% de desconto* em serviços da oficina ou peças à vista.

⏰ Válido por 7 dias.
É só apresentar esta mensagem 😉

*{{empresa}}* — cuidando da sua moto como você merece!`,
  max_agendamentos_dia: 10,
  max_por_horario: 1,
  ai_enabled: true,
  ai_notes: '',
  whatsapp_balcao_followup_template: `Olá{{nome}}! 👋

Aqui é da *{{empresa}}*.

Passando para saber se tudo ficou certinho com seu atendimento da nota *#{{numero}}*. Ficou alguma dúvida ou podemos ajudar em algo? 😊

Se quiser, deixa sua avaliação — leva menos de 1 minuto e nos ajuda muito! ⭐

{{link}}

Att, {{atendente}} 🏍️🔧`,
};

export function useStoreSettings() {
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();
  const { storeId } = useStore();

  useEffect(() => {
    if (storeId) load();
  }, [storeId]);

  async function load() {
    setLoading(true);
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).from('store_settings').select(COLUNAS_STORE_SETTINGS).eq('id', storeId!).maybeSingle();
      if (error) console.error('useStoreSettings error:', error);
      if (data) setSettings(data as StoreSettings);
    } finally {
      setLoading(false);
    }
  }

  async function saveSettings(updated: Partial<StoreSettings>) {
    if (!settings) return;
    setSaving(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase as any)
      .from('store_settings')
      .update(updated)
      .eq('id', settings.id)
      .select(COLUNAS_STORE_SETTINGS)
      .single();
    setSaving(false);
    if (error) {
      toast({ title: 'Erro ao salvar', description: error.message, variant: 'destructive' });
      return;
    }
    setSettings(data as StoreSettings);
    toast({ title: 'Configurações salvas!' });
  }

  return { settings, loading, saving, saveSettings };
}
