import { lerMarcas, repAtende } from '@/lib/marcasRep';
import { confirmar } from '@/components/v2/Confirmacao';
import { usePlanFeatures } from '@/hooks/usePlanFeatures';
import { useIasDaLoja } from '@/hooks/useIasDaLoja';
import { useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Plus, Trash2, Pencil, ChevronDown, ChevronUp, MessageCircle, Search, Check, X, Sparkles,
  Loader2, Paperclip, ShoppingCart, BookOpen, Truck, AlertTriangle, Undo2,
} from 'lucide-react';
import { toast } from 'sonner';
import { matchesSearch, normalizeSearch } from '@/lib/textSearch';
import { FormPrecoManual } from '@/components/cotacao/FormPrecoManual';
import { useEncomendas } from '@/hooks/useEncomendas';
import {
  useCotacao, brl, diasAtras, resumoEntrega, enviarWhats, mensagemCotacao, mensagemLink, urlLink, linksInternet, ordenarOpcoes,
  type CotacaoItem, type CotacaoPreco, type Representante, type Situacao,
} from '@/hooks/useCotacao';

type Cot = ReturnType<typeof useCotacao>;

const SITUACAO: Record<Situacao, { label: string; cls: string }> = {
  cotado: { label: 'Tem', cls: 'bg-green-500/15 text-green-600 border-green-500/30' },
  duvida: { label: 'Dúvida', cls: 'bg-yellow-500/15 text-yellow-600 border-yellow-500/30' },
  nao_tem: { label: 'Não tem', cls: 'bg-muted text-muted-foreground border-border' },
  nao_serve: { label: 'Não serve', cls: 'bg-red-500/15 text-red-600 border-red-500/30' },
};

const PRECO_POR: Record<string, string> = { par: ' o par', kit: ' o kit', unidade: '', nao_informado: '' };

/** Marca da peça: a digitada; se for do estoque, a do produto */
function marcaDoItem(item: CotacaoItem, cot: Cot): string | null {
  return item.marca?.trim() || (item.produto_id ? cot.estoque[item.produto_id]?.marca ?? null : null) || null;
}

function nomeFonte(p: CotacaoPreco, reps: Representante[]) {
  if (p.fonte === 'internet') return `Internet${p.loja_internet ? ` · ${p.loja_internet}` : ''}`;
  return reps.find((r) => r.id === p.representante_id)?.nome ?? 'Representante';
}

export default function CotacaoPage() {
  const cot = useCotacao();
  const [aba, setAba] = useState('faltas');
  const { encomendas } = useEncomendas();
  const segurados = new Set(encomendas
    .filter((e) => e.cotacao_item_id && (e.status === 'aguardando_cotacao' || e.status === 'cliente_avisado'))
    .map((e) => e.cotacao_item_id as string));
  const aEnviar = cot.itens.filter((i) => i.status === 'pendente' && i.pedido_preco_id && !segurados.has(i.id)).length;
  const aCaminho = cot.itens.filter((i) => i.status === 'pedido').length;
  const [verIA, setVerIA] = useState(false);
  // Ler resposta com IA só em plano com IA (Premium/Enterprise) e com a IA ligada em Configurações › IAs.
  // Os outros usam link e preço manual.
  const iaCotacaoLigada = useIasDaLoja().ligada('cotacao');
  const temIA = usePlanFeatures().canAccess('ia-atendimento') && iaCotacaoLigada;

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Cotação de Peças</h2>
      <Tabs value={aba} onValueChange={setAba}>
        <TabsList className="w-full flex flex-wrap h-auto gap-1">
          <TabsTrigger value="faltas">1. Faltas</TabsTrigger>
          <TabsTrigger value="pedir">2. Pedir preço</TabsTrigger>
          <TabsTrigger value="pedidos">3. Fazer pedido{aEnviar ? ` (${aEnviar})` : ''}</TabsTrigger>
          <TabsTrigger value="caminho">4. A caminho{aCaminho ? ` (${aCaminho})` : ''}</TabsTrigger>
          <TabsTrigger value="reps">Representantes</TabsTrigger>
        </TabsList>
        <TabsContent value="faltas"><AbaFaltas cot={cot} /></TabsContent>
        {/* forceMount: não perde o que foi preenchido (resposta/arquivo) ao trocar de aba */}
        <TabsContent value="pedir" forceMount className="data-[state=inactive]:hidden">
          <AbaPedir cot={cot} />
          {temIA && <Card className="mt-4">
            <CardContent className="p-3 space-y-2">
              <button type="button" className="w-full text-left text-sm flex items-center justify-between" onClick={() => setVerIA((v) => !v)}>
                <span>📷 O representante respondeu por <b>foto, PDF ou texto</b> no WhatsApp? Ler com IA</span>
                {verIA ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
              {verIA && <AbaResposta cot={cot} irParaFaltas={() => setAba('faltas')} />}
            </CardContent>
          </Card>}
        </TabsContent>
        <TabsContent value="pedidos"><AbaPedidos cot={cot} /></TabsContent>
        <TabsContent value="caminho"><AbaACaminho cot={cot} /></TabsContent>
        <TabsContent value="reps"><AbaRepresentantes cot={cot} /></TabsContent>
      </Tabs>
    </div>
  );
}

// ------------------------------------------------------------------ Faltas

