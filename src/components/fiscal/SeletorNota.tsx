// Seletor "Cupom (NFC-e) | NF-e" usado na nota das peças (balcão e OS) e no "As 2 notas" da OS: mesmo visual nos dois.
export type TipoNotaPecas = 'nfce' | 'nfe';

const OPCOES: [TipoNotaPecas, string][] = [['nfce', 'Cupom (NFC-e)'], ['nfe', 'NF-e']];

export function SeletorNota({ rotulo, valor, onMudar }: { rotulo: string; valor: TipoNotaPecas; onMudar: (v: TipoNotaPecas) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-muted-foreground shrink-0">{rotulo}</span>
      <div className="grid flex-1 grid-cols-2 gap-1 rounded-md bg-muted p-0.5" role="radiogroup" aria-label={rotulo}>
        {OPCOES.map(([id, nome]) => (
          <button key={id} type="button" role="radio" aria-checked={valor === id} onClick={() => onMudar(id)}
            className={`h-7 rounded text-xs font-medium transition-colors ${valor === id ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
            {nome}
          </button>
        ))}
      </div>
    </div>
  );
}
