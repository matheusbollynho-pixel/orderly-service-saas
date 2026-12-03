import { describe, expect, it } from 'vitest';
import { chaveAsaas, contaDoFiado, sha256Hex } from '../../supabase/functions/_shared/asaasConta';

describe('conta Asaas da cobrança', () => {
  const duas = { asaas_api_key: '$aact_pecas', asaas_api_key_servicos: '$aact_serv' };
  it('OS vai para a conta de serviços; Balcão para a de peças', () => {
    expect(chaveAsaas(duas, 'servicos')).toBe('$aact_serv');
    expect(chaveAsaas(duas, 'pecas')).toBe('$aact_pecas');
  });
  it('sem conta de serviços, tudo cai na principal', () => {
    expect(chaveAsaas({ asaas_api_key: '$aact_pecas', asaas_api_key_servicos: '  ' }, 'servicos')).toBe('$aact_pecas');
    expect(chaveAsaas({ asaas_api_key: '$aact_pecas' }, 'servicos')).toBe('$aact_pecas');
  });
  it('só a de serviços não serve para peças (nunca cruza)', () => {
    expect(chaveAsaas({ asaas_api_key: null, asaas_api_key_servicos: '$aact_serv' }, 'pecas')).toBe('');
    expect(chaveAsaas(null, 'servicos')).toBe('');
  });
  it('fiado de OS é serviço; do Balcão ou avulso é peça', () => {
    expect(contaDoFiado('os')).toBe('servicos');
    expect(contaDoFiado('balcao')).toBe('pecas');
    expect(contaDoFiado('manual')).toBe('pecas');
    expect(contaDoFiado(null)).toBe('pecas');
  });
  it('hash do token do webhook', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

import { dividirCobranca, temDuasContas } from '../../supabase/functions/_shared/asaasDivisao';
import { textoDosLinks } from '@/lib/cobrancasAsaas';

describe('duas contas: serviço e peças nunca se misturam', () => {
  const base = { totalServ: 100, totalPecas: 50, pagoServ: 0, pagoPecas: 0, pagoOutros: 0 };
  it('só vale com duas chaves diferentes', () => {
    expect(temDuasContas({ asaas_api_key: '$aact_a', asaas_api_key_servicos: '$aact_b' })).toBe(true);
    expect(temDuasContas({ asaas_api_key: '$aact_a', asaas_api_key_servicos: '$aact_a' })).toBe(false);
    expect(temDuasContas({ asaas_api_key: '$aact_a' })).toBe(false);
  });
  it('OS com serviço e peça: duas cobranças, cada uma com o seu valor', () => {
    expect(dividirCobranca(base)).toEqual({ servicos: 100, pecas: 50 });
    expect(dividirCobranca(base, 150)).toEqual({ servicos: 100, pecas: 50 });
  });
  it('só serviço ou só peça: uma cobrança só', () => {
    expect(dividirCobranca({ ...base, totalPecas: 0 })).toEqual({ servicos: 100, pecas: 0 });
    expect(dividirCobranca({ ...base, totalServ: 0 })).toEqual({ servicos: 0, pecas: 50 });
  });
  it('serviço já pago pelo Asaas: cobra só as peças', () => {
    expect(dividirCobranca({ ...base, pagoServ: 100 })).toEqual({ servicos: 0, pecas: 50 });
  });
  it('pagamento por fora (dinheiro) abate primeiro das peças, depois do serviço', () => {
    expect(dividirCobranca({ ...base, pagoOutros: 30 })).toEqual({ servicos: 100, pecas: 20 });
    expect(dividirCobranca({ ...base, pagoOutros: 70 })).toEqual({ servicos: 80, pecas: 0 });
  });
  it('parte do saldo que cabe nas peças: 1 Pix só, de peças', () => {
    expect(dividirCobranca(base, 30)).toEqual({ servicos: 0, pecas: 30 });
    expect(dividirCobranca(base, 50)).toEqual({ servicos: 0, pecas: 50 });
  });
  it('parte do saldo que passa das peças: peças inteiras + o resto no serviço', () => {
    expect(dividirCobranca(base, 70)).toEqual({ servicos: 20, pecas: 50 });
  });
  it('peças já pagas pelo Asaas: o próximo pagamento parcial vai todo para o serviço', () => {
    expect(dividirCobranca({ ...base, pagoPecas: 50 }, 40)).toEqual({ servicos: 40, pecas: 0 });
  });
  it('serviço já pago: o dinheiro do serviço não volta a ser cobrado nem passa para peças', () => {
    expect(dividirCobranca({ ...base, pagoServ: 100 }, 20)).toEqual({ servicos: 0, pecas: 20 });
    expect(dividirCobranca({ ...base, pagoServ: 100 }, 999)).toEqual({ servicos: 0, pecas: 50 });
  });
  it('só serviço na OS: parcial vai para o serviço', () => {
    expect(dividirCobranca({ ...base, totalPecas: 0 }, 30)).toEqual({ servicos: 30, pecas: 0 });
  });
  it('pedir mais que o saldo não cobra a mais', () => {
    expect(dividirCobranca(base, 999)).toEqual({ servicos: 100, pecas: 50 });
  });
  it('sem itens ou quitado: nada', () => {
    expect(dividirCobranca({ ...base, totalServ: 0, totalPecas: 0 })).toEqual({ servicos: 0, pecas: 0 });
    expect(dividirCobranca({ ...base, pagoOutros: 150 })).toEqual({ servicos: 0, pecas: 0 });
  });
  it('texto com os dois links identificados', () => {
    const t = textoDosLinks({ cobrancas: [
      { conta: 'servicos', valor: 100, invoice_url: 'https://asaas/s' },
      { conta: 'pecas', valor: 50, invoice_url: 'https://asaas/p' },
    ] });
    expect(t).toContain('*Serviço* (R$ 100,00): https://asaas/s');
    expect(t).toContain('*Peças* (R$ 50,00): https://asaas/p');
    expect(textoDosLinks({ invoice_url: 'https://asaas/x', cobrancas: [{ conta: 'pecas', valor: 5, invoice_url: 'https://asaas/x' }] })).toBe('https://asaas/x');
  });
});

import { lerValorPix } from '../../supabase/functions/_shared/asaasDivisao';

describe('IA: resposta "quanto quer pagar"', () => {
  it('tudo / total / sim = o pendente', () => {
    expect(lerValorPix('tudo', 150)).toBe(150);
    expect(lerValorPix('Quero pagar o total', 150)).toBe(150);
    expect(lerValorPix('sim', 150)).toBe(150);
  });
  it('valor digitado em vários formatos', () => {
    expect(lerValorPix('100', 150)).toBe(100);
    expect(lerValorPix('R$ 50,50', 150)).toBe(50.5);
    expect(lerValorPix('vou pagar 80 agora', 150)).toBe(80);
    expect(lerValorPix('1.200,00', 2000)).toBe(1200);
    expect(lerValorPix('99.90', 150)).toBe(99.9);
  });
  it('mais que o pendente vira o pendente', () => {
    expect(lerValorPix('500', 150)).toBe(150);
  });
  it('sem valor (falou de outra coisa) = null', () => {
    expect(lerValorPix('que horas vocês abrem?', 150)).toBeNull();
    expect(lerValorPix('', 150)).toBeNull();
  });
});

describe('IA: não confunde recusa com "pagar tudo"', () => {
  it('não / depois / amanhã = null', () => {
    expect(lerValorPix('não quero agora', 150)).toBeNull();
    expect(lerValorPix('pode ser amanhã', 150)).toBeNull();
    expect(lerValorPix('depois eu pago tudo', 150)).toBeNull();
  });
});
