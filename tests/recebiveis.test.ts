/**
 * VerdeMais — contrato corrigido por índice
 * ============================================================================
 * Os números são os da Restituição Cooperativa do Gustavo, lidos do app em
 * 23/09/2026: 34 parcelas de R$ 1.147,33 (o mínimo contratual), total
 * contratado R$ 39.009,35, cinco parcelas recebidas com correção do INCC.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { corrigir, somar } from '../src/lib/recebiveis'

const MINIMO = 1147.33
const CONTRATADO = 39009.35
const N = 34

/** As cinco recebidas, como estão no banco, mais as 29 pendentes. */
function restituicaoCooperativa(recebidas: number[] = [1147.33, 1147.33, 1160.00, 1221.63, 1193.72]) {
  return Array.from({ length: N }, (_, i) => i < recebidas.length
    ? { numero_parcela: i + 1, valor_previsto: MINIMO, valor: recebidas[i], status: 'recebida' }
    : { numero_parcela: i + 1, valor_previsto: MINIMO, valor: MINIMO, status: 'pendente' })
}

test('a tela mostra os cinco números combinados', () => {
  const c = corrigir(CONTRATADO, restituicaoCooperativa())
  assert.equal(c.contratado, 39009.35, 'a base do contrato não pode se mexer')
  assert.equal(c.correcao, 133.36, 'a correção já recebida')
  assert.equal(c.corrigido, 39142.71, 'o total que deixa de ser fixo')
  assert.equal(c.recebido, 5870.01, 'confere com o total_recebido do app')
  assert.equal(c.a_receber, 33272.70, '29 parcelas no mínimo contratual')
  assert.equal(c.correcao_pct, 0.34)
  assert.equal(c.parcelas_recebidas, 5)
})

// O ponto do pedido: o total sobe a cada lançamento, em vez de ficar parado.
test('cada parcela lançada acima do mínimo move o total', () => {
  const totais = [0, 1, 2, 3, 4, 5].map(n =>
    corrigir(CONTRATADO, restituicaoCooperativa([1147.33, 1147.33, 1160.00, 1221.63, 1193.72].slice(0, n))).corrigido)

  assert.deepEqual(totais, [
    39009.35,   // nada recebido: o contratado
    39009.35,   // parcela 1 veio no mínimo: nada muda
    39009.35,   // parcela 2 idem
    39022.02,   // parcela 3 trouxe +12,67
    39096.32,   // parcela 4 trouxe +74,30
    39142.71,   // parcela 5 trouxe +46,39
  ])

  // E nunca desce: a correção é acumulada, não substituída.
  for (let i = 1; i < totais.length; i++) assert.ok(totais[i] >= totais[i - 1])
})

// As pendentes valem o mínimo, e só. Projetar índice sobre 29 meses a partir de
// quatro observações seria número inventado com cara de medição — e o INCC
// CAIU entre a parcela 4 e a 5 desta própria base.
test('as pendentes não são reprojetadas', () => {
  const c = corrigir(CONTRATADO, restituicaoCooperativa())
  const pendentes = N - c.parcelas_recebidas
  assert.equal(c.a_receber, Math.round((c.corrigido - c.recebido) * 100) / 100)
  // O que falta é exatamente o mínimo vezes o número de parcelas que faltam,
  // a menos do centavo de arredondamento entre 34 × 1.147,33 e o contratado.
  assert.ok(Math.abs(c.a_receber - pendentes * MINIMO) < 0.20,
    `a receber ${c.a_receber} contra ${pendentes} × ${MINIMO}`)
})

test('contrato sem nenhuma parcela recebida não inventa correção', () => {
  const c = corrigir(CONTRATADO, restituicaoCooperativa([]))
  assert.equal(c.correcao, 0)
  assert.equal(c.corrigido, CONTRATADO)
  assert.equal(c.recebido, 0)
  assert.equal(c.a_receber, CONTRATADO)
})

