// Entrega por bairro: cada bairro com a sua regra (taxa fixa / taxa com grátis acima de X /
// grátis a partir de X e abaixo não entrega / não entrega). Vale para o Balcão (botão "Taxa de entrega")
// e para o site (calculado no banco pelo bairro do endereço do cliente).
// Fica em Configurações › Loja, só para o dono. Qualquer loja, com ou sem site.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Loader2, MapPin, Pencil, Trash2, Plus, Search } from 'lucide-react';
import { toast } from 'sonner';
import { useBairros, useSalvarBairro, useAdicionarBairros, useExcluirBairro } from '@/hooks/useBairros';
import { NOME_REGRA, resumoRegra, acharBairro, bairroDoCep, type Bairro, type RegraBairro } from '@/lib/entregaBairro';
import { confirmar } from '@/components/v2/Confirmacao';

const numero = (v: string) => {
  const t = v.trim().replace(/\./g, '').replace(',', '.');
  return t === '' ? null : Number(t);
};
const texto = (v: number | null | undefined) => (v == null ? '' : String(v).replace('.', ','));
const usaLimite = (r: RegraBairro) => r === 'taxa_gratis' || r === 'minimo_gratis';
const usaTaxa = (r: RegraBairro) => r === 'taxa' || r === 'taxa_gratis';

type Edicao = { regra: RegraBairro; taxa: string; limite: string };

/** Valida e converte; devolve mensagem de erro ou os números. */
function lerRegra(e: Edicao): { erro: string } | { taxa: number; valor_limite: number | null } {
  const taxa = usaTaxa(e.regra) ? numero(e.taxa) : 0;
  const limite = usaLimite(e.regra) ? numero(e.limite) : null;
  if (usaTaxa(e.regra) && (taxa == null || Number.isNaN(taxa) || taxa < 0)) return { erro: 'Informe a taxa (ex.: 5,00).' };
  if (usaLimite(e.regra) && (limite == null || Number.isNaN(limite) || limite <= 0)) return { erro: 'Informe o valor de compra (ex.: 80,00).' };
  return { taxa: taxa ?? 0, valor_limite: limite };
}

function CamposRegra({ e, set }: { e: Edicao; set: (e: Edicao) => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      <div>
        <Label className="text-xs">Regra</Label>
        <select
          value={e.regra}
          onChange={(ev) => set({ ...e, regra: ev.target.value as RegraBairro })}
          className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
        >
          {(Object.keys(NOME_REGRA) as RegraBairro[]).map((r) => <option key={r} value={r}>{NOME_REGRA[r]}</option>)}
        </select>
      </div>
      {usaTaxa(e.regra) && (
        <div>
          <Label className="text-xs">Taxa (R$)</Label>
          <Input inputMode="decimal" value={e.taxa} onChange={(ev) => set({ ...e, taxa: ev.target.value })} placeholder="5,00" />
        </div>
      )}
      {usaLimite(e.regra) && (
        <div>
          <Label className="text-xs">{e.regra === 'taxa_gratis' ? 'Grátis a partir de (R$)' : 'Compra mínima (R$)'}</Label>
          <Input inputMode="decimal" value={e.limite} onChange={(ev) => set({ ...e, limite: ev.target.value })} placeholder="80,00" />
        </div>
      )}
    </div>
  );
}

