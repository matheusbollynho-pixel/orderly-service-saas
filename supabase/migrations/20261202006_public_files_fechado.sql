-- public-files: depois que os PDFs foram para 'documentos-whatsapp' (privado), esta pasta só guarda o logo
-- de uma loja (logo/logo.png, usado por URL pública — bucket continua público para o logo abrir).
-- Antes: qualquer pessoa sem login LISTAVA a pasta inteira, e qualquer usuário logado de qualquer loja
-- enviava, trocava e apagava arquivos de todas as lojas. Agora ninguém lista, envia, troca nem apaga
-- pelo app/API pública (só o painel do Supabase / chave de serviço).

drop policy if exists "Public read access" on storage.objects;
drop policy if exists "Public reads" on storage.objects;
drop policy if exists "allow anon read public-files" on storage.objects;
drop policy if exists "allow public read public-files" on storage.objects;
drop policy if exists "public can read" on storage.objects;

drop policy if exists "Authenticated users can upload files" on storage.objects;
drop policy if exists "authenticated can upload" on storage.objects;
drop policy if exists "Authenticated users can update files" on storage.objects;
drop policy if exists "authenticated can update" on storage.objects;
drop policy if exists "Authenticated users can delete files" on storage.objects;
drop policy if exists "authenticated can delete" on storage.objects;
