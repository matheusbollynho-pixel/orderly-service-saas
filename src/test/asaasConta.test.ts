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
