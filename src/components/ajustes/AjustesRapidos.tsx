// Ajustes que moraram em Configurações → Loja e foram para perto de onde são usados.
// Só o dono vê (mesma regra da tela de Configurações).
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Settings2 } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useStore } from '@/contexts/StoreContext';
import { useStoreSettings, type StoreSettings } from '@/hooks/useStoreSettings';
import { useVehicleLabel } from '@/hooks/useVehicleLabel';
import { supabase } from '@/integrations/supabase/client';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { TextoWhatsapp } from '@/components/TextoWhatsapp';
import { COMO_AVISAR, comoAvisar, type ComoAvisar } from '../../../supabase/functions/_shared/financeiro/noApp';
import { HORA_PADRAO, HORA_RESERVA_FECHAMENTO, HORAS_RESUMO_DIA, HORAS_RESUMO_MANHA, hojeLoja, montarResumoFinanceiro, type DadosFinanceiro } from '../../../supabase/functions/_shared/financeiro/mensagem';
import { calcularResultado, mesAnterior, montarResultadoMensal, type DadosDre } from '../../../supabase/functions/_shared/contabilResultado';

type SettingsHook = ReturnType<typeof useStoreSettings>;


function CaixaAjuste({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  const [aberto, setAberto] = useState(false);
  return (
    <Card>
      <CardContent className="p-3 space-y-3">
        <button type="button" onClick={() => setAberto((v) => !v)}
          className="w-full flex items-center justify-between text-sm text-muted-foreground hover:text-foreground">
          <span className="flex items-center gap-2"><Settings2 className="h-4 w-4" /> {titulo}</span>
          {aberto ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>
        {aberto && children}
      </CardContent>
    </Card>
  );
}

/** Números que recebem os alertas no WhatsApp: boletos (dono e financeiro) e validade de produtos (só o dono). */
export function AlertasBoletoCard() {
  const { isOwner, storeId } = useStore();
  const { settings, saving, saveSettings } = useStoreSettings();
  const [dono, setDono] = useState('');
  const [financeiro, setFinanceiro] = useState('');
  const [validade, setValidade] = useState(true);
  const [resumoDia, setResumoDia] = useState(false);
  const [resumoSemana, setResumoSemana] = useState(false);
  const [resumoMes, setResumoMes] = useState(false);
  const [horaDia, setHoraDia] = useState<number>(HORA_PADRAO.diario);
  const [noFechamento, setNoFechamento] = useState(false);
  const [avisar, setAvisar] = useState<ComoAvisar>('aviso');
  const [horaManha, setHoraManha] = useState<number>(HORA_PADRAO.manha);
  const [tituloPrevia, setTituloPrevia] = useState('Exemplo do resumo de hoje');
  const [previa, setPrevia] = useState<string | null>(null);
  const [carregandoPrevia, setCarregandoPrevia] = useState(false);

  useEffect(() => {
    if (!settings) return;
    const s = settings as { alerta_validade_whatsapp?: boolean; financeiro_resumo_diario?: boolean; financeiro_resumo_semanal?: boolean; financeiro_resumo_mensal?: boolean; financeiro_hora_diario?: number | null; financeiro_hora_manha?: number | null; financeiro_resumo_no_fechamento?: boolean; usa_abertura_caixa?: boolean; financeiro_whatsapp?: string };
    setDono(settings.boleto_notify_phone_1 || '');
    setFinanceiro(settings.boleto_notify_phone_2 || '');
    setValidade(s.alerta_validade_whatsapp !== false);
    setResumoDia(!!s.financeiro_resumo_diario);
    setResumoSemana(!!s.financeiro_resumo_semanal);
    setResumoMes(!!s.financeiro_resumo_mensal);
    setHoraDia(s.financeiro_hora_diario ?? HORA_PADRAO.diario);
    setHoraManha(s.financeiro_hora_manha ?? HORA_PADRAO.manha);
    setNoFechamento(!!s.financeiro_resumo_no_fechamento);
    setAvisar(comoAvisar(s.financeiro_whatsapp));
  }, [settings]);

  // Prévia: o mesmo texto que o robô manda, com os números de hoje (não envia nada)
  const verPrevia = async () => {
    setCarregandoPrevia(true);
    try {
      const hoje = hojeLoja();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc('financeiro_resumo', { p_store_id: storeId, p_ini: hoje, p_fim: hoje });
      if (error) throw error;
      setTituloPrevia('Exemplo do resumo de hoje');
      setPrevia(montarResumoFinanceiro(data as DadosFinanceiro, settings?.company_name || 'Minha loja', 'diario')
        ?? 'Hoje ainda não teve venda nem movimento no caixa. Nesse caso a mensagem não é enviada.');
    } catch (e) {
      toast.error((e as Error).message || 'Não consegui montar o resumo.');
    } finally {
      setCarregandoPrevia(false);
    }
  };

  const verPreviaMes = async () => {
    setCarregandoPrevia(true);
    try {
      const mes = mesAnterior(hojeLoja());
      const antes = mesAnterior(mes.ini);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const db = supabase as any;
      const [atual, ant] = await Promise.all([
        db.rpc('contabil_dre', { p_store_id: storeId, p_ini: mes.ini, p_fim: mes.fim }),
        db.rpc('contabil_dre', { p_store_id: storeId, p_ini: antes.ini, p_fim: antes.fim }),
      ]);
      if (atual.error) throw atual.error;
      setTituloPrevia(`Exemplo do resultado de ${mes.nome}`);
      setPrevia(montarResultadoMensal(calcularResultado(atual.data as DadosDre), ant.data ? calcularResultado(ant.data as DadosDre) : null,
        settings?.company_name || 'Minha loja', mes)
        ?? `Em ${mes.nome} não teve venda nem despesa lançada. Nesse caso a mensagem não é enviada.`);
    } catch (e) {
      toast.error((e as Error).message || 'Não consegui montar o resultado.');
    } finally {
      setCarregandoPrevia(false);
    }
  };

  if (!isOwner) return null;
  const usaCaixa = !!(settings as { usa_abertura_caixa?: boolean } | null)?.usa_abertura_caixa;
  const soDigitos = (v: string) => v.replace(/\D/g, '');

  return (
    <CaixaAjuste titulo="Alertas no WhatsApp">
      <div className="space-y-1">
        <Label>Dono / responsável</Label>
        <Input inputMode="numeric" value={dono} onChange={(e) => setDono(soDigitos(e.target.value))} placeholder="DDD + número" />
      </div>
      <div className="space-y-1">
        <Label>Financeiro</Label>
        <Input inputMode="numeric" value={financeiro} onChange={(e) => setFinanceiro(soDigitos(e.target.value))} placeholder="DDD + número" />
      </div>
      <p className="text-xs text-muted-foreground">Os dois recebem o aviso de boleto vencendo e vencido.</p>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-0.5 h-4 w-4" checked={validade} onChange={(e) => setValidade(e.target.checked)} />
        <span>
          Avisar o dono sobre validade de produtos
          <span className="block text-xs text-muted-foreground">1 mensagem por dia, só quando tem lote entrando no prazo de aviso, faltando 7 dias, vencendo hoje ou vencido ontem.</span>
        </span>
      </label>
      <div className="space-y-2 rounded-md border border-border p-2">
        <p className="text-sm font-medium">Resumo financeiro para o dono</p>
        <p className="text-xs text-muted-foreground">Os resumos ficam guardados no app, em Início › Financeiro (só o dono e quem tem permissão de Relatórios vê).</p>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={resumoDia} onChange={(e) => setResumoDia(e.target.checked)} />
          <span>
            Fechamento do dia, {noFechamento ? 'quando fechar o caixa' : `às ${horaDia}h`}
            <span className="block text-xs text-muted-foreground">Quanto vendeu, entrou por forma de pagamento, saiu, lucro das peças e o que precisa de atenção. Dia sem movimento não gera resumo.</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={resumoSemana} onChange={(e) => setResumoSemana(e.target.checked)} />
          <span>
            Resumo da semana, segunda às {horaManha}h
            <span className="block text-xs text-muted-foreground">A semana passada inteira comparada com a anterior.</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={resumoMes} onChange={(e) => setResumoMes(e.target.checked)} />
          <span>
            Resultado do mês, dia 1º às {horaManha}h
            <span className="block text-xs text-muted-foreground">O mês passado: vendeu, custo das peças, despesas por tipo e quanto sobrou (o mesmo de Relatórios › Resultado).</span>
          </span>
        </label>
        {resumoDia && (
          <div className="space-y-1">
            <Label htmlFor="hora-resumo-dia">Horário do fechamento do dia</Label>
            <select id="hora-resumo-dia" className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm" value={noFechamento ? 'fechamento' : String(horaDia)}
              onChange={(e) => { const v = e.target.value; setNoFechamento(v === 'fechamento'); if (v !== 'fechamento') setHoraDia(Number(v)); }}>
              {(usaCaixa || noFechamento) && <option value="fechamento">Quando fechar o caixa</option>}
              {HORAS_RESUMO_DIA.map((h) => <option key={h} value={String(h)}>{h}h</option>)}
            </select>
            <p className="text-xs text-muted-foreground">{noFechamento
              ? `Sai assim que o caixa do dia for fechado. Se ninguém fechar, sai às ${HORA_RESERVA_FECHAMENTO}h. Caixa fechado só na manhã seguinte não manda de novo.`
              : 'Escolha um horário após o fechamento do estabelecimento, para o dia já estar completo.'}</p>
          </div>
        )}
        {(resumoSemana || resumoMes) && (
          <div className="space-y-1">
            <Label htmlFor="hora-resumo-manha">Horário do resumo da semana e do resultado do mês</Label>
            <select id="hora-resumo-manha" className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm" value={horaManha} onChange={(e) => setHoraManha(Number(e.target.value))}>
              {HORAS_RESUMO_MANHA.map((h) => <option key={h} value={h}>{h}h</option>)}
            </select>
          </div>
        )}
        {(resumoDia || resumoSemana || resumoMes) && (
          <div className="space-y-1">
            <Label htmlFor="avisar-whatsapp">Avisar no WhatsApp do dono</Label>
            <select id="avisar-whatsapp" className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm" value={avisar} onChange={(e) => setAvisar(comoAvisar(e.target.value))}>
              {COMO_AVISAR.map((o) => <option key={o.id} value={o.id}>{o.nome}</option>)}
            </select>
            <p className="text-xs text-muted-foreground">{avisar === 'completo'
              ? 'Atenção: a mensagem sai pelo WhatsApp da loja e fica salva no celular da loja, com os valores, para quem usa esse celular.'
              : avisar === 'aviso'
                ? 'Chega só "o fechamento do dia está pronto, veja no app". Nenhum valor fica no celular da loja.'
                : 'Nada vai para o WhatsApp. Os resumos ficam só no app.'}</p>
          </div>
        )}
        <Button type="button" variant="outline" size="sm" className="w-full" disabled={carregandoPrevia || !storeId} onClick={verPrevia}>
          {carregandoPrevia ? 'Calculando...' : 'Ver exemplo com os números de hoje'}
        </Button>
        <Button type="button" variant="outline" size="sm" className="w-full" disabled={carregandoPrevia || !storeId} onClick={verPreviaMes}>
          Ver exemplo do resultado do mês passado
        </Button>
      </div>
      <Button className="w-full" disabled={saving || !settings}
        onClick={() => saveSettings({
          boleto_notify_phone_1: dono || null, boleto_notify_phone_2: financeiro || null, alerta_validade_whatsapp: validade,
          financeiro_resumo_diario: resumoDia, financeiro_resumo_semanal: resumoSemana, financeiro_resumo_mensal: resumoMes,
          financeiro_hora_diario: horaDia, financeiro_hora_manha: horaManha, financeiro_resumo_no_fechamento: noFechamento, financeiro_whatsapp: avisar,
        } as Partial<StoreSettings>)}>
        {saving ? 'Salvando...' : 'Salvar'}
      </Button>
      {(resumoDia || resumoSemana || resumoMes) && avisar !== 'nao' && !dono && <p className="text-xs text-amber-500">Cadastre o número do dono para receber o aviso no WhatsApp.</p>}
      <Dialog open={previa !== null} onOpenChange={(o) => { if (!o) setPrevia(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{tituloPrevia}</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">É assim que chega no WhatsApp do dono (nada foi enviado agora).</p>
          <pre className="whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-sm font-sans max-h-[60vh] overflow-y-auto">{previa && <TextoWhatsapp texto={previa} />}</pre>
        </DialogContent>
      </Dialog>
    </CaixaAjuste>
  );
}

/** Limites da agenda. Recebe o mesmo useStoreSettings da Agenda para a tela já usar o valor novo. */
export function LimitesAgendaCard({ hook }: { hook: SettingsHook }) {
  const { isOwner } = useStore();
  const { VEHICLES_CAP } = useVehicleLabel();
  const { settings, saving, saveSettings } = hook;
  const [porDia, setPorDia] = useState(10);
  const [porHorario, setPorHorario] = useState(1);

  useEffect(() => {
    if (!settings) return;
    setPorDia(settings.max_agendamentos_dia ?? 10);
    setPorHorario(settings.max_por_horario ?? 1);
  }, [settings]);

  if (!isOwner) return null;

  return (
    <CaixaAjuste titulo="Limites da agenda">
      <div className="space-y-1">
        <Label>{VEHICLES_CAP} por dia (no máximo)</Label>
        <Input type="number" inputMode="numeric" min={1} max={100} value={porDia}
          onChange={(e) => setPorDia(Math.max(1, Number(e.target.value) || 1))} />
        <p className="text-xs text-muted-foreground">Divididos entre manhã e tarde.</p>
      </div>
      <div className="space-y-1">
        <Label>{VEHICLES_CAP} no mesmo horário</Label>
        <Input type="number" inputMode="numeric" min={1} max={20} value={porHorario}
          onChange={(e) => setPorHorario(Math.max(1, Number(e.target.value) || 1))} />
        <p className="text-xs text-muted-foreground">Use o número de mecânicos que recebem ao mesmo tempo. A IA respeita esse limite.</p>
      </div>
      <Button className="w-full" disabled={saving || !settings}
        onClick={() => saveSettings({ max_agendamentos_dia: porDia, max_por_horario: porHorario })}>
        {saving ? 'Salvando...' : 'Salvar limites'}
      </Button>
    </CaixaAjuste>
  );
}
