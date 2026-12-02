-- Melhor Envio: renovação diária dos tokens das lojas (o token vale 30 dias e a renovação 45;
-- sem isso, loja que passa 45 dias sem nenhuma cotação perde a conexão) + limpeza de cotações vencidas.
-- Chama a edge function melhor-envio-oauth com o x-cron-secret (public.cron_http).
select cron.unschedule(jobname) from cron.job where jobname = 'melhor-envio-renovar';
select cron.schedule(
  'melhor-envio-renovar',
  '23 9 * * *',
  $$select public.cron_http('melhor-envio-renovar', 'melhor-envio-oauth')$$
);
