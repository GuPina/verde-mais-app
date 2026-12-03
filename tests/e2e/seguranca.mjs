/**
 * Segurança de ponta a ponta: cabeçalhos, CORS, sessão em cookie com hash,
 * senha regravada no padrão novo, CSRF e limite de corpo.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import pg from 'pg'

const BASE = process.env.E2E_BASE || 'http://localhost:3300/api'
const RAIZ = BASE.replace(/\/api$/, '')
const EMAIL = process.env.E2E_EMAIL
const SENHA = process.env.E2E_SENHA
const db = new pg.Client({ connectionString: process.env.DATABASE_URL })
await db.connect()
test.after(() => db.end())

const sha = (t) => createHash('sha256').update(t).digest('hex')

async function login() {
  const r = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL.toUpperCase(), senha: SENHA }) })
  const body = await r.json()
  return { status: r.status, body, cookie: r.headers.get('set-cookie') || '' }
}

test('cabeçalhos de segurança em página, API e estático', async () => {
  for (const url of [`${RAIZ}/`, `${RAIZ}/app`, `${BASE}/health`, `${RAIZ}/static/vendor/axios.min.js`]) {
    const r = await fetch(url)
    const csp = r.headers.get('content-security-policy') || ''
    assert.match(csp, /default-src 'self'/, url)
    assert.match(csp, /frame-ancestors 'none'/, url)
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', url)
    assert.equal(r.headers.get('x-frame-options'), 'DENY', url)
  }
  const html = await (await fetch(`${RAIZ}/app`)).text()
  assert.doesNotMatch(html, /https?:\/\/(cdn\.|unpkg|fonts\.googleapis)/, 'página ainda carrega de CDN')
  assert.match(html, /\/static\/app\.js\?v=[0-9a-f]{10}/, 'versão de cache não é hash')
})

test('CORS: origem de fora não recebe permissão', async () => {
  const r = await fetch(`${BASE}/auth/login`, { method: 'OPTIONS', headers: {
    Origin: 'https://site-malicioso.example', 'Access-Control-Request-Method': 'POST' } })
  assert.equal(r.headers.get('access-control-allow-origin'), null)
})

test('sessão: cookie HttpOnly, banco guarda só o hash, senha antiga é regravada', async () => {
  const antes = (await db.query('SELECT senha FROM users WHERE email=$1', [EMAIL])).rows[0].senha
  const l = await login()
  assert.equal(l.status, 200, JSON.stringify(l.body))
  assert.match(l.cookie, /vm_token=[0-9a-f]{64}/)
  assert.match(l.cookie, /HttpOnly/i)
  assert.match(l.cookie, /SameSite=Lax/i)
  const token = l.cookie.match(/vm_token=([0-9a-f]{64})/)[1]

  const linhas = (await db.query('SELECT token FROM sessions')).rows.map(r => r.token)
  assert.ok(!linhas.includes(token), 'token em texto puro no banco')
  assert.ok(linhas.includes(sha(token)), 'hash do token não está no banco')

  const depois = (await db.query('SELECT senha FROM users WHERE email=$1', [EMAIL])).rows[0].senha
  if (!antes.startsWith('pbkdf2$')) assert.match(depois, /^pbkdf2\$600000\$/, 'hash antigo não foi regravado')
  assert.equal((await login()).status, 200, 'login falhou depois da regravação')

  // Só o cookie basta para ler.
  const me = await fetch(`${BASE}/auth/me`, { headers: { Cookie: `vm_token=${token}` } })
  assert.equal(me.status, 200)

  // Escrita só com cookie vinda de outro site é recusada (CSRF)...
  const fora = await fetch(`${BASE}/metas`, { method: 'POST', headers: {
    Cookie: `vm_token=${token}`, Origin: 'https://site-malicioso.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ nome: 'csrf', valor_objetivo: 10 }) })
  assert.equal(fora.status, 403)

  // ...e do próprio app passa.
  const sair = await fetch(`${BASE}/auth/logout`, { method: 'POST', headers: { Cookie: `vm_token=${token}`, Origin: RAIZ } })
  assert.equal(sair.status, 200)
  assert.match(sair.headers.get('set-cookie') || '', /Max-Age=0/)
  assert.equal((await fetch(`${BASE}/auth/me`, { headers: { Cookie: `vm_token=${token}` } })).status, 401)
})

test('token antigo no cabeçalho continua valendo e ganha o cookie', async () => {
  const l = await login()
  const r = await fetch(`${BASE}/auth/me`, { headers: { Authorization: `Bearer ${l.body.token}`, 'X-VM-Cliente': 'web' } })
  assert.equal(r.status, 200)
  assert.match(r.headers.get('set-cookie') || '', /vm_token=/)
})

test('limite de corpo: 3 MB em rota comum é recusado', async () => {
  const l = await login()
  const r = await fetch(`${BASE}/despesas`, { method: 'POST', headers: {
    Authorization: `Bearer ${l.body.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ descricao: 'x'.repeat(3 * 1024 * 1024), valor: 1, categoria: 'Outros', data: '2026-05-01' }) })
  assert.equal(r.status, 413)
})

test('senha nova com menos de 8 caracteres é recusada', async () => {
  const l = await login()
  const r = await fetch(`${BASE}/perfil/senha`, { method: 'PATCH', headers: {
    Authorization: `Bearer ${l.body.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ senha_atual: SENHA, nova_senha: '1234567' }) })
  assert.equal(r.status, 400)
})
