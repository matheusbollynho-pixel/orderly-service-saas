-- Resumo financeiro no WhatsApp: o dono escolhe o horário.
--   financeiro_hora_diario: fechamento do dia (17h a 23h, padrão 20h, "após o fechamento do estabelecimento")
--   financeiro_hora_manha:  resumo da semana e resultado do mês (6h a 11h, padrão 8h)
-- Os três agendamentos passam a rodar de hora em hora; a função financeiro-resumo decide quem recebe
-- (dia certo + hora escolhida, em Brasília) e a marca *_enviado_em evita mandar duas vezes.
-- Os padrões são os horários de antes (20h e 8h).

alter table public.store_settings add column if not exists financeiro_hora_diario smallint not null default 20;
alter table public.store_settings add column if not exists financeiro_hora_manha smallint not null default 8;

alter table public.store_settings drop constraint if exists store_settings_financeiro_hora_diario_chk;
alter table public.store_settings add constraint store_settings_financeiro_hora_diario_chk
  check (financeiro_hora_diario between 0 and 23);
alter table public.store_settings drop constraint if exists store_settings_financeiro_hora_manha_chk;
alter table public.store_settings add constraint store_settings_financeiro_hora_manha_chk
  check (financeiro_hora_manha between 0 and 23);

grant select (financeiro_hora_diario, financeiro_hora_manha) on public.store_settings to authenticated;

select cron.unschedule(jobid) from cron.job
 where jobname in ('financeiro-resumo-diario', 'financeiro-resumo-semanal', 'financeiro-resumo-mensal');

select cron.schedule('financeiro-resumo-diario', '0 * * * *',
  $$select public.cron_http('financeiro-resumo-diario', 'financeiro-resumo', '{"tipo":"diario"}'::jsonb, 60000)$$);
select cron.schedule('financeiro-resumo-semanal', '5 * * * *',
  $$select public.cron_http('financeiro-resumo-semanal', 'financeiro-resumo', '{"tipo":"semanal"}'::jsonb, 60000)$$);
select cron.schedule('financeiro-resumo-mensal', '10 * * * *',
  $$select public.cron_http('financeiro-resumo-mensal', 'financeiro-resumo', '{"tipo":"mensal"}'::jsonb, 60000)$$);
