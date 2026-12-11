/** Mostra o texto como o WhatsApp: *negrito* e _itálico_. */
export function TextoWhatsapp({ texto }: { texto: string }) {
  const partes = texto.split(/(\*[^*\n]+\*|_[^_\n]+_)/g);
  return (
    <>
      {partes.map((p, i) => p.length > 2 && p.startsWith('*') && p.endsWith('*') ? <strong key={i}>{p.slice(1, -1)}</strong>
        : p.length > 2 && p.startsWith('_') && p.endsWith('_') ? <em key={i}>{p.slice(1, -1)}</em>
        : <span key={i}>{p}</span>)}
    </>
  );
}
