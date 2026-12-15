// Configurações › Nota fiscal › Nota de serviço (NFS-e). Serve para qualquer loja do plano fiscal:
// "Ver o que a prefeitura pede" consulta, pelo município do CNPJ, qual provedor e quais códigos valem.
// Os códigos são copiados de uma NFS-e que a loja já emitiu: o sistema não sugere nem chuta nenhum.
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Search } from 'lucide-react';
import { useStoreSettings, type StoreSettings } from '@/hooks/useStoreSettings';
import { Button } from '@/components/ui/button';
import { chamarFiscal } from '@/lib/fiscal';

type Nfse = {
  fiscal_nfse_ativo?: boolean; fiscal_nfse_item_lc116?: string | null; fiscal_nfse_cod_municipal?: string | null;
  fiscal_nfse_cnae?: string | null; fiscal_nfse_nbs?: string | null; fiscal_nfse_cod_nacional?: string | null;
  fiscal_nfse_aliquota_iss?: number | null; fiscal_nfse_tributacao?: string | null;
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
const METODO: Record<string, string> = { normal: 'sistema da prefeitura', annfs: 'Emissor Nacional', alt: 'sistema da prefeitura (alternativo)' };
const REGIME: Record<string, string> = { regimeNormal: 'regime normal', simplesNacional: 'Simples Nacional', simplesNacionalMEI: 'MEI', simplesNacionalExcessoSublimite: 'Simples (excesso de sublimite)' };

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
  const [mun, setMun] = useState<Municipio | null>(null);
  const [consultando, setConsultando] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setAtivo(!!f.fiscal_nfse_ativo); setLc116(f.fiscal_nfse_item_lc116 ?? ''); setMunicipal(f.fiscal_nfse_cod_municipal ?? '');
    setCnae(f.fiscal_nfse_cnae ?? ''); setNbs(f.fiscal_nfse_nbs ?? ''); setNacional(f.fiscal_nfse_cod_nacional ?? '');
    setIss(f.fiscal_nfse_aliquota_iss == null ? '' : String(f.fiscal_nfse_aliquota_iss).replace('.', ','));
    setTrib(f.fiscal_nfse_tributacao ?? 'taxationInMunicipality');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.id]);

  const consultar = async () => {
    setConsultando(true);
    try { setMun(await chamarFiscal<Municipio>({ acao: 'nfse_municipio' })); }
    catch (e) { toast.error((e as Error).message); }
    finally { setConsultando(false); }
  };

  const pede = mun?.provedor?.pede ?? null;
  const erro = (() => {
    const a = num(iss);
    if (iss.trim() && (a == null || !(a >= 0 && a <= 10))) return 'Alíquota do ISS inválida (ex.: 5).';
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
      fiscal_nfse_aliquota_iss: num(iss), fiscal_nfse_tributacao: trib,
    } as Partial<StoreSettings>);
  };

  const marca = (k: keyof Pede) => (pede?.[k] ? <span className="text-amber-400"> · a prefeitura pede</span> : pede ? <span className="text-neutral-500"> · não usado aqui</span> : null);

  return (
    <div id="fiscal-nfse" className="scroll-mt-4 transition-shadow border border-white/10 rounded-lg p-3 space-y-3 bg-black/20">
      <div>
        <p className="text-sm font-semibold text-neutral-200">Nota de serviço (NFS-e)</p>
        <p className="text-xs text-neutral-500">Mão de obra da OS. As peças continuam na NFC-e/NF-e. Copie os códigos de uma nota de serviço que a loja já emitiu (ou peça ao contador).</p>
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
        </div>
        <div className="space-y-1">
          <label className={rotulo}>Tributação nacional{marca('nacional')}</label>
          <input value={nacional} onChange={(e) => setNacional(e.target.value.slice(0, 20))} className={campo} />
        </div>
      </div>
      <div className="space-y-1">
        <label className={rotulo}>Onde o ISS é devido</label>
        <select value={trib} onChange={(e) => setTrib(e.target.value)} className={campo}>
          {TRIBUTACAO.map((t) => <option key={t.v} value={t.v}>{t.nome}</option>)}
        </select>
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
