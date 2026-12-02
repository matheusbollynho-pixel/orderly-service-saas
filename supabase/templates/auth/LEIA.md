# Modelos de e-mail do login (Supabase → Authentication → Emails → Templates)

| Arquivo | Modelo no Supabase | Assunto |
|---|---|---|
| confirmacao.html | Confirm sign up | Confirme seu e-mail |
| recuperar-senha.html | Reset password | Redefinir sua senha |
| convite.html | Invite user | Seu acesso ao SpeedSeek OS está pronto |

- Quem se cadastrou pelo site de uma loja tem `loja_nome`, `loja_logo` e `loja_site` na conta (gravados no cadastro do site) e recebe a versão da loja.
- Todo o resto (donos, colaboradores do SpeedSeekOS) recebe a versão SpeedSeek OS.
- O assunto é um só para as duas versões (por isso é neutro).
