import { describe, expect, it } from 'vitest';
import { montarNfce } from '../../supabase/functions/_shared/fiscal/spedy';
import { aplicarTipos, pecasDaOs, qtdDoTexto, servicosDaOs } from '../../supabase/functions/_shared/fiscal/os';

describe('Nota da OS (só peças)', () => {
  it('quantidade em texto', () => {
    expect(qtdDoTexto('2')).toBe(2);
    expect(qtdDoTexto('1,5 lt')).toBe(1.5);
    expect(qtdDoTexto('0.5')).toBe(0.5);
    expect(qtdDoTexto('')).toBe(0);
    expect(qtdDoTexto(3)).toBe(3);
  });
  it('só peças vão para a nota; desconto dividido pelo peso; formas na proporção do pagamento', () => {
    const r = pecasDaOs([
      { descricao: 'Pastilha', quantidade: '2', valor: 50, is_service: false, product_id: 'p1' },
      { descricao: 'Mão de obra', quantidade: '1', valor: 100, is_service: true, product_id: null },
      { descricao: 'Brinde', quantidade: '1', valor: 0, is_service: false, product_id: null },
    ], [
      { method: 'pix', amount: 60, discount_amount: 0 },
      { method: 'cartao', amount: 120, discount_amount: 20 },
    ]);
    expect(r.linhas).toEqual([{ description: 'Pastilha', quantity: 2, unit_price: 50, product_id: 'p1' }]);
    expect(r.brutoPecas).toBe(100);
    expect(r.descontoPecas).toBe(10); // 20 de desconto × (100 peças / 200 total)
    expect(r.formas[0].forma).toBe('cartao');
    expect(r.temServico).toBe(true);
    // A nota fecha com o valor das peças menos a parte delas no desconto, dividido como o cliente pagou (120 + 60)
    const c = montarNfce({
      idIntegracao: 'x', desconto: r.descontoPecas, pagamentos: r.formas,
      itens: r.linhas.map((l) => ({ codigo: '', descricao: l.description, quantidade: l.quantity, valorUnitario: l.unit_price, unidade: 'UN', ncm: '87083090', cfop: null, csosn: null, origem: null })),
    }, { ncm: null, cfop: '5102', csosn: '102', origem: 0, pisCofinsCst: 49 });
    expect(c.total.invoiceAmount).toBe(90);
    expect(c.payments).toEqual([{ method: 'creditCard', amount: 60, card: { isIntegratedPayment: false } }, { method: 'pix', amount: 30 }]);
  });
  it('arredondamento: as formas somam exatamente o valor das peças', () => {
    const r = pecasDaOs([
      { descricao: 'Retentor', quantidade: '1', valor: 67, is_service: false, product_id: null },
      { descricao: 'Serviço', quantidade: '1', valor: 80, is_service: true, product_id: null },
    ], [
      { method: 'pix', amount: 100, discount_amount: 0 },
      { method: 'dinheiro', amount: 47, discount_amount: 0 },
    ]);
    expect(r.formas).toEqual([{ forma: 'pix', valor: 45.58 }, { forma: 'dinheiro', valor: 21.42 }]);
    expect(r.formas.reduce((s, f) => s + f.valor, 0)).toBeCloseTo(67, 2);
  });
  it('uma forma só (mesmo com troco) vai inteira', () => {
    const r = pecasDaOs([
      { descricao: 'Óleo', quantidade: '1', valor: 67, is_service: false, product_id: null },
      { descricao: 'Serviço', quantidade: '1', valor: 80, is_service: true, product_id: null },
    ], [{ method: 'dinheiro', amount: 150, discount_amount: 0 }]);
    expect(r.formas).toEqual([{ forma: 'dinheiro', valor: 150 }]);
  });
  it('OS só de serviço não tem peças', () => {
    const r = pecasDaOs([{ descricao: 'Revisão', quantidade: '1', valor: 150, is_service: true, product_id: null }], []);
    expect(r.linhas).toEqual([]);
  });
});

describe('Linha digitada à mão marcada como serviço ou "não entra na nota"', () => {
  const mats = [
    { descricao: 'Pastilha de freio', quantidade: '1', valor: 60, is_service: false, product_id: null },
    { descricao: 'servico  revisao', quantidade: '1', valor: 30, is_service: false, product_id: null },
    { descricao: 'teste', quantidade: '1', valor: 10, is_service: false, product_id: null },
    { descricao: 'teste', quantidade: '1', valor: 50, is_service: false, product_id: 'p1' },
  ];
  const tipos = new Map([['servico revisao', 'servico'], ['teste', 'fora']]);
  const ajustadas = aplicarTipos(mats, tipos, (m) => m.descricao);

  it('serviço vira is_service, "fora" sai e produto do estoque não muda', () => {
    expect(ajustadas.map((m) => [m.descricao, m.is_service, m.product_id])).toEqual([
      ['Pastilha de freio', false, null],
      ['servico  revisao', true, null],
      ['teste', false, 'p1'],
    ]);
    expect(mats[1].is_service).toBe(false);
  });
  it('NFC-e só com as peças; o pagamento todo da OS é dividido pelo peso de cada uma', () => {
    const r = pecasDaOs(ajustadas, [{ method: 'cartao_credito', amount: 140, discount_amount: 0 }]);
    expect(r.linhas.map((l) => l.description)).toEqual(['Pastilha de freio', 'teste']);
    expect(r.brutoPecas).toBe(110);
    expect(r.formas).toEqual([{ forma: 'cartao_credito', valor: 140 }]);
  });
  it('NFS-e leva o serviço marcado, com a parte dele no desconto', () => {
    const r = servicosDaOs(ajustadas, [{ method: 'dinheiro', amount: 126, discount_amount: 14 }]);
    expect(r.linhas).toEqual([{ descricao: 'servico  revisao', quantidade: 1, valorUnitario: 30 }]);
    expect(r.descontoServicos).toBe(3);
    expect(r.valor).toBe(27);
  });
  it('sem nada marcado, nada muda', () => {
    expect(aplicarTipos(mats, new Map(), (m) => m.descricao)).toBe(mats);
  });
});
