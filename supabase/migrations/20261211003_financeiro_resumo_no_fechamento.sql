-- Fechamento do dia no WhatsApp "quando fechar o caixa" (lojas que usam abertura/fechamento de caixa).
--   * Liga com financeiro_resumo_no_fechamento (desligado em todas as lojas).
--   * Ao fechar o caixa aberto no MESMO dia, chama financeiro-resumo para aquela loja na hora.
--     Fechamento na manhã seguinte (caixa de ontem) não manda nada: o dia de ontem já saiu às 23h.
--   * Reserva: se ninguém fechar, o robô de hora em hora manda às 23h.
-- O fechamento do caixa não muda: o aviso vai para a fila (pg_net, só sai depois do commit) e
-- qualquer erro aqui vira só um warning, nunca impede fechar o caixa.

alter table public.store_settings add column if not exists financeiro_resumo_no_fechamento boolean not null default false;
grant select (financeiro_resumo_no_fechamento) on public.store_settings to authenticated;

create or replace function public.fn_financeiro_resumo_ao_fechar()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dia date := (new.fechado_em at time zone 'America/Sao_Paulo')::date;
begin
  if old.fechado_em is null and new.fechado_em is not null
     and (new.aberto_em at time zone 'America/Sao_Paulo')::date = v_dia
     and exists (select 1 from store_settings s
                  where s.id = new.store_id
                    and s.financeiro_resumo_diario
                    and s.financeiro_resumo_no_fechamento
                    and s.financeiro_diario_enviado_em is distinct from v_dia) then
    begin
      perform public.cron_http('financeiro-resumo-fechamento', 'financeiro-resumo',
        jsonb_build_object('tipo', 'diario', 'loja', new.store_id), 60000);
    exception when others then
      raise warning 'resumo no fechamento do caixa (loja %): %', new.store_id, sqlerrm;
    end;
  end if;
  return new;
end;
$$;

revoke all on function public.fn_financeiro_resumo_ao_fechar() from public, anon, authenticated;

drop trigger if exists trg_financeiro_resumo_ao_fechar on public.caixa_turnos;
create trigger trg_financeiro_resumo_ao_fechar
  after update of fechado_em on public.caixa_turnos
  for each row execute function public.fn_financeiro_resumo_ao_fechar();
