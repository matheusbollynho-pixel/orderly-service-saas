-- Loja online — etapa 1: conta do cliente do site (login real + endereços), ligada à ficha de clientes da loja.
-- O cliente do site é um usuário do Supabase Auth SEM store_members: no SpeedSeekOS ele cai em "Acesso revogado"
-- e não enxerga nada das lojas. Ele só vê as próprias linhas destas tabelas.

-- 1) Cliente do site (um por pessoa por loja)
CREATE TABLE IF NOT EXISTS public.loja_clientes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  store_id    uuid NOT NULL REFERENCES public.store_settings(id) ON DELETE CASCADE,
  nome        text NOT NULL,
  cpf         text,                 -- só dígitos
  telefone    text,                 -- só dígitos
  email       text,
  client_id   uuid REFERENCES public.clients(id) ON DELETE SET NULL,   -- ficha do cliente na loja
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, store_id)
);
CREATE INDEX IF NOT EXISTS loja_clientes_store_idx ON public.loja_clientes(store_id);

ALTER TABLE public.loja_clientes ENABLE ROW LEVEL SECURITY;
-- cliente vê só o próprio cadastro; criar/alterar só pela função (não deixa trocar client_id/store_id na mão)
CREATE POLICY "loja_clientes: cliente ve o seu" ON public.loja_clientes
  FOR SELECT TO authenticated USING (user_id = auth.uid());
-- equipe da loja vê os clientes do site da própria loja
CREATE POLICY "loja_clientes: equipe ve" ON public.loja_clientes
  FOR SELECT TO authenticated
  USING (store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active));

-- 2) Endereços do cliente do site
CREATE TABLE IF NOT EXISTS public.loja_enderecos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loja_cliente_id  uuid NOT NULL REFERENCES public.loja_clientes(id) ON DELETE CASCADE,
  destinatario     text NOT NULL,
  cep              text NOT NULL,   -- só dígitos
  logradouro       text NOT NULL,
  numero           text NOT NULL,
  complemento      text,
  bairro           text NOT NULL,
  cidade           text NOT NULL,
  uf               text NOT NULL,
  referencia       text,
  principal        boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS loja_enderecos_cliente_idx ON public.loja_enderecos(loja_cliente_id);
CREATE UNIQUE INDEX IF NOT EXISTS loja_enderecos_um_principal ON public.loja_enderecos(loja_cliente_id) WHERE principal;

ALTER TABLE public.loja_enderecos ENABLE ROW LEVEL SECURITY;
CREATE POLICY "loja_enderecos: cliente cuida dos seus" ON public.loja_enderecos
  FOR ALL TO authenticated
  USING (loja_cliente_id IN (SELECT lc.id FROM loja_clientes lc WHERE lc.user_id = auth.uid()))
  WITH CHECK (loja_cliente_id IN (SELECT lc.id FROM loja_clientes lc WHERE lc.user_id = auth.uid()));
CREATE POLICY "loja_enderecos: equipe ve" ON public.loja_enderecos
  FOR SELECT TO authenticated
  USING (loja_cliente_id IN (
    SELECT lc.id FROM loja_clientes lc
     WHERE lc.store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active)));

