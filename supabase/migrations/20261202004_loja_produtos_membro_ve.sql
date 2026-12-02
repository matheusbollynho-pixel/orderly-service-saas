-- O Storage só apaga arquivo (remove) se o usuário também puder VER o arquivo (SELECT em storage.objects).
-- Sem isto, "tirar foto" do produto / trocar foto da categoria some do site mas o arquivo fica no bucket.
-- Só membro da loja, só a pasta da própria loja. O bucket já é público para leitura por URL; isto libera a listagem/apagar.
create policy "loja-produtos: membro ve" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'loja-produtos'
    and (storage.foldername(name))[1] in (
      select sm.store_id::text from public.store_members sm where sm.user_id = auth.uid() and sm.active
    )
  );
