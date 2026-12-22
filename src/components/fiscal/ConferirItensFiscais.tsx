// "Conferir dados fiscais": abre sozinha quando a nota fiscal parou porque tem item DIGITADO À MÃO (sem produto
// no estoque) que a loja nunca conferiu. Vale para qualquer tela que emite (venda, OS, fiado, NF-e, nota automática).
// A janela abre VAZIA (NCM, unidade e CEST em branco; CSOSN/CFOP/origem com o padrão da loja). Nada é preenchido
// sozinho: quem quiser ajuda aperta "Preencher com IA" (assistente, fiscal-sugerir-itens: NCM/unidade pela IA ou por
// outras lojas, CEST pela tabela oficial) e confere. Ou escolhe o NCM à mão. Grava e a nota sai de novo.
// Da próxima vez, a mesma descrição já vem conferida (não pergunta de novo).
// Linha que não é peça (mão de obra lançada como peça, "teste", "diferença") a loja marca como Serviço ou
// "Não entra na nota" (fiscal_itens_tipo): sai da NFC-e; serviço vai para a NFS-e só se a loja emite NFS-e.
import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Loader2, ReceiptText, Search, Sparkles } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { supabase } from '@/integrations/supabase/client';
import { chamarFiscal, ErroConferirFiscal, registrarConferenciaFiscal } from '@/lib/fiscal';
import { BuscarNcmDialog, formatarNcm } from '@/components/estoque/RevisarNcmDialog';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

const UNIDADES = [
  ['UN', 'Unidade'], ['PC', 'Peça'], ['JG', 'Jogo'], ['KT', 'Kit'], ['PAR', 'Par'], ['CJ', 'Conjunto'],
  ['CX', 'Caixa'], ['L', 'Litro'], ['ML', 'Mililitro'], ['KG', 'Quilo'], ['G', 'Grama'], ['M', 'Metro'],
] as const;
const CSOSN = [
  ['102', '102 · Simples, sem crédito (o mais comum)'],
  ['500', '500 · ICMS já cobrado antes (substituição tributária)'],
  ['101', '101 · Simples, com crédito'],
  ['103', '103 · Isento (faixa de receita)'],
  ['300', '300 · Imune'],
  ['400', '400 · Não tributada'],
  ['900', '900 · Outros'],
] as const;
const CFOP = [['5102', '5102 · Venda de mercadoria'], ['5405', '5405 · Venda com substituição tributária']] as const;
const ORIGEM = [
  ['0', '0 · Nacional'],
  ['1', '1 · Importada direto'],
  ['2', '2 · Importada, comprada no Brasil'],
  ['3', '3 · Nacional, mais de 40% importado'],
  ['4', '4 · Nacional, processo produtivo básico'],
  ['5', '5 · Nacional, até 40% importado'],
  ['6', '6 · Importada direto, sem similar nacional'],
  ['7', '7 · Importada no Brasil, sem similar nacional'],
  ['8', '8 · Nacional, mais de 70% importado'],
] as const;

interface CestOpcao { cest: string; descricao: string }
type Tipo = 'peca' | 'servico' | 'fora';
const TIPOS: [Tipo, string][] = [['peca', 'Peça'], ['servico', 'Serviço (mão de obra)'], ['fora', 'Não entra na nota']];
interface Linha {
  descricao: string;
  tipo: Tipo;
  ncm: string | null;
  ncm_descricao: string | null;
  /** Outros NCM possíveis para o item (todos existem na tabela oficial) */
  ncm_opcoes?: { ncm: string; descricao: string }[];
  fonte: 'memoria' | 'parecido' | 'outras_lojas' | 'ia' | 'manual' | null;
  motivo: string | null;
  unidade: string;
  cest: string | null;
  cest_opcoes: CestOpcao[];
  csosn: string;
  cfop: string;
  origem: number;
}

