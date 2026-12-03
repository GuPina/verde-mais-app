-- Vínculos em coluna, não em texto de observação.
--
-- Até aqui "esta despesa é a parcela do financiamento 7" só existia como o
-- texto "Financiamento automático #7 — ..." no campo observações, e 19
-- consultas procuravam por LIKE. Se o usuário editasse a observação, o vínculo
-- sumia. Agora o vínculo é coluna; o texto continua lá só para leitura.
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS origem_tipo text;
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS origem_id integer;
ALTER TABLE despesas ADD COLUMN IF NOT EXISTS antecipacao_id integer;
ALTER TABLE receitas ADD COLUMN IF NOT EXISTS origem_tipo text;
ALTER TABLE receitas ADD COLUMN IF NOT EXISTS origem_id integer;

-- Quem cria a linha ainda escreve o carimbo no texto; o gatilho lê o carimbo
-- e preenche a coluna (só se ela estiver vazia — editar o texto depois não
-- desfaz o vínculo).
CREATE OR REPLACE FUNCTION vm_vinculo_despesa() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE m text[]; a int;
BEGIN
  IF NEW.observacoes IS NOT NULL THEN
    IF NEW.origem_tipo IS NULL THEN
      m := regexp_match(NEW.observacoes, '(Financiamento|Empréstimo) automático #(\d+)');
      IF m IS NOT NULL THEN
        NEW.origem_tipo := CASE WHEN m[1] = 'Financiamento' THEN 'financiamento' ELSE 'emprestimo' END;
        NEW.origem_id := m[2]::int;
      ELSE
        m := regexp_match(NEW.observacoes, '\[Antecipacao #(\d+) \]');
        IF m IS NOT NULL THEN
          NEW.origem_tipo := 'antecipacao';
          NEW.origem_id := m[1]::int;
        END IF;
      END IF;
    END IF;
    -- A mesma parcela pode ser antecipada, revertida e antecipada de novo: vale
    -- o carimbo mais recente. Sem carimbo no texto, mantém o que já havia.
    SELECT (array_agg(x[1]::int))[count(*)] INTO a
      FROM regexp_matches(NEW.observacoes, 'antecipacao #(\d+)\]', 'g') AS x;
    IF a IS NOT NULL THEN NEW.antecipacao_id := a; END IF;
  END IF;
  RETURN NEW;
END $f$;

CREATE OR REPLACE FUNCTION vm_vinculo_receita() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE m text[];
BEGIN
  IF NEW.observacoes IS NOT NULL AND NEW.origem_tipo IS NULL THEN
    m := regexp_match(NEW.observacoes, '\[recebimento #(\d+) parcela');
    IF m IS NOT NULL THEN
      NEW.origem_tipo := 'recebimento';
      NEW.origem_id := m[1]::int;
    END IF;
  END IF;
  RETURN NEW;
END $f$;

DROP TRIGGER IF EXISTS trg_vinculo_despesa ON despesas;
CREATE TRIGGER trg_vinculo_despesa BEFORE INSERT OR UPDATE OF observacoes ON despesas
  FOR EACH ROW EXECUTE FUNCTION vm_vinculo_despesa();
DROP TRIGGER IF EXISTS trg_vinculo_receita ON receitas;
CREATE TRIGGER trg_vinculo_receita BEFORE INSERT OR UPDATE OF observacoes ON receitas
  FOR EACH ROW EXECUTE FUNCTION vm_vinculo_receita();

-- Preenche o que já existe (o gatilho roda no UPDATE de observacoes).
UPDATE despesas SET observacoes = observacoes
 WHERE observacoes ~ '(automático #\d+|\[Antecipacao #\d+ \]|antecipacao #\d+\])';
UPDATE receitas SET observacoes = observacoes WHERE observacoes ~ '\[recebimento #\d+ parcela';

CREATE INDEX IF NOT EXISTS idx_despesas_origem ON despesas (origem_tipo, origem_id);
CREATE INDEX IF NOT EXISTS idx_despesas_antecipacao ON despesas (antecipacao_id);
CREATE INDEX IF NOT EXISTS idx_receitas_origem ON receitas (origem_tipo, origem_id);
