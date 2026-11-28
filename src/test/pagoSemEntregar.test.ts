import { describe, expect, it } from 'vitest';
import { pagaSemEntregar } from '@/lib/saldoOS';
import { quitarMarcaEntregue } from '@/lib/etapaOS';

const mat = [{ valor: 100, quantidade: '1' }];
describe('decisão 3 da v2: pagou antes de ficar pronta', () => {
  it('quitar em serviço NÃO vira Entregue; Pronta e Express viram', () => {
    expect(quitarMarcaEntregue({ status: 'em_andamento', status_oficina: 'em_servico', problem_description: 'troca de óleo' })).toBe(false);
    expect(quitarMarcaEntregue({ status: 'aberta', problem_description: '' })).toBe(false);
    expect(quitarMarcaEntregue({ status: 'concluida', problem_description: '' })).toBe(true);
    expect(quitarMarcaEntregue({ status: 'em_andamento', problem_description: 'Cadastro Express - revisão' })).toBe(true);
  });
  it('selo Pago: quitada e ainda não entregue', () => {
    expect(pagaSemEntregar({ status: 'em_andamento', materials: mat, payments: [{ amount: 90, discount_amount: 10 }] })).toBe(true);
    expect(pagaSemEntregar({ status: 'em_andamento', materials: mat, payments: [{ amount: 50 }] })).toBe(false);
    expect(pagaSemEntregar({ status: 'concluida_entregue', materials: mat, payments: [{ amount: 100 }] })).toBe(false);
    expect(pagaSemEntregar({ status: 'aberta', materials: [], payments: [] })).toBe(false);
  });
});
