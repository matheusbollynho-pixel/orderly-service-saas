/**
 * CPF do cliente na OS.
 * - CPF válido: confere os 2 dígitos verificadores.
 * - 000.000.000-00: cliente SEM documento (aceito de propósito). O servidor trata como "sem CPF":
 *   a nota sai como consumidor não identificado e o número não vai para o Asaas.
 */
export const CPF_SEM_DOCUMENTO = '00000000000';

const digitos = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

export function cpfSemDocumento(v: string | null | undefined): boolean {
  return digitos(v) === CPF_SEM_DOCUMENTO;
}

export function cpfValido(v: string | null | undefined): boolean {
  const d = digitos(v);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const dv = (base: string, pesoInicial: number) => {
    let soma = 0;
    for (let i = 0; i < base.length; i++) soma += Number(base[i]) * (pesoInicial - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return dv(d.slice(0, 9), 10) === Number(d[9]) && dv(d.slice(0, 10), 11) === Number(d[10]);
}

/**
 * CPF/CNPJ que vale mostrar na tela da nota. 000.000.000-00 (ou qualquer número com todos os dígitos iguais)
 * é "sem documento": a nota saiu sem destinatário, então a tela mostra como "sem CPF".
 */
export function docDaNota(v: string | null | undefined): string | null {
  const d = digitos(v);
  return d && !/^(\d)\1+$/.test(d) ? d : null;
}

/** Para a OS: CPF válido OU o 000.000.000-00 de quem não tem documento */
export function cpfAceitoNaOS(v: string | null | undefined): boolean {
  return cpfValido(v) || cpfSemDocumento(v);
}

/**
 * Telefone brasileiro para WhatsApp: DDD + número (10 ou 11 dígitos), com ou sem o 55 na frente.
 * Recusa DDD começando com 0, todos os dígitos iguais ("00000000000") e número com dígito a mais
 * (ex.: "312983145332", que o WhatsApp recusa como "not on WhatsApp").
 */
export function telefoneBrValido(v: string | null | undefined): boolean {
  let d = digitos(v);
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return false;
  return !d.startsWith('0') && !/^(\d)\1+$/.test(d);
}
