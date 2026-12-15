-- Fiado: guarda QUEM lançou (aparece no card do Fiado) e registra no Histórico de ações.
-- Antes só a exclusão ia pro histórico; o lançamento não deixava rastro nenhum.
-- O nome vem sempre do login de quem está gravando (quem_agora), nunca do que a tela manda.
-- Fiados antigos ficam sem nome (o card mostra só a data).

alter table public.fiados add column if not exists criado_por text;

create or replace function public.fn_fiado_criado_por()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  NEW.criado_por := public.quem_agora();
  perform registrar_acao(NEW.store_id, 'fiado',
    'Lançou fiado de ' || coalesce(nullif(btrim(NEW.client_name), ''), 'cliente'),
    coalesce(NEW.original_amount, 0), NEW.criado_por);
  return NEW;
end $$;

drop trigger if exists trg_fiado_criado_por on public.fiados;
create trigger trg_fiado_criado_por
  before insert on public.fiados
  for each row execute function public.fn_fiado_criado_por();
