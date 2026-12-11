import { describe, expect, it } from 'vitest';
import { avisoSemValores, comoAvisar, periodoDoTipo, tituloResumo } from '../../supabase/functions/_shared/financeiro/noApp';

describe('financeiro no app', () => {
  it('período e título de cada resumo', () => {
    const dia = periodoDoTipo('diario', '2026-12-11');
    expect(dia).toMatchObject({ ini: '2026-12-11', fim: '2026-12-11' });
    expect(tituloResumo('diario', dia)).toBe('Fechamento do dia 11/12');
    const sem = periodoDoTipo('semanal', '2026-12-14'); // segunda
    expect(sem).toMatchObject({ ini: '2026-12-07', fim: '2026-12-13' });
    expect(tituloResumo('semanal', sem)).toBe('Semana de 07/12 a 13/12');
    const mes = periodoDoTipo('mensal', '2027-01-01');
    expect(mes).toMatchObject({ ini: '2026-12-01', fim: '2026-12-31' });
    expect(tituloResumo('mensal', mes)).toBe('Resultado de dezembro');
  });

  it('aviso do WhatsApp não leva nenhum valor', () => {
    const textos = [
      avisoSemValores('diario', periodoDoTipo('diario', '2026-12-11'), 'Bandara Motos'),
      avisoSemValores('semanal', periodoDoTipo('semanal', '2026-12-14'), 'Bandara Motos'),
      avisoSemValores('mensal', periodoDoTipo('mensal', '2027-01-01'), 'Bandara Motos'),
    ];
    expect(textos[0]).toBe('📊 *Bandara Motos*: o fechamento do dia 11/12 está pronto.\nVeja no app: Início › Financeiro.');
    expect(textos[2]).toContain('o resultado de dezembro está pronto');
    for (const t of textos) {
      expect(t).not.toMatch(/R\$|%/);
      expect(t).toContain('Início › Financeiro');
    }
  });

  it('modo de aviso desconhecido vira "aviso" (o mais seguro)', () => {
    expect(comoAvisar('completo')).toBe('completo');
    expect(comoAvisar('nao')).toBe('nao');
    expect(comoAvisar(undefined)).toBe('aviso');
    expect(comoAvisar('qualquer')).toBe('aviso');
  });
});
