-- Permite o tipo 'fatura_vencida' na tabela alertas_cartao (Frente 3 — pendências passadas).
DO $$
DECLARE
  con_name text;
BEGIN
  FOR con_name IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'alertas_cartao'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%tipo%'
  LOOP
    EXECUTE format('ALTER TABLE alertas_cartao DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE alertas_cartao
  ADD CONSTRAINT alertas_cartao_tipo_check
  CHECK (tipo IN ('limite_alto', 'fechamento_proximo', 'vencimento_proximo', 'fatura_alta', 'fatura_vencida'));
