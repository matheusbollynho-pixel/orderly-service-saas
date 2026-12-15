-- Fiado lançado pela OS: o nome do card ("Lançado por") passa a ser quem foi escolhido em
-- "Quem vai finalizar o pagamento?" (a loja costuma usar um login só pra todo mundo).
-- O id só vale se o colaborador for da MESMA loja; senão cai no login (quem_agora).
-- Balcão usa o "Quem atendeu?" da nota; fiado manual ganhou "Quem está lançando?".
-- Sem ninguém escolhido (ex.: fiado criado pelo sistema), continua o login.

alter table public.fiados
  add column if not exists responsavel_staff_id uuid references public.staff_members(id) on delete set null;

create or replace function public.fn_fiado_criado_por()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_nome text;
begin
  if NEW.responsavel_staff_id is not null then
    select nullif(btrim(name), '') into v_nome
      from staff_members
     where id = NEW.responsavel_staff_id and store_id = NEW.store_id;
    if v_nome is null then NEW.responsavel_staff_id := null; end if;
  end if;
  NEW.criado_por := coalesce(v_nome, public.quem_agora());
  perform registrar_acao(NEW.store_id, 'fiado',
    'Lançou fiado de ' || coalesce(nullif(btrim(NEW.client_name), ''), 'cliente'),
    coalesce(NEW.original_amount, 0), NEW.criado_por);
  return NEW;
end $$;