function AbaFaltas({ cot }: { cot: Cot }) {
  const [novo, setNovo] = useState('');
  const [novaMarca, setNovaMarca] = useState('');
  const [verPedidos, setVerPedidos] = useState(false);
  const [busca, setBusca] = useState('');
  const [doRep, setDoRep] = useState<string>('todos');
  const repFiltro = cot.representantes.find((r) => r.id === doRep) ?? null;
  const todosPendentes = cot.itens.filter((i) => i.status === 'pendente');
  const pendentes = todosPendentes.filter((i) => matchesSearch(busca, i.texto) && (!repFiltro || repAtende(repFiltro.marcas, marcaDoItem(i, cot))));
  const outros = cot.itens.filter((i) => (i.status === 'recebido' || i.status === 'cancelado') && matchesSearch(busca, i.texto)).reverse();

  const adicionar = () => {
    // Mesma peça com ou sem acento/maiúscula ("camara" = "Câmara") não entra duas vezes
    const jaTem = new Set(todosPendentes.map((i) => normalizeSearch(i.texto).replace(/\s+/g, ' ')));
    const vistos = new Set<string>();
    const novas: string[] = [];
    const repetidas: string[] = [];
    for (const l of novo.split('\n').map((x) => x.trim()).filter(Boolean)) {
      const k = normalizeSearch(l).replace(/\s+/g, ' ');
      if (jaTem.has(k) || vistos.has(k)) repetidas.push(l);
      else { vistos.add(k); novas.push(l); }
    }
    if (repetidas.length) toast.warning(`Já estava na lista: ${repetidas.join(', ')}`);
    if (!novas.length) return setNovo('');
    cot.adicionarItens.mutate(novas.map((texto) => ({ texto, quantidade: 1, marca: novaMarca.trim() || null })), { onSuccess: () => { setNovo(''); setNovaMarca(''); } });
  };

  return (
    <div className="space-y-4 mt-3">
      <Card>
        <CardContent className="p-4 space-y-2">
          <Label>Adicionar peças que faltam (uma por linha, do jeito que vocês anotam)</Label>
          <Textarea rows={3} value={novo} onChange={(e) => setNovo(e.target.value)}
            placeholder={'Relacao pop 110\ncabo acelerador A 150 2015'} />
          <Input value={novaMarca} onChange={(e) => setNovaMarca(e.target.value)} placeholder="Marca (opcional, vale para as linhas acima). Ex.: Vonnixx" />
          <Button size="sm" onClick={adicionar} disabled={!novo.trim() || cot.adicionarItens.isPending}>
            <Plus className="h-4 w-4 mr-1" /> Adicionar
          </Button>
        </CardContent>
      </Card>

      {cot.representantes.some((r) => (r.marcas ?? []).length > 0) && todosPendentes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Ver faltas de:</span>
          <Select value={doRep} onValueChange={setDoRep}>
            <SelectTrigger className="h-8 w-56"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Todos os representantes</SelectItem>
              {cot.representantes.filter((r) => r.ativo).map((r) => <SelectItem key={r.id} value={r.id}>{r.nome}</SelectItem>)}
            </SelectContent>
          </Select>
          {repFiltro && <span className="text-xs text-muted-foreground">{(repFiltro.marcas ?? []).length ? `Marcas: ${(repFiltro.marcas ?? []).join(', ')} (e as peças sem marca)` : 'Vende de tudo'}</span>}
        </div>
      )}
      {todosPendentes.length > 5 && (
        <div className="relative">
          <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar peça (com ou sem acento)" />
        </div>
      )}
      {cot.carregando && <p className="text-sm text-muted-foreground">Carregando...</p>}
      {!cot.carregando && todosPendentes.length === 0 && (
        <p className="text-sm text-muted-foreground">Nenhuma peça em falta. Adicione acima.</p>
      )}
      {!cot.carregando && todosPendentes.length > 0 && pendentes.length === 0 && (
        <p className="text-sm text-muted-foreground">Nenhuma peça encontrada pra "{busca}".</p>
      )}
      {pendentes.map((item) => <ItemFalta key={item.id} item={item} cot={cot} />)}

      {outros.length > 0 && (
        <div className="pt-2">
          <Button variant="ghost" size="sm" onClick={() => setVerPedidos((v) => !v)}>
            {verPedidos ? <ChevronUp className="h-4 w-4 mr-1" /> : <ChevronDown className="h-4 w-4 mr-1" />}
            Histórico: chegaram / não precisou ({outros.length})
          </Button>
          {verPedidos && outros.map((item) => {
            const escolhido = cot.precos.find((p) => p.id === item.pedido_preco_id);
            return (
              <div key={item.id} className="flex items-center justify-between gap-2 py-2 border-b text-sm">
                <div>
                  <span className={item.status === 'cancelado' ? 'line-through text-muted-foreground' : ''}>{item.texto}</span>
                  <span className="text-xs text-muted-foreground"> · {item.status === 'recebido' ? `chegou ${item.recebido_em ? diasAtras(item.recebido_em) : ''}` : 'não precisou'}</span>
                  {escolhido && (
                    <span className="text-muted-foreground"> · {nomeFonte(escolhido, cot.representantes)} {escolhido.marca ?? ''} {brl(escolhido.preco)}</span>
                  )}
                </div>
                {item.status === 'cancelado' && (
                  <Button variant="ghost" size="sm" title="Voltar pra lista de faltas"
                    onClick={() => cot.atualizarItem.mutate({ id: item.id, status: 'pendente', pedido_em: null, pedido_preco_id: null })}>
                    <Undo2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ItemFalta({ item, cot }: { item: CotacaoItem; cot: Cot }) {
  const [aberto, setAberto] = useState(false);
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState(item.texto);
  const [qtd, setQtd] = useState(String(item.quantidade));
  const [marca, setMarca] = useState(item.marca ?? '');
  const [internet, setInternet] = useState(false);
  const marcaPeca = marcaDoItem(item, cot);

  const opcoes = useMemo(() => ordenarOpcoes(cot.precos.filter((p) => p.item_id === item.id)), [cot.precos, item.id]);
  const melhor = opcoes.find((p) => p.situacao === 'cotado' && p.preco != null);
  const duvidas = opcoes.filter((p) => p.situacao === 'duvida').length;
  const escolhido = opcoes.find((p) => p.id === item.pedido_preco_id);
  const links = linksInternet(item.texto);

  const salvar = () => {
    const q = Number(qtd.replace(',', '.'));
    if (!texto.trim() || !(q > 0)) return toast.error('Preencha o texto e a quantidade');
    cot.atualizarItem.mutate({ id: item.id, texto: texto.trim(), quantidade: q, marca: marca.trim() || null }, { onSuccess: () => setEditando(false) });
  };

  return (
    <Card className={escolhido ? 'border-primary/40' : ''}>
      <CardContent className="p-3 space-y-2">
        {editando ? (
          <div className="flex gap-2 items-center">
            <Input value={texto} onChange={(e) => setTexto(e.target.value)} />
            <Input className="w-20" value={qtd} onChange={(e) => setQtd(e.target.value)} title="Quantidade" />
            <Input className="w-32" value={marca} onChange={(e) => setMarca(e.target.value)} placeholder={marcaPeca && !item.marca ? marcaPeca : 'Marca'} title="Marca" />
            <Button size="icon" variant="ghost" onClick={salvar}><Check className="h-4 w-4" /></Button>
            <Button size="icon" variant="ghost" onClick={() => setEditando(false)}><X className="h-4 w-4" /></Button>
          </div>
        ) : (
          <button className="w-full text-left flex items-start justify-between gap-2" onClick={() => setAberto((v) => !v)}>
            <div className="min-w-0">
              <p className="font-medium">
                {item.texto}
                {Number(item.quantidade) !== 1 && <span className="text-muted-foreground"> · Qtd: {Number(item.quantidade)}</span>}
                {marcaPeca && <span className="ml-2 inline-block rounded border px-1.5 text-[10px] font-normal text-muted-foreground align-middle">{marcaPeca}</span>}
              </p>
              {item.observacao && !(item.produto_id && item.observacao.startsWith('Estoque:')) && (
                <p className="text-xs text-primary">{item.observacao}</p>
              )}
              {item.produto_id && cot.estoque[item.produto_id] && (
                <p className="text-xs text-yellow-600">Estoque agora: tem {cot.estoque[item.produto_id].atual} · mínimo {cot.estoque[item.produto_id].minimo}</p>
              )}
              <div className="flex flex-wrap gap-2 mt-1 text-xs text-muted-foreground">
                {escolhido
                  ? <span className="text-primary font-medium">Escolhido: {nomeFonte(escolhido, cot.representantes)} {escolhido.marca ?? ''} {brl(escolhido.preco)} · vá em "Fazer pedido"</span>
                  : melhor
                    ? <span>Melhor: <b className="text-foreground">{brl(melhor.preco)}</b> {nomeFonte(melhor, cot.representantes)}{melhor.marca ? ` · ${melhor.marca}` : ''}</span>
                    : <span>Sem preço ainda</span>}
                {opcoes.length > 0 && <span>· {opcoes.length} opç{opcoes.length > 1 ? 'ões' : 'ão'}</span>}
                {duvidas > 0 && <span className="text-yellow-600">· {duvidas} pra conferir</span>}
              </div>
            </div>
            {aberto ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}
          </button>
        )}

        {aberto && (
          <div className="space-y-3 pt-1">
            {opcoes.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma resposta ligada a esta peça ainda.</p>}
            {opcoes.map((p) => <OpcaoPreco key={p.id} p={p} item={item} cot={cot} escolhido={p.id === item.pedido_preco_id} />)}

            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" asChild>
                <a href={links.mercadoLivre} target="_blank" rel="noreferrer"><Search className="h-4 w-4 mr-1" /> Mercado Livre</a>
              </Button>
              <Button size="sm" variant="outline" asChild>
                <a href={links.shopee} target="_blank" rel="noreferrer"><Search className="h-4 w-4 mr-1" /> Shopee</a>
              </Button>
              <Button size="sm" variant="outline" onClick={() => setInternet((v) => !v)}>
                <Plus className="h-4 w-4 mr-1" /> Adicionar preço (telefone, internet...)
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setTexto(item.texto); setQtd(String(item.quantidade)); setMarca(item.marca ?? ''); setEditando(true); }}>
                <Pencil className="h-4 w-4 mr-1" /> Editar
              </Button>
              <Button size="sm" variant="ghost" onClick={() => cot.atualizarItem.mutate({ id: item.id, status: 'cancelado' })}>
                <X className="h-4 w-4 mr-1" /> Não precisa mais
              </Button>
              <Button size="sm" variant="ghost" className="text-destructive"
                onClick={async () => { if (await confirmar({ titulo: `Excluir "${item.texto}"?`, descricao: 'Os preços dessa peça também saem.', verbo: 'Excluir', perigo: true })) cot.excluirItem.mutate(item.id); }}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
            {internet && <FormPrecoManual itemId={item.id} cot={cot} onFim={() => setInternet(false)} />}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function OpcaoPreco({ p, item, cot, escolhido }: { p: CotacaoPreco; item: CotacaoItem; cot: Cot; escolhido: boolean }) {
  const s = SITUACAO[p.situacao];
  const velho = Date.now() - new Date(p.created_at).getTime() > 30 * 86_400_000;
  const fonte = nomeFonte(p, cot.representantes);
  const prazo = cot.respostas.find((r) => r.id === p.resposta_id)?.prazo_entrega ?? null;

  const confirmar = () => {
    cot.atualizarPreco.mutate({ id: p.id, situacao: 'cotado', confirmado: true });
    if (p.texto_original && p.fonte === 'representante') {
      // Tira a marca do fim ("... - VAZ") pra regra valer pra qualquer marca
      let desc = p.texto_original.slice(0, 200).trim();
      if (p.marca) {
        const m = p.marca.trim().toLowerCase();
        const sufixo = desc.toLowerCase().lastIndexOf(m);
        if (sufixo > 0 && sufixo + m.length >= desc.length - 1) desc = desc.slice(0, sufixo).replace(/[\s\-–·|,]+$/, '');
      }
      cot.adicionarRegra.mutate(`"${desc}" (de qualquer marca) é a peça que a loja chama de "${item.texto}".`);
    }
  };

  return (
    <div className={`rounded-md border p-2 text-sm space-y-1 ${escolhido ? 'border-primary bg-primary/5' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{fonte}</span>
        <span className={`text-xs px-2 py-0.5 rounded-full border ${s.cls}`}>{s.label}</span>
        {p.marca && <span>{p.marca}</span>}
        {p.preco != null && <b>{brl(p.preco)}{PRECO_POR[p.preco_por]}</b>}
        {p.frete != null && <span className="text-muted-foreground">+ frete {brl(p.frete)}</span>}
        {prazo && <span className="text-xs text-muted-foreground">Prazo: {prazo}</span>}
        <span className={`text-xs ${velho ? 'text-red-600 font-medium' : 'text-muted-foreground'}`}>
          {diasAtras(p.created_at)}{velho ? ' (preço antigo)' : ''}
        </span>
      </div>
      {p.texto_original && <p className="text-xs text-muted-foreground">"{p.texto_original}"</p>}
      {p.motivo && (p.situacao !== 'cotado' || !p.texto_original) && <p className="text-xs">{p.motivo}</p>}
      {p.link && <a className="text-xs underline" href={p.link} target="_blank" rel="noreferrer">ver anúncio</a>}
      <div className="flex flex-wrap gap-2 pt-1">
        {p.situacao === 'duvida' && (
          <>
            <Button size="sm" variant="outline" onClick={confirmar}><Check className="h-4 w-4 mr-1" /> É essa (ensinar a IA)</Button>
            <Button size="sm" variant="outline" onClick={() => cot.atualizarPreco.mutate({ id: p.id, situacao: 'nao_serve' })}>
              <X className="h-4 w-4 mr-1" /> Não serve
            </Button>
          </>
        )}
        {p.situacao === 'cotado' && !escolhido && (
          <Button size="sm" onClick={() => cot.atualizarItem.mutate({ id: item.id, pedido_preco_id: p.id })}>
            <ShoppingCart className="h-4 w-4 mr-1" /> Escolher essa
          </Button>
        )}
        {escolhido && (
          <Button size="sm" variant="ghost" onClick={() => cot.atualizarItem.mutate({ id: item.id, pedido_preco_id: null })}>
            <Undo2 className="h-4 w-4 mr-1" /> Desfazer escolha
          </Button>
        )}
        {!p.resposta_id && ( // digitado à mão (telefone ou internet): dá pra apagar
          <Button size="sm" variant="ghost" className="text-destructive" onClick={() => cot.excluirPreco.mutate(p.id)}>
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Pedir preço

function AbaPedir({ cot }: { cot: Cot }) {
  const pendentes = cot.itens.filter((i) => i.status === 'pendente' && !i.pedido_preco_id);
  const reps = [...cot.representantes.filter((r) => r.ativo)].sort((a, b) => (a.prazo_dias ?? 99) - (b.prazo_dias ?? 99));
  const [desmarcados, setDesmarcados] = useState<Set<string>>(new Set());
  const selecionados = pendentes.filter((i) => !desmarcados.has(i.id));
  const mensagem = mensagemCotacao(selecionados);

  const [enviando, setEnviando] = useState<string | null>(null);

  // Cada representante recebe só as peças das marcas dele (e as sem marca)
  const doRep = (r: Representante) => selecionados.filter((i) => repAtende(r.marcas, marcaDoItem(i, cot)));

  const enviarLink = async (r: Representante) => {
    setEnviando(r.id);
    try {
      const link = await cot.criarLink.mutateAsync({ representante_id: r.id, itens: doRep(r).map((i) => i.id) });
      await enviarWhats(r.whatsapp, mensagemLink(urlLink(link.token)));
    } catch {
      // erro já mostrado
    } finally {
      setEnviando(null);
    }
  };

  const toggle = (set: Set<string>, id: string, fn: (s: Set<string>) => void) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id); else n.add(id);
    fn(n);
  };

  if (pendentes.length === 0) return <p className="text-sm text-muted-foreground mt-3">Nenhuma peça pendente pra cotar.</p>;

  return (
    <div className="space-y-4 mt-3">
      <Card>
        <CardContent className="p-4 space-y-2">
          <div className="flex items-center justify-between">
            <Label>Peças ({selecionados.length} de {pendentes.length})</Label>
            <Button size="sm" variant="ghost" onClick={() => setDesmarcados(new Set())}>Marcar todas</Button>
          </div>
          {pendentes.map((i) => (
            <label key={i.id} className="flex items-center gap-2 text-sm">
              <Checkbox checked={!desmarcados.has(i.id)}
                onCheckedChange={() => toggle(desmarcados, i.id, setDesmarcados)} />
              {i.texto}{Number(i.quantidade) !== 1 ? ` (${Number(i.quantidade)})` : ''}
              {marcaDoItem(i, cot) && <span className="text-xs text-muted-foreground">· {marcaDoItem(i, cot)}</span>}
            </label>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 space-y-3">
          <Label>Pra quem pedir? (mais rápido primeiro)</Label>
          {reps.length === 0 && <p className="text-sm text-muted-foreground">Cadastre os representantes na aba "Representantes".</p>}
          {reps.map((r) => {
            const ultimo = cot.links.find((l) => l.representante_id === r.id);
            const pecas = doRep(r);
            return (
              <div key={r.id} className="flex items-start justify-between gap-2 border-b pb-2 text-sm">
                <div>
                  <b>{r.nome}</b>
                  <span className="block text-xs text-muted-foreground">{resumoEntrega(r).join(' · ') || 'Entrega não cadastrada'}</span>
                  {(r.marcas ?? []).length > 0 && (
                    <span className="block text-xs text-muted-foreground">Marcas: {(r.marcas ?? []).join(', ')} · recebe {pecas.length} de {selecionados.length} peça(s)</span>
                  )}
                  {ultimo && (
                    <span className={`block text-xs ${ultimo.respondido_em ? 'text-green-600' : 'text-yellow-600'}`}>
                      {ultimo.respondido_em ? `✓ Respondeu ${diasAtras(ultimo.respondido_em)}` : `Link enviado ${diasAtras(ultimo.created_at)}, aguardando`}
                    </span>
                  )}
                </div>
                <div className="flex flex-col items-end gap-1">
                  <Button size="sm" disabled={!pecas.length || enviando !== null} onClick={() => enviarLink(r)}>
                    {enviando === r.id ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <MessageCircle className="h-4 w-4 mr-1" />} Enviar link ({pecas.length})
                  </Button>
                  <button className="text-xs underline text-muted-foreground" disabled={!pecas.length}
                    onClick={() => enviarWhats(r.whatsapp, mensagemCotacao(pecas))}>
                    ou só mensagem
                  </button>
                </div>
              </div>
            );
          })}
          <p className="text-xs text-muted-foreground">
            O representante abre o link, marca "tenho / não tenho / não trabalho" e o valor. A resposta aparece sozinha na aba Faltas.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ Colar resposta

async function arquivoParaBase64(file: File): Promise<{ nome: string; tipo: string; base64: string }> {
  // Foto: reduz pra no máx. 2000px em JPEG (fica leve e a IA lê igual)
  if (file.type.startsWith('image/') && file.type !== 'image/gif') {
    const bmp = await createImageBitmap(file);
    const escala = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * escala);
    canvas.height = Math.round(bmp.height * escala);
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return { nome: file.name, tipo: 'image/jpeg', base64: dataUrl.split(',')[1] };
  }
  const dataUrl: string = await new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = () => rej(new Error('Não consegui ler o arquivo'));
    r.readAsDataURL(file);
  });
  return { nome: file.name, tipo: file.type, base64: dataUrl.split(',')[1] };
}

function AbaResposta({ cot, irParaFaltas }: { cot: Cot; irParaFaltas: () => void }) {
  const [repId, setRepId] = useState<string>('');
  const [texto, setTexto] = useState('');
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [ultima, setUltima] = useState<string | null>(null);
  const pendentes = cot.itens.filter((i) => i.status === 'pendente');

  const ler = async () => {
    if (!texto.trim() && !arquivo) return toast.error('Cole o texto ou anexe a foto/PDF');
    if (arquivo && arquivo.size > 15 * 1024 * 1024) return toast.error('Arquivo muito grande');
    let arq = null;
    try {
      arq = arquivo ? await arquivoParaBase64(arquivo) : null;
    } catch (e) {
      return toast.error((e as Error).message);
    }
    if (arq && arq.base64.length > 9_500_000) return toast.error('Arquivo muito grande (máx. 7 MB)');
    cot.lerResposta.mutate(
      { representante_id: repId || null, texto: texto.trim(), arquivo: arq },
      {
        onSuccess: (r) => {
          setUltima(r.resposta_id);
          setTexto('');
          setArquivo(null);
          toast.success(`IA leu ${r.total} linha(s)${r.duvidas ? `, ${r.duvidas} pra conferir` : ''}${r.sem_item ? `, ${r.sem_item} sem item` : ''}`);
        },
      },
    );
  };

  const [verOutras, setVerOutras] = useState(false);
  const todasSoltas = cot.precos.filter((p) => !p.item_id && p.resposta_id && (ultima ? p.resposta_id === ultima : true));
  // Dúvida/cotado sem peça pede atenção; "não serve"/"não tem" sem peça (óleo, vela...) fica escondido
  const importantes = todasSoltas.filter((p) => p.situacao === 'duvida' || p.situacao === 'cotado');
  const outras = todasSoltas.filter((p) => p.situacao === 'nao_serve' || p.situacao === 'nao_tem');
  const soltas = [...importantes, ...(verOutras ? outras : [])].slice(0, 40);

  return (
    <div className="space-y-4 mt-3">
      <Card>
        <CardContent className="p-4 space-y-3">
          <div>
            <Label>Representante</Label>
            <Select value={repId} onValueChange={setRepId}>
              <SelectTrigger><SelectValue placeholder="Quem respondeu?" /></SelectTrigger>
              <SelectContent>
                {cot.representantes.map((r) => <SelectItem key={r.id} value={r.id}>{r.nome}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Resposta ou tabela do representante (cole o texto, ou anexe a foto/PDF abaixo)</Label>
            <Textarea rows={8} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="kit transmissao pop110 riffel 89,90..." />
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" asChild>
              <label className="cursor-pointer">
                <Paperclip className="h-4 w-4 mr-1" /> {arquivo ? 'Trocar arquivo' : 'Anexar foto ou PDF da tabela'}
                <input type="file" accept="image/*,application/pdf" className="hidden"
                  onChange={(e) => setArquivo(e.target.files?.[0] ?? null)} />
              </label>
            </Button>
            {arquivo && (
              <span className="text-xs text-muted-foreground flex items-center gap-1">
                {arquivo.name}
                <button onClick={() => setArquivo(null)}><X className="h-3 w-3" /></button>
              </span>
            )}
          </div>
          <Button onClick={ler} disabled={cot.lerResposta.isPending || pendentes.length === 0 || !repId} className="w-full">
            {cot.lerResposta.isPending
              ? <><Loader2 className="h-4 w-4 mr-1 animate-spin" /> A IA está lendo...</>
              : <><Sparkles className="h-4 w-4 mr-1" /> Ler com IA</>}
          </Button>
          {!repId && <p className="text-xs text-muted-foreground">Escolha o representante antes.</p>}
          {pendentes.length === 0 && <p className="text-xs text-muted-foreground">A lista de faltas está vazia.</p>}
        </CardContent>
      </Card>

      {ultima && (
        <Button variant="outline" className="w-full" onClick={irParaFaltas}>Ver a comparação na aba Faltas</Button>
      )}

      {outras.length > 0 && (
        <Button variant="ghost" size="sm" onClick={() => setVerOutras((v) => !v)}>
          {verOutras ? <ChevronUp className="h-4 w-4 mr-1" /> : <ChevronDown className="h-4 w-4 mr-1" />}
          {verOutras ? 'Esconder' : 'Ver'} {outras.length} peça(s) da resposta que não estão na lista
        </Button>
      )}

      {soltas.length > 0 && (
        <Card>
          <CardContent className="p-4 space-y-2">
            <Label className="flex items-center gap-1"><AlertTriangle className="h-4 w-4 text-yellow-600" /> Linhas que a IA não ligou a nenhuma peça</Label>
            {soltas.map((p) => (
              <div key={p.id} className="text-sm border-b pb-2 space-y-1">
                <p>"{p.texto_original}" {p.preco != null && <b>{brl(p.preco)}</b>} <span className="text-muted-foreground">· {nomeFonte(p, cot.representantes)}</span></p>
                {p.motivo && <p className="text-xs text-muted-foreground">{p.motivo}</p>}
                <div className="flex gap-2">
                  <Select onValueChange={(itemId) => cot.atualizarPreco.mutate({ id: p.id, item_id: itemId })}>
                    <SelectTrigger className="h-8"><SelectValue placeholder="É qual peça da lista?" /></SelectTrigger>
                    <SelectContent>
                      {pendentes.map((i) => <SelectItem key={i.id} value={i.id}>{i.texto}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button size="sm" variant="ghost" className="text-destructive" title="Descartar" onClick={() => cot.excluirPreco.mutate(p.id)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {cot.respostas.length > 0 && (
        <div className="space-y-1">
          <Label>Últimas respostas</Label>
          {cot.respostas.slice(0, 10).map((r) => (
            <div key={r.id} className="text-xs text-muted-foreground border-b py-1">
              <b className="text-foreground">{cot.representantes.find((x) => x.id === r.representante_id)?.nome ?? 'Sem representante'}</b>
              {' · '}{diasAtras(r.created_at)}
              {r.prazo_entrega && ` · prazo: ${r.prazo_entrega}`}
              {r.condicao_frete && ` · frete: ${r.condicao_frete}`}
              {r.arquivo_nome && ` · ${r.arquivo_nome}`}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Fazer pedido

function AbaPedidos({ cot }: { cot: Cot }) {
  const { encomendas } = useEncomendas();
  // Peça de encomenda só vai pra pedido depois que o CLIENTE aprovou
  const esperandoCliente = new Set(encomendas
    .filter((e) => e.cotacao_item_id && (e.status === 'aguardando_cotacao' || e.status === 'cliente_avisado'))
    .map((e) => e.cotacao_item_id as string));
  const todosEscolhidos = cot.itens.filter((i) => i.status === 'pendente' && i.pedido_preco_id);
  const escolhidos = todosEscolhidos.filter((i) => !esperandoCliente.has(i.id));
  const segurados = todosEscolhidos.filter((i) => esperandoCliente.has(i.id));
  const grupos = new Map<string, { nome: string; rep: Representante | null; itens: { item: CotacaoItem; preco: CotacaoPreco }[] }>();

  for (const item of escolhidos) {
    const preco = cot.precos.find((p) => p.id === item.pedido_preco_id);
    if (!preco) continue;
    const chave = preco.fonte === 'internet' ? `internet:${preco.loja_internet ?? ''}` : preco.representante_id ?? 'sem';
    const rep = cot.representantes.find((r) => r.id === preco.representante_id) ?? null;
    if (!grupos.has(chave)) grupos.set(chave, { nome: nomeFonte(preco, cot.representantes), rep, itens: [] });
    grupos.get(chave)!.itens.push({ item, preco });
  }

  const aviso = segurados.length > 0 && (
    <p className="text-xs text-yellow-600">
      Esperando o cliente aprovar (não aparecem aqui ainda): {segurados.map((i) => i.texto).join(', ')}
    </p>
  );

  if (grupos.size === 0) {
    return (
      <div className="space-y-2 mt-3">
        <p className="text-sm text-muted-foreground">Nenhuma peça escolhida pra pedir. Na aba "1. Faltas", abra a peça e clique em "Escolher essa".</p>
        {aviso}
      </div>
    );
  }

  return (
    <div className="space-y-4 mt-3">
      {aviso}
      {[...grupos.entries()].map(([chave, g]) => {
        const total = g.itens.reduce((s, { item, preco }) => s + (preco.preco ?? 0) * Number(item.quantidade), 0);
        const falta = g.rep?.pedido_minimo != null ? g.rep.pedido_minimo - total : null;
        const msg = `Bom dia! Pode me mandar:\n\n${g.itens.map(({ item, preco }) =>
          `- ${item.texto}${Number(item.quantidade) !== 1 ? ` (${Number(item.quantidade)})` : ''}${preco.marca ? ` - ${preco.marca}` : ''}`).join('\n')}\n\nObrigado!`;
        const ids = g.itens.map(({ item }) => item.id);
        const enviarEMarcar = async () => {
          await enviarWhats(g.rep!.whatsapp, msg);
          cot.marcarPedido.mutate(ids);
        };

        return (
          <Card key={chave}>
            <CardContent className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <b>{g.nome}</b>
                <span className="font-semibold">{brl(total)}</span>
              </div>
              {g.rep && (
                <p className="text-xs text-muted-foreground flex items-center gap-1">
                  <Truck className="h-3 w-3" /> {resumoEntrega(g.rep).join(' · ') || 'Entrega não cadastrada'}
                </p>
              )}
              {falta != null && falta > 0 && (
                <p className="text-xs text-yellow-600">Faltam {brl(falta)} pro frete grátis (mínimo {brl(g.rep!.pedido_minimo)}). Veja se tem mais alguma peça da lista com ele.</p>
              )}
              {g.itens.map(({ item, preco }) => (
                <div key={item.id} className="text-sm flex justify-between gap-2">
                  <span>{item.texto}{Number(item.quantidade) !== 1 ? ` · Qtd: ${Number(item.quantidade)}` : ''}{preco.marca ? ` · ${preco.marca}` : ''}</span>
                  <span>{brl(preco.preco)}</span>
                </div>
              ))}
              <div className="flex flex-wrap gap-2 pt-1">
                {g.rep && (
                  <Button size="sm" onClick={enviarEMarcar} disabled={cot.marcarPedido.isPending}>
                    <MessageCircle className="h-4 w-4 mr-1" /> Enviar pedido pelo WhatsApp
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => cot.marcarPedido.mutate(ids)} disabled={cot.marcarPedido.isPending}>
                  <Check className="h-4 w-4 mr-1" /> {g.rep ? 'Já pedi (telefone / pessoalmente)' : 'Já comprei'}
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ A caminho

function AbaACaminho({ cot }: { cot: Cot }) {
  const pedidos = cot.itens.filter((i) => i.status === 'pedido');
  const grupos = new Map<string, { nome: string; rep: Representante | null; itens: { item: CotacaoItem; preco: CotacaoPreco | null }[] }>();
  for (const item of pedidos) {
    const preco = cot.precos.find((p) => p.id === item.pedido_preco_id) ?? null;
    const chave = preco ? (preco.fonte === 'internet' ? `internet:${preco.loja_internet ?? ''}` : preco.representante_id ?? 'sem') : 'sem';
    const rep = preco ? cot.representantes.find((r) => r.id === preco.representante_id) ?? null : null;
    if (!grupos.has(chave)) grupos.set(chave, { nome: preco ? nomeFonte(preco, cot.representantes) : 'Fornecedor não informado', rep, itens: [] });
    grupos.get(chave)!.itens.push({ item, preco });
  }

  if (grupos.size === 0) {
    return <p className="text-sm text-muted-foreground mt-3">Nada a caminho. Quando você fizer um pedido, a peça aparece aqui até chegar.</p>;
  }

  return (
    <div className="space-y-4 mt-3">
      {[...grupos.entries()].map(([chave, g]) => (
        <Card key={chave}>
          <CardContent className="p-4 space-y-2">
            <b>{g.nome}</b>
            {g.rep && (
              <p className="text-xs text-muted-foreground flex items-center gap-1">
                <Truck className="h-3 w-3" /> {resumoEntrega(g.rep).join(' · ') || 'Entrega não cadastrada'}
              </p>
            )}
            {g.itens.map(({ item, preco }) => <ItemACaminho key={item.id} item={item} preco={preco} cot={cot} />)}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function ItemACaminho({ item, preco, cot }: { item: CotacaoItem; preco: CotacaoPreco | null; cot: Cot }) {
  const [abrir, setAbrir] = useState(false);
  const [qtd, setQtd] = useState(String(Number(item.quantidade)));
  const [darEntrada, setDarEntrada] = useState(true);
  const qtdN = Number(qtd.replace(',', '.'));

  const confirmar = () => {
    if (item.produto_id && darEntrada && !(qtdN > 0)) return toast.error('Informe quantas chegaram');
    cot.receberItem.mutate(
      { item, quantidade: qtdN, darEntrada: !!item.produto_id && darEntrada, custoUnit: preco?.preco ?? null },
      { onSuccess: () => setAbrir(false) },
    );
  };

  return (
    <div className="border-t pt-2 text-sm space-y-1">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p>{item.texto}{Number(item.quantidade) !== 1 ? ` · Qtd: ${Number(item.quantidade)}` : ''}{preco?.marca ? ` · ${preco.marca}` : ''}</p>
          <p className="text-xs text-muted-foreground">
            Pedido {item.pedido_em ? diasAtras(item.pedido_em) : ''}{preco?.preco != null ? ` · ${brl(preco.preco)}` : ''}
            {item.observacao ? ` · ${item.observacao}` : ''}
          </p>
        </div>
        {!abrir && (
          <Button size="sm" onClick={() => (item.produto_id ? setAbrir(true) : confirmar())} disabled={cot.receberItem.isPending}>
            <Check className="h-4 w-4 mr-1" /> Chegou
          </Button>
        )}
      </div>
      {abrir && (
        <div className="rounded-md border p-2 space-y-2">
          <label className="flex items-center gap-2">
            <Checkbox checked={darEntrada} onCheckedChange={(v) => setDarEntrada(!!v)} /> Dar entrada no estoque
          </label>
          {darEntrada && (
            <div className="flex items-center gap-2">
              <span>Quantas chegaram?</span>
              <Input className="w-24 h-8" inputMode="decimal" value={qtd} onChange={(e) => setQtd(e.target.value)} />
            </div>
          )}
          <div className="flex gap-2">
            <Button size="sm" onClick={confirmar} disabled={cot.receberItem.isPending}>Confirmar</Button>
            <Button size="sm" variant="ghost" onClick={() => setAbrir(false)}>Voltar</Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Representantes

const VAZIO: Partial<Representante> = {
  nome: '', whatsapp: '', perfil: null, entrega_dia_semana: null, entrega_quinzenal: false, entrega_quinzenal_ref: null,
  pedido_minimo: null, prazo_dias: null, horario_corte: null, entrega_extra: null, frete_extra_valor: null,
  tem_tabela: false, tabela_atualizada_em: null, observacoes: '', ativo: true,
};

function AbaRepresentantes({ cot }: { cot: Cot }) {
  const iaCotacaoLigada = useIasDaLoja().ligada('cotacao');
  const temIA = usePlanFeatures().canAccess('ia-atendimento') && iaCotacaoLigada;
  const [form, setForm] = useState<Partial<Representante> | null>(null);
  const [verDic, setVerDic] = useState(false);

  return (
    <div className="space-y-3 mt-3">
      <Button size="sm" onClick={() => setForm({ ...VAZIO })}><Plus className="h-4 w-4 mr-1" /> Novo representante</Button>
      {cot.representantes.length === 0 && <p className="text-sm text-muted-foreground">Nenhum representante cadastrado.</p>}
      {cot.representantes.map((r) => (
        <Card key={r.id} className={r.ativo ? '' : 'opacity-60'}>
          <CardContent className="p-3 flex items-start justify-between gap-2">
            <div className="text-sm">
              <b>{r.nome}</b>
              {r.perfil && <Badge variant="outline" className="ml-2">{{ original: 'Original/premium', popular: 'Popular', marca_propria: 'Marca própria' }[r.perfil]}</Badge>}
              {!r.ativo && <Badge variant="outline" className="ml-2">Inativo</Badge>}
              <p className="text-xs text-muted-foreground">{r.whatsapp || 'Sem WhatsApp'}</p>
              <p className="text-xs text-muted-foreground">{resumoEntrega(r).join(' · ') || 'Entrega não cadastrada'}</p>
              <p className="text-xs text-muted-foreground">{(r.marcas ?? []).length ? `Marcas: ${(r.marcas ?? []).join(', ')}` : 'Marcas: todas'}</p>
              {r.tem_tabela && <p className="text-xs text-muted-foreground">Última tabela recebida: {r.tabela_atualizada_em ? diasAtras(r.tabela_atualizada_em) : 'sem data'}</p>}
            </div>
            <div className="flex">
              <Button size="icon" variant="ghost" onClick={() => setForm({ ...r })}><Pencil className="h-4 w-4" /></Button>
              <Button size="icon" variant="ghost" className="text-destructive"
                onClick={async () => { if (await confirmar({ titulo: `Excluir ${r.nome}?`, descricao: 'Os preços dele continuam, mas sem nome.', verbo: 'Excluir', perigo: true })) cot.excluirRepresentante.mutate(r.id); }}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      ))}
      {form && <FormRepresentante inicial={form} cot={cot} onFechar={() => setForm(null)} />}

      {temIA && <Card>
        <CardContent className="p-3 space-y-2">
          <button type="button" className="w-full text-left text-sm flex items-center justify-between" onClick={() => setVerDic((v) => !v)}>
            <span className="flex items-center gap-1"><BookOpen className="h-4 w-4" /> Dicionário da IA (o jeito que a loja chama as peças)</span>
            {verDic ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          {verDic && <AbaDicionario cot={cot} />}
        </CardContent>
      </Card>}
    </div>
  );
}

function FormRepresentante({ inicial, cot, onFechar }: { inicial: Partial<Representante>; cot: Cot; onFechar: () => void }) {
  const [f, setF] = useState<Partial<Representante>>(inicial);
  const [marcasTxt, setMarcasTxt] = useState((inicial.marcas ?? []).join(', '));
  const set = <K extends keyof Representante>(k: K, v: Representante[K] | null) => setF((o) => ({ ...o, [k]: v }));
  const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));

  const salvar = () => {
    if (!f.nome?.trim()) return toast.error('Informe o nome');
    if (f.entrega_quinzenal && f.entrega_dia_semana != null && !f.entrega_quinzenal_ref) {
      return toast.error('Quinzenal: informe a data de uma entrega que já aconteceu');
    }
    cot.salvarRepresentante.mutate(
      { ...f, marcas: lerMarcas(marcasTxt), nome: f.nome.trim(), horario_corte: f.horario_corte || null, tabela_atualizada_em: f.tabela_atualizada_em || null, entrega_quinzenal_ref: f.entrega_quinzenal_ref || null },
      { onSuccess: onFechar },
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onFechar()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{f.id ? 'Editar representante' : 'Novo representante'}</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <div><Label>Nome / empresa</Label><Input value={f.nome ?? ''} onChange={(e) => set('nome', e.target.value)} /></div>
          <div><Label>WhatsApp</Label><Input value={f.whatsapp ?? ''} onChange={(e) => set('whatsapp', e.target.value)} placeholder="75 9 9999-9999" /></div>
          <div>
            <Label>Marcas que ele vende (separadas por vírgula)</Label>
            <Input value={marcasTxt} onChange={(e) => setMarcasTxt(e.target.value)} placeholder="Ex.: Vonnixx, AGT, Cofap" />
            <p className="text-xs text-muted-foreground mt-1">Vazio = vende de tudo. Com marcas, na hora de pedir preço ele só recebe as peças dessas marcas (e as peças sem marca).</p>
          </div>
          <div>
            <Label>Perfil</Label>
            <Select value={f.perfil ?? 'nenhum'} onValueChange={(v) => set('perfil', v === 'nenhum' ? null : (v as Representante['perfil']))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="nenhum">Não definido</SelectItem>
                <SelectItem value="original">Original / premium</SelectItem>
                <SelectItem value="popular">Popular</SelectItem>
                <SelectItem value="marca_propria">Marca própria</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <p className="font-medium pt-2">Entrega grátis</p>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label>Dia fixo</Label>
              <Select value={f.entrega_dia_semana == null ? 'nenhum' : String(f.entrega_dia_semana)}
                onValueChange={(v) => set('entrega_dia_semana', v === 'nenhum' ? null : Number(v))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="nenhum">Nenhum</SelectItem>
                  {['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'].map((d, i) => <SelectItem key={d} value={String(i)}>{d}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label>Ou pedido mínimo (R$)</Label><Input inputMode="decimal" value={f.pedido_minimo ?? ''} onChange={(e) => set('pedido_minimo', num(e.target.value))} /></div>
          </div>
          {f.entrega_dia_semana != null && (
            <div className="space-y-2">
              <label className="flex items-center gap-2"><Switch checked={!!f.entrega_quinzenal} onCheckedChange={(v) => set('entrega_quinzenal', v)} /> Semana sim, semana não</label>
              {f.entrega_quinzenal && (
                <div><Label>Data de uma entrega que já aconteceu</Label><Input type="date" value={f.entrega_quinzenal_ref ?? ''} onChange={(e) => set('entrega_quinzenal_ref', e.target.value)} /></div>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div><Label>Prazo (dias)</Label><Input inputMode="numeric" value={f.prazo_dias ?? ''} onChange={(e) => set('prazo_dias', num(e.target.value))} placeholder="0 = mesmo dia" /></div>
            <div><Label>Pedir até (horário)</Label><Input type="time" value={f.horario_corte?.slice(0, 5) ?? ''} onChange={(e) => set('horario_corte', e.target.value)} /></div>
          </div>

          <p className="font-medium pt-2">Entrega fora do dia grátis</p>
          <div className="grid grid-cols-2 gap-2">
            <Select value={f.entrega_extra ?? 'nenhum'} onValueChange={(v) => set('entrega_extra', v === 'nenhum' ? null : (v as Representante['entrega_extra']))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="nenhum">Não tem</SelectItem>
                <SelectItem value="van">Van</SelectItem>
                <SelectItem value="onibus">Ônibus</SelectItem>
                <SelectItem value="transportadora">Transportadora</SelectItem>
                <SelectItem value="outro">Outro</SelectItem>
              </SelectContent>
            </Select>
            <Input inputMode="decimal" placeholder="Frete fixo R$ (vazio = varia)" value={f.frete_extra_valor ?? ''} onChange={(e) => set('frete_extra_valor', num(e.target.value))} />
          </div>

          <p className="font-medium pt-2">Tabela de preços que ele envia</p>
          <label className="flex items-center gap-2"><Switch checked={!!f.tem_tabela} onCheckedChange={(v) => set('tem_tabela', v)} /> Esse representante envia tabela de preço pra loja</label>
          {f.tem_tabela && (
            <div><Label>Última tabela recebida em</Label><Input type="date" value={f.tabela_atualizada_em ?? ''} onChange={(e) => set('tabela_atualizada_em', e.target.value)} /></div>
          )}
          <div><Label>Observações</Label><Textarea rows={2} value={f.observacoes ?? ''} onChange={(e) => set('observacoes', e.target.value)} /></div>
          <label className="flex items-center gap-2"><Switch checked={f.ativo !== false} onCheckedChange={(v) => set('ativo', v)} /> Ativo</label>
          <Button className="w-full" onClick={salvar} disabled={cot.salvarRepresentante.isPending}>Salvar</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ Dicionário

function AbaDicionario({ cot }: { cot: Cot }) {
  const [nova, setNova] = useState('');
  const [busca, setBusca] = useState('');
  const regras = cot.dicionario.filter((r) => matchesSearch(busca, r.regra));
  return (
    <div className="space-y-3 mt-3">
      <p className="text-sm text-muted-foreground flex items-start gap-1">
        <BookOpen className="h-4 w-4 mt-0.5 shrink-0" />
        O jeito que a loja fala. A IA lê essas regras antes de cada cotação. Quando você confirma uma "dúvida", ela aprende sozinha aqui.
      </p>
      <div className="flex gap-2">
        <Input value={nova} onChange={(e) => setNova(e.target.value)} placeholder='Ex: "câmara 18 grossa" = 3.50/4.00-18' />
        <Button size="sm" disabled={!nova.trim()} onClick={() => cot.adicionarRegra.mutate(nova.trim(), { onSuccess: () => setNova('') })}>
          <Plus className="h-4 w-4" />
        </Button>
      </div>
      {cot.dicionario.length > 5 && (
        <Input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar regra (com ou sem acento)" />
      )}
      {regras.map((r) => (
        <div key={r.id} className="flex items-start justify-between gap-2 border-b pb-2 text-sm">
          <span>{r.regra}</span>
          <Button size="icon" variant="ghost" className="text-destructive shrink-0"
            onClick={async () => { if (await confirmar({ titulo: 'Apagar essa regra do dicionário?', verbo: 'Apagar', perigo: true })) cot.excluirRegra.mutate(r.id); }}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
    </div>
  );
}
