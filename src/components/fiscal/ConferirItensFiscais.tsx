// "Conferir dados fiscais": abre sozinha quando a nota fiscal parou porque tem item DIGITADO À MÃO (sem produto
// no estoque) que a loja nunca conferiu. Vale para qualquer tela que emite (venda, OS, fiado, NF-e, nota automática).
// Os campos já vêm sugeridos (fiscal-sugerir-itens): NCM/unidade pelos produtos parecidos da loja ou pela IA,
// CEST pela tabela oficial e CSOSN/CFOP/origem pelo padrão da loja. Quem vende confere, grava e a nota sai de novo.
// Da próxima vez, a mesma descrição já vem conferida (não pergunta de novo).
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
interface Linha {
  descricao: string;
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
  desligada: 'A IA de dados fiscais está desligada (Configurações › IAs): a sugestão veio só dos produtos parecidos da loja.',
  sem_limite: 'O limite de IA do mês acabou: a sugestão veio só dos produtos parecidos da loja.',
  sem_plano: 'O plano da loja não tem IA: a sugestão veio só dos produtos parecidos da loja.',
  falhou: 'A IA não respondeu agora: escolha o NCM dos itens sem sugestão.',
};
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

  useEffect(() => {
    registrarConferenciaFiscal((descricoes, c) => {
      setCorpo(c);
      setAberto(true);
      setAvisoIa(null);
      setLinhas([]);
      setCarregando(true);
      supabase.functions.invoke('fiscal-sugerir-itens', { body: { descricoes } })
        .then(({ data, error }) => {
          if (error || data?.error) throw new Error(data?.error ?? error?.message);
          setLinhas((data.itens ?? []) as Linha[]);
          setAvisoIa(AVISO_IA[data.ia as string] ?? null);
        })
        .catch((e) => {
          toast.error(`Não consegui buscar as sugestões: ${(e as Error).message}. Escolha o NCM à mão.`);
          setLinhas(descricoes.map((d) => ({
            descricao: d, ncm: null, ncm_descricao: null, fonte: null, motivo: null, unidade: 'UN',
            cest: null, cest_opcoes: [], csosn: '102', cfop: '5102', origem: 0,
          })));
        })
        .finally(() => setCarregando(false));
    });
    return () => registrarConferenciaFiscal(null);
  }, []);

  const mudar = (i: number, parte: Partial<Linha>) => setLinhas((ls) => ls.map((l, j) => (j === i ? { ...l, ...parte } : l)));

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

  const faltaNcm = linhas.filter((l) => !l.ncm).length;

  const salvarEEmitir = async () => {
    if (!corpo || faltaNcm) return;
    setSalvando(true);
    try {
      const { error } = await db.rpc('fiscal_itens_avulsos_conferir', {
        p_itens: linhas.map((l) => ({
          descricao: l.descricao, ncm: l.ncm, unidade: l.unidade, cest: l.cest, csosn: l.csosn, cfop: l.cfop, origem: l.origem,
        })),
      });
      if (error) { toast.error(error.message); return; }
      setAberto(false);
      toast.success('Dados fiscais conferidos. Emitindo a nota...');
      try {
        const r = await chamarFiscal<{ status?: string; motivo?: string | null; pulou?: string }>(corpo);
        if (r.status === 'autorizada') toast.success('Nota fiscal autorizada!');
        else if (r.status === 'rejeitada') toast.error(`Nota rejeitada: ${r.motivo ?? 'veja o motivo na nota'}`);
        else if (r.status) toast.success('Nota enviada. Aguardando a SEFAZ...');
      } catch (e) {
        // Outro item ainda sem conferência: a janela abre de novo sozinha
        if (!(e instanceof ErroConferirFiscal)) toast.error((e as Error).message);
      }
    } finally {
      setSalvando(false);
      for (const k of ['nota-venda', 'notas-fiscais', 'resumo-nota-fiado', 'fiscal-vendas-sem-nota']) qc.invalidateQueries({ queryKey: [k] });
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
            Confira antes da nota sair. A loja só confere uma vez: da próxima vez a mesma descrição já vem pronta.
          </p>
          {carregando ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground py-6 justify-center"><Loader2 className="h-4 w-4 animate-spin" /> Buscando sugestões…</p>
          ) : (
            <div className="space-y-3">
              {avisoIa && <p className="rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-600">{avisoIa}</p>}
              {linhas.map((l, i) => (
                <div key={l.descricao} className="rounded-lg border border-border p-3 space-y-2">
                  <p className="font-semibold text-sm break-words">{l.descricao}</p>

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
                      <p className="text-sm text-amber-600 flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> Sem sugestão: escolha o NCM.</p>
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
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
            <Button type="button" variant="outline" className="sm:flex-1" disabled={salvando} onClick={() => setAberto(false)}>Agora não</Button>
            <Button type="button" className="sm:flex-1 gap-1.5" disabled={carregando || salvando || !!faltaNcm || !linhas.length} onClick={salvarEEmitir}>
              {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <ReceiptText className="h-4 w-4" />}
              {faltaNcm ? `Falta NCM em ${faltaNcm} ${faltaNcm === 1 ? 'item' : 'itens'}` : 'Salvar e emitir a nota'}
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
