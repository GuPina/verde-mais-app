/**
 * Conta: esqueci minha senha, exportar dados e excluir conta.
 * Usa um usuário próprio, criado e destruído aqui, para não mexer no do
 * resto da bateria.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, pbkdf2Sync } from 'node:crypto'
import pg from 'pg'

const BASE = process.env.E2E_BASE || 'http://localhost:3300/api'
const db = new pg.Client({ connectionString: process.env.DATABASE_URL })
await db.connect()
test.after(() => db.end())

const EMAIL = `conta-${Date.now()}@local.test`
let senha = 'Primeira-senha-1'
const sha = (t) => createHash('sha256').update(t).digest('hex')
function hashLegado(s) {
  const sal = randomBytes(16)
  return `${sal.toString('hex')}:${pbkdf2Sync(s, sal, 100000, 32, 'sha256').toString('hex')}`
}
async function api(metodo, rota, corpo, token) {
  const r = await fetch(`${BASE}/${rota}`, { method: metodo, headers: {
    'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo) })
  const txt = await r.text()
  let body = {}; try { body = JSON.parse(txt) } catch { body = { txt } }
  return { status: r.status, body, headers: r.headers }
}

const u = (await db.query(
  `INSERT INTO users (nome, email, senha, plano) VALUES ('Conta Teste', $1, $2, 'pro') RETURNING id`,
  [EMAIL, hashLegado(senha)])).rows[0].id
await db.query(`INSERT INTO despesas (user_id, descricao, categoria, valor, data, status) VALUES ($1, 'Padaria', 'Alimentação', 12.5, '2026-05-02', 'pago')`, [u])
await db.query(`INSERT INTO tags (user_id, nome, cor) VALUES ($1, 'viagem', '#2FBF71')`, [u])

test('esqueci minha senha: mesma resposta exista ou não a conta; link vale uma vez', async () => {
  const a = await api('POST', 'auth/esqueci-senha', { email: EMAIL })
  const b = await api('POST', 'auth/esqueci-senha', { email: 'ninguem-aqui@local.test' })
  assert.equal(a.status, 200); assert.equal(b.status, 200)
  assert.equal(a.body.message, b.body.message, 'a resposta revela se a conta existe')
  const pedidos = (await db.query('SELECT token_hash FROM senha_redefinicoes WHERE user_id=$1 AND usado_em IS NULL', [u])).rows
  assert.equal(pedidos.length, 1)

  // O token só existe no e-mail; para o teste, um pedido com token conhecido.
  const token = randomBytes(32).toString('hex')
  await db.query(`INSERT INTO senha_redefinicoes (user_id, token_hash, expira_em) VALUES ($1, $2, now() + interval '30 minutes')`, [u, sha(token)])
  const sessao = (await api('POST', 'auth/login', { email: EMAIL, senha })).body.token
  assert.ok(sessao)

  assert.equal((await api('POST', 'auth/redefinir-senha', { token, nova_senha: 'curta' })).status, 400)
  const ok = await api('POST', 'auth/redefinir-senha', { token, nova_senha: 'Senha-nova-2026' })
  assert.equal(ok.status, 200, JSON.stringify(ok.body))
  assert.equal((await api('POST', 'auth/redefinir-senha', { token, nova_senha: 'Outra-senha-2026' })).status, 400, 'link usado duas vezes')
  assert.equal((await api('GET', 'auth/me', undefined, sessao)).status, 401, 'sessão antiga sobreviveu à troca')
  assert.equal((await api('POST', 'auth/login', { email: EMAIL, senha })).status, 401)
  senha = 'Senha-nova-2026'
  assert.equal((await api('POST', 'auth/login', { email: EMAIL, senha })).status, 200)

  const vencido = randomBytes(32).toString('hex')
  await db.query(`INSERT INTO senha_redefinicoes (user_id, token_hash, expira_em) VALUES ($1, $2, now() - interval '1 minute')`, [u, sha(vencido)])
  assert.equal((await api('POST', 'auth/redefinir-senha', { token: vencido, nova_senha: 'Qualquer-2026' })).status, 400)
})

test('exportar: devolve os dados do usuário e nenhum segredo', async () => {
  const token = (await api('POST', 'auth/login', { email: EMAIL, senha })).body.token
  const r = await api('GET', 'perfil/exportar', undefined, token)
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-disposition') || '', /attachment/)
  assert.equal(r.body.usuario.email, EMAIL)
  assert.equal(r.body.usuario.senha, undefined, 'hash da senha na exportação')
  assert.equal(r.body.dados.despesas?.[0]?.descricao, 'Padaria')
  assert.equal(r.body.dados.tags?.[0]?.nome, 'viagem')
  assert.equal(r.body.dados.sessions, undefined)
  assert.equal(r.body.dados.senha_redefinicoes, undefined)
  assert.ok(!JSON.stringify(r.body).includes('"token"'), 'token de sessão na exportação')
})

test('excluir conta: pede senha e EXCLUIR; depois não sobra nada', async () => {
  const token = (await api('POST', 'auth/login', { email: EMAIL, senha })).body.token
  assert.equal((await api('DELETE', 'perfil/conta', { senha, confirmacao: 'sim' }, token)).status, 400)
  assert.equal((await api('DELETE', 'perfil/conta', { senha: 'errada', confirmacao: 'EXCLUIR' }, token)).status, 400)
  const r = await api('DELETE', 'perfil/conta', { senha, confirmacao: 'excluir' }, token)
  assert.equal(r.status, 200, JSON.stringify(r.body))

  const tabelas = (await db.query(`SELECT DISTINCT table_name AS t FROM information_schema.columns
    WHERE table_schema='public' AND column_name='user_id'`)).rows.map(x => x.t)
  for (const t of tabelas) {
    const n = Number((await db.query(`SELECT count(*) AS n FROM "${t}" WHERE user_id=$1`, [u])).rows[0].n)
    assert.equal(n, 0, `sobrou linha em ${t}`)
  }
  assert.equal((await db.query('SELECT count(*) AS n FROM users WHERE id=$1', [u])).rows[0].n, '0')
  assert.equal((await api('GET', 'auth/me', undefined, token)).status, 401)
})
