-- Ações "de gerente": só o dono ou o login que tiver a ação MARCADA (vem desmarcada, igual "Aprovar fiado").
-- Pedido do dono (06/12): salário/comissão, tipos de cliente (preço de lojista/atacado) e inutilizar numeração
-- de nota = gerente e dono. Pagar a equipe continua com a ação "Pagar a equipe" + acesso ao Caixa (sem mudança).
--   salario_comissao: valores de pagamento na tela Equipe (salvar_pessoa_equipe)
--   tipos_cliente:    criar/editar tipos de cliente e mudar o tipo de um cliente (antes: "Dar desconto")
--   inutilizar_nota:  conferido na função fiscal (servidor), ação 'inutilizar'
-- Logins que já existem PERDEM essas 3 ações até o dono marcar (de propósito: só gerente e dono).

CREATE OR REPLACE FUNCTION public.pode_acao_restrita(acao text)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  m record;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN true;
  END IF;
  SELECT role, permissions INTO m FROM store_members WHERE user_id = auth.uid() AND active = true LIMIT 1;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  RETURN m.role = 'owner' OR COALESCE((m.permissions ->> acao)::boolean, false);
END;
$function$;
REVOKE ALL ON FUNCTION public.pode_acao_restrita(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pode_acao_restrita(text) TO authenticated, service_role;

-- 1) Tela Equipe: salário e comissão
CREATE OR REPLACE FUNCTION public.salvar_pessoa_equipe(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  loja uuid := get_my_store_id();
  pid uuid := NULLIF(p->>'id', '')::uuid;
  pessoa colaboradores%ROWTYPE;
  nome_ text := btrim(COALESCE(p->>'nome', ''));
  ativo_ boolean := COALESCE((p->>'ativo')::boolean, true);
  faz_os_ boolean := COALESCE((p->>'faz_os')::boolean, false);
  balcao_ boolean := COALESCE((p->>'atende_balcao')::boolean, false);
  foto_ text := NULLIF(p->>'foto_url', '');
  novo_id uuid;
BEGIN
  IF loja IS NULL OR NOT public.pode_acao('equipe') THEN
    RAISE EXCEPTION 'Sem permissão para mexer na equipe.' USING ERRCODE = '42501';
  END IF;
  -- Salário e comissão: só o dono ou quem tem a ação "Salário e comissão" marcada (gerente).
  -- Sem ela, os valores de pagamento que vierem são ignorados (ficam como estão; pessoa nova começa com 0%).
  IF NOT public.pode_acao_restrita('salario_comissao') THEN
    p := p - ARRAY['comissao_servicos', 'comissao_pecas', 'comissao_balcao', 'comissao_balcao_pecas',
                   'forma_pagamento', 'valor_fixo', 'periodicidade', 'dia_pagamento'];
  END IF;
  IF nome_ = '' THEN
    RAISE EXCEPTION 'Informe o nome.';
  END IF;
  PERFORM set_config('app.equipe_rpc', 'on', true);

  IF pid IS NULL THEN
    INSERT INTO colaboradores (store_id, nome) VALUES (loja, nome_) RETURNING * INTO pessoa;
  ELSE
    SELECT * INTO pessoa FROM colaboradores WHERE id = pid AND store_id = loja FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Colaborador não encontrado nesta loja.';
    END IF;
  END IF;

  UPDATE colaboradores SET
    nome = nome_,
    apelido = NULLIF(btrim(p->>'apelido'), ''),
    cpf = NULLIF(regexp_replace(COALESCE(p->>'cpf', ''), '\D', '', 'g'), ''),
    telefone = NULLIF(regexp_replace(COALESCE(p->>'telefone', ''), '\D', '', 'g'), ''),
    email = NULLIF(lower(btrim(p->>'email')), ''),
    data_nascimento = NULLIF(p->>'data_nascimento', '')::date,
    endereco = NULLIF(btrim(p->>'endereco'), ''),
    cidade = NULLIF(btrim(p->>'cidade'), ''),
    estado = NULLIF(upper(left(btrim(COALESCE(p->>'estado', '')), 2)), ''),
    cargo = NULLIF(btrim(p->>'cargo'), ''),
    data_admissao = NULLIF(p->>'data_admissao', '')::date,
    pix_tipo = NULLIF(btrim(p->>'pix_tipo'), ''),
    pix_chave = NULLIF(btrim(p->>'pix_chave'), ''),
    observacoes = NULLIF(btrim(p->>'observacoes'), ''),
    foto_url = CASE WHEN p ? 'foto_url' THEN foto_ ELSE foto_url END,
    ativo = ativo_,
    faz_os = faz_os_,
    atende_balcao = balcao_,
    forma_pagamento = CASE WHEN p->>'forma_pagamento' IN ('fixo', 'fixo_comissao', 'comissao') THEN p->>'forma_pagamento' ELSE forma_pagamento END,
    valor_fixo = CASE WHEN p ? 'valor_fixo' THEN greatest(coalesce(NULLIF(p->>'valor_fixo', '')::numeric, 0), 0) ELSE valor_fixo END,
    periodicidade = CASE WHEN p->>'periodicidade' IN ('semanal', 'quinzenal', 'mensal') THEN p->>'periodicidade' ELSE periodicidade END,
    dia_pagamento = CASE WHEN p ? 'dia_pagamento' THEN NULLIF(p->>'dia_pagamento', '')::smallint ELSE dia_pagamento END,
    updated_at = now()
  WHERE id = pessoa.id
  RETURNING * INTO pessoa;

  -- Papel "faz serviço na OS"
  IF faz_os_ AND pessoa.mechanic_id IS NULL THEN
    INSERT INTO mechanics (store_id, name, commission_rate, commission_parts_rate, active, photo_url)
    VALUES (loja, nome_, COALESCE((p->>'comissao_servicos')::numeric, 0), COALESCE((p->>'comissao_pecas')::numeric, 0), ativo_, pessoa.foto_url)
    RETURNING id INTO novo_id;
    UPDATE colaboradores SET mechanic_id = novo_id WHERE id = pessoa.id;
  ELSIF pessoa.mechanic_id IS NOT NULL THEN
    UPDATE mechanics SET
      name = nome_,
      commission_rate = COALESCE((p->>'comissao_servicos')::numeric, commission_rate),
      commission_parts_rate = COALESCE((p->>'comissao_pecas')::numeric, commission_parts_rate),
      active = ativo_ AND faz_os_,
      photo_url = pessoa.foto_url,
      updated_at = now()
    WHERE id = pessoa.mechanic_id;
  END IF;

  -- Papel "atende no balcão"
  IF balcao_ AND pessoa.staff_member_id IS NULL THEN
    INSERT INTO staff_members (store_id, name, role, commission_rate, commission_on_parts, active, photo_url)
    VALUES (loja, nome_, CASE WHEN lower(COALESCE(pessoa.cargo, '')) = 'dono' THEN 'dono' ELSE 'balconista' END,
            COALESCE((p->>'comissao_balcao')::numeric, 0), COALESCE((p->>'comissao_balcao_pecas')::boolean, false), ativo_, pessoa.foto_url)
    RETURNING id INTO novo_id;
    UPDATE colaboradores SET staff_member_id = novo_id WHERE id = pessoa.id;
  ELSIF pessoa.staff_member_id IS NOT NULL THEN
    UPDATE staff_members SET
      name = nome_,
      role = CASE WHEN lower(COALESCE(pessoa.cargo, '')) = 'dono' THEN 'dono' ELSE role END,
      commission_rate = COALESCE((p->>'comissao_balcao')::numeric, commission_rate),
      commission_on_parts = COALESCE((p->>'comissao_balcao_pecas')::boolean, commission_on_parts),
      active = ativo_ AND balcao_,
      photo_url = pessoa.foto_url,
      updated_at = now()
    WHERE id = pessoa.staff_member_id;
  END IF;

  RETURN pessoa.id;
END;
$function$;

-- 2) Tipos de cliente
DROP POLICY IF EXISTS "tipos_cliente: gravar" ON public.tipos_cliente;
CREATE POLICY "tipos_cliente: gravar" ON public.tipos_cliente FOR ALL TO authenticated
  USING (store_id = get_my_store_id() AND public.pode_acao_restrita('tipos_cliente'))
  WITH CHECK (store_id = get_my_store_id() AND public.pode_acao_restrita('tipos_cliente'));

CREATE OR REPLACE FUNCTION public.fn_cliente_tipo_permissao()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.tipo_cliente_id IS NULL AND NEW.tipo_valido_ate IS NOT NULL THEN
    NEW.tipo_valido_ate := NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.tipo_valido_ate IS DISTINCT FROM OLD.tipo_valido_ate THEN
    NEW.tipo_aviso_tentativas := 0;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.tipo_cliente_id IS NOT DISTINCT FROM OLD.tipo_cliente_id
     AND NEW.tipo_valido_ate IS NOT DISTINCT FROM OLD.tipo_valido_ate THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.tipo_cliente_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.tipo_cliente_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM tipos_cliente WHERE id = NEW.tipo_cliente_id AND store_id = NEW.store_id) THEN
    RAISE EXCEPTION 'Tipo de cliente de outra loja';
  END IF;
  IF coalesce(current_setting('app.tipo_renova', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF NOT public.pode_acao_restrita('tipos_cliente') THEN
    RAISE EXCEPTION 'Sem permissão para mudar o tipo do cliente (preço de lojista). Peça ao dono ou gerente.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
