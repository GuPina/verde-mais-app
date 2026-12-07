-- O saldo de um recebimento parcial fica em aberto, sem data: ninguém sabe
-- quando o pagador vai acertar a diferença. Antes ele nascia com a data
-- "um mês depois da parcela", que caía no passado quando a parcela era antiga.
ALTER TABLE recebimentos_parcelas ALTER COLUMN data_prevista DROP NOT NULL;
