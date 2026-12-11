-- Financeiro no app: os resumos (dia/semana/mês) e a conversa com a IA ficam guardados no app,
-- e o WhatsApp da loja (celular que a equipe usa) recebe só um aviso sem valores.
--   financeiro_resumos  — resumos da loja. Vê: dono e quem tem permissão de Relatórios. Só o robô grava.
--   financeiro_visto    — até quando cada pessoa já viu os resumos (número no atalho do Início).
--   financeiro_conversa — perguntas e respostas da IA. Cada pessoa vê só a sua. Só a função grava;
--                         a pessoa pode apagar a própria conversa.
--   store_settings.financeiro_whatsapp — 'aviso' (padrão, sem valores), 'completo' ou 'nao'.
-- Guarda 1 ano (limpeza diária).

-- ------------------------------------------------------------------ resumos
create table if not exists public.financeiro_resumos (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.store_settings(id) on delete cascade,
  tipo text not null check (tipo in ('diario', 'semanal', 'mensal')),
  periodo_ini date not null,
  periodo_fim date not null,
  titulo text not null check (char_length(titulo) <= 200),
  texto text not null check (char_length(texto) <= 20000),
  created_at timestamptz not null default now(),
  unique (store_id, tipo, periodo_ini)
);
create index if not exists financeiro_resumos_loja_idx on public.financeiro_resumos (store_id, created_at desc);

alter table public.financeiro_resumos enable row level security;
drop policy if exists "financeiro_resumos: ler" on public.financeiro_resumos;
create policy "financeiro_resumos: ler" on public.financeiro_resumos for select to authenticated
  using (store_id = public.get_my_store_id() and public.pode_acao('relatorios'));
revoke all on public.financeiro_resumos from anon, authenticated;
grant select on public.financeiro_resumos to authenticated;

-- ------------------------------------------------------------------ visto
create table if not exists public.financeiro_visto (
  user_id uuid primary key default auth.uid(),
  store_id uuid not null references public.store_settings(id) on delete cascade,
  visto_em timestamptz not null default now()
);
alter table public.financeiro_visto enable row level security;
drop policy if exists "financeiro_visto: dono da linha" on public.financeiro_visto;
create policy "financeiro_visto: dono da linha" on public.financeiro_visto for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and store_id = public.get_my_store_id());
revoke all on public.financeiro_visto from anon, authenticated;
grant select, insert, update on public.financeiro_visto to authenticated;

-- ------------------------------------------------------------------ conversa
create table if not exists public.financeiro_conversa (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.store_settings(id) on delete cascade,
  user_id uuid not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) <= 8000),
  created_at timestamptz not null default now()
);
create index if not exists financeiro_conversa_user_idx on public.financeiro_conversa (user_id, created_at desc);

alter table public.financeiro_conversa enable row level security;
drop policy if exists "financeiro_conversa: ler a sua" on public.financeiro_conversa;
create policy "financeiro_conversa: ler a sua" on public.financeiro_conversa for select to authenticated
  using (user_id = auth.uid() and store_id = public.get_my_store_id());
drop policy if exists "financeiro_conversa: apagar a sua" on public.financeiro_conversa;
create policy "financeiro_conversa: apagar a sua" on public.financeiro_conversa for delete to authenticated
  using (user_id = auth.uid());
revoke all on public.financeiro_conversa from anon, authenticated;
grant select, delete on public.financeiro_conversa to authenticated;

-- ------------------------------------------------------------------ como avisar no WhatsApp
alter table public.store_settings add column if not exists financeiro_whatsapp text not null default 'aviso';
alter table public.store_settings drop constraint if exists store_settings_financeiro_whatsapp_chk;
alter table public.store_settings add constraint store_settings_financeiro_whatsapp_chk
  check (financeiro_whatsapp in ('aviso', 'completo', 'nao'));
grant select (financeiro_whatsapp) on public.store_settings to authenticated;

-- ------------------------------------------------------------------ limpeza (1 ano)
select cron.unschedule(jobid) from cron.job where jobname = 'financeiro-limpeza';
select cron.schedule('financeiro-limpeza', '40 6 * * *', $$
  delete from public.financeiro_resumos where created_at < now() - interval '1 year';
  delete from public.financeiro_conversa where created_at < now() - interval '1 year';
$$);
