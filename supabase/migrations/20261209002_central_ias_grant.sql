-- store_settings libera leitura coluna a coluna para quem está logado (as chaves secretas ficam de fora).
-- A coluna nova da Central de IAs precisa entrar nessa lista, senão o app inteiro de Configurações
-- recebe "permission denied" ao pedir a lista de colunas. Não é dado sensível (só ids das IAs desligadas).
grant select (ia_desligadas) on public.store_settings to authenticated;
