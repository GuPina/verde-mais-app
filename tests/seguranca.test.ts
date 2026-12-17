import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { ipDoCliente } from '../src/lib/seguranca'
import { resolverSslPg, traduzir } from '../src/lib/d1-compat'
import { montarConsultaTabelaAdmin } from '../src/routes/admin'

function fakeContext(headers: Record<string, string>, env: Record<string, any> = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    env,
    req: {
      header: (name: string) => lower[name.toLowerCase()],
    },
  }
}

describe('ipDoCliente (anti-spoofing de rate limit)', () => {
  it('ignora CF-Connecting-IP forjado quando TRUST_CLOUDFLARE não está ativo', () => {
    const c = fakeContext({
      'CF-Connecting-IP': '1.1.1.1',
      'X-Forwarded-For': '9.9.9.9, 200.10.20.30',
    })
    assert.equal(ipDoCliente(c), '200.10.20.30')
  })

  it('usa o último IP de X-Forwarded-For (adicionado pelo proxy confiável) evitando spoofing à esquerda', () => {
    const c = fakeContext({
      'X-Forwarded-For': '127.0.0.1, 8.8.8.8, 177.55.44.33',
    })
    assert.equal(ipDoCliente(c), '177.55.44.33')
  })

  it('respeita TRUST_PROXY_HOPS quando há mais de um proxy confiável', () => {
    const c = fakeContext(
      { 'X-Forwarded-For': '1.2.3.4, 177.55.44.33, 10.0.0.5' },
      { TRUST_PROXY_HOPS: '2' },
    )
    assert.equal(ipDoCliente(c), '177.55.44.33')
  })

  it('aceita CF-Connecting-IP apenas quando TRUST_CLOUDFLARE=true', () => {
    const c = fakeContext(
      { 'CF-Connecting-IP': '189.10.20.30', 'X-Forwarded-For': '10.0.0.1' },
      { TRUST_CLOUDFLARE: 'true' },
    )
    assert.equal(ipDoCliente(c), '189.10.20.30')
  })

  it('faz fallback para X-Real-IP e socket.remoteAddress', () => {
    assert.equal(ipDoCliente(fakeContext({ 'X-Real-IP': '203.0.113.5' })), '203.0.113.5')
    assert.equal(
      ipDoCliente(fakeContext({}, { incoming: { socket: { remoteAddress: '198.51.100.7' } } })),
      '198.51.100.7',
    )
    assert.equal(ipDoCliente(fakeContext({})), 'desconhecido')
  })
})

describe('resolverSslPg (validação de certificado TLS)', () => {
  it('desabilita SSL apenas para localhost, 127.0.0.1 ou sslmode=disable', () => {
    assert.equal(resolverSslPg('postgres://user:pass@localhost:5432/db'), false)
    assert.equal(resolverSslPg('postgres://user:pass@127.0.0.1:5432/db'), false)
    assert.equal(resolverSslPg('postgres://user:pass@db.example.com:5432/db?sslmode=disable'), false)
  })

  it('exige rejectUnauthorized=true por padrão para hosts remotos (Neon)', () => {
    const prev = process.env.PG_SSL_REJECT_UNAUTHORIZED
    delete process.env.PG_SSL_REJECT_UNAUTHORIZED
    try {
      assert.deepEqual(
        resolverSslPg('postgres://user:pass@ep-cool-123-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require'),
        { rejectUnauthorized: true },
      )
    } finally {
      if (prev !== undefined) process.env.PG_SSL_REJECT_UNAUTHORIZED = prev
    }
  })

  it('permite opt-out explícito via PG_SSL_REJECT_UNAUTHORIZED=false', () => {
    const prev = process.env.PG_SSL_REJECT_UNAUTHORIZED
    process.env.PG_SSL_REJECT_UNAUTHORIZED = 'false'
    try {
      assert.deepEqual(
        resolverSslPg('postgres://user:pass@ep-cool-123.us-east-1.aws.neon.tech/neondb'),
        { rejectUnauthorized: false },
      )
    } finally {
      if (prev === undefined) delete process.env.PG_SSL_REJECT_UNAUTHORIZED
      else process.env.PG_SSL_REJECT_UNAUTHORIZED = prev
    }
  })
})

describe('montarConsultaTabelaAdmin (compatibilidade com d1-compat.traduzir)', () => {
  it('gera SQL válido no Postgres após traduzir() sem aspas simples em tabela ou coluna', () => {
    const { countSql, dataSql } = montarConsultaTabelaAdmin('users', ['email', 'id', 'nome'], '')
    const countPg = traduzir(countSql)
    const dataPg = traduzir(dataSql)

    assert.equal(countPg, 'SELECT COUNT(*) as n FROM users t')
    assert.equal(dataPg, 'SELECT * FROM users t ORDER BY id DESC LIMIT $1 OFFSET $2')
    assert.ok(!countPg.includes("'users'"))
    assert.ok(!dataPg.includes("'users'") && !dataPg.includes("'id'"))
  })

  it('usa primeira coluna segura quando não existe id e ctid quando sem colunas válidas', () => {
    const semId = montarConsultaTabelaAdmin('schema_migrations', ['versao', 'aplicada_em'], '0021')
    assert.equal(
      traduzir(semId.dataSql),
      'SELECT * FROM schema_migrations t WHERE LOWER(CAST(t AS TEXT)) ILIKE LOWER($1) ORDER BY versao DESC LIMIT $2 OFFSET $3',
    )

    const semCols = montarConsultaTabelaAdmin('audit_log', ['col-invalida', 'outra;drop'], '')
    assert.equal(
      traduzir(semCols.dataSql),
      'SELECT * FROM audit_log t ORDER BY ctid DESC LIMIT $1 OFFSET $2',
    )
  })

  it('rejeita nome de tabela fora de /^[a-zA-Z0-9_]+$/', () => {
    assert.throws(() => montarConsultaTabelaAdmin('users; DROP TABLE users', ['id'], ''), /inválido/i)
    assert.throws(() => montarConsultaTabelaAdmin('"users"', ['id'], ''), /inválido/i)
  })
})