-- 3) CPF válido (dígitos verificadores)
CREATE OR REPLACE FUNCTION public.cpf_valido(p text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE d text := regexp_replace(coalesce(p, ''), '\D', '', 'g'); s int; r int; i int;
BEGIN
  IF length(d) <> 11 OR d ~ '^(\d)\1{10}$' THEN RETURN false; END IF;
  s := 0; FOR i IN 1..9 LOOP s := s + substr(d, i, 1)::int * (11 - i); END LOOP;
  r := (s * 10) % 11; IF r = 10 THEN r := 0; END IF;
  IF r <> substr(d, 10, 1)::int THEN RETURN false; END IF;
  s := 0; FOR i IN 1..10 LOOP s := s + substr(d, i, 1)::int * (12 - i); END LOOP;
  r := (s * 10) % 11; IF r = 10 THEN r := 0; END IF;
  RETURN r = substr(d, 11, 1)::int;
END $$;

-- 4) Cadastro/atualização do cliente do site + ligação com a ficha de clientes da loja
--    Liga à ficha existente pelo CPF (ou telefone, se não tiver CPF na ficha); se não achar, cria a ficha.
--    Na ficha existente só PREENCHE o que estiver vazio — nunca sobrescreve o que a loja cadastrou.
CREATE OR REPLACE FUNCTION public.loja_cliente_salvar(p_store_id uuid, p_nome text, p_cpf text, p_telefone text)
RETURNS public.loja_clientes
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid   uuid := auth.uid();
  v_email text;
  v_cpf   text := nullif(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g'), '');
  v_tel   text := nullif(regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'), '');
  v_nome  text := nullif(trim(p_nome), '');
  v_lc    public.loja_clientes;
  v_cli   uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Entre na sua conta primeiro'; END IF;
  IF v_nome IS NULL THEN RAISE EXCEPTION 'Informe seu nome'; END IF;
  IF v_cpf IS NOT NULL AND NOT cpf_valido(v_cpf) THEN RAISE EXCEPTION 'CPF inválido'; END IF;
  IF v_tel IS NOT NULL AND length(v_tel) NOT BETWEEN 10 AND 11 THEN RAISE EXCEPTION 'Telefone inválido (DDD + número)'; END IF;
  IF NOT EXISTS (SELECT 1 FROM store_settings s WHERE s.id = p_store_id AND s.loja_online_ativa AND s.active) THEN
    RAISE EXCEPTION 'Loja indisponível';
  END IF;
  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;

  INSERT INTO loja_clientes (user_id, store_id, nome, cpf, telefone, email)
  VALUES (v_uid, p_store_id, v_nome, v_cpf, v_tel, v_email)
  ON CONFLICT (user_id, store_id) DO UPDATE
    SET nome = excluded.nome, cpf = coalesce(excluded.cpf, loja_clientes.cpf),
        telefone = coalesce(excluded.telefone, loja_clientes.telefone), email = excluded.email, updated_at = now()
  RETURNING * INTO v_lc;

  IF v_lc.client_id IS NULL THEN
    IF v_lc.cpf IS NOT NULL THEN
      SELECT c.id INTO v_cli FROM clients c
       WHERE c.store_id = p_store_id AND regexp_replace(coalesce(c.cpf, ''), '\D', '', 'g') = v_lc.cpf
       ORDER BY c.created_at LIMIT 1;
    END IF;
    IF v_cli IS NULL AND v_lc.telefone IS NOT NULL THEN
      SELECT c.id INTO v_cli FROM clients c
       WHERE c.store_id = p_store_id AND coalesce(c.cpf, '') = ''
         AND (regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = v_lc.telefone
              OR regexp_replace(coalesce(c.whatsapp, ''), '\D', '', 'g') = v_lc.telefone)
       ORDER BY c.created_at LIMIT 1;
    END IF;
    IF v_cli IS NULL THEN
      INSERT INTO clients (store_id, name, cpf, phone, whatsapp, email, notes, active)
      VALUES (p_store_id, v_lc.nome, v_lc.cpf, v_lc.telefone, v_lc.telefone, v_lc.email, 'Cadastro pelo site', true)
      RETURNING id INTO v_cli;
    END IF;
    UPDATE loja_clientes SET client_id = v_cli WHERE id = v_lc.id RETURNING * INTO v_lc;
  END IF;

  -- completa a ficha só onde estiver vazia
  UPDATE clients c SET
    cpf      = coalesce(nullif(c.cpf, ''), v_lc.cpf),
    phone    = coalesce(nullif(c.phone, ''), v_lc.telefone),
    whatsapp = coalesce(nullif(c.whatsapp, ''), v_lc.telefone),
    email    = coalesce(nullif(c.email, ''), v_lc.email)
  WHERE c.id = v_lc.client_id;

  RETURN v_lc;
END $$;
REVOKE ALL ON FUNCTION public.loja_cliente_salvar(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.loja_cliente_salvar(uuid, text, text, text) TO authenticated;

-- 5) Endereço principal do site preenche o endereço da ficha, se a ficha ainda não tiver
CREATE OR REPLACE FUNCTION public.fn_loja_endereco_para_ficha() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.principal THEN
    UPDATE clients c SET
      cep = NEW.cep, logradouro = NEW.logradouro, numero = NEW.numero, complemento = NEW.complemento,
      bairro = NEW.bairro, cidade = NEW.cidade, state = NEW.uf,
      endereco = concat_ws(', ', NEW.logradouro, NEW.numero, NEW.bairro)
    FROM loja_clientes lc
    WHERE lc.id = NEW.loja_cliente_id AND c.id = lc.client_id AND coalesce(c.cep, '') = '' AND coalesce(c.logradouro, '') = '';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_loja_endereco_para_ficha ON public.loja_enderecos;
CREATE TRIGGER trg_loja_endereco_para_ficha AFTER INSERT OR UPDATE ON public.loja_enderecos
  FOR EACH ROW EXECUTE FUNCTION public.fn_loja_endereco_para_ficha();