// Linha gravada antes da migração 0009 não tem previsto. Tratar o previsto
// ausente como zero faria o excedente ser o valor INTEIRO da parcela e a
// correção saltar milhares de reais — um total inflado com cara de correto.
test('parcela sem previsto gravado não vira correção', () => {
  const antigas = [
    { numero_parcela: 1, valor: 1147.33, status: 'recebida' },
    { numero_parcela: 2, valor: 1221.63, status: 'recebida' },
  ]
  const c = corrigir(CONTRATADO, antigas)
  assert.equal(c.correcao, 0)
  assert.equal(c.corrigido, CONTRATADO)
  assert.equal(c.recebido, 2368.96)
})

// Pelo contrato não acontece. Se acontecer, é denunciado e não somado em
// silêncio: um negativo escondido dentro da correção faria a tela dizer que o
// índice devolveu menos do que devolveu.
test('parcela abaixo do mínimo é denunciada, não somada', () => {
  const c = corrigir(CONTRATADO, [
    { numero_parcela: 1, valor_previsto: MINIMO, valor: 1160.00, status: 'recebida' },
    { numero_parcela: 2, valor_previsto: MINIMO, valor: 900.00, status: 'recebida' },
  ])
  assert.equal(c.correcao, 12.67, 'o excedente negativo não entra na correção')
  assert.equal(c.abaixo_do_minimo.length, 1)
  assert.deepEqual(c.abaixo_do_minimo[0], { numero: 2, previsto: 1147.33, recebido: 900 })
  // Mas o recebido continua sendo o que entrou de verdade.
  assert.equal(c.recebido, 2060.00)
})

test('somar contratos preserva as contas', () => {
  const a = corrigir(CONTRATADO, restituicaoCooperativa())
  const b = corrigir(10000, [
    { numero_parcela: 1, valor_previsto: 1000, valor: 1050, status: 'recebida' },
  ])
  const t = somar([a, b])
  assert.equal(t.contratado, 49009.35)
  assert.equal(t.correcao, 183.36)
  assert.equal(t.corrigido, 49192.71)
  assert.equal(t.recebido, 6920.01)
  assert.equal(t.parcelas_recebidas, 6)
})

// ─── Na tela de Recorrências ─────────────────────────────────────────────────
import { fluxoRecebimento } from '../src/lib/recebiveis'

test('recebimento parcelado vira entrada mês a mês: próxima parcela, atrasada e correção', () => {
  const ps = restituicaoCooperativa().map((p: any, i: number) => ({
    id: i + 1, numero_parcela: p.numero_parcela, valor: p.valor, valor_previsto: p.valor_previsto, status: p.status,
    data_prevista: `${2026 + Math.floor((5 + i) / 12)}-${String(((5 + i) % 12) + 1).padStart(2, '0')}-15`,
    data_recebimento: p.status === 'recebida' ? `2026-${String(6 + i).padStart(2, '0')}-15` : null,
  }))
  const f = fluxoRecebimento({ id: 7, descricao: 'Restituição Cooperativa' }, ps, '2026-11-20')
  assert.equal(f.recebidas, 5)
  assert.equal(f.pendentes, 29)
  assert.deepEqual(f.proxima, { numero: 6, data: '2026-11-15', valor: 1147.33 })
  assert.equal(f.em_atraso, 1, 'a parcela de 15/11 já passou e não foi recebida')
  assert.equal(f.valor_mensal, 1147.33)
  assert.equal(f.por_mes['2026-12'], 1147.33)
  assert.equal(f.passadas.reduce((s, p) => s + p.correcao, 0).toFixed(2), '133.36')
  assert.equal(f.total_a_receber, Math.round(29 * 1147.33 * 100) / 100)
})

// ─── Recebimento parcial ─────────────────────────────────────────────────────
import { dividirParcial } from '../src/lib/recebiveis'