const FONTE: Record<NonNullable<Linha['fonte']>, string> = {
  memoria: 'conferido antes pela loja',
  parecido: 'igual aos produtos parecidos da loja',
  outras_lojas: 'conferido por outras lojas do SpeedSeekOS',
  ia: 'sugestão da IA',
  manual: 'escolhido agora',
};
const AVISO_IA: Record<string, string> = {
  desligada: 'A IA de dados fiscais está desligada (Configurações › IAs): a sugestão veio só dos produtos parecidos da loja. Confira com atenção.',
  sem_limite: 'O limite de IA do mês acabou: a sugestão veio só dos produtos parecidos da loja. Confira com atenção.',
  sem_plano: 'O plano da loja não tem IA: a sugestão veio só dos produtos parecidos da loja. Confira com atenção.',
  falhou: 'A IA não respondeu agora: escolha o NCM à mão ou tente de novo.',
};
/** Disparado na window quando a nota sai depois da conferência (detail: { acao, status }) */
export const EVENTO_NOTA_EMITIDA = 'fiscal-nota-emitida-apos-conferencia';
type Padrao = { csosn: string; cfop: string; origem: number };
const PADRAO_FIXO: Padrao = { csosn: '102', cfop: '5102', origem: 0 };
const linhaVazia = (descricao: string, p: Padrao): Linha => ({
  descricao, tipo: 'peca', ncm: null, ncm_descricao: null, ncm_opcoes: [], fonte: null, motivo: null, unidade: 'UN',
  cest: null, cest_opcoes: [], csosn: p.csosn, cfop: p.cfop, origem: p.origem,
});
/** CSOSN/CFOP/origem que a loja já usa (Configurações › Nota fiscal). Não é IA. */
async function padraoDaLoja(): Promise<Padrao> {
  const { data: loja } = await db.rpc('get_my_store_id');
  if (!loja) return PADRAO_FIXO;
  const { data } = await db.from('store_settings').select('fiscal_csosn_padrao, fiscal_cfop_padrao, fiscal_origem_padrao').eq('id', loja).maybeSingle();
  return {
    csosn: String(data?.fiscal_csosn_padrao ?? PADRAO_FIXO.csosn),
    cfop: String(data?.fiscal_cfop_padrao ?? PADRAO_FIXO.cfop),
    origem: Number(data?.fiscal_origem_padrao ?? PADRAO_FIXO.origem),
  };
}
const fmtCest = (c: string | null) => (c && c.length === 7 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5)}` : '');
const resumo = (s: string | null) => (s ?? '').split(' › ').slice(-2).join(' › ');

/** Monta uma vez no App. */
export function ConferenciaFiscalHost() {
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [corpo, setCorpo] = useState<Record<string, unknown> | null>(null);
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [carregando, setCarregando] = useState(false);
  const [avisoIa, setAvisoIa] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [buscandoPara, setBuscandoPara] = useState<number | null>(null);
  const [iaRodando, setIaRodando] = useState(false);
  const [iaUsada, setIaUsada] = useState(false);

  // Abre vazia: só o padrão da loja em CSOSN/CFOP/origem. A IA roda só no botão "Preencher com IA".
  useEffect(() => {
    registrarConferenciaFiscal((descricoes, c) => {
      setCorpo(c);
      setAberto(true);
      setAvisoIa(null);
      setIaUsada(false);
      setLinhas([]);
      setCarregando(true);
      padraoDaLoja()
        .catch(() => PADRAO_FIXO)
        .then((p) => setLinhas(descricoes.map((d) => linhaVazia(d, p))))
        .finally(() => setCarregando(false));
    });
    return () => registrarConferenciaFiscal(null);
  }, []);

  const mudar = (i: number, parte: Partial<Linha>) => setLinhas((ls) => ls.map((l, j) => (j === i ? { ...l, ...parte } : l)));

  // Assistente: sugere NCM, unidade e CEST. Não mexe no que a pessoa já escolheu à mão.
  const preencherComIa = async () => {
    const alvo = linhas.filter((l) => l.tipo === 'peca' && l.fonte !== 'manual').map((l) => l.descricao);
    if (!alvo.length) { toast.info('Nenhuma peça sem NCM escolhido à mão.'); return; }
    setIaRodando(true);
    setAvisoIa(null);
    try {
      const { data, error } = await supabase.functions.invoke('fiscal-sugerir-itens', { body: { descricoes: alvo } });
      if (error || data?.error) throw new Error(data?.error ?? error?.message);
      const porDescricao = new Map(((data.itens ?? []) as Linha[]).map((x) => [x.descricao, x]));
      setLinhas((ls) => ls.map((l) => {
        const s = l.tipo === 'peca' && l.fonte !== 'manual' ? porDescricao.get(l.descricao) : undefined;
        return s ? { ...s, tipo: 'peca' } : l;
      }));
      setAvisoIa(AVISO_IA[data.ia as string] ?? null);
      setIaUsada(true);
    } catch (e) {
      toast.error(`O assistente não respondeu: ${(e as Error).message}. Escolha o NCM à mão ou tente de novo.`);
    } finally {
      setIaRodando(false);
    }
  };

  // NCM escolhido à mão: busca a descrição oficial e os CEST possíveis desse NCM
  const escolherNcm = async (i: number, codigo: string) => {
    setBuscandoPara(null);
    // O NCM que estava vira opção (dá para voltar com um toque)
    const atual = linhas[i];
    const outras = [
      ...(atual?.ncm && atual.ncm !== codigo ? [{ ncm: atual.ncm, descricao: atual.ncm_descricao ?? '' }] : []),
      ...(atual?.ncm_opcoes ?? []).filter((o) => o.ncm !== codigo),
    ];
    const [{ data: of }, { data: cests }] = await Promise.all([
      db.from('ncm_oficial').select('descricao_completa').eq('codigo', codigo).maybeSingle(),
      db.rpc('cest_do_ncm', { p_ncm: codigo }),
    ]);
    const opcoes = ((cests ?? []) as { cest: string; descricao: string; ncm: string }[]);
    const maisLongo = opcoes.length ? Math.max(...opcoes.map((o) => o.ncm.length)) : 0;
    const melhores = [...new Set(opcoes.filter((o) => o.ncm.length === maisLongo).map((o) => o.cest))];
    mudar(i, {
      ncm: codigo, ncm_descricao: of?.descricao_completa ?? null, ncm_opcoes: outras, fonte: 'manual', motivo: null,
      cest: melhores.length === 1 ? melhores[0] : null,
      cest_opcoes: opcoes.slice(0, 20).map((o) => ({ cest: o.cest, descricao: o.descricao })),
    });
  };

  const faltaNcm = linhas.filter((l) => l.tipo === 'peca' && !l.ncm).length;

  const salvarEEmitir = async () => {
    if (faltaNcm) return;
    setSalvando(true);
    try {
      const pecas = linhas.filter((l) => l.tipo === 'peca');
      const outras = linhas.filter((l) => l.tipo !== 'peca');
      if (pecas.length) {
        const { error } = await db.rpc('fiscal_itens_avulsos_conferir', {
          p_itens: pecas.map((l) => ({
            descricao: l.descricao, ncm: l.ncm, unidade: l.unidade, cest: l.cest, csosn: l.csosn, cfop: l.cfop, origem: l.origem,
          })),
        });
        if (error) { toast.error(error.message); return; }
      }
      if (outras.length) {
        const { error } = await db.rpc('fiscal_itens_tipo_marcar', { p_itens: outras.map((l) => ({ descricao: l.descricao, tipo: l.tipo })) });
        if (error) { toast.error(error.message); return; }
      }
      setAberto(false);
      if (!corpo) { toast.success('Dados fiscais conferidos. Valem para as próximas notas.'); return; }
      toast.success('Dados fiscais conferidos. Emitindo a nota...');
      try {
        const r = await chamarFiscal<{ status?: string; motivo?: string | null; pulou?: string }>(corpo);
        // Avisa quem abriu a emissão (ex.: o formulário da NF-e) que a nota saiu, para ele fechar
        if (r.status) window.dispatchEvent(new CustomEvent(EVENTO_NOTA_EMITIDA, { detail: { acao: corpo.acao, status: r.status } }));
        if (r.status === 'autorizada') toast.success('Nota fiscal autorizada!');
        else if (r.status === 'rejeitada') toast.error(`Nota rejeitada: ${r.motivo ?? 'veja o motivo na nota'}`);
        else if (r.status) toast.success('Nota enviada. Aguardando a SEFAZ...');
      } catch (e) {
        // Outro item ainda sem conferência: a janela abre de novo sozinha
        if (!(e instanceof ErroConferirFiscal)) toast.error((e as Error).message);
      }
    } finally {
      setSalvando(false);
      for (const k of ['nota-venda', 'notas-fiscais', 'resumo-nota-fiado', 'fiscal-vendas-sem-nota', 'fiscal-encaixados', 'fiscal-itens-tipo']) qc.invalidateQueries({ queryKey: [k] });
    }
  };

  return (
    <>
      <Dialog open={aberto} onOpenChange={(v) => !salvando && setAberto(v)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto overflow-x-hidden [&>*]:min-w-0">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><ReceiptText className="h-5 w-5" /> Conferir dados fiscais</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground -mt-2">
            {linhas.length === 1 || carregando ? 'Este item foi digitado à mão' : `Estes ${linhas.length} itens foram digitados à mão`} (sem produto no estoque).
            Confira antes da nota sair (se não for peça, marque Serviço ou Não entra na nota). A loja só confere uma vez: da próxima vez a mesma descrição já vem pronta.
          </p>
          {carregando ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground py-6 justify-center"><Loader2 className="h-4 w-4 animate-spin" /> Abrindo…</p>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2.5">
                <div className="flex-1 min-w-0 text-xs">
                  <p className="font-semibold flex items-center gap-1"><Sparkles className="h-3.5 w-3.5 text-primary" /> Assistente fiscal (IA)</p>
                  <p className="text-muted-foreground">
                    {iaUsada
                      ? 'Preenchido pelo assistente. Confira cada item antes de salvar: a IA pode errar.'
                      : 'Sugere NCM, unidade e CEST de cada item. Você confere antes de salvar.'}
                  </p>
                </div>
                <Button type="button" size="sm" className="gap-1.5 shrink-0" disabled={iaRodando || salvando} onClick={preencherComIa}>
                  {iaRodando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  {iaRodando ? 'Preenchendo…' : iaUsada ? 'Preencher de novo' : 'Preencher com IA'}
                </Button>
              </div>
              {avisoIa && <p className="rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-600">{avisoIa}</p>}
              {linhas.map((l, i) => (
                <div key={l.descricao} className="rounded-lg border border-border p-3 space-y-2">
                  <p className="font-semibold text-sm break-words">{l.descricao}</p>
                  <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={`O que é "${l.descricao}"`}>
                    {TIPOS.map(([v, n]) => (
                      <button key={v} type="button" role="radio" aria-checked={l.tipo === v} onClick={() => mudar(i, { tipo: v })}
                        className={`rounded-md border px-2.5 py-1 text-xs ${l.tipo === v ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border hover:bg-muted'}`}>
                        {n}
                      </button>
                    ))}
                  </div>
                  {l.tipo === 'servico' && (
                    <p className="text-[11px] text-muted-foreground">Sai da nota das peças. Vai na nota de serviço (NFS-e) se a loja emite NFS-e; se não, fica de fora.</p>
                  )}
                  {l.tipo === 'fora' && (
                    <p className="text-[11px] text-muted-foreground">Não entra em nenhuma nota (ex.: teste, diferença de valor).</p>
                  )}

                  {l.tipo === 'peca' && (<>
                  <div className="space-y-1">
                    <p className="text-[11px] font-medium text-muted-foreground uppercase">NCM</p>
                    {l.ncm ? (
                      <div className="text-sm">
                        <span className="font-mono font-semibold">{formatarNcm(l.ncm)}</span>
                        <span className="text-muted-foreground"> · {resumo(l.ncm_descricao)}</span>
                        {l.fonte && (
                          <p className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5">
                            {l.fonte === 'ia' && <Sparkles className="h-3 w-3" />}
                            {FONTE[l.fonte]}{l.motivo ? `: ${l.motivo}` : ''}
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="text-sm text-amber-600 flex items-center gap-1">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        {iaUsada ? 'O assistente não teve certeza: escolha o NCM.' : 'Escolha o NCM ou use "Preencher com IA".'}
                      </p>
                    )}
                    {!!l.ncm_opcoes?.length && (
                      <div className="space-y-1">
                        <p className="text-[11px] text-muted-foreground">{l.ncm ? 'Também pode ser:' : 'Pode ser:'}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {l.ncm_opcoes.map((o) => (
                            <button key={o.ncm} type="button" onClick={() => escolherNcm(i, o.ncm)}
                              className="max-w-full rounded-md border border-border px-2 py-1 text-left text-xs hover:bg-muted">
                              <span className="font-mono font-semibold">{formatarNcm(o.ncm)}</span>
                              <span className="text-muted-foreground"> · {resumo(o.descricao)}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <Button type="button" size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() => setBuscandoPara(i)}>
                      <Search className="h-3 w-3" /> {l.ncm ? 'Trocar NCM' : 'Escolher NCM'}
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Campo rotulo="Unidade">
                      <Select value={l.unidade} onValueChange={(v) => mudar(i, { unidade: v })}>
                        <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {UNIDADES.map(([v, n]) => <SelectItem key={v} value={v}>{v} · {n}</SelectItem>)}
                          {!UNIDADES.some(([v]) => v === l.unidade) && <SelectItem value={l.unidade}>{l.unidade}</SelectItem>}
                        </SelectContent>
                      </Select>
                    </Campo>
                    <Campo rotulo="CEST (tabela oficial)">
                      {l.cest_opcoes.length ? (
                        <Select value={l.cest ?? 'nenhum'} onValueChange={(v) => mudar(i, { cest: v === 'nenhum' ? null : v })}>
                          <SelectTrigger className="h-8 text-sm"><SelectValue placeholder="Escolha" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="nenhum">Sem CEST</SelectItem>
                            {l.cest_opcoes.map((o) => <SelectItem key={o.cest} value={o.cest}>{fmtCest(o.cest)} · {o.descricao.slice(0, 70)}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      ) : (
                        <p className="h-8 flex items-center text-xs text-muted-foreground">{l.ncm ? 'Este NCM não tem CEST' : '—'}</p>
                      )}
                    </Campo>
                    <Campo rotulo="CSOSN">
                      <Select value={l.csosn} onValueChange={(v) => mudar(i, { csosn: v })}>
                        <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {CSOSN.map(([v, n]) => <SelectItem key={v} value={v}>{n}</SelectItem>)}
                          {!CSOSN.some(([v]) => v === l.csosn) && <SelectItem value={l.csosn}>{l.csosn}</SelectItem>}
                        </SelectContent>
                      </Select>
                    </Campo>
                    <Campo rotulo="CFOP">
                      <Select value={l.cfop} onValueChange={(v) => mudar(i, { cfop: v })}>
                        <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {CFOP.map(([v, n]) => <SelectItem key={v} value={v}>{n}</SelectItem>)}
                          {!CFOP.some(([v]) => v === l.cfop) && <SelectItem value={l.cfop}>{l.cfop}</SelectItem>}
                        </SelectContent>
                      </Select>
                    </Campo>
                    <Campo rotulo="Origem" className="sm:col-span-2">
                      <Select value={String(l.origem)} onValueChange={(v) => mudar(i, { origem: Number(v) })}>
                        <SelectTrigger className="h-8 text-sm"><SelectValue /></SelectTrigger>
                        <SelectContent>{ORIGEM.map(([v, n]) => <SelectItem key={v} value={v}>{n}</SelectItem>)}</SelectContent>
                      </Select>
                    </Campo>
                  </div>
                  {l.cest && l.csosn === '102' && (
                    <p className="text-[11px] text-muted-foreground">
                      Ter CEST não quer dizer que tem substituição tributária. CSOSN e CFOP vêm do padrão da loja: troque só se este item tiver ST.
                    </p>
                  )}
                  </>)}
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
            <Button type="button" variant="outline" className="sm:flex-1" disabled={salvando} onClick={() => setAberto(false)}>Agora não</Button>
            <Button type="button" className="sm:flex-1 gap-1.5" disabled={carregando || salvando || iaRodando || !!faltaNcm || !linhas.length} onClick={salvarEEmitir}>
              {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <ReceiptText className="h-4 w-4" />}
              {faltaNcm ? `Falta NCM em ${faltaNcm} ${faltaNcm === 1 ? 'item' : 'itens'}` : corpo ? 'Salvar e emitir a nota' : 'Salvar'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <BuscarNcmDialog
        produto={buscandoPara !== null ? { nome: linhas[buscandoPara]?.descricao ?? '' } : null}
        onClose={() => setBuscandoPara(null)}
        onEscolher={(c) => buscandoPara !== null && escolherNcm(buscandoPara, c)}
      />
    </>
  );
}

function Campo({ rotulo, className, children }: { rotulo: string; className?: string; children: ReactNode }) {
  return (
    <div className={className}>
      <p className="text-[11px] font-medium text-muted-foreground uppercase mb-0.5">{rotulo}</p>
      {children}
    </div>
  );
}
