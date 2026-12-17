/**
 * VerdeMais — testes unitários de competência de despesa (`src/lib/competencia.ts`)
 * ============================================================================
 * Garante a regra única de fluxo de caixa entre todas as telas (Dashboard,
 * Despesas, Relatórios, Comparativo, Score, Projeção e Recorrências), além da
 * compatibilidade com a camada de tradução SQLite → Postgres (`d1-compat.ts`).
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  competenciaData,
  dataDeOcorrencia,
  competenciaMes,
  competenciaAno,
  filtroCompetencia,
  filtroCompetenciaAno,
  filtroSemAporte,
  filtroApenasAporte,
  filtroNaoCancelada,
  filtroDespesaDoMes,
  filtroDespesaDoAno,
  mesDoisDigitos,
} from '../src/lib/competencia'
import { traduzir } from '../src/lib/d1-compat'

type LinhaDespesa = {
  id: number
  status: 'pago' | 'pendente' | 'atrasado' | 'cancelado'
  data: string | null
  vencimento: string | null
  data_pagamento: string | null
  tipo?: string | null
  eh_aporte_patrimonial?: number | null
  valor: number
}

/** Avaliador em memória espelhando exatamente as expressões de `competencia.ts`. */
function dataCompetenciaDaLinha(r: LinhaDespesa): string | null {
  return r.status === 'pago'
    ? (r.data_pagamento ?? r.data)
    : (r.vencimento ?? r.data)
}

function ehAporte(r: LinhaDespesa): boolean {
  return (r.tipo ?? 'normal') === 'aporte' || (r.eh_aporte_patrimonial ?? 0) === 1
}

function entraNoMes(r: LinhaDespesa, mes: string, ano: string): boolean {
  if (r.status === 'cancelado') return false
  if (ehAporte(r)) return false
  const dt = dataCompetenciaDaLinha(r)
  if (!dt) return false
  return dt.slice(5, 7) === mes && dt.slice(0, 4) === ano
}

// ─── 1. Expressões de data de competência e ocorrência ───────────────────────

test('competenciaData: usa data_pagamento/data quando paga e vencimento/data caso contrário', () => {
  const semAlias = competenciaData()
  assert.match(semAlias, /CASE WHEN status = 'pago'/)
  assert.match(semAlias, /THEN COALESCE\(data_pagamento, data\)/)
  assert.match(semAlias, /ELSE COALESCE\(vencimento, data\) END/)

  const comAlias = competenciaData('d')
  assert.match(comAlias, /CASE WHEN d\.status = 'pago'/)
  assert.match(comAlias, /THEN COALESCE\(d\.data_pagamento, d\.data\)/)
  assert.match(comAlias, /ELSE COALESCE\(d\.vencimento, d\.data\) END/)
})

test('dataDeOcorrencia: ancora em COALESCE(data, vencimento), com e sem alias', () => {
  assert.equal(dataDeOcorrencia(), 'COALESCE(data, vencimento)')
  assert.equal(dataDeOcorrencia('d'), 'COALESCE(d.data, d.vencimento)')
})

// ─── 2. Compatibilidade com tradução SQLite → Postgres (`d1-compat`) ─────────

