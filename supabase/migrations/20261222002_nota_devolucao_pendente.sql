-- Estorno no sistema (cancelar venda do balcão, estornar lançamento do caixa ou pagamento da OS, devolver item):
-- a função fiscal cancela a nota se ainda está no prazo (NFC-e 30 min, NF-e 24 h). Fora do prazo, ou se voltou só
-- parte dos itens, a nota não pode ser cancelada: fica marcada aqui, para a loja emitir a nota de devolução.
alter table public.notas_fiscais add column if not exists devolucao_pendente_em timestamptz;
alter table public.notas_fiscais add column if not exists devolucao_pendente_motivo text;
grant select (devolucao_pendente_em, devolucao_pendente_motivo) on public.notas_fiscais to authenticated;
