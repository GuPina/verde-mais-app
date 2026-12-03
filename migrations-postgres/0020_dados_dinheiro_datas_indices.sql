-- Camada de dados: dinheiro exato, datas que o banco recusa quando inválidas,
-- índices para os filtros de mês e o fim da trava de 2024.

-- 1. Dinheiro em numeric(14,2) ---------------------------------------------
-- Antes: double precision (ponto flutuante binário). 0,1 + 0,2 não dava 0,3 e
-- o código compensava arredondando em centenas de lugares. Taxas, percentuais,
-- confiança e cotações continuam como estão (precisam de mais casas).
-- Valor não numérico (NaN/Infinity) ou absurdo vira NULL — ou 0 se a coluna
-- não aceita NULL — em vez de derrubar a migração.
DO $$
DECLARE
  alvo text;
  t text; c text; nulo text;
  colunas text[] := ARRAY[
    'amortization_simulations.amortization_amount', 'amortization_simulations.interest_saved_reduce_payment',
    'amortization_simulations.interest_saved_reduce_term', 'amortization_simulations.new_installment_reduce_payment',
    'amortization_simulations.original_balance', 'amortization_simulations.original_installment',
    'analise_compras_fantasma.total_analisado', 'analise_compras_fantasma.total_impulsivo',
    'antecipacoes.economia_juros', 'antecipacoes.valor_total',
    'assinaturas_canceladas_historico.amount', 'assinaturas_canceladas_historico.economia_acumulada',
    'assinaturas_canceladas_historico.economia_anual_projetada', 'assinaturas_canceladas_historico.yearly_cost',
    'bens_patrimoniais.valor_aquisicao', 'bens_patrimoniais.valor_atual',
    'card_category_limits.limite_mensal', 'card_charges.valor',
    'cartoes.limite_disponivel', 'cartoes.limite_total',
    'compras_recorrentes_detectadas.amount_avg', 'compras_recorrentes_detectadas.amount_max',
    'compras_recorrentes_detectadas.amount_min', 'compras_recorrentes_detectadas.economia_anual',
    'compras_recorrentes_detectadas.economia_mensal', 'compras_recorrentes_detectadas.valor_reduzido',
    'desafio_config.valor_base',
    'despesas.valor', 'despesas.valor_juros',
    'detected_subscriptions.amount', 'detected_subscriptions.economia_acumulada_reducao',
    'detected_subscriptions.valor_antigo', 'detected_subscriptions.yearly_cost',
    'emprestimos.saldo_devedor', 'emprestimos.valor_original', 'emprestimos.valor_pago', 'emprestimos.valor_parcela',
    'financiamento_entrada_parcelas.valor',
    'financiamentos.entrada_valor_parcela', 'financiamentos.saldo_devedor', 'financiamentos.seguro_dfi',
    'financiamentos.seguro_mip', 'financiamentos.valor_entrada', 'financiamentos.valor_financiado',
    'financiamentos.valor_imovel', 'financiamentos.valor_parcela',
    'importacao_log.valor',
    'investimentos.meta_valor', 'investimentos.valor_atual', 'investimentos.valor_investido',
    'lembretes.valor_estimado', 'lembretes_historico.valor_real',
    'meta_historico.valor', 'meta_historico.valor_antes', 'meta_historico.valor_depois',
    'metas.original_debt_amount', 'metas.valor_atual', 'metas.valor_objetivo',
    'orcamento_global.limite_global', 'orcamento_rollover.saldo_rollover', 'orcamentos.limite',
    'pagamentos.valor',
    'patrimonio_historico.patrimonio_liquido', 'patrimonio_historico.total_dividas',
    'patrimonio_historico.total_investimentos', 'patrimonio_historico.total_reservas',
    'recebimentos_parcelados.valor_parcela', 'recebimentos_parcelados.valor_total',
    'recebimentos_parcelas.valor', 'recebimentos_parcelas.valor_original', 'recebimentos_parcelas.valor_previsto',
    'receitas.valor',
    'recorrencias.ultimo_valor', 'recorrencias.valor', 'recorrencias_historico.valor',
    'reserva_emergencia.valor_atual',
    'reserva_historico.saldo_antes', 'reserva_historico.saldo_depois', 'reserva_historico.valor',
    'reserve_transactions.amount',
    'shared_expenses.valor_total',
    'specialized_reserves.current_amount', 'specialized_reserves.monthly_target', 'specialized_reserves.target_amount',
    'users.outras_rendas', 'users.salario_mensal',
    'weekly_challenge_config.increment_amount', 'weekly_challenge_config.start_amount',
    'weekly_challenges.target_amount'
  ];
