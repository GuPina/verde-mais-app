/**
 * VerdeMais — testes unitários de limite de cartão (`src/lib/limite-cartao.ts`)
 * ============================================================================
 * Valida a fonte única de verdade derivada de `card_charges` pendentes —
 * impedindo o retorno do bug de produção em que a coluna congelada
 * `cartoes.limite_disponivel` divergia do limite real após aumento/redução.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  limiteDoCartao,
  limitesDosCartoes,
  sqlLimiteDisponivel,
  sqlLimiteUtilizado,
} from '../src/lib/limite-cartao'
import { traduzir } from '../src/lib/d1-compat'
import { validarPayloadAjusteLimite } from '../src/routes/cartoes'

function dbFake(opcoes: {
  firstResult?: any
  allResults?: any[]
  onQuery?: (sql: string, args: any[]) => void
}) {
  let chamadas = 0
  const db = {
    chamadas: () => chamadas,
    prepare(sql: string) {
      return {
        bind(...args: any[]) {
          chamadas++
          opcoes.onQuery?.(sql, args)
          return {
            async first() { return opcoes.firstResult ?? null },
            async all() { return { results: opcoes.allResults ?? [] } },
          }
        },
      }
    },
  }
  return db as any
}

// ─── 1. limiteDoCartao ───────────────────────────────────────────────────────

test('limiteDoCartao: caso real de produção — aumento de limite para R$ 6.000 com R$ 900 pendentes', async () => {
  let sqlRecebido = ''
  let argsRecebidos: any[] = []
  const db = dbFake({
    firstResult: { total: 900 },
    onQuery: (sql, args) => { sqlRecebido = sql; argsRecebidos = args },
  })

  const r = await limiteDoCartao(db, 42, 6000)

  assert.deepEqual(r, {
    limite_total: 6000,
    limite_utilizado: 900,
    limite_disponivel: 5100,
    percentual_uso: 15,
  })
  assert.deepEqual(argsRecebidos, [42])
  assert.match(sqlRecebido, /FROM card_charges/)
  assert.match(sqlRecebido, /status = 'pendente'/)
  assert.doesNotMatch(sqlRecebido, /limite_disponivel/, 'não deve consultar a coluna legada congelada')
})

test('limiteDoCartao: cartão sem faturas pendentes (null ou 0) libera 100% do limite', async () => {
  for (const firstResult of [null, { total: 0 }, { total: null }]) {
    const r = await limiteDoCartao(dbFake({ firstResult }), 7, 2500)
    assert.deepEqual(r, {
      limite_total: 2500,
      limite_utilizado: 0,
      limite_disponivel: 2500,
      percentual_uso: 0,
    })
  }
})

test('limiteDoCartao: limite reduzido abaixo do utilizado mantém disponível negativo (não mascara estouro)', async () => {
  const r = await limiteDoCartao(dbFake({ firstResult: { total: 1450.5 } }), 9, 1000)
  assert.deepEqual(r, {
    limite_total: 1000,
    limite_utilizado: 1450.5,
    limite_disponivel: -450.5,
    percentual_uso: 145,
  })
})

test('limiteDoCartao: limite total zero ou negativo nunca gera NaN ou Infinity', async () => {
  const rZero = await limiteDoCartao(dbFake({ firstResult: { total: 150 } }), 1, 0)
  assert.deepEqual(rZero, {
    limite_total: 0,
    limite_utilizado: 150,
    limite_disponivel: -150,
    percentual_uso: 0,
  })
  assert.ok(Number.isFinite(rZero.percentual_uso))
})

test('limiteDoCartao: arredonda centavos sem lixo de ponto flutuante', async () => {
  const r = await limiteDoCartao(dbFake({ firstResult: { total: 0.1 + 0.2 } }), 3, 1000)
  assert.equal(r.limite_utilizado, 0.3)
  assert.equal(r.limite_disponivel, 999.7)
  assert.equal(r.percentual_uso, 0)

  const r2 = await limiteDoCartao(dbFake({ firstResult: { total: 333.334 } }), 3, 1000)
  assert.equal(r2.limite_utilizado, 333.33)
  assert.equal(r2.limite_disponivel, 666.67)
  assert.equal(r2.percentual_uso, 33)
})

// ─── 2. limitesDosCartoes (em lote, sem N+1) ─────────────────────────────────

test('limitesDosCartoes: busca todos os cartões do usuário em uma única query e devolve Map numérico', async () => {
  let sqlRecebido = ''
  let argsRecebidos: any[] = []
  const db = dbFake({
    allResults: [
      { id: '1', limite_total: '5000.00', utilizado: '1250.50' },
      { id: 2, limite_total: 3000, utilizado: 0 },
      { id: 3, limite_total: 1000, utilizado: 1200.25 },
    ],
    onQuery: (sql, args) => { sqlRecebido = sql; argsRecebidos = args },
  })

  const mapa = await limitesDosCartoes(db, 77)

  assert.equal(db.chamadas(), 1, 'deve executar exatamente 1 query (sem N+1)')
  assert.deepEqual(argsRecebidos, [77])
  assert.match(sqlRecebido, /LEFT JOIN card_charges cc ON cc\.card_id = c\.id AND cc\.status = 'pendente'/)
  assert.match(sqlRecebido, /GROUP BY c\.id, c\.limite_total/)

  assert.equal(mapa.size, 3)
  assert.deepEqual(mapa.get(1), {
    limite_total: 5000,
    limite_utilizado: 1250.5,
    limite_disponivel: 3749.5,
    percentual_uso: 25,
  })
  assert.deepEqual(mapa.get(2), {
    limite_total: 3000,
    limite_utilizado: 0,
    limite_disponivel: 3000,
    percentual_uso: 0,
  })
  assert.deepEqual(mapa.get(3), {
    limite_total: 1000,
    limite_utilizado: 1200.25,
    limite_disponivel: -200.25,
    percentual_uso: 120,
  })
})

test('limitesDosCartoes: usuário sem cartões retorna Map vazio', async () => {
  const mapa = await limitesDosCartoes(dbFake({ allResults: [] }), 999)
  assert.equal(mapa.size, 0)
})

// ─── 3. Expressões SQL auxiliares (`sqlLimiteDisponivel` e `sqlLimiteUtilizado`)

test('sqlLimiteDisponivel e sqlLimiteUtilizado: derivam de card_charges pendentes e funcionam após traduzir()', () => {
  const dispPadrao = sqlLimiteDisponivel()
  assert.match(dispPadrao, /cartoes\.limite_total/)
  assert.match(dispPadrao, /cc\.card_id = cartoes\.id AND cc\.status = 'pendente'/)
  assert.doesNotMatch(dispPadrao, /cartoes\.limite_disponivel/)

  const dispAlias = sqlLimiteDisponivel('c')
  const utilAlias = sqlLimiteUtilizado('c')
  assert.match(dispAlias, /c\.limite_total/)
  assert.match(dispAlias, /cc\.card_id = c\.id AND cc\.status = 'pendente'/)
  assert.match(utilAlias, /COALESCE\(\(SELECT SUM\(cc\.valor\) FROM card_charges cc/)
  assert.match(utilAlias, /cc\.card_id = c\.id AND cc\.status = 'pendente'/)

  const query = traduzir(
    `SELECT c.id, ${dispAlias} AS limite_disponivel, ${utilAlias} AS limite_utilizado FROM cartoes c WHERE c.user_id = ?`,
  )
  assert.match(query, /\$1/)
  assert.doesNotMatch(query, /\?/)
  assert.match(query, /FROM card_charges cc/)
})

// ─── 4. PATCH /api/cartoes/:id/limite (`validarPayloadAjusteLimite`) ─────────

test('validarPayloadAjusteLimite: aceita limite_total positivo e alias novo_limite', () => {
  assert.deepEqual(validarPayloadAjusteLimite({ limite_total: 8500.5 }), { ok: true, limite_total: 8500.5 })
  assert.deepEqual(validarPayloadAjusteLimite({ novo_limite: '6000' }), { ok: true, limite_total: 6000 })
})

test('validarPayloadAjusteLimite: recusa 409 quando tenta sobrescrever apenas limite_disponivel', () => {
  const r = validarPayloadAjusteLimite({ limite_disponivel: 3000 })
  assert.equal(r.ok, false)
  if (!r.ok) {
    assert.equal(r.status, 409)
    assert.ok(Array.isArray(r.como_resolver) && r.como_resolver.length >= 1)
  }
})

test('validarPayloadAjusteLimite: retorna 400 para payload vazio, zero, centavo zerado, booleano, negativo ou NaN', () => {
  for (const payload of [
    {},
    { limite_total: 0 },
    { limite_total: 0.001 },
    { limite_total: -100 },
    { limite_total: true },
    { limite_total: false },
    { limite_total: '' },
    { limite_total: '   ' },
    { limite_total: 'abc' },
    { limite_total: Infinity },
    null,
  ]) {
    const r = validarPayloadAjusteLimite(payload as any)
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.status, 400)
  }
})
