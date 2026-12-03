import test from 'node:test'
import assert from 'node:assert/strict'
import { hojeBR, mesBR, anoBR, mesNumBR, agoraBR } from '../src/lib/hoje'
import { traduzir } from '../src/lib/d1-compat'

test('hojeBR: 22h30 de Brasília no último dia do mês ainda é o mesmo dia e mês', () => {
  const t = new Date('2026-12-01T01:30:00Z') // 30/11 22:30 em Brasília
  assert.equal(hojeBR(t), '2026-11-30')
  assert.equal(mesBR(t), '2026-11')
  assert.equal(mesNumBR(t), 11)
  const t2 = new Date('2027-01-01T02:00:00Z') // 31/12/2026 23h
  assert.equal(anoBR(t2), 2026)
})

test('agoraBR: getters dão o calendário de Brasília', () => {
  const a = agoraBR(new Date('2026-12-01T01:30:00Z'))
  assert.equal(a.getUTCFullYear(), 2026)
  assert.equal(a.getUTCMonth(), 10)
  assert.equal(a.getUTCDate(), 30)
  assert.equal(a.getUTCHours(), 22)
  const b = agoraBR(new Date('2026-06-15T15:00:00Z'))
  assert.equal(b.toISOString().slice(0, 16), '2026-06-15T12:00')
})

test('SQL: date(now) e mês corrente usam Brasília; carimbo de hora continua UTC', () => {
  assert.match(traduzir("SELECT date('now')"), /America\/Sao_Paulo/)
  assert.match(traduzir("SELECT strftime('%Y-%m','now','-1 month')"), /America\/Sao_Paulo/)
  assert.match(traduzir("SELECT datetime('now')"), /'UTC'/)
  assert.doesNotMatch(traduzir("SELECT date('now','localtime')"), /::interval/)
})
