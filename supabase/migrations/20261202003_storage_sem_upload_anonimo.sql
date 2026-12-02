-- Segurança do Storage: ninguém sem login envia arquivo.
-- Antes: a regra "Permitir uploads públicos 1pnnjmb_0" deixava QUALQUER pessoa (sem login)
-- enviar arquivo para QUALQUER bucket (inclusive loja-produtos), e public-files aceitava envio anônimo.
-- O app só envia com usuário logado (PDF da OS pelo WhatsApp, fotos do checklist, fotos da loja online);
-- as Edge Functions usam a chave de serviço e não passam por essas regras.
-- Último envio anônimo em public-files: fev/2026.

drop policy if exists "Permitir uploads públicos 1pnnjmb_0" on storage.objects;
drop policy if exists "Public uploads" on storage.objects;
drop policy if exists "allow anon upload public-files" on storage.objects;
drop policy if exists "allow public upload public-files" on storage.objects;

-- Continuam valendo: "authenticated can upload" / "Authenticated users can upload files" (public-files, logado),
-- "Permitir upload autenticado" (checklist-photos, logado) e "loja-produtos: membro envia" (só membro da loja, na pasta da loja).
