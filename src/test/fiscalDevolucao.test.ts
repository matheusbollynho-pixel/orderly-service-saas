import { describe, expect, it } from 'vitest';
import { cfopDevolucao, lerXmlNota, montarDevolucao, somarDevolvidos } from '../../supabase/functions/_shared/fiscal/devolucao';

const CHAVE = '29261200000000000100650020000000021000000001';
const det = (n: number, o: { cfop?: string; q?: string; vun?: string; vprod?: string; desc?: string; frete?: string; csosn?: string; nome?: string } = {}) => `
<det nItem="${n}"><prod><cProd>00${n}</cProd><cEAN>SEM GTIN</cEAN><xProd>${o.nome ?? `Produto ${n} &amp; cia`}</xProd><NCM>96034090</NCM><CFOP>${o.cfop ?? '5102'}</CFOP>
<uCom>UN</uCom><qCom>${o.q ?? '2.0000'}</qCom><vUnCom>${o.vun ?? '10.0000000000'}</vUnCom><vProd>${o.vprod ?? '20.00'}</vProd>
${o.frete ? `<vFrete>${o.frete}</vFrete>` : ''}${o.desc ? `<vDesc>${o.desc}</vDesc>` : ''}<indTot>1</indTot></prod>
<imposto><ICMS><ICMSSN102><orig>0</orig><CSOSN>${o.csosn ?? '102'}</CSOSN></ICMSSN102></ICMS><PIS><PISOutr><CST>49</CST></PISOutr></PIS></imposto></det>`;
const xml = (o: { mod?: string; idDest?: string; dest?: string; dets?: string } = {}) => `<?xml version="1.0"?><nfeProc><NFe><infNFe versao="4.00" Id="NFe${CHAVE}">
<ide><cUF>29</cUF><mod>${o.mod ?? '65'}</mod><serie>2</serie><nNF>2</nNF><dhEmi>2026-12-05T10:00:00-03:00</dhEmi><tpNF>1</tpNF><idDest>${o.idDest ?? '1'}</idDest></ide>
<emit><CNPJ>00000000000100</CNPJ><enderEmit><UF>BA</UF></enderEmit><CRT>1</CRT></emit>${o.dest ?? ''}
${o.dets ?? det(1, { desc: '1.00' }) + det(2, { cfop: '5405', csosn: '500', q: '1.0000', vprod: '10.00' })}
</infNFe></NFe></nfeProc>`;
const DEST_SP = `<dest><CPF>12345678909</CPF><xNome>FULANO</xNome><enderDest><xLgr>RUA B</xLgr><nro>5</nro><xBairro>CENTRO</xBairro><cMun>3550308</cMun><xMun>Sao Paulo</xMun><UF>SP</UF><CEP>01001000</CEP></enderDest></dest>`;
const destBA = { documento: '123.456.789-09', nome: 'Fulano', logradouro: 'Rua A', numero: '1', bairro: 'Centro', cep: '48600-000', cidade: 'Paulo Afonso', uf: 'BA', cidadeIbge: '2924009' };

