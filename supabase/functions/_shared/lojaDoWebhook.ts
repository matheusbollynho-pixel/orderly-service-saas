// De qual loja é a mensagem que a UazAPI mandou? O token da instância (campo "token" do corpo) é de UM
// WhatsApp = UMA loja: ele decide. A loja do endereço (?store_id= ou BaseUrl) só vale se o token for dela.
// Sem nada de Deno: roda no servidor e nos testes (as buscas no banco entram por parâmetro).

export type AuthWebhook = 'ok' | 'ok-dona-do-token' | 'sem-token' | 'token-em-2-lojas' | 'token-diferente';

export async function lojaDoWebhook(p: {
  tokenRecebido: string;
  lojaDoEndereco: string;
  tokenGlobal: string;
  tokenDaLoja: (lojaId: string) => Promise<string | null>;
  lojasComToken: (token: string) => Promise<string[]>;
}): Promise<{ auth: AuthWebhook; lojaId: string; aceito: boolean }> {
  const { tokenRecebido, lojaDoEndereco, tokenGlobal } = p;
  const r = (auth: AuthWebhook, lojaId = lojaDoEndereco) => ({ auth, lojaId, aceito: auth === 'ok' || auth === 'ok-dona-do-token' });
  if (!tokenRecebido) return r('sem-token');
  if (tokenRecebido === (await p.tokenDaLoja(lojaDoEndereco))) return r('ok');
  const donas = await p.lojasComToken(tokenRecebido);
  if (donas.length === 1) return r('ok-dona-do-token', donas[0]);
  if (donas.length > 1) return r('token-em-2-lojas');
  // Token global (env) que nenhuma loja tem cadastrado: legado
  if (tokenGlobal && tokenRecebido === tokenGlobal) return r('ok');
  return r('token-diferente');
}