BEGIN
  FOREACH alvo IN ARRAY colunas LOOP
    t := split_part(alvo, '.', 1);
    c := split_part(alvo, '.', 2);
    SELECT CASE WHEN is_nullable = 'YES' THEN 'NULL' ELSE '0' END INTO nulo
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = t AND column_name = c;
    CONTINUE WHEN nulo IS NULL;  -- coluna não existe neste banco
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN %I TYPE numeric(14,2) USING (CASE
          WHEN %I IS NULL THEN NULL
          WHEN %I::text IN (''NaN'', ''Infinity'', ''-Infinity'') OR abs(%I::numeric) >= 1e12 THEN %s
          ELSE round(%I::numeric, 2) END)',
      t, c, c, c, c, nulo, c);
  END LOOP;
END $$;

-- 2. Datas: o banco passa a recusar data impossível -------------------------
-- As colunas de data são texto (herança do SQLite) e aceitavam "2026-02-31" e
-- "NaN-NaN-Na". Converter tudo para `date` exigiria reescrever centenas de
-- consultas; a trava abaixo dá a mesma garantia na entrada. NOT VALID: não
-- reprova linha antiga (a 0014 já consertou as conhecidas), só as novas.
CREATE OR REPLACE FUNCTION vm_data_valida(t text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE a int;
BEGIN
  IF t IS NULL OR t = '' THEN RETURN true; END IF;
  IF t !~ '^\d{4}-\d{2}-\d{2}([ T].*)?$' THEN RETURN false; END IF;
  a := substr(t, 1, 4)::int;
  IF a < 1900 OR a > 2200 THEN RETURN false; END IF;
  PERFORM make_date(a, substr(t, 6, 2)::int, substr(t, 9, 2)::int);
  RETURN true;
EXCEPTION WHEN others THEN
  RETURN false;
END $f$;

DO $$
DECLARE r record; nome text;
BEGIN
  FOR r IN
    SELECT table_name AS t, column_name AS c
      FROM information_schema.columns
     WHERE table_schema = 'public' AND data_type = 'text'
       AND (column_name IN ('data', 'vencimento') OR column_name LIKE 'data\_%')
       AND NOT (table_name = 'csv_templates')
  LOOP
    nome := left(format('%s_%s_valida', r.t, r.c), 63);
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = nome) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (vm_data_valida(%I)) NOT VALID', r.t, nome, r.c);
    END IF;
  END LOOP;
END $$;

-- 3. Índices -----------------------------------------------------------------
-- Os filtros por mês recortam texto; com o índice composto o Postgres vai
-- direto às linhas do usuário naquele período.
CREATE INDEX IF NOT EXISTS idx_despesas_user_data ON despesas (user_id, data);
CREATE INDEX IF NOT EXISTS idx_despesas_user_vencimento ON despesas (user_id, vencimento);
CREATE INDEX IF NOT EXISTS idx_receitas_user_data ON receitas (user_id, data);
CREATE INDEX IF NOT EXISTS idx_despesas_purchase_group ON despesas (purchase_group_id);
-- Mesmo critério de competência de src/lib/competencia.ts, já traduzido:
CREATE INDEX IF NOT EXISTS idx_despesas_competencia ON despesas (
  user_id,
  (CASE WHEN status = 'pago' THEN substr(COALESCE(data_pagamento, data), 1, 4)
        ELSE substr(COALESCE(vencimento, data), 1, 4) END),
  (CASE WHEN status = 'pago' THEN substr(COALESCE(data_pagamento, data), 6, 2)
        ELSE substr(COALESCE(vencimento, data), 6, 2) END)
);

-- 4. Fatura e orçamento de antes de 2024 ------------------------------------
-- A trava `>= 2024` impedia lançar fatura ou orçamento retroativo de 2023.
ALTER TABLE card_charges DROP CONSTRAINT IF EXISTS card_charges_billing_year_check;
ALTER TABLE card_charges ADD CONSTRAINT card_charges_billing_year_check CHECK (billing_year BETWEEN 2000 AND 2200);
ALTER TABLE despesas DROP CONSTRAINT IF EXISTS despesas_billing_year_check;
ALTER TABLE despesas ADD CONSTRAINT despesas_billing_year_check CHECK (billing_year BETWEEN 2000 AND 2200);
ALTER TABLE orcamento_global DROP CONSTRAINT IF EXISTS orcamento_global_ano_check;
ALTER TABLE orcamento_global ADD CONSTRAINT orcamento_global_ano_check CHECK (ano BETWEEN 2000 AND 2200);
ALTER TABLE orcamentos DROP CONSTRAINT IF EXISTS orcamentos_ano_check;
ALTER TABLE orcamentos ADD CONSTRAINT orcamentos_ano_check CHECK (ano BETWEEN 2000 AND 2200);