test('parcela 5: 536,02 de 1.193,72 — o restante vira parcela e o contrato não perde um centavo', () => {
  const d = dividirParcial({ previsto: 1147.33, original: 1193.72, pago: 536.02 })!
  assert.deepEqual(d, { restante: 657.7, previsto_recebida: 536.02, previsto_saldo: 611.31 })
  // O mínimo contratual se divide sem sobra nem falta.
  assert.equal(Math.round((d.previsto_recebida + d.previsto_saldo) * 100) / 100, 1147.33)
  // Quando o saldo entrar inteiro, a correção do mês aparece nele: 1.193,72 − 1.147,33.
  assert.equal(Math.round((d.restante - d.previsto_saldo) * 100) / 100, 46.39)

  // O contrato inteiro, antes e depois do saldo entrar.
  const base = restituicaoCooperativa([1147.33, 1147.33, 1160.00, 1221.63])
  const antes = corrigir(CONTRATADO, [...base.slice(0, 4),
    { numero_parcela: 5, valor: 536.02, valor_previsto: d.previsto_recebida, status: 'recebida' },
    { numero_parcela: 5, valor: d.restante, valor_previsto: d.previsto_saldo, status: 'pendente' },
    ...base.slice(5)])
  assert.equal(antes.contratado, CONTRATADO)
  assert.deepEqual(antes.abaixo_do_minimo, [], 'a parte recebida não pode parecer abaixo do mínimo')
  const depois = corrigir(CONTRATADO, [...base.slice(0, 4),
    { numero_parcela: 5, valor: 536.02, valor_previsto: d.previsto_recebida, status: 'recebida' },
    { numero_parcela: 5, valor: 657.70, valor_previsto: d.previsto_saldo, status: 'recebida' },
    ...base.slice(5)])
  assert.equal(Math.round((depois.correcao - antes.correcao) * 100) / 100, 46.39)
})

test('parcial acima do mínimo: o saldo é só correção; pagou tudo: não há saldo', () => {
  assert.deepEqual(dividirParcial({ previsto: 1147.33, original: 1193.72, pago: 1150 }),
    { restante: 43.72, previsto_recebida: 1147.33, previsto_saldo: 0 })
  assert.equal(dividirParcial({ previsto: 1147.33, original: 1193.72, pago: 1193.72 }), null)
  assert.equal(dividirParcial({ previsto: 1147.33, original: 1193.72, pago: 1300 }), null)
  assert.equal(dividirParcial({ previsto: 1147.33, original: 0, pago: 500 }), null)
})

test('saldo vira uma parcela a mais (35), sem data: não atrasa e não é a próxima', () => {
  const ps = restituicaoCooperativa([1147.33, 1147.33, 1160.00, 1221.63]).map((p: any, i: number) => ({
    id: i + 1, numero_parcela: p.numero_parcela, valor: p.valor, valor_previsto: p.valor_previsto, status: p.status,
    data_prevista: `2027-${String((i % 12) + 1).padStart(2, '0')}-15`,
  }))
  ps[4] = { ...ps[4], valor: 536.02, valor_previsto: 536.02, status: 'recebida' }
  ps.push({ id: 99, numero_parcela: 35, valor: 657.70, valor_previsto: 611.31, status: 'pendente', data_prevista: null } as any)
  const f = fluxoRecebimento({ id: 1, descricao: 'R' }, ps as any, '2026-12-01')
  assert.equal(f.total_parcelas, 35)
  assert.equal(f.recebidas, 5)
  assert.equal(f.em_atraso, 0, 'saldo sem data contado como atrasado')
  assert.equal(f.proxima?.numero, 6, 'a próxima é a primeira com data')
  assert.equal(f.sem_data, 657.7)
  assert.ok(!Object.keys(f.por_mes).includes(''), 'mês vazio em por_mes')
  assert.equal(f.proximas.find(p => p.numero === 35)?.data, null)
})

test('saldo antigo (mesmo número da parcela) continua contando certo', () => {
  const ps = restituicaoCooperativa([1147.33, 1147.33, 1160.00, 1221.63]).map((p: any, i: number) => ({
    id: i + 1, numero_parcela: p.numero_parcela, valor: p.valor, valor_previsto: p.valor_previsto, status: p.status,
    data_prevista: `2027-${String((i % 12) + 1).padStart(2, '0')}-15`,
  }))
  ps[4] = { ...ps[4], valor: 536.02, valor_previsto: 536.02, status: 'recebida' }
  ps.push({ id: 99, numero_parcela: 5, valor: 657.70, valor_previsto: 611.31, status: 'pendente', data_prevista: '2026-10-15' } as any)
  const f = fluxoRecebimento({ id: 1, descricao: 'R' }, ps as any, '2026-12-01')
  assert.equal(f.total_parcelas, 34)
  assert.equal(f.recebidas, 4)
})
