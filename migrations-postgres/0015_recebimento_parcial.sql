-- 0015 — recebimento parcial de uma parcela.
--
-- A parcela 5 da Restituição era de R$ 1.193,72 (mínimo de R$ 1.147,33 + INCC)
-- e entraram R$ 536,02. O sistema gravava a parcela como recebida por 536,02 e
-- os R$ 657,70 restantes simplesmente sumiam: nem pendentes, nem no total a
-- receber, nem no fluxo.
--
-- Agora o restante vira uma parcela nova, pendente, ligada à original:
--   saldo_de        a parcela de onde este saldo veio (NULL nas parcelas normais)
--   valor_original  o valor que a parcela deveria ter no mês (com a correção),
--                   informado na hora de receber — é dele que sai o restante
ALTER TABLE recebimentos_parcelas ADD COLUMN IF NOT EXISTS saldo_de integer
  REFERENCES recebimentos_parcelas(id) ON DELETE SET NULL;
ALTER TABLE recebimentos_parcelas ADD COLUMN IF NOT EXISTS valor_original double precision;
CREATE INDEX IF NOT EXISTS idx_receb_parcelas_saldo_de ON recebimentos_parcelas (saldo_de);