function LinhaBairro({ b }: { b: Bairro }) {
  const salvar = useSalvarBairro();
  const excluir = useExcluirBairro();
  const [ed, setEd] = useState<Edicao | null>(null);

  const gravar = () => {
    if (!ed) return;
    const r = lerRegra(ed);
    if ('erro' in r) { toast.error(r.erro); return; }
    salvar.mutate({ id: b.id, nome: b.nome, regra: ed.regra, ...r }, {
      onSuccess: () => { setEd(null); toast.success(`${b.nome} salvo`); },
      onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui salvar'),
    });
  };

  const apagar = async () => {
    if (!(await confirmar({ titulo: `Tirar ${b.nome} da lista?`, verbo: 'Tirar', perigo: true }))) return;
    excluir.mutate(b.id, { onError: () => toast.error('Não consegui tirar o bairro') });
  };

  return (
    <li className="rounded-md border border-border p-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{b.nome}</p>
          <p className={`text-xs ${b.regra === 'nao_entrega' ? 'text-red-400' : 'text-muted-foreground'}`}>{resumoRegra(b)}</p>
        </div>
        {!ed && (
          <div className="flex shrink-0 gap-1">
            <Button size="icon" variant="ghost" className="h-8 w-8" title="Editar"
              onClick={() => setEd({ regra: b.regra, taxa: texto(b.taxa), limite: texto(b.valor_limite) })}>
              <Pencil className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" className="h-8 w-8 text-red-400" title="Tirar da lista" onClick={apagar}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>
      {ed && (
        <div className="mt-2 space-y-2">
          <CamposRegra e={ed} set={setEd} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEd(null)}>Cancelar</Button>
            <Button size="sm" disabled={salvar.isPending} onClick={gravar}>Salvar</Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** O dono digita um CEP e vê o bairro que os Correios devolvem e a regra que vai valer (o site faz igual). */
function TestarCep({ bairros }: { bairros: Bairro[] }) {
  const [cep, setCep] = useState('');
  const [buscando, setBuscando] = useState(false);
  const [res, setRes] = useState<string | null>(null);

  const testar = async () => {
    const d = cep.replace(/\D/g, '');
    if (d.length !== 8) { setRes('Digite um CEP com 8 números.'); return; }
    setBuscando(true);
    const r = await bairroDoCep(d);
    setBuscando(false);
    if (!r) { setRes('CEP não encontrado nos Correios. No site, ele cai na regra de bairro fora da lista.'); return; }
    if (!r.bairro) { setRes(`${r.cidade}: CEP geral, sem bairro. No site, cai na regra de bairro fora da lista.`); return; }
    const b = acharBairro(bairros, r.bairro);
    setRes(b
      ? `${r.rua ? r.rua + ' · ' : ''}${r.bairro} → ${b.nome}: ${resumoRegra(b)}`
      : `${r.rua ? r.rua + ' · ' : ''}${r.bairro} → não está na lista (vale a regra de fora da lista). Use o nome "${r.bairro}" para cadastrar.`);
  };

  return (
    <div className="space-y-1.5 rounded-md bg-muted/30 p-2">
      <Label className="text-xs">Testar um CEP (confere se o bairro do cliente bate com a lista)</Label>
      <div className="flex gap-2">
        <Input inputMode="numeric" value={cep} onChange={(e) => setCep(e.target.value)} placeholder="48603-500"
          onKeyDown={(e) => e.key === 'Enter' && testar()} />
        <Button size="sm" variant="outline" className="gap-1" disabled={buscando} onClick={testar}>
          {buscando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Testar
        </Button>
      </div>
      {res && <p className="text-xs">{res}</p>}
    </div>
  );
}

export function EntregaBairros() {
  const { data: bairros, isLoading } = useBairros();
  const adicionar = useAdicionarBairros();
  const [nomes, setNomes] = useState('');
  const [nova, setNova] = useState<Edicao>({ regra: 'taxa', taxa: '', limite: '' });
  const [busca, setBusca] = useState('');

  const incluir = () => {
    const lista = [...new Set(nomes.split(/\r?\n|;/).map((n) => n.replace(/^\s*\d+[.)-]\s*/, '').trim()).filter(Boolean))];
    if (!lista.length) { toast.error('Escreva ao menos um bairro (um por linha).'); return; }
    if (lista.some((n) => n.length > 80)) { toast.error('Nome de bairro muito longo.'); return; }
    const r = lerRegra(nova);
    if ('erro' in r) { toast.error(r.erro); return; }
    adicionar.mutate({ nomes: lista, regra: nova.regra, ...r }, {
      onSuccess: (n) => {
        setNomes('');
        toast.success(n === lista.length ? `${n} bairro(s) adicionado(s)` : `${n} adicionado(s); ${lista.length - n} já estava(m) na lista`);
      },
      onError: (e) => toast.error(e instanceof Error ? e.message : 'Não consegui adicionar'),
    });
  };

  const filtrados = (bairros ?? []).filter((b) => b.nome.toLowerCase().includes(busca.trim().toLowerCase()));

  return (
    <section className="space-y-3 rounded-lg border border-border p-3">
      <div>
        <h3 className="flex items-center gap-2 text-base font-semibold"><MapPin className="h-4 w-4" /> Entrega por bairro</h3>
        <p className="text-xs text-muted-foreground">
          Valor da entrega em cada bairro. Usado no Balcão (botão "Taxa de entrega") e no site, se a loja tiver.
          Bairro fora da lista: no site vale a taxa de "Entrega na cidade"; no Balcão você digita o valor.
        </p>
      </div>

      <div className="space-y-2 rounded-md bg-muted/30 p-2">
        <Label className="text-xs">Adicionar bairros (um por linha; todos entram com a regra abaixo e depois dá para mudar um a um)</Label>
        <Textarea rows={3} value={nomes} onChange={(e) => setNomes(e.target.value)} placeholder={'Centro\nSão Vicente\nTancredo Neves I'} />
        <CamposRegra e={nova} set={setNova} />
        <Button size="sm" className="gap-1" disabled={adicionar.isPending} onClick={incluir}>
          {adicionar.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Adicionar
        </Button>
      </div>

      <TestarCep bairros={bairros ?? []} />

      {isLoading ? (
        <div className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin" /></div>
      ) : !bairros?.length ? (
        <p className="text-sm text-muted-foreground">Nenhum bairro ainda. Sem lista, o site usa a taxa única de "Entrega na cidade".</p>
      ) : (
        <>
          {bairros.length > 8 && <Input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Procurar bairro" />}
          <ul className="space-y-1.5">{filtrados.map((b) => <LinhaBairro key={b.id} b={b} />)}</ul>
        </>
      )}
    </section>
  );
}
