import { describe, expect, it } from 'vitest';
import { dataMe, etiquetasEntregues, normalizarCodigo } from '../../supabase/functions/_shared/entregasMe';

describe('entregas do Melhor Envio', () => {
  it('normaliza o código digitado pela equipe', () => {
    expect(normalizarCodigo(' aa 123.456-789 br ')).toBe('AA123456789BR');
  });
  it('data do Melhor Envio sem fuso vira horário de Brasília', () => {
    expect(dataMe('2026-12-05 14:33:19')).toBe('2026-12-05T14:33:19-03:00');
    expect(dataMe('2026-12-05T14:33:19Z')).toBe('2026-12-05T14:33:19Z');
    expect(dataMe('2026-12-05')).toBe('2026-12-05T12:00:00-03:00');
    expect(dataMe(null)).toBeNull();
  });
  it('só etiquetas entregues, com todos os códigos que podem casar', () => {
    const r = etiquetasEntregues({ data: [
      { id: '9a1b2c3d-0000', protocol: 'ORD-202612123', tracking: 'AA123456789BR', self_tracking: 'ME2612ABC', status: 'delivered', delivered_at: '2026-12-08 10:00:00' },
      { id: 'x2', tracking: 'BB987654321BR', status: 'posted', delivered_at: null },
      { id: 'x3', tracking: 'CC111', status: 'delivered', delivered_at: null },
    ] });
    expect(r).toEqual([{ codigos: ['AA123456789BR', 'ME2612ABC', 'ORD202612123', '9A1B2C3D0000'], entregueEm: '2026-12-08T10:00:00-03:00' }]);
    expect(etiquetasEntregues(null)).toEqual([]);
  });
});
