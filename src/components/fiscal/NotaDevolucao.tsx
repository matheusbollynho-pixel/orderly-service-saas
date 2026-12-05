// "Devolução" numa nota autorizada: emite a NF-e de ENTRADA de devolução de venda (finalidade 4), que referencia
// a nota da venda. É o caminho quando o prazo de cancelar já passou (NFC-e 30 min, NF-e 24 h): arrependimento de
// 7 dias de compra pela internet, defeito, troca. Itens, NCM e impostos vêm do XML da nota original (servidor).
// Estoque e dinheiro NÃO mudam aqui: isso é o "Devolver item" da venda no Balcão.
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Loader2, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { chamarFiscal, type NotaFiscal } from '@/lib/fiscal';
import { fmtCpf } from '@/lib/precoCliente';

const dig = (v: unknown) => String(v ?? '').replace(/\D/g, '');
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const num = (s: string) => Number(String(s).replace(',', '.')) || 0;

interface ItemDados { n_item: number; codigo: string; descricao: string; unidade: string; quantidade: number; ja_devolvido: number; valor_unitario: number; frete_unitario: number }
interface Dados {
  nota: { modelo: 'nfce' | 'nfe'; numero: number; serie: string; chave: string; emitida_em: string; interestadual: boolean; uf_loja: string };
  dias: number | null;
  regime_ok: boolean;
  itens: ItemDados[];
  tem_frete: boolean;
  destinatario: Record<'documento' | 'nome' | 'logradouro' | 'numero' | 'complemento' | 'bairro' | 'cep' | 'cidade' | 'uf' | 'email' | 'telefone', string>;
  devolucoes: number;
}
type Dest = Dados['destinatario'];
const MOTIVOS = ['Arrependimento (7 dias, compra pela internet)', 'Produto com defeito', 'Chegou quebrado ou danificado', 'Produto errado / não serviu', 'Diferente da foto ou da descrição', 'Troca', 'Outro'];

// Campo com rótulo (fora do componente: senão perde o foco a cada letra)
function C({ l, children, className = '' }: { l: string; children: React.ReactNode; className?: string }) {
  return <div className={`space-y-1 ${className}`}><Label className="text-xs text-muted-foreground">{l}</Label>{children}</div>;
}