describe('NF-e de devolução', () => {
  it('lê o XML da NFC-e: chave, itens, CFOP, CSOSN, desconto; sem cliente identificado', () => {
    const n = lerXmlNota(xml());
    expect(n).toMatchObject({ chave: CHAVE, modelo: 65, serie: '2', numero: 2, ufEmitente: 'BA', crt: 1, interestadual: false, dest: null });
    expect(n.itens).toHaveLength(2);
    expect(n.itens[0]).toMatchObject({ nItem: 1, codigo: '001', gtin: null, descricao: 'Produto 1 & cia', cfop: 5102, quantidade: 2, valorUnitario: 10, valorProdutos: 20, desconto: 1, icms: { origem: 0, csosn: '102' } });
    expect(n.itens[1]).toMatchObject({ cfop: 5405, icms: { csosn: '500' } });
  });

  it('CFOP da devolução segue a venda', () => {
    expect(cfopDevolucao(5102)).toBe(1202);
    expect(cfopDevolucao(5405)).toBe(1411);
    expect(cfopDevolucao(6102)).toBe(2202);
    expect(cfopDevolucao(6404)).toBe(2411);
    expect(cfopDevolucao(5933)).toBeNull();
  });

  it('devolução total da NFC-e: entrada, finalidade devolução, chave referenciada na nota e em cada item', () => {
    const c = montarDevolucao({ idIntegracao: 'd1', emitidaEm: '2026-12-10T10:00:00', nota: lerXmlNota(xml()), itens: [{ nItem: 1, quantidade: 2 }, { nItem: 2, quantidade: 1 }], destinatario: destBA, motivo: 'Arrependimento' });
    expect(c).toMatchObject({ operationType: 'incoming', purposeType: 'devolution', destination: 'internal', presenceType: 'none', isFinalCustomer: true });
    expect(c.referencedDocuments).toEqual([{ accessKey: CHAVE }]);
    expect(c.items.map((i) => [i.cfop, i.sourceDocument.itemNumber, i.taxes.icms.csosn])).toEqual([[1202, 1, 102], [1411, 2, 500]]);
    expect(c.items[0].sourceDocument.accessKey).toBe(CHAVE);
    expect(c.items[0].taxes.pis).toEqual({ cst: 99 });
    expect(c.items[0]).toMatchObject({ quantity: 2, totalAmount: 20, discountAmount: 1 });
    expect(c.total).toMatchObject({ invoiceAmount: 29, productAmount: 30, discountAmount: 1 });
    expect(c.payments).toEqual([{ method: 'noPayment', amount: 0 }]);
    expect(c.receiver).toMatchObject({ federalTaxNumber: '12345678909', stateTaxNumberIndicator: 'nonTaxPayer', address: { postalCode: '48600000', city: { code: '2924009', state: 'BA' } } });
    expect(c.additionalInformation).toContain(`NFC-e n. 2 serie 2 de 05/12/2026, chave ${CHAVE}`);
  });

  it('devolução parcial: desconto proporcional; não deixa passar do que foi vendido', () => {
    const nota = lerXmlNota(xml());
    const c = montarDevolucao({ idIntegracao: 'd1', emitidaEm: 'x', nota, itens: [{ nItem: 1, quantidade: 1 }], destinatario: destBA });
    expect(c.items[0]).toMatchObject({ quantity: 1, totalAmount: 10, discountAmount: 0.5 });
    expect(c.total.invoiceAmount).toBe(9.5);
    // A segunda metade fecha o item: o desconto que falta (1,00 - 0,50)
    const c2 = montarDevolucao({ idIntegracao: 'd2', emitidaEm: 'x', nota, itens: [{ nItem: 1, quantidade: 1 }], jaDevolvido: { 1: 1 }, destinatario: destBA });
    expect(c2.items[0]).toMatchObject({ totalAmount: 10, discountAmount: 0.5 });
    expect(() => montarDevolucao({ idIntegracao: 'd3', emitidaEm: 'x', nota, itens: [{ nItem: 1, quantidade: 1 }], jaDevolvido: { 1: 2 }, destinatario: destBA })).toThrow(/já foi devolvido inteiro/);
    expect(() => montarDevolucao({ idIntegracao: 'd3', emitidaEm: 'x', nota, itens: [{ nItem: 1, quantidade: 3 }], destinatario: destBA })).toThrow(/só dá para devolver 2/);
    expect(() => montarDevolucao({ idIntegracao: 'd3', emitidaEm: 'x', nota, itens: [{ nItem: 9, quantidade: 1 }], destinatario: destBA })).toThrow(/não existe/);
  });

  it('NF-e para outro estado com frete: CFOP 2202, frete proporcional só se pedir; cliente tem que ser do mesmo estado da venda', () => {
    const nota = lerXmlNota(xml({ mod: '55', idDest: '2', dest: DEST_SP, dets: det(1, { cfop: '6102', frete: '15.00' }) }));
    expect(nota.dest).toMatchObject({ documento: '12345678909', uf: 'SP', cidadeIbge: '3550308' });
    const destino = { ...nota.dest!, cidadeIbge: '3550308' };
    const sem = montarDevolucao({ idIntegracao: 'd', emitidaEm: 'x', nota, itens: [{ nItem: 1, quantidade: 2 }], destinatario: destino });
    expect(sem.destination).toBe('interstate');
    expect(sem.items[0].cfop).toBe(2202);
    expect(sem.total.invoiceAmount).toBe(20);
    expect(sem.transport).toEqual({ freightModality: 'free' });
    const com = montarDevolucao({ idIntegracao: 'd', emitidaEm: 'x', nota, itens: [{ nItem: 1, quantidade: 1 }], destinatario: destino, comFrete: true });
    expect(com.items[0].freightAmount).toBe(7.5);
    expect(com.total).toMatchObject({ invoiceAmount: 17.5, freightAmount: 7.5 });
    expect(com.transport).toEqual({ freightModality: 'byReceiver' });
    expect(() => montarDevolucao({ idIntegracao: 'd', emitidaEm: 'x', nota, itens: [{ nItem: 1, quantidade: 1 }], destinatario: destBA })).toThrow(/outro estado/);
  });

  it('pede os dados de quem devolveu e trava regime normal', () => {
    const nota = lerXmlNota(xml());
    expect(() => montarDevolucao({ idIntegracao: 'd', emitidaEm: 'x', nota, itens: [{ nItem: 1, quantidade: 1 }], destinatario: { ...destBA, documento: '', cep: '1' } })).toThrow(/CPF\/CNPJ, CEP/);
    expect(() => montarDevolucao({ idIntegracao: 'd', emitidaEm: 'x', nota: { ...nota, crt: 3 }, itens: [{ nItem: 1, quantidade: 1 }], destinatario: destBA })).toThrow(/regime normal/);
  });

  it('soma o que já voltou nas devoluções anteriores', () => {
    expect(somarDevolvidos([{ devolucao_itens: [{ n_item: 1, quantidade: 1 }] }, { devolucao_itens: [{ n_item: 1, quantidade: 0.5 }, { n_item: 2, quantidade: 1 }] }, { devolucao_itens: null }]))
      .toEqual({ 1: 1.5, 2: 1 });
  });
});
