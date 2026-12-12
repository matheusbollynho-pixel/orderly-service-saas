-- Compra feita para a moto do cliente (gasolina, peça que a loja não tem): o item da OS e a saída
-- do caixa nascem juntos e ficam ligados. A saída já vai como "Peças e insumos" no Resultado do mês.
--
-- Ligação nova (material_compra_id) em vez de material_id: material_id apaga a linha do caixa
-- junto com o item (ON DELETE CASCADE). Aqui, tirar o item da OS só desfaz o vínculo; o dinheiro
-- que saiu continua no caixa (erro = estorno, como qualquer lançamento).

alter table public.cash_flow
  add column if not exists material_compra_id uuid references public.materials(id) on delete set null;

-- Uma compra ativa por item (depois de estornada, pode lançar de novo)
create unique index if not exists cash_flow_compra_material_unica
  on public.cash_flow (material_compra_id)
  where material_compra_id is not null and estorno_de is null and estornado_em is null;

create index if not exists cash_flow_compra_os_idx
  on public.cash_flow (order_id) where type = 'saida' and order_id is not null;

-- ---------------------------------------------------------------- lançar a compra
-- p_material_id: item que já está na OS (só liga a compra a ele)
-- p_valor:       sem p_material_id, cria o item na OS com esse preço para o cliente
-- nenhum dos dois: só a saída, ligada à OS (lançada pelo caixa sem pôr item)
-- Roda com o login de quem chamou (RLS e gatilhos de sempre valem).
create or replace function public.os_compra_fora(
  p_order_id uuid,
  p_custo numeric,
  p_forma text,
  p_descricao text default null,
  p_material_id uuid default null,
  p_valor numeric default null,
  p_quantidade text default '01',
  p_mechanic_id uuid default null,
  p_preco_tabela numeric default null,
  p_tipo_preco text default null
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_loja uuid := public.get_my_store_id();
  v_os service_orders%rowtype;
  v_mat materials%rowtype;
  v_desc text;
  v_cash uuid;
begin
  if v_loja is null then raise exception 'Usuário sem loja.'; end if;
  if not public.pode_acao('caixa') then
    raise exception 'Sem permissão para lançar no caixa. Peça ao gerente.' using errcode = '42501';
  end if;
  if p_custo is null or p_custo <= 0 or p_custo > 1000000 then
    raise exception 'Informe quanto a loja pagou.';
  end if;
  if p_forma is null or p_forma not in ('dinheiro', 'pix', 'cartao') then
    raise exception 'Forma de pagamento inválida.';
  end if;

  select * into v_os from service_orders where id = p_order_id and store_id = v_loja;
  if not found then raise exception 'OS não encontrada.'; end if;

  if p_material_id is not null then
    select * into v_mat from materials where id = p_material_id and order_id = v_os.id for update;
    if not found then raise exception 'Item não encontrado nesta OS.'; end if;
    if v_mat.product_id is not null then raise exception 'Esse item saiu do estoque: o custo dele já é o do estoque.'; end if;
    if coalesce(v_mat.is_service, false) then raise exception 'Serviço não é compra.'; end if;
    if exists (select 1 from cash_flow c where c.material_compra_id = v_mat.id
                and c.estorno_de is null and c.estornado_em is null) then
      raise exception 'Esse item já tem a compra lançada no caixa.';
    end if;
  elsif p_valor is not null then
    if coalesce(btrim(p_descricao), '') = '' then raise exception 'Informe o que foi comprado.'; end if;
    if p_valor < 0 or p_valor > 1000000 then raise exception 'Valor para o cliente inválido.'; end if;
    insert into materials (order_id, store_id, descricao, quantidade, valor, is_service, mechanic_id, preco_tabela, tipo_preco)
    values (v_os.id, v_loja, left(btrim(p_descricao), 500), coalesce(nullif(btrim(p_quantidade), ''), '01'),
            round(p_valor, 2), false, p_mechanic_id, p_preco_tabela, p_tipo_preco)
    returning * into v_mat;
  end if;

  v_desc := coalesce(v_mat.descricao, nullif(btrim(p_descricao), ''));
  if v_desc is null then raise exception 'Informe o que foi comprado.'; end if;

  insert into cash_flow (store_id, type, amount, description, category, payment_method, order_id,
                         material_compra_id, date, categoria_contabil, created_by)
  values (v_loja, 'saida', round(p_custo, 2),
          left('Compra p/ OS: ' || v_desc || coalesce(' · ' || nullif(btrim(v_os.equipment), ''), ''), 300),
          'Saída - Oficina', p_forma, v_os.id, v_mat.id,
          (now() at time zone 'America/Sao_Paulo')::date, 'pecas_servico', auth.uid())
  returning id into v_cash;

  return jsonb_build_object('cash_id', v_cash, 'material_id', v_mat.id);
end $$;

revoke all on function public.os_compra_fora(uuid, numeric, text, text, uuid, numeric, text, uuid, numeric, text) from public, anon;
grant execute on function public.os_compra_fora(uuid, numeric, text, text, uuid, numeric, text, uuid, numeric, text) to authenticated;

-- ---------------------------------------------------------------- estorno manual
-- Igual ao anterior, mas uma SAÍDA ligada a OS (compra para a moto) pode ser estornada pelo caixa.
-- Entradas de OS (pagamentos) continuam sendo corrigidas pela própria OS.
create or replace function public.estornar_lancamento_caixa(p_id uuid, p_motivo text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
DECLARE
  v cash_flow%ROWTYPE;
  v_mov inventory_movements%ROWTYPE;
  v_novo uuid;
BEGIN
  IF coalesce(btrim(p_motivo), '') = '' THEN RAISE EXCEPTION 'Informe o motivo do estorno'; END IF;

  SELECT * INTO v FROM cash_flow
   WHERE id = p_id
     AND store_id IN (SELECT sm.store_id FROM store_members sm WHERE sm.user_id = auth.uid() AND sm.active = true);
  IF NOT FOUND THEN RAISE EXCEPTION 'Lancamento nao encontrado'; END IF;
  IF v.estornado_em IS NOT NULL THEN RAISE EXCEPTION 'Esse lancamento ja foi estornado'; END IF;
  IF v.estorno_de IS NOT NULL THEN RAISE EXCEPTION 'Nao da pra estornar um estorno'; END IF;
  IF v.balcao_order_id IS NOT NULL OR v.encomenda_id IS NOT NULL OR v.payment_id IS NOT NULL
     OR (v.order_id IS NOT NULL AND v.type <> 'saida') THEN
    RAISE EXCEPTION 'Esse lancamento vem de OS, nota ou encomenda: corrija por la';
  END IF;

  v_novo := estornar_cash_interno(p_id, btrim(p_motivo));

  -- Venda avulsa ligada a estoque: devolve a peca
  IF v.inventory_movement_id IS NOT NULL THEN
    SELECT * INTO v_mov FROM inventory_movements WHERE id = v.inventory_movement_id;
    IF FOUND AND v_mov.type = 'saida_venda' THEN
      INSERT INTO inventory_movements (store_id, product_id, type, quantity, unit_price, notes)
      VALUES (v.store_id, v_mov.product_id, 'devolucao', v_mov.quantity, v_mov.unit_price, 'Estorno de venda no caixa');
    END IF;
  END IF;

  RETURN v_novo;
END $$;