export function NotaDevolucao({ nota, onFechar }: { nota: NotaFiscal | null; onFechar: () => void }) {
  const qc = useQueryClient();
  const [dados, setDados] = useState<Dados | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [qtd, setQtd] = useState<Record<number, string>>({});
  const [d, setD] = useState<Dest | null>(null);
  const [comFrete, setComFrete] = useState(true);
  const [motivo, setMotivo] = useState(MOTIVOS[0]);
  const [detalhe, setDetalhe] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState<{ notaId: string; status: string; numero?: number | null; motivo?: string | null } | null>(null);

  useEffect(() => {
    if (!nota) return;
    setDados(null); setErro(null); setQtd({}); setD(null); setResultado(null); setDetalhe(''); setComFrete(true);
    chamarFiscal<Dados>({ acao: 'devolucao_dados', nota_id: nota.id })
      .then((r) => {
        setDados(r);
        setD({ ...r.destinatario, documento: fmtCpf(r.destinatario.documento) });
        // Já sugere devolver tudo o que falta
        setQtd(Object.fromEntries(r.itens.map((i) => [i.n_item, String(Math.max(0, i.quantidade - i.ja_devolvido)).replace('.', ',')])));
        setMotivo(r.dias != null && r.dias <= 7 && nota.origem === 'site' ? MOTIVOS[0] : MOTIVOS[1]);
      })
      .catch((e) => setErro((e as Error).message));
  }, [nota]);

  // Depois de enviar: pergunta à SEFAZ (pela Spedy) até sair o resultado
  useEffect(() => {
    if (!resultado || resultado.status !== 'processando') return;
    let n = 0;
    const t = setInterval(async () => {
      n += 1;
      try {
        const r = await chamarFiscal<{ status: string; numero?: number | null; motivo?: string | null }>({ acao: 'atualizar', nota_id: resultado.notaId });
        if (r.status !== 'processando' || n >= 24) {
          clearInterval(t);
          setResultado((x) => (x ? { ...x, ...r } : x));
          qc.invalidateQueries({ queryKey: ['notas-fiscais'] });
        }
      } catch { if (n >= 24) clearInterval(t); }
    }, 5000);
    return () => clearInterval(t);
  }, [resultado, qc]);

  const escolhidos = useMemo(() => (dados?.itens ?? []).map((i) => ({ i, q: num(qtd[i.n_item] ?? '0') })).filter((x) => x.q > 0), [dados, qtd]);
  const total = escolhidos.reduce((s, { i, q }) => s + q * i.valor_unitario + (comFrete ? q * i.frete_unitario : 0), 0);
  const set = (c: keyof Dest, v: string) => setD((x) => (x ? { ...x, [c]: v } : x));

  const emitir = async () => {
    if (!dados || !d || !nota) return;
    if (!escolhidos.length) { toast.error('Escolha pelo menos um item e a quantidade que voltou.'); return; }
    if (motivo === 'Outro' && detalhe.trim().length < 5) { toast.error('Escreva o motivo da devolução.'); return; }
    const passou = escolhidos.find(({ i, q }) => q > i.quantidade - i.ja_devolvido + 0.00005);
    if (passou) { toast.error(`${passou.i.descricao}: só dá para devolver ${passou.i.quantidade - passou.i.ja_devolvido}.`); return; }
    setEnviando(true);
    try {
      const r = await chamarFiscal<{ nota_id: string; status: string; numero?: number | null; motivo?: string | null }>({
        acao: 'emitir_devolucao', nota_id: nota.id,
        itens: escolhidos.map(({ i, q }) => ({ n_item: i.n_item, quantidade: q })),
        destinatario: {
          documento: dig(d.documento), nome: d.nome.trim(), logradouro: d.logradouro.trim(), numero: d.numero.trim() || 'S/N',
          complemento: d.complemento.trim() || null, bairro: d.bairro.trim(), cep: dig(d.cep), cidade: d.cidade.trim(), uf: d.uf.trim().toUpperCase(),
          email: d.email.trim() || null, telefone: dig(d.telefone) || null,
        },
        com_frete: dados.tem_frete && comFrete,
        motivo: motivo === 'Outro' ? detalhe.trim() : detalhe.trim() ? `${motivo} - ${detalhe.trim()}` : motivo,
      });
      setResultado({ notaId: r.nota_id, status: r.status, numero: r.numero, motivo: r.motivo });
      qc.invalidateQueries({ queryKey: ['notas-fiscais'] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setEnviando(false);
    }
  };

  const nomeOrig = nota?.modelo === 'nfe' ? 'NF-e' : 'NFC-e';
  return (
    <Dialog open={!!nota} onOpenChange={(o) => { if (!o) onFechar(); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader><DialogTitle>Nota de devolução · {nomeOrig} nº {nota?.numero ?? ''}</DialogTitle></DialogHeader>
        {erro ? (
          <p className="rounded-lg bg-red-500/10 p-3 text-sm text-red-500">{erro}</p>
        ) : !dados || !d ? (
          <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : resultado ? (
          <div className="space-y-3 text-sm">
            {resultado.status === 'autorizada' ? (
              <p className="rounded-lg bg-emerald-500/10 p-3 text-emerald-600">NF-e de devolução nº {resultado.numero ?? ''} autorizada. Ela aparece na lista de notas (PDF e XML).</p>
            ) : resultado.status === 'processando' ? (
              <p className="flex items-center gap-2 rounded-lg bg-amber-500/10 p-3 text-amber-600"><Loader2 className="h-4 w-4 animate-spin" /> Esperando a SEFAZ autorizar. A tela atualiza sozinha.</p>
            ) : (
              <p className="rounded-lg bg-red-500/10 p-3 text-red-500">A SEFAZ recusou: {resultado.motivo ?? 'veja o motivo na lista de notas'}. Corrija e emita de novo (o número da nota é reaproveitado).</p>
            )}
            <p className="rounded-lg border p-3 text-xs text-muted-foreground">
              Lembrete: a nota não mexe no estoque nem no caixa. Se ainda não fez, abra a venda no Balcão e use <b>Devolver item</b> (o produto volta ao estoque e o valor sai do caixa).
            </p>
            <Button className="w-full" variant="outline" onClick={onFechar}>Fechar</Button>
          </div>
        ) : !dados.regime_ok ? (
          <p className="rounded-lg bg-amber-500/10 p-3 text-sm text-amber-600">Nota de devolução no regime normal (Lucro Presumido/Real) ainda não é emitida pelo sistema. Fale com o suporte.</p>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Venda de {dados.nota.emitida_em ? new Date(dados.nota.emitida_em).toLocaleDateString('pt-BR') : '—'}{dados.dias != null ? ` (há ${dados.dias} ${dados.dias === 1 ? 'dia' : 'dias'})` : ''}.
              A loja emite uma NF-e de entrada que referencia esta nota, com os mesmos valores e impostos da venda.
              {dados.devolucoes > 0 && <b> Esta nota já tem {dados.devolucoes} devolução(ões): o que já voltou aparece abaixo.</b>}
            </p>

            <div className="space-y-1.5 rounded-lg border p-2.5">
              <p className="text-sm font-medium">Itens que voltaram</p>
              {dados.itens.map((i) => {
                const resta = Math.round((i.quantidade - i.ja_devolvido) * 10000) / 10000;
                return (
                  <div key={i.n_item} className="grid grid-cols-[1fr_90px] items-center gap-2 text-sm">
                    <div className="min-w-0">
                      <p className="truncate">{i.descricao}</p>
                      <p className="text-[11px] text-muted-foreground">
                        Vendido {String(i.quantidade).replace('.', ',')} {i.unidade} · {brl(i.valor_unitario)} cada{i.ja_devolvido > 0 ? ` · já devolvido ${String(i.ja_devolvido).replace('.', ',')}` : ''}
                      </p>
                    </div>
                    <Input inputMode="decimal" disabled={resta <= 0} value={qtd[i.n_item] ?? ''} placeholder="0"
                      onChange={(e) => setQtd((x) => ({ ...x, [i.n_item]: e.target.value.replace(/[^\d.,]/g, '') }))} />
                  </div>
                );
              })}
              {dados.tem_frete && (
                <label className="flex items-center gap-2 pt-1 text-xs">
                  <input type="checkbox" checked={comFrete} onChange={(e) => setComFrete(e.target.checked)} /> Devolver também o frete da venda (no arrependimento o cliente recebe tudo de volta)
                </label>
              )}
              <p className="pt-1 text-sm">Valor da nota de devolução: <b>{brl(Math.round(total * 100) / 100)}</b></p>
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Motivo</Label>
              <select value={motivo} onChange={(e) => setMotivo(e.target.value)} className="h-10 w-full rounded-md border bg-background px-3 text-sm">
                {MOTIVOS.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <Input value={detalhe} onChange={(e) => setDetalhe(e.target.value)} placeholder={motivo === 'Outro' ? 'Escreva o motivo (vai na nota)' : 'Detalhe (opcional, vai na nota)'} />
            </div>

            <div className="space-y-2 rounded-lg border p-2.5">
              <p className="text-sm font-medium">Quem devolveu</p>
              <p className="text-[11px] text-muted-foreground">A nota de entrada precisa do CPF e do endereço do cliente{dados.nota.modelo === 'nfce' ? ' (o cupom não tinha). Veio do pedido ou do cadastro, quando havia' : ''}. Confira.</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <C l="CPF (ou CNPJ)"><Input inputMode="numeric" value={d.documento} onChange={(e) => set('documento', e.target.value)} onBlur={() => set('documento', fmtCpf(d.documento))} /></C>
                <C l="Nome"><Input value={d.nome} onChange={(e) => set('nome', e.target.value)} /></C>
                <C l="CEP"><Input inputMode="numeric" value={d.cep} onChange={(e) => set('cep', e.target.value)} /></C>
                <C l="Rua"><Input value={d.logradouro} onChange={(e) => set('logradouro', e.target.value)} /></C>
                <C l="Número"><Input value={d.numero} onChange={(e) => set('numero', e.target.value)} /></C>
                <C l="Complemento"><Input value={d.complemento} onChange={(e) => set('complemento', e.target.value)} /></C>
                <C l="Bairro"><Input value={d.bairro} onChange={(e) => set('bairro', e.target.value)} /></C>
                <div className="grid grid-cols-[1fr_70px] gap-2">
                  <C l="Cidade"><Input value={d.cidade} onChange={(e) => set('cidade', e.target.value)} /></C>
                  <C l="UF"><Input maxLength={2} value={d.uf} onChange={(e) => set('uf', e.target.value.toUpperCase())} /></C>
                </div>
              </div>
            </div>

            <p className="text-[11px] text-muted-foreground">
              A nota não mexe no estoque nem no caixa: para isso use <b>Devolver item</b> na venda do Balcão.
            </p>
            <Button className="w-full gap-1.5" disabled={enviando || !escolhidos.length} onClick={emitir}>
              {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />} Emitir nota de devolução
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
