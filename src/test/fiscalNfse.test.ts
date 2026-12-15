import { describe, expect, it } from 'vitest';
import { faltaConfigNfse, montarNfse, type ConfigNfse } from '../../supabase/functions/_shared/fiscal/spedy';
import { pecasDaOs, servicosDaOs } from '../../supabase/functions/_shared/fiscal/os';

const conf: ConfigNfse = { itemLc116: '14.01', codigoMunicipal: '1401', cnae: '4520-0/01', nbs: '1.2001.10.00', codigoNacional: null, aliquotaIss: 5, tributacao: null };

describe('Nota de serviço da OS (NFS-e)', () => {
  const mats = [
    { descricao: 'Pastilha', quantidade: '2', valor: 50, is_service: false, product_id: 'p1' },
    { descricao: 'Mão de obra freio', quantidade: '1', valor: 100, is_service: true, product_id: null },
    { descricao: 'Revisão', quantidade: '1', valor: 33.33, is_service: true, product_id: null },
  ];
  const pags = [{ method: 'pix', amount: 223.33, discount_amount: 10.01 }];

  it('só os serviços; peças + serviço somam o desconto todo', () => {
    const s = servicosDaOs(mats, pags);
    const p = pecasDaOs(mats, pags);
    expect(s.linhas.map((l) => l.descricao)).toEqual(['Mão de obra freio', 'Revisão']);
    expect(s.brutoServicos).toBe(133.33);
    expect(Math.round((s.descontoServicos + p.descontoPecas) * 100) / 100).toBe(10.01);
    expect(s.valor).toBe(Math.round((133.33 - s.descontoServicos) * 100) / 100);
  });

  it('OS sem serviço não tem linha', () => {
    expect(servicosDaOs([mats[0]], pags).linhas).toEqual([]);
  });

  it('corpo da Spedy: códigos da loja, ISS em %, valor com desconto, tomador só com CPF válido', () => {
    const s = servicosDaOs(mats, pags);
    const c = montarNfse({ idIntegracao: 'n1', linhas: s.linhas, desconto: s.descontoServicos, tomador: { documento: '529.982.247-25', nome: 'Fulano' }, observacao: 'Veículo: CG 160' }, conf);
    expect(c.federalServiceCode).toBe('14.01');
    expect(c.cityServiceCode).toBe('1401');
    expect(c.cnaeCode).toBe('4520-0/01');
    expect(c.nbsCode).toBe('1.2001.10.00');
    expect('nationalTaxationCode' in c).toBe(false);
    expect(c.taxationType).toBe('taxationInMunicipality');
    expect(c.total.invoiceAmount).toBe(133.33);
    expect(c.total.discountUnconditionedAmount).toBe(s.descontoServicos);
    expect(c.total.netAmount).toBe(s.valor);
    expect(c.total.issBaseTax).toBe(s.valor);
    expect(c.total.issRate).toBe(5);
    expect(c.total.issAmount).toBe(Math.round(s.valor * 5) / 100);
    expect(c.receiver).toEqual({ federalTaxNumber: '52998224725', name: 'Fulano' });
    expect(c.description).toContain('Mão de obra freio - R$ 100,00');
    expect(c.description).toContain('Desconto: R$');
    expect(c.description).toContain('Veículo: CG 160');
    const sem = montarNfse({ idIntegracao: 'n2', linhas: s.linhas, desconto: 0, tomador: { documento: '000.000.000-00', nome: 'X' } }, conf);
    expect('receiver' in sem).toBe(false);
    expect('discountUnconditionedAmount' in sem.total).toBe(false);
    expect(sem.total.invoiceAmount).toBe(sem.total.netAmount);
  });

  it('sem LC 116 ou sem ISS não monta (não chuta código)', () => {
    expect(faltaConfigNfse({ ...conf, itemLc116: null, aliquotaIss: null })).toHaveLength(2);
    expect(() => montarNfse({ idIntegracao: 'x', linhas: [{ descricao: 'A', quantidade: 1, valorUnitario: 10 }], desconto: 0 }, { ...conf, itemLc116: '' })).toThrow(/LC 116/);
  });
});
