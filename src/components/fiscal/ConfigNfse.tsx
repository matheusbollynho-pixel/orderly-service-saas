// Configurações › Nota fiscal › Nota de serviço (NFS-e). Serve para qualquer loja do plano fiscal:
// "Ver o que a prefeitura pede" consulta, pelo município do CNPJ, qual provedor e quais códigos valem.
// "Preencher com IA" (assistente) sugere código nacional, NBS e CNAE escolhendo SÓ nas tabelas oficiais (Anexo B e
// VIII da NFS-e nacional) e nos CNAEs do próprio CNPJ. ISS e código no município não são sugeridos: vêm da prefeitura.
// Cada código digitado é conferido na tabela oficial (mostra o texto oficial embaixo do campo).
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { Loader2, Search, Sparkles } from 'lucide-react';
import { useStoreSettings, type StoreSettings } from '@/hooks/useStoreSettings';
import { Button } from '@/components/ui/button';
import { chamarFiscal } from '@/lib/fiscal';

type Nfse = {
  fiscal_nfse_ativo?: boolean; fiscal_nfse_item_lc116?: string | null; fiscal_nfse_cod_municipal?: string | null;
  fiscal_nfse_cnae?: string | null; fiscal_nfse_nbs?: string | null; fiscal_nfse_cod_nacional?: string | null;
  fiscal_nfse_aliquota_iss?: number | null; fiscal_nfse_tributacao?: string | null; fiscal_nfse_ind_op?: string | null;
};
type Pede = { lc116: boolean; municipal: boolean; cnae: boolean; nbs: boolean; nacional: boolean };
type Municipio = {
  cidade: string | null; uf: string | null; regime: string; integrado: boolean;
  cnaes_da_empresa: { codigo: string; principal: boolean }[];
  provedor: { nome: string | null; metodo: string | null; pede: Pede } | null;
  spedy: { metodo: string | null; serie: string | null; proximoNumero: number | null; ambiente: string | null } | null;
  metodo_certo: boolean;
};

const TRIBUTACAO = [
  { v: 'taxationInMunicipality', nome: 'Tributado no município da loja' },
  { v: 'taxationOutsideMunicipality', nome: 'Tributado fora do município' },
  { v: 'exemption', nome: 'Isento' },
  { v: 'immune', nome: 'Imune' },
  { v: 'nonIncidence', nome: 'Não incidência' },
];
// Indicador da operação do IBS/CBS (Anexo VII da NFS-e nacional, art. 11 inc. V: serviço sobre bem móvel material)
const IND_OP = [
  { v: "", nome: "Não enviar (a prefeitura ainda não pede)" },
  { v: "050101", nome: "050101 · Conserto na oficina (estabelecimento da loja)" },
  { v: "050102", nome: "050102 · Conserto no endereço do cliente" },
];
const METODO: Record<string, string> = { normal: 'sistema da prefeitura', annfs: 'Emissor Nacional', alt: 'sistema da prefeitura (alternativo)' };
const REGIME: Record<string, string> = { regimeNormal: 'regime normal', simplesNacional: 'Simples Nacional', simplesNacionalMEI: 'MEI', simplesNacionalExcessoSublimite: 'Simples (excesso de sublimite)' };

type Sugestao = {
  servico: { codigo: string; item_lc116: string; descricao: string } | null;
  opcoes_servico: { codigo: string; item_lc116: string; descricao: string }[];
  nbs: { codigo: string; descricao: string } | null; opcoes_nbs: { codigo: string; descricao: string }[];
  cnae: { codigo: string; descricao: string } | null; cnaes_do_cnpj: { codigo: string; descricao: string; principal: boolean }[];
  motivo: string; servicos_lancados: { descricao: string; vezes: number }[];
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

/** Chama o assistente (função fiscal-sugerir-nfse) e devolve o erro já em português. */
async function sugerirNfse(): Promise<Sugestao> {
  const { data, error } = await supabase.functions.invoke('fiscal-sugerir-nfse', { body: {} });
  if (error) {
    let msg = error.message;
    try { const j = await (error as { context?: Response }).context?.json(); if (j?.error) msg = j.error; } catch { /* mantém */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data as Sugestao;
}

/** Texto oficial do código nacional e da NBS digitados, e se a NBS vale para o item da LC 116. */
function useConferenciaOficial(nacional: string, nbs: string, lc116: string) {
  const cod = nacional.replace(/\D/g, '');
  const n = nbs.trim();
  const item = lc116.trim();
  return useQuery({
    queryKey: ['nfse-oficial', cod, n, item],
    enabled: !!(cod || n),
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const [s, b, c] = await Promise.all([
        cod.length === 6 ? db.from('nfse_servico_nacional').select('codigo, item_lc116, descricao').eq('codigo', cod).maybeSingle() : Promise.resolve({ data: null }),
        n ? db.from('nfse_nbs').select('codigo, descricao').eq('codigo', n).maybeSingle() : Promise.resolve({ data: null }),
        n && item ? db.from('nfse_correlacao').select('nbs').eq('item_lc116', item).eq('nbs', n).maybeSingle() : Promise.resolve({ data: null }),
      ]);
      return {
        servico: s.data as { codigo: string; item_lc116: string; descricao: string } | null,
        nbs: b.data as { codigo: string; descricao: string } | null,
        nbsCombina: !!c.data,
      };
    },
  });
}

const campo = 'w-full p-2 border border-white/20 rounded text-sm bg-black/30 text-neutral-200';
const rotulo = 'text-xs text-neutral-400 font-medium';
const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(',', '.')));

