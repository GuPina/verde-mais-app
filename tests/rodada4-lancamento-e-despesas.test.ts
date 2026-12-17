import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import despesasRoutes from '../src/routes/despesas'
import { hojeBR } from '../src/lib/hoje'

function amanhaBR(): string {
  const hoje = hojeBR()
  const [y, m, d] = hoje.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + 1))
  return dt.toISOString().slice(0, 10)
}

function criarDbFakeDespesas() {
  const updates: Array<{ sql: string; args: any[] }> = []
  const db = {
    updates,
    prepare(sql: string) {
      return {
        bind(...args: any[]) {
          return {
            async first() {
              if (/FROM sessions/i.test(sql)) {
                return { uid: 7, nome: 'Teste', email: 'teste@verdemais.app', plano: 'pro', perfil_investidor: 'moderado' }
              }
              if (/SELECT \* FROM despesas/i.test(sql)) {
                return { id: 101, user_id: 7, descricao: 'Conta de luz', valor: 180, status: 'pendente', cartao_id: null }
              }
              return null
            },
            async all() {
              return { results: [] }
            },
            async run() {
              if (/^\s*UPDATE\s+despesas/i.test(sql)) {
                updates.push({ sql, args })
              }
              return { success: true, meta: { changes: 1, last_row_id: 101 } }
            },
          }
        },
      }
    },
  }
  return db as any
}

const HEADERS_AUTH = {
  'Content-Type': 'application/json',
  Authorization: 'Bearer token-teste-rodada4',
}

describe('Trava data_pagamento não futura em PATCH /api/despesas/bulk-pagar e PATCH /api/despesas/:id', () => {
  it('PATCH /bulk-pagar rejeita data_pagamento futura com HTTP 400 sem atualizar o banco', async () => {
    const db = criarDbFakeDespesas()
    const res = await despesasRoutes.request('/bulk-pagar', {
      method: 'PATCH',
      headers: HEADERS_AUTH,
      body: JSON.stringify({ ids: [101], data_pagamento: amanhaBR() }),
    }, { DB: db })

    assert.equal(res.status, 400)
    const json = await res.json() as any
    assert.match(String(json.error || ''), /futuro/i)
    assert.equal(db.updates.length, 0)
  })

  it('PATCH /bulk-pagar aceita data_pagamento hoje (BRT) e passada com HTTP 200', async () => {
    for (const dataPag of [hojeBR(), '2025-01-10']) {
      const db = criarDbFakeDespesas()
      const res = await despesasRoutes.request('/bulk-pagar', {
        method: 'PATCH',
        headers: HEADERS_AUTH,
        body: JSON.stringify({ ids: [101], data_pagamento: dataPag }),
      }, { DB: db })

      assert.equal(res.status, 200)
      const json = await res.json() as any
      assert.equal(json.success, true)
      assert.equal(json.atualizadas, 1)
      assert.equal(db.updates.length, 1)
      assert.equal(db.updates[0].args[0], dataPag)
    }
  })

  it('PATCH /:id rejeita status=pago com data_pagamento futura (HTTP 400) sem atualizar o banco', async () => {
    const db = criarDbFakeDespesas()
    const res = await despesasRoutes.request('/101', {
      method: 'PATCH',
      headers: HEADERS_AUTH,
      body: JSON.stringify({ status: 'pago', data_pagamento: amanhaBR() }),
    }, { DB: db })

    assert.equal(res.status, 400)
    const json = await res.json() as any
    assert.match(String(json.error || ''), /futuro/i)
    assert.equal(db.updates.length, 0)
  })

  it('PATCH /:id aceita status=pago com data_pagamento hoje (BRT) e passada (HTTP 200)', async () => {
    for (const dataPag of [hojeBR(), '2025-01-10']) {
      const db = criarDbFakeDespesas()
      const res = await despesasRoutes.request('/101', {
        method: 'PATCH',
        headers: HEADERS_AUTH,
        body: JSON.stringify({ status: 'pago', data_pagamento: dataPag }),
      }, { DB: db })

      assert.equal(res.status, 200)
      const json = await res.json() as any
      assert.equal(json.success, true)
      assert.equal(db.updates.length, 1)
      assert.ok(db.updates[0].args.includes(dataPag))
    }
  })
})

describe('Contratos de frontend — Modal Unificado de Lançamento e Cartões', () => {
  it('terminal-lancamento-modal.js cumpre zero inline handlers, zero JSON.stringify, zero emojis e wrappers VM.*', () => {
    const src = readFileSync(resolve(process.cwd(), 'public/static/terminal-lancamento-modal.js'), 'utf8')
    assert.doesNotMatch(src, /\bon(click|change|input|submit|keydown|keyup|blur|focus)\s*=/i)
    assert.doesNotMatch(src, /JSON\.stringify\s*\(/)
    assert.doesNotMatch(src, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, 'não deve conter emojis')
    assert.match(src, /window\.VMTerminalLancamento\s*=/)
    assert.match(src, /vm\.abrirLancamentoRapido\s*=/)
    assert.match(src, /vm\.modalDespesa\s*=/)
    assert.match(src, /vm\.modalReceita\s*=/)
  })

  it('terminal-cartoes-modais.js substituiu emoji ⛔ por ícone Font Awesome fa-ban', () => {
    const src = readFileSync(resolve(process.cwd(), 'public/static/terminal-cartoes-modais.js'), 'utf8')
    assert.doesNotMatch(src, /⛔/)
    assert.match(src, /fa-ban/)
  })

  it('src/index.tsx carrega terminal-lancamento-modal.js via ativo()', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/index.tsx'), 'utf8')
    assert.match(src, /ativo\('\/static\/terminal-lancamento-modal\.js'\)/)
  })
})
