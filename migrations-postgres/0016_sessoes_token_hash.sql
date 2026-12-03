-- Sessões: o banco passa a guardar só o SHA-256 do token.
-- Quem ler esta tabela (backup, log de consulta, acesso indevido) não consegue
-- mais entrar como o usuário. As sessões abertas continuam válidas: o hash do
-- token que está no navegador é exatamente o que fica gravado aqui.
UPDATE sessions SET token = encode(sha256(convert_to(token, 'UTF8')), 'hex');
DELETE FROM sessions WHERE expires_at < to_char((now() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS');