export function ConfigNfse() {
  const { settings, saveSettings, saving } = useStoreSettings();
  const f = (settings ?? {}) as Nfse;
  const [ativo, setAtivo] = useState(false);
  const [lc116, setLc116] = useState('');
  const [municipal, setMunicipal] = useState('');
  const [cnae, setCnae] = useState('');
  const [nbs, setNbs] = useState('');
  const [nacional, setNacional] = useState('');
  const [iss, setIss] = useState('');
  const [trib, setTrib] = useState('taxationInMunicipality');
  const [indOp, setIndOp] = useState('');
  const [mun, setMun] = useState<Municipio | null>(null);
  const [consultando, setConsultando] = useState(false);
  const [sug, setSug] = useState<Sugestao | null>(null);
  const [iaRodando, setIaRodando] = useState(false);
  const { data: oficial } = useConferenciaOficial(nacional, nbs, lc116);

  useEffect(() => {
    if (!settings) return;
    setAtivo(!!f.fiscal_nfse_ativo); setLc116(f.fiscal_nfse_item_lc116 ?? ''); setMunicipal(f.fiscal_nfse_cod_municipal ?? '');
    setCnae(f.fiscal_nfse_cnae ?? ''); setNbs(f.fiscal_nfse_nbs ?? ''); setNacional(f.fiscal_nfse_cod_nacional ?? '');
    setIss(f.fiscal_nfse_aliquota_iss == null ? '' : String(f.fiscal_nfse_aliquota_iss).replace('.', ','));
    setTrib(f.fiscal_nfse_tributacao ?? 'taxationInMunicipality');
    setIndOp(f.fiscal_nfse_ind_op ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.id]);

  const consultar = async () => {
    setConsultando(true);
    try { setMun(await chamarFiscal<Municipio>({ acao: 'nfse_municipio' })); }
    catch (e) { toast.error((e as Error).message); }
    finally { setConsultando(false); }
  };

  const preencherComIa = async () => {
    setIaRodando(true);
    try {
      const s = await sugerirNfse();
      setSug(s);
      if (s.servico) { setNacional(s.servico.codigo); setLc116(s.servico.item_lc116); }
      if (s.nbs) setNbs(s.nbs.codigo);
      if (s.cnae) setCnae(s.cnae.codigo);
      if (!s.servico) toast.error('O assistente não teve certeza do serviço: escolha à mão.');
    } catch (e) { toast.error((e as Error).message); }
    finally { setIaRodando(false); }
  };
  const usarServico = (o: { codigo: string; item_lc116: string }) => { setNacional(o.codigo); setLc116(o.item_lc116); };

  const pede = mun?.provedor?.pede ?? null;
  const erro = (() => {
    const a = num(iss);
    if (iss.trim() && (a == null || !(a >= 0 && a <= 10))) return 'Alíquota do ISS inválida (ex.: 5).';
    if (nacional.replace(/\D/g, '').length === 6 && oficial && !oficial.servico) return 'Código de tributação nacional que não existe na lista oficial.';
    if (oficial?.servico && lc116.trim() && oficial.servico.item_lc116 !== lc116.trim()) return `O código nacional ${oficial.servico.codigo} é do item ${oficial.servico.item_lc116} da LC 116, não ${lc116.trim()}.`;
    if (nbs.trim() && oficial && !oficial.nbs) return 'NBS que não existe na tabela oficial.';
    if (!ativo) return null;
    if (!lc116.trim()) return 'Para ligar, preencha o item da LC 116 (está na NFS-e que a loja já emitiu).';
    if (a == null) return 'Para ligar, preencha a alíquota do ISS.';
    if (pede?.municipal && !municipal.trim()) return 'A prefeitura pede o código do serviço no município.';
    if (pede?.cnae && !cnae.trim()) return 'A prefeitura pede o CNAE.';
    if (pede?.nbs && !nbs.trim()) return 'A prefeitura pede o código NBS.';
    if (pede?.nacional && !nacional.trim()) return 'O Emissor Nacional pede o código de tributação nacional.';
    return null;
  })();

  const salvar = () => {
    if (erro) return;
    saveSettings({
      fiscal_nfse_ativo: ativo, fiscal_nfse_item_lc116: lc116.trim() || null, fiscal_nfse_cod_municipal: municipal.trim() || null,
      fiscal_nfse_cnae: cnae.trim() || null, fiscal_nfse_nbs: nbs.trim() || null, fiscal_nfse_cod_nacional: nacional.trim() || null,
      fiscal_nfse_aliquota_iss: num(iss), fiscal_nfse_tributacao: trib, fiscal_nfse_ind_op: indOp || null,
    } as Partial<StoreSettings>);
  };

  const marca = (k: keyof Pede) => (pede?.[k] ? <span className="text-amber-400"> · a prefeitura pede</span> : pede ? <span className="text-neutral-500"> · não usado aqui</span> : null);

  return (
    <div id="fiscal-nfse" className="scroll-mt-4 transition-shadow border border-white/10 rounded-lg p-3 space-y-3 bg-black/20">
      <div>
        <p className="text-sm font-semibold text-neutral-200">Nota de serviço (NFS-e)</p>
        <p className="text-xs text-neutral-500">Mão de obra da OS. As peças continuam na NFC-e/NF-e. Copie os códigos de uma nota de serviço que a loja já emitiu, ou use o assistente e confira.</p>
      </div>

      <Button type="button" variant="outline" className="w-full gap-1.5" disabled={consultando} onClick={consultar}>
        {consultando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Ver o que a prefeitura pede
      </Button>
      {mun && (
        <div className="rounded border border-white/10 bg-black/30 p-2 text-xs text-neutral-300 space-y-1">
          <p><b>{mun.cidade ?? '?'}/{mun.uf ?? '?'}</b> · {REGIME[mun.regime] ?? mun.regime}</p>
          {!mun.integrado ? <p className="text-red-400">A Spedy ainda não emite NFS-e nesta cidade.</p>
            : !mun.provedor ? <p className="text-red-400">Nenhum sistema de NFS-e desta cidade atende o regime da loja na Spedy. Fale com o suporte.</p>
            : <p>Emite pelo <b>{METODO[mun.provedor.metodo ?? ''] ?? mun.provedor.metodo}</b>{mun.provedor.nome ? ` (${mun.provedor.nome})` : ''}.</p>}
          {mun.spedy && (
            <p className="text-neutral-400">Na Spedy: {METODO[mun.spedy.metodo ?? ''] ?? (mun.spedy.metodo || 'não configurado')}{mun.spedy.serie ? ` · série ${mun.spedy.serie}` : ''}{mun.spedy.proximoNumero ? ` · próximo nº ${mun.spedy.proximoNumero}` : ''}</p>
          )}
          {!mun.metodo_certo && <p className="text-red-400">O jeito de emitir configurado na Spedy não é o que a prefeitura usa para este regime. Fale com o suporte antes de ligar.</p>}
          {mun.cnaes_da_empresa.length > 0 && (
            <p className="text-neutral-400">CNAEs do CNPJ: {mun.cnaes_da_empresa.map((c) => `${c.codigo}${c.principal ? ' (principal)' : ''}`).join(', ')}</p>
          )}
        </div>
      )}

      <div className="rounded border border-violet-500/30 bg-violet-500/5 p-2 space-y-1.5">
        <p className="text-xs font-semibold text-violet-300">Assistente fiscal (IA)</p>
        <p className="text-[11px] text-neutral-400">Olha os serviços que a loja lança nas OS e escolhe o código nacional, a NBS e o CNAE só nas tabelas oficiais. Não preenche o ISS nem o código no município (vêm da prefeitura). Confira com atenção.</p>
        <Button type="button" variant="outline" className="w-full gap-1.5" disabled={iaRodando} onClick={preencherComIa}>
          {iaRodando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          {iaRodando ? 'Preenchendo…' : sug ? 'Preencher de novo' : 'Preencher com IA'}
        </Button>
        {sug && (
          <div className="text-[11px] text-neutral-300 space-y-1">
            {sug.motivo && <p className="text-neutral-400">{sug.motivo}</p>}
            {sug.opcoes_servico.length > 0 && (
              <p>Outros serviços possíveis: {sug.opcoes_servico.map((o) => (
                <button key={o.codigo} type="button" onClick={() => usarServico(o)} className="mr-1 underline text-violet-300" title={o.descricao}>{o.codigo}</button>
              ))}</p>
            )}
            {sug.opcoes_nbs.length > 0 && (
              <p>Outras NBS possíveis: {sug.opcoes_nbs.map((o) => (
                <button key={o.codigo} type="button" onClick={() => setNbs(o.codigo)} className="mr-1 underline text-violet-300" title={o.descricao}>{o.codigo}</button>
              ))}</p>
            )}
            {!sug.cnae && sug.cnaes_do_cnpj.length > 0 && <p className="text-amber-400">Nenhum CNAE do CNPJ é de serviço desse tipo. Se a prefeitura pedir CNAE, confira com o contador.</p>}
            {sug.servicos_lancados.length > 0 && <p className="text-neutral-500">Com base em: {sug.servicos_lancados.slice(0, 6).map((s) => `${s.descricao} (${s.vezes})`).join(', ')}</p>}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className={rotulo}>Item da LC 116{marca('lc116')}</label>
          <input value={lc116} onChange={(e) => setLc116(e.target.value.slice(0, 10))} placeholder="Formato 00.00" className={campo} />
        </div>
        <div className="space-y-1">
          <label className={rotulo}>ISS (%)</label>
          <input inputMode="decimal" value={iss} onChange={(e) => setIss(e.target.value)} placeholder="Da nota já emitida" className={campo} />
        </div>
        <div className="space-y-1">
          <label className={rotulo}>Código no município{marca('municipal')}</label>
          <input value={municipal} onChange={(e) => setMunicipal(e.target.value.slice(0, 30))} className={campo} />
        </div>
        <div className="space-y-1">
          <label className={rotulo}>CNAE{marca('cnae')}</label>
          <input value={cnae} onChange={(e) => setCnae(e.target.value.slice(0, 20))} className={campo} />
        </div>
        <div className="space-y-1">
          <label className={rotulo}>NBS{marca('nbs')}</label>
          <input value={nbs} onChange={(e) => setNbs(e.target.value.slice(0, 20))} className={campo} />
          {oficial?.nbs && <p className="text-[10px] text-neutral-500">{oficial.nbs.descricao}</p>}
          {oficial?.nbs && lc116.trim() && !oficial.nbsCombina && <p className="text-[10px] text-amber-400">Esta NBS não está na tabela oficial do item {lc116.trim()}.</p>}
        </div>
        <div className="space-y-1">
          <label className={rotulo}>Tributação nacional{marca('nacional')}</label>
          <input value={nacional} onChange={(e) => setNacional(e.target.value.slice(0, 20))} className={campo} />
          {oficial?.servico && <p className="text-[10px] text-neutral-500">{oficial.servico.descricao.slice(0, 160)}</p>}
        </div>
      </div>
      <div className="space-y-1">
        <label className={rotulo}>Onde o ISS é devido</label>
        <select value={trib} onChange={(e) => setTrib(e.target.value)} className={campo}>
          {TRIBUTACAO.map((t) => <option key={t.v} value={t.v}>{t.nome}</option>)}
        </select>
      </div>
      <div className="space-y-1">
        <label className={rotulo}>Reforma tributária (IBS/CBS) · indicador da operação</label>
        <select value={indOp} onChange={(e) => setIndOp(e.target.value)} className={campo}>
          {IND_OP.map((o) => <option key={o.v} value={o.v}>{o.nome}</option>)}
        </select>
        <p className="text-[10px] text-neutral-500">Se a nota da prefeitura já mostra o bloco IBS/CBS, escolha um. Vai com CST 000 e classificação 000001 (tributação integral); na transição é só informativo, não cobra.</p>
      </div>
      <label className="flex items-center gap-2 text-sm text-neutral-200 cursor-pointer">
        <input type="checkbox" className="h-4 w-4 accent-emerald-500" checked={ativo} onChange={(e) => setAtivo(e.target.checked)} />
        Emitir nota de serviço pelo sistema (aparece na OS, com o botão "Emitir as 2 notas")
      </label>
      {erro && <p className="text-xs text-red-400">{erro}</p>}
      <Button className="w-full" disabled={saving || !!erro} onClick={salvar}>{saving ? 'Salvando...' : 'Salvar nota de serviço'}</Button>
    </div>
  );
}
