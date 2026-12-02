-- PDFs de OS / orçamento / nota de balcão enviados pelo WhatsApp.
-- Antes: iam para 'public-files' (público, listável sem login, nomes em sequência e sem separar loja).
-- Agora: bucket PRIVADO, pasta = store_id, nome aleatório; o app gera link assinado de 1 dia
-- só para o WhatsApp da loja baixar e mandar como anexo.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documentos-whatsapp', 'documentos-whatsapp', false, 15728640, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy "documentos-whatsapp: membro envia" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'documentos-whatsapp'
    and (storage.foldername(name))[1] in (select sm.store_id::text from public.store_members sm where sm.user_id = auth.uid() and sm.active)
  );

-- ver = necessário para gerar o link assinado e para apagar
create policy "documentos-whatsapp: membro ve" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'documentos-whatsapp'
    and (storage.foldername(name))[1] in (select sm.store_id::text from public.store_members sm where sm.user_id = auth.uid() and sm.active)
  );

create policy "documentos-whatsapp: membro apaga" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'documentos-whatsapp'
    and (storage.foldername(name))[1] in (select sm.store_id::text from public.store_members sm where sm.user_id = auth.uid() and sm.active)
  );
