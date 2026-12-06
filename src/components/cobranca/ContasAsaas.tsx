// Configurações › Cobrança online: contas do Asaas da loja.
// Peças (principal): Balcão, fiado do Balcão/avulso e site. Serviços (opcional): OS, fiado de OS e Pix de OS no WhatsApp.
// Salvar passa pelo servidor (asaas-conectar): confere a chave no Asaas, mostra de quem é a conta e liga o
// aviso de pagamento (webhook) daquela conta. A chave salva nunca volta para a tela.
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { confirmar } from '@/components/v2/Confirmacao';

type Conta = 'pecas' | 'servicos';
interface EstadoConta { tem_chave: boolean; webhook: boolean; nome: string | null; doc: string | null; em: string | null }
type Estado = Record<Conta, EstadoConta> & { notificar_cliente?: boolean };

const TEXTO: Record<Conta, { titulo: string; uso: string }> = {
  pecas: { titulo: 'Conta de peças (principal)', uso: 'Recebe as cobranças do Balcão, do fiado do Balcão e do site.' },
  servicos: { titulo: 'Conta de serviços (opcional)', uso: 'Recebe as cobranças das OS, do fiado de OS e o Pix de OS pelo WhatsApp. Vazia: tudo vai para a conta de peças.' },
};

const docFmt = (d: string | null) => {
  const n = (d ?? '').replace(/\D/g, '');
  if (n.length === 14) return n.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (n.length === 11) return n.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return d ?? '';
};

async function chamar<T>(corpo: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('asaas-conectar', { body: corpo });
  if (error) {
    let msg = error.message;
    try { const j = await (error as { context?: Response }).context?.json(); if (j?.error) msg = j.error; } catch { /* mantém */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data as T;
}

function CartaoConta({ conta, estado, onMudou }: { conta: Conta; estado: EstadoConta | undefined; onMudou: (e: Estado) => void }) {
  const [chave, setChave] = useState('');
  const [salvando, setSalvando] = useState(false);
  const qc = useQueryClient();
  const ligada = !!estado?.tem_chave && !!estado?.webhook;
  const semAviso = !!estado?.tem_chave && !estado?.webhook;

  const salvar = async (valor: string) => {
    setSalvando(true);
    try {
      const r = await chamar<Estado & { desconectada?: boolean }>({ acao: 'salvar', conta, chave: valor });
      onMudou(r);
      qc.invalidateQueries({ queryKey: ['asaas-contas'] });
      setChave('');
      if (r.desconectada) toast.success('Conta desconectada.');
      else toast.success(`Conectada: ${r[conta].nome ?? 'conta Asaas'}${r[conta].doc ? ` (${docFmt(r[conta].doc)})` : ''}. Aviso de pagamento ligado.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSalvando(false);
    }
  };

  const desconectar = async () => {
    if (!(await confirmar({
      titulo: `Desconectar a ${TEXTO[conta].titulo.toLowerCase()}?`,
      descricao: conta === 'servicos' ? 'As cobranças de OS passam a sair pela conta de peças.' : 'Os botões de cobrança online param de funcionar até conectar outra chave.',
      verbo: 'Desconectar',
    }))) return;
    salvar('');
  };

  return (
    <div className="space-y-2 rounded-lg border border-white/10 bg-black/20 p-3">
      <div>
        <p className="text-sm font-semibold text-neutral-200">{TEXTO[conta].titulo}</p>
        <p className="text-xs text-neutral-500">{TEXTO[conta].uso}</p>
      </div>
      {ligada && (
        <p className="flex items-center gap-1.5 text-xs text-emerald-400">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          {estado!.nome ?? 'Conta conectada'}{estado!.doc ? ` · ${docFmt(estado!.doc)}` : ''}
        </p>
      )}
      {semAviso && (
        <p className="flex items-center gap-1.5 text-xs text-neutral-400">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Chave salva (configurada antes). Para o sistema conferir a conta e ligar o aviso de pagamento por aqui, cole a chave de novo e salve.
        </p>
      )}
      <input
        type="password"
        autoComplete="off"
        value={chave}
        onChange={(e) => setChave(e.target.value)}
        placeholder={estado?.tem_chave ? 'Chave salva. Cole outra para trocar' : '$aact_...'}
        className="w-full rounded border border-white/20 bg-black/30 p-2 text-sm text-neutral-200"
      />
      <div className="flex gap-2">
        <Button className="flex-1" disabled={salvando || !chave.trim()} onClick={() => salvar(chave)}>
          {salvando ? <><Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Conferindo no Asaas…</> : 'Salvar e conectar'}
        </Button>
        {estado?.tem_chave && <Button variant="outline" disabled={salvando} onClick={desconectar}>Desconectar</Button>}
      </div>
    </div>
  );
}

export function ContasAsaas() {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [mudandoAviso, setMudandoAviso] = useState(false);

  const alternarAviso = async (ligar: boolean) => {
    setMudandoAviso(true);
    try {
      setEstado(await chamar<Estado>({ acao: 'notificar_cliente', ligar }));
      toast.success(ligar ? 'Notificações do Asaas ligadas para as próximas cobranças.' : 'Notificações pagas do Asaas desligadas para as próximas cobranças.');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setMudandoAviso(false);
    }
  };

  useEffect(() => {
    chamar<Estado>({ acao: 'status' }).then(setEstado).catch((e) => setErro((e as Error).message));
  }, []);

  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold text-neutral-200">Asaas: link de cobrança (Pix / boleto / cartão)</p>
      {erro && <p className="text-xs text-red-400">{erro}</p>}
      <CartaoConta conta="pecas" estado={estado?.pecas} onMudou={setEstado} />
      <CartaoConta conta="servicos" estado={estado?.servicos} onMudou={setEstado} />
      {estado && (
        <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-white/10 bg-black/20 p-3">
          <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={!!estado.notificar_cliente} disabled={mudandoAviso}
            onChange={(e) => alternarAviso(e.target.checked)} />
          <span className="space-y-0.5">
            <span className="block text-sm text-neutral-200">Asaas também avisa o cliente (e-mail, SMS, WhatsApp do Asaas)</span>
            <span className="block text-xs text-neutral-500">
              Desmarcado (recomendado): o link vai só pelo WhatsApp da loja e o Asaas não cobra taxa de notificação.
              Marcado: o Asaas manda os lembretes dele e cobra por eles. Vale para as próximas cobranças.
            </span>
          </span>
        </label>
      )}
      <p className="text-xs text-neutral-500">
        A chave se gera no Asaas pelo computador (não pelo app): menu do usuário → Integrações → Chaves API → Gerar chave de API. Ela aparece uma vez só: copie e cole aqui na hora. Ao salvar, o sistema confere de quem é a conta e
        liga sozinho o aviso de pagamento: quando o cliente paga, a OS, a venda ou o fiado é baixado automaticamente.
      </p>
    </div>
  );
}
