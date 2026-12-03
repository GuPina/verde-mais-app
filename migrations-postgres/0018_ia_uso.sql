-- Cota diária de chamadas à IA por usuário. Cada chamada custa dinheiro; sem
-- teto, um laço no navegador (ou alguém mal-intencionado) gastava sem limite.
CREATE TABLE IF NOT EXISTS ia_uso (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dia date NOT NULL,
  chamadas integer NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, dia)
);
