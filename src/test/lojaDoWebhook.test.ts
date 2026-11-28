import { describe, expect, it } from 'vitest';
import { lojaDoWebhook } from '../../supabase/functions/_shared/lojaDoWebhook';

// Duas lojas no mesmo servidor UazAPI, cada uma com o token do seu WhatsApp (tokens de mentira)
const TOKENS: Record<string, string> = { lojaA: 'tk-A', lojaB: 'tk-B' };
const base = (tokenRecebido: string, lojaDoEndereco: string, tokenGlobal = 'tk-A') => lojaDoWebhook({
  tokenRecebido, lojaDoEndereco, tokenGlobal,
  tokenDaLoja: async (id) => TOKENS[id] ?? null,
  lojasComToken: async (tk) => Object.keys(TOKENS).filter((id) => TOKENS[id] === tk),
});

describe('webhook do WhatsApp: o token decide a loja', () => {
  it('token da própria loja do endereço: aceita, mesma loja', async () => {
    expect(await base('tk-B', 'lojaB')).toEqual({ auth: 'ok', lojaId: 'lojaB', aceito: true });
  });
  it('endereço de uma loja com token de outra: vai pra DONA do token (antes ficava na loja errada)', async () => {
    expect(await base('tk-B', 'lojaA')).toEqual({ auth: 'ok-dona-do-token', lojaId: 'lojaB', aceito: true });
  });
  it('token global que é de uma loja não vaza pra outra loja', async () => {
    expect(await base('tk-A', 'lojaB')).toEqual({ auth: 'ok-dona-do-token', lojaId: 'lojaA', aceito: true });
  });
  it('token global que nenhuma loja tem (legado): aceita na loja do endereço', async () => {
    expect(await base('tk-velho', 'lojaA', 'tk-velho')).toEqual({ auth: 'ok', lojaId: 'lojaA', aceito: true });
  });
  it('token falso ou sem token: recusa', async () => {
    expect((await base('falso', 'lojaA')).aceito).toBe(false);
    expect((await base('', 'lojaA')).aceito).toBe(false);
  });
});