test('competenciaMes e competenciaAno: traduzem strftime com COALESCE aninhado para substr no Postgres', () => {
  const sqlMes = traduzir(`SELECT ${competenciaMes('d')} FROM despesas d WHERE ${filtroCompetencia('d')}`)
  assert.doesNotMatch(sqlMes, /\bstrftime\s*\(/i, 'strftime não foi traduzido')
  assert.match(sqlMes, /substr\(COALESCE\(d\.data_pagamento, d\.data\),\s*6,\s*2\)/)
  assert.match(sqlMes, /substr\(COALESCE\(d\.vencimento, d\.data\),\s*6,\s*2\)/)
  assert.match(sqlMes, /substr\(COALESCE\(d\.data_pagamento, d\.data\),\s*1,\s*4\)/)
  assert.match(sqlMes, /substr\(COALESCE\(d\.vencimento, d\.data\),\s*1,\s*4\)/)
  assert.match(sqlMes, /\$1/)
  assert.match(sqlMes, /\$2/)
  assert.doesNotMatch(sqlMes, /\$3/, 'filtroCompetencia deve consumir exatamente 2 placeholders')

  const sqlAno = traduzir(`SELECT ${competenciaAno()} FROM despesas WHERE ${filtroCompetenciaAno()}`)
  assert.doesNotMatch(sqlAno, /\bstrftime\s*\(/i)
  assert.match(sqlAno, /\$1/)
  assert.doesNotMatch(sqlAno, /\$2/, 'filtroCompetenciaAno deve consumir exatamente 1 placeholder')
})

// ─── 3. Filtros de aporte e cancelamento ─────────────────────────────────────

test('filtroSemAporte e filtroApenasAporte: são complementares com e sem alias', () => {
  assert.equal(
    filtroSemAporte(),
    "COALESCE(tipo,'normal') != 'aporte' AND COALESCE(eh_aporte_patrimonial, 0) = 0",
  )
  assert.equal(
    filtroSemAporte('d'),
    "COALESCE(d.tipo,'normal') != 'aporte' AND COALESCE(d.eh_aporte_patrimonial, 0) = 0",
  )
  assert.equal(
    filtroApenasAporte(),
    "(COALESCE(tipo,'normal') = 'aporte' OR COALESCE(eh_aporte_patrimonial, 0) = 1)",
  )
  assert.equal(
    filtroApenasAporte('d'),
    "(COALESCE(d.tipo,'normal') = 'aporte' OR COALESCE(d.eh_aporte_patrimonial, 0) = 1)",
  )

  // Validação da partição lógica para todas as combinações de tipo / flag / null
  const casos: Array<{ tipo: string | null; flag: number | null; esperadoAporte: boolean }> = [
    { tipo: null, flag: null, esperadoAporte: false },
    { tipo: 'normal', flag: 0, esperadoAporte: false },
    { tipo: 'aporte', flag: 0, esperadoAporte: true },
    { tipo: 'aporte', flag: null, esperadoAporte: true },
    { tipo: 'normal', flag: 1, esperadoAporte: true },
    { tipo: null, flag: 1, esperadoAporte: true },
    { tipo: 'aporte', flag: 1, esperadoAporte: true },
  ]
  for (const c of casos) {
    const sem = (c.tipo ?? 'normal') !== 'aporte' && (c.flag ?? 0) === 0
    const apenas = (c.tipo ?? 'normal') === 'aporte' || (c.flag ?? 0) === 1
    assert.equal(apenas, c.esperadoAporte)
    assert.equal(sem, !apenas, 'filtroSemAporte deve ser a negação exata de filtroApenasAporte')
  }
})

test('filtroNaoCancelada: exclui status cancelado com e sem alias', () => {
  assert.equal(filtroNaoCancelada(), "status != 'cancelado'")
  assert.equal(filtroNaoCancelada('d'), "d.status != 'cancelado'")
})

// ─── 4. Blocos compostos (`filtroDespesaDoMes` e `filtroDespesaDoAno`) ───────

test('filtroDespesaDoMes e filtroDespesaDoAno: começam com AND e preservam número de placeholders', () => {
  const mes = filtroDespesaDoMes('d')
  assert.match(mes.trimStart(), /^AND /)
  assert.ok(mes.includes(filtroNaoCancelada('d')))
  assert.ok(mes.includes(filtroSemAporte('d')))
  assert.ok(mes.includes(filtroCompetencia('d')))
  assert.equal((mes.match(/\?/g) || []).length, 2, 'filtroDespesaDoMes deve consumir 2 placeholders (mês, ano)')

  const ano = filtroDespesaDoAno('d')
  assert.match(ano.trimStart(), /^AND /)
  assert.ok(ano.includes(filtroNaoCancelada('d')))
  assert.ok(ano.includes(filtroSemAporte('d')))
  assert.ok(ano.includes(filtroCompetenciaAno('d')))
  assert.equal((ano.match(/\?/g) || []).length, 1, 'filtroDespesaDoAno deve consumir 1 placeholder (ano)')

  // Tradução completa da query de soma mensal
  const sql = traduzir(`SELECT COALESCE(SUM(d.valor), 0) FROM despesas d WHERE d.user_id = ?${mes}`)
  assert.match(sql, /\$1/)
  assert.match(sql, /\$2/)
  assert.match(sql, /\$3/)
  assert.doesNotMatch(sql, /\$4/)
  assert.doesNotMatch(sql, /\?/)
})

// ─── 5. Regra de negócio ponta a ponta (cenário de divergência entre telas) ──

test('regra de competência: paga cai na data do pagamento, pendente no vencimento, aporte e cancelada ficam fora', () => {
  const lancamentos: LinhaDespesa[] = [
    // Paga em agosto (data_pagamento prevalece sobre data/vencimento de julho)
    { id: 1, status: 'pago', data: '2026-07-25', vencimento: '2026-07-30', data_pagamento: '2026-08-02', valor: 1000 },
    // Paga sem data_pagamento -> cai para `data`
    { id: 2, status: 'pago', data: '2026-08-10', vencimento: '2026-09-10', data_pagamento: null, valor: 500 },
    // Pendente lançada em julho mas vence em agosto -> entra em agosto
    { id: 3, status: 'pendente', data: '2026-07-20', vencimento: '2026-08-15', data_pagamento: null, valor: 800 },
    // Pendente sem vencimento -> cai para `data`
    { id: 4, status: 'pendente', data: '2026-08-18', vencimento: null, data_pagamento: null, valor: 200 },
    // Atrasada vencida em julho -> NÃO deve entrar em agosto
    { id: 5, status: 'atrasado', data: '2026-07-01', vencimento: '2026-07-10', data_pagamento: null, valor: 400 },
    // Paga em julho mesmo vencendo em agosto -> conta em julho, não agosto
    { id: 6, status: 'pago', data: '2026-07-28', vencimento: '2026-08-05', data_pagamento: '2026-07-28', valor: 300 },
    // Cancelada em agosto -> nunca soma
    { id: 7, status: 'cancelado', data: '2026-08-12', vencimento: '2026-08-12', data_pagamento: null, valor: 999 },
    // Aporte por tipo -> fora da soma de despesa
    { id: 8, status: 'pago', data: '2026-08-05', vencimento: '2026-08-05', data_pagamento: '2026-08-05', tipo: 'aporte', valor: 1500 },
    // Aporte por flag patrimonial -> fora da soma de despesa
    { id: 9, status: 'pago', data: '2026-08-06', vencimento: '2026-08-06', data_pagamento: '2026-08-06', eh_aporte_patrimonial: 1, valor: 750 },
  ]

  const agosto = lancamentos.filter(r => entraNoMes(r, mesDoisDigitos(8), '2026'))
  assert.deepEqual(agosto.map(r => r.id), [1, 2, 3, 4])
  assert.equal(agosto.reduce((s, r) => s + r.valor, 0), 2500)

  const julho = lancamentos.filter(r => entraNoMes(r, mesDoisDigitos(7), '2026'))
  assert.deepEqual(julho.map(r => r.id), [5, 6])
  assert.equal(julho.reduce((s, r) => s + r.valor, 0), 700)
})

// ─── 6. Formatação de mês ────────────────────────────────────────────────────

test('mesDoisDigitos: padroniza números e strings de 1 a 12 para dois dígitos', () => {
  const pares: Array<[string | number, string]> = [
    [1, '01'], ['1', '01'], [8, '08'], ['8', '08'], [9, '09'],
    [10, '10'], ['10', '10'], [12, '12'], ['12', '12'], ['03', '03'],
  ]
  for (const [entrada, esperado] of pares) {
    assert.equal(mesDoisDigitos(entrada), esperado, String(entrada))
  }
})
