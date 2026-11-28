import { describe, expect, it } from 'vitest';
import { acrescimoParcela, marcaJuros, parteDaVenda, valorComJuros } from '../../supabase/functions/_shared/jurosParcelamento';

describe('repassar juros do parcelamento', () => {
  it('acréscimo da tabela da loja (vírgula ou ponto; vazio/zero = não configurado)', () => {
    const t = { '2': '3,5', '6': 8, '12': '', '3': 0 };
    expect(acrescimoParcela(t, 2)).toBe(3.5);
    expect(acrescimoParcela(t, 6)).toBe(8);
    expect(acrescimoParcela(t, 12)).toBeNull();
    expect(acrescimoParcela(t, 3)).toBeNull();
    expect(acrescimoParcela(null, 6)).toBeNull();
  });
  it('valor com juros: R$ 1.000 + 8% = R$ 1.080', () => {
    expect(valorComJuros(1000, 8)).toBe(1080);
    expect(valorComJuros(333.33, 3.5)).toBe(345);
  });
  it('aviso de pagamento: só a parte da OS entra (inteiro ou parcela)', () => {
    const desc = `Nota #abc - Loja · ${marcaJuros(1000, 1080)}`;
    expect(parteDaVenda(1080, desc)).toBe(1000);
    expect(parteDaVenda(180, `Parcela 1 de 6. ${desc}`)).toBe(166.67);
    expect(parteDaVenda(500, 'Nota #abc - Loja')).toBe(500);
    expect(parteDaVenda(500, null)).toBe(500);
  });
});
