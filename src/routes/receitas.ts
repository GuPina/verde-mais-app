import { transacional } from '../lib/transacional'
import { Hono } from 'hono'
import { requireAuth } from './auth'
import { ERRO_DATA, normalizarData } from '../lib/validacao'
import { getLimites, MSG_UPGRADE } from './planos'
import { ensureTag, tagReceita, COR_MODULO } from '../utils/tags-helper'
import { autoVincular } from '../lib/recorrencias-db'

type Bindings = { DB: D1Database; OPENAI_API_KEY: string; OPENAI_BASE_URL: string }
type Variables = { user: { id: number; nome: string; email: string; plano: string } }

const receitas = new Hono<{ Bindings: Bindings; Variables: Variables }>()
const MAX_DESCRICAO = 500
const MAX_VALOR = 1_000_000_000
const MAX_LIMIT = 10_000

function arredondarCentavos(valor: any): number {
  return Math.round((Number(valor) || 0) * 100) / 100
}

function parseValorPositivo(valor: unknown): number | null {
  if (typeof valor === 'string' && !/^\d+(\.\d+)?$/.test(valor.trim())) return null
  const n = typeof valor === 'number' ? valor : parseFloat(String(valor))
  if (!Number.isFinite(n) || n <= 0 || n > MAX_VALOR) return null
  return Math.round(n * 100) / 100
}

function parseInteiroPositivo(valor: unknown): number | null {
  if (typeof valor !== 'string' && typeof valor !== 'number') return null
  const texto = String(valor)
  if (!/^\d+$/.test(texto)) return null
  const n = parseInt(texto, 10)
  return n > 0 ? n : null
}

function parsePaginacao(limit: string, offset: string): { limitNum: number; offsetNum: number } | { error: string } {
  if (!/^\d+$/.test(limit) || !/^\d+$/.test(offset)) return { error: 'Paginação inválida.' }
  const limitNum = parseInt(limit, 10)
  const offsetNum = parseInt(offset, 10)
  if (limitNum < 1 || limitNum > MAX_LIMIT || offsetNum < 0) return { error: `limit deve ficar entre 1 e ${MAX_LIMIT}, e offset deve ser 0 ou maior.` }
  return { limitNum, offsetNum }
}

function validarMesAno(mes?: string, ano?: string): { mesParam?: string; anoParam?: string; error?: string } {
  if (mes) {
    if (!/^\d{1,2}$/.test(mes)) return { error: 'Mês inválido. Use 1 a 12.' }
    const mesNum = parseInt(mes, 10)
    if (mesNum < 1 || mesNum > 12) return { error: 'Mês inválido. Use 1 a 12.' }
    if (!ano) return { error: 'Ano é obrigatório ao filtrar por mês.' }
    return { mesParam: String(mesNum).padStart(2, '0'), anoParam: ano }
  }
  return { anoParam: ano }
}

function validarAno(ano?: string): string | null {
  if (!ano) return null
  if (!/^\d{4}$/.test(ano)) return null
  const n = parseInt(ano, 10)
  return n >= 1900 && n <= 2100 ? ano : null
}

function idsValidos(ids: unknown): number[] | null {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200) return null
  const parsed = ids.map(parseInteiroPositivo)
  if (parsed.some(id => !id)) return null
  return [...new Set(parsed as number[])]
}

// Mapa de normalização de categorias legadas (lowercase sem acento → Title Case padrão do frontend)
// IMPORTANTE: SQLite LOWER() não normaliza acentos, então usamos aliases explícitos para o filtro
const CATEGORIA_NORMALIZE: Record<string, string> = {
  salario: 'Salário',
  freelance: 'Freelance',
  'renda extra': 'Renda Extra',
  investimentos: 'Investimentos',
  aluguel: 'Aluguel',
  dividendos: 'Dividendos',
  dividendo: 'Dividendos',
  vendas: 'Vendas',
  bonus: 'Bônus',
  '13 salario': '13º Salário',
  ferias: 'Férias',
  reembolso: 'Reembolso',
  presente: 'Presente',
  outros: 'Outros',
}

// Mapa reverso: valor normalizado → lista de aliases que representam o mesmo grupo
const CATEGORIA_ALIASES: Record<string, string[]> = {
  'Salário':      ['Salário', 'salário', 'Salario', 'salario', 'SALÁRIO', 'SALARIO'],
  'Freelance':    ['Freelance', 'freelance', 'FREELANCE'],
  'Renda Extra':  ['Renda Extra', 'renda extra', 'RENDA EXTRA'],
  'Investimentos':['Investimentos', 'investimentos', 'INVESTIMENTOS'],
  'Aluguel':      ['Aluguel', 'aluguel', 'ALUGUEL'],
  'Dividendos':   ['Dividendos', 'dividendos', 'dividendo', 'DIVIDENDOS'],
  'Vendas':       ['Vendas', 'vendas', 'VENDAS'],
  'Bônus':        ['Bônus', 'bonus', 'Bonus', 'bônus', 'BÔNUS', 'BONUS'],
  '13º Salário':  ['13º Salário', '13 salario', '13 Salário', '13º Salario'],
  'Férias':       ['Férias', 'ferias', 'Ferias', 'férias', 'FÉRIAS'],
  'Reembolso':    ['Reembolso', 'reembolso', 'REEMBOLSO'],
  'Presente':     ['Presente', 'presente', 'PRESENTE'],
  'Outros':       ['Outros', 'outros', 'OUTROS'],
}

const TODAS_CATEGORIAS_RECEITA = Object.values(CATEGORIA_ALIASES).flat()

async function sincronizarTagCategoriaReceita(db: D1Database, userId: number, receitaId: number, categoria: string) {
  const tagCatId = await ensureTag(db, userId, categoria.trim().slice(0, 30), COR_MODULO.receita)
  if (tagCatId > 0) await tagReceita(db, receitaId, tagCatId)

  const placeholders = TODAS_CATEGORIAS_RECEITA.map(() => '?').join(',')
  await db.prepare(
    `DELETE FROM receita_tags
     WHERE receita_id = ?
       AND tag_id IN (
         SELECT id FROM tags
         WHERE user_id = ?
           AND nome IN (${placeholders})
           AND LOWER(nome) != LOWER(?)
       )`
  ).bind(receitaId, userId, ...TODAS_CATEGORIAS_RECEITA, categoria).run().catch(() => {})
}

function normalizarCategoria(cat: string): string {
  if (!cat) return cat
  const lower = cat.toLowerCase().trim()
  return CATEGORIA_NORMALIZE[lower] || cat
}

// Monta cláusula SQL WHERE para filtro de categoria (compatível com dados legados)
function filtroCategoriaSQL(categoria: string): string {
  // Verifica se a categoria informada pertence a um grupo com aliases
  for (const [norm, aliases] of Object.entries(CATEGORIA_ALIASES)) {
    if (aliases.some(a => a.toLowerCase() === categoria.toLowerCase())) {
      const lista = aliases.map(a => `'${a.replace(/'/g, "''")}'`).join(',')
      return ` AND categoria IN (${lista})`
    }
  }
  // Sem aliases — usa comparação simples (case-insensitive via LIKE com escape)
  return ` AND LOWER(categoria) = LOWER('${categoria.replace(/'/g, "''")}')`
}

// Gera expressão CASE SQL para normalizar categorias legadas
function gerarCaseCategoria(): string {
  const casos = Object.entries(CATEGORIA_ALIASES).flatMap(([norm, aliases]) =>
    aliases.map(a => `WHEN categoria = '${a.replace(/'/g, "''")}' THEN '${norm.replace(/'/g, "''")}'`)
  )
  return `CASE ${casos.join('\n    ')} ELSE categoria END`
}

// GET /api/receitas/categorias — deve vir ANTES de /:id para não ser capturada como parâmetro
receitas.get('/categorias', requireAuth, async (c) => {
  const user = c.get('user')
  const caseExpr = gerarCaseCategoria()
  // Usa subquery para agrupar pelo valor normalizado e evitar duplicatas
  const result = await c.env.DB.prepare(
    `SELECT cat_norm as categoria, SUM(valor) as total, COUNT(*) as count
     FROM (
       SELECT ${caseExpr} as cat_norm, valor
       FROM receitas WHERE user_id = ?
     )
     GROUP BY cat_norm
     ORDER BY total DESC`
  ).bind(user.id).all()
  return c.json({ categorias: result.results })
})

// GET /api/receitas
receitas.get('/', requireAuth, async (c) => {
  const user = c.get('user')
  const { mes, ano, categoria, busca, tipo, recorrente: recorrenteParam, limit = '50', offset = '0' } = c.req.query()

  const paginacao = parsePaginacao(limit, offset)
  if ('error' in paginacao) return c.json({ error: paginacao.error }, 400)
  const periodo = validarMesAno(mes, ano)
  if (periodo.error) return c.json({ error: periodo.error }, 400)
  if (ano && !validarAno(ano)) return c.json({ error: 'Ano inválido. Use um ano entre 1900 e 2100.' }, 400)

  // Filtros dinâmicos
  const filtrosMes = (periodo.mesParam && periodo.anoParam)
    ? ` AND strftime('%m', data) = '${periodo.mesParam}' AND strftime('%Y', data) = '${periodo.anoParam}'`
    : periodo.anoParam ? ` AND strftime('%Y', data) = '${periodo.anoParam}'` : ''

  // Fix: filtro de categoria com aliases (compatível com dados legados sem acento/lowercase)
  const filtroCategoria = categoria ? filtroCategoriaSQL(categoria) : ''
  const filtroBusca = busca ? ` AND descricao LIKE '%${busca.replace(/'/g, "''").replace(/%/g, '\\%')}%'` : ''
  // Filtro por tipo (campo TEXT na tabela: 'receita', 'outros', etc.)
  const filtroTipo = tipo ? ` AND LOWER(tipo) = LOWER('${tipo.replace(/'/g, "''")}')`  : ''
  // Filtro por recorrente (0 ou 1)
  const filtroRecorrente = recorrenteParam !== undefined
    ? ` AND recorrente = ${recorrenteParam === '1' || recorrenteParam === 'true' ? 1 : 0}` : ''
  const filtros = filtrosMes + filtroCategoria + filtroBusca + filtroTipo + filtroRecorrente

  const caseCategoria = gerarCaseCategoria()

  // Buscar registros + métricas em batch
  const [resultR, metricsR, catBreakdownR] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT id, user_id, descricao, data, ${caseCategoria} as categoria, valor, recorrente, frequencia, observacoes,
              COALESCE(meio_pagamento, 'pix') as meio_pagamento, data_criacao, recorrencia_id, tipo
       FROM receitas WHERE user_id = ?${filtros} ORDER BY data DESC LIMIT ? OFFSET ?`
    ).bind(user.id, paginacao.limitNum, paginacao.offsetNum),
    c.env.DB.prepare(
      `SELECT COALESCE(SUM(valor), 0) as total,
              COUNT(*) as total_count,
              COALESCE(AVG(valor), 0) as media,
              COALESCE(MAX(valor), 0) as maior,
              COALESCE(MIN(valor), 0) as menor,
              SUM(CASE WHEN recorrente = 1 THEN valor ELSE 0 END) as total_recorrente,
              SUM(CASE WHEN recorrente = 0 OR recorrente IS NULL THEN valor ELSE 0 END) as total_avulso
       FROM receitas WHERE user_id = ?${filtros}`
    ).bind(user.id),
    c.env.DB.prepare(
      `SELECT cat_norm as categoria, COALESCE(SUM(valor), 0) as total, COUNT(*) as qtd
       FROM (
         SELECT ${caseCategoria} as cat_norm, valor
         FROM receitas WHERE user_id = ?${filtrosMes}
       )
       GROUP BY cat_norm ORDER BY total DESC`
    ).bind(user.id),
  ])

  const metrics = (metricsR.results?.[0] ?? metricsR) as any
  const catBreakdown = catBreakdownR.results || []

  return c.json({ 
    receitas: resultR.results || [], 
    total: arredondarCentavos(metrics?.total),
    count: (resultR.results || []).length,
    total_count: metrics?.total_count || 0,
    metrics: {
      total: Math.round((metrics?.total || 0) * 100) / 100,
      media: Math.round((metrics?.media || 0) * 100) / 100,
      maior: Math.round((metrics?.maior || 0) * 100) / 100,
      menor: Math.round((metrics?.menor || 0) * 100) / 100,
      total_recorrente: Math.round((metrics?.total_recorrente || 0) * 100) / 100,
      total_avulso: Math.round((metrics?.total_avulso || 0) * 100) / 100,
      count: metrics?.total_count || 0
    },
    categorias_breakdown: catBreakdown
  })
})

// POST /api/receitas
receitas.post('/', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const body = await c.req.json()
  const { data, valor, recorrente = false, frequencia, observacoes, meio_pagamento } = body
  const descricao = String(body.descricao || '').trim()
  let { categoria } = body

  if (!descricao || !data || !categoria || valor === undefined) {
    return c.json({ error: 'Campos obrigatórios: descricao, data, categoria, valor' }, 400)
  }
  if (descricao.length > MAX_DESCRICAO) return c.json({ error: `Descrição deve ter até ${MAX_DESCRICAO} caracteres.` }, 400)

  // Data fora do ISO virava registro invisível — ver src/lib/validacao.ts.
  const dataISO = normalizarData(data)
  if (!dataISO) return c.json({ error: ERRO_DATA }, 400)

  const valorNum = parseValorPositivo(valor)
  if (valorNum === null) return c.json({ error: `Valor inválido — informe um número maior que zero e menor que R$ ${MAX_VALOR.toLocaleString('pt-BR')}.` }, 400)

  // ── Limite de plano: conta o mês do lançamento, não o mês atual ──
  const lim = getLimites(user.plano)
  if (lim.receitas_mes !== Infinity) {
    const mesLanc = dataISO.slice(5, 7)
    const anoLanc = dataISO.slice(0, 4)
    const count = await c.env.DB.prepare(
      `SELECT COUNT(*) as n FROM receitas WHERE user_id = ? AND strftime('%m', data) = ? AND strftime('%Y', data) = ?`
    ).bind(user.id, mesLanc, anoLanc).first() as any
    if ((count?.n || 0) >= lim.receitas_mes)
      return c.json({ error: MSG_UPGRADE.receitas_mes, upgrade: true, limite: lim.receitas_mes, feature: 'receitas_mes' }, 403)
  }

  // Normalizar categoria ao salvar (garante consistência)
  categoria = normalizarCategoria(categoria)

  const result = await c.env.DB.prepare(
    'INSERT INTO receitas (user_id, descricao, data, categoria, valor, recorrente, frequencia, observacoes, meio_pagamento) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(user.id, descricao, dataISO, categoria, valorNum, recorrente ? 1 : 0, frequencia || null, observacoes || null, meio_pagamento || 'pix').run()

  const receitaId = result.meta.last_row_id as number

  // Conquista: primeira receita
  try {
    await c.env.DB.prepare('INSERT OR IGNORE INTO conquistas_usuario (user_id, conquista_codigo, visualizado) VALUES (?, ?, 0)').bind(user.id, 'primeira_receita').run()
  } catch {}

  // ── Tags: aplicar tag_ids enviados pelo frontend + tags automáticas da categoria ──
  const tagIdsEnviados: number[] = Array.isArray(body.tag_ids) ? body.tag_ids : []

  try {
    // Tag automática do tipo "Receita" (sempre criada)
    const tagRecId = await ensureTag(c.env.DB, user.id, 'Receita', COR_MODULO.receita)
    await sincronizarTagCategoriaReceita(c.env.DB, user.id, receitaId, categoria)

    // Tags manuais enviadas pelo frontend
    const todosIds = new Set<number>([tagRecId, ...tagIdsEnviados])

    for (const tid of todosIds) {
      if (tid > 0) await tagReceita(c.env.DB, receitaId, tid)
    }
  } catch (_) { /* best-effort — não bloqueia criação */ }

  const recorrenciaAuto = await autoVincular(c.env.DB, user.id, 'receita', [receitaId])

  return c.json({ success: true, id: receitaId, recorrencia: recorrenciaAuto, message: 'Receita adicionada!' }, 201)
})

// PUT /api/receitas/:id
receitas.put('/:id', requireAuth, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!/^\d+$/.test(id)) return c.json({ error: 'ID inválido' }, 400)
  const body = await c.req.json()
  const { data, valor, recorrente, frequencia, observacoes, meio_pagamento } = body
  const descricao = String(body.descricao || '').trim()
  let { categoria } = body

  if (!descricao || !data || !categoria || valor === undefined) {
    return c.json({ error: 'Campos obrigatórios: descricao, data, categoria, valor' }, 400)
  }
  if (descricao.length > MAX_DESCRICAO) return c.json({ error: `Descrição deve ter até ${MAX_DESCRICAO} caracteres.` }, 400)

  // Data fora do ISO virava registro invisível — ver src/lib/validacao.ts.
  const dataISO = normalizarData(data)
  if (!dataISO) return c.json({ error: ERRO_DATA }, 400)

  const valorNum = parseValorPositivo(valor)
  if (valorNum === null) return c.json({ error: `Valor inválido — informe um número maior que zero e menor que R$ ${MAX_VALOR.toLocaleString('pt-BR')}.` }, 400)

  const existing = await c.env.DB.prepare('SELECT id FROM receitas WHERE id = ? AND user_id = ?').bind(id, user.id).first()
  if (!existing) return c.json({ error: 'Receita não encontrada' }, 404)

  // Normalizar categoria ao salvar
  categoria = normalizarCategoria(categoria)

  await c.env.DB.prepare(
    'UPDATE receitas SET descricao = ?, data = ?, categoria = ?, valor = ?, recorrente = ?, frequencia = ?, observacoes = ?, meio_pagamento = ? WHERE id = ? AND user_id = ?'
  ).bind(descricao, dataISO, categoria, valorNum, recorrente ? 1 : 0, frequencia || null, observacoes || null, meio_pagamento || null, id, user.id).run()

  try { await sincronizarTagCategoriaReceita(c.env.DB, user.id, parseInt(id, 10), categoria) } catch {}

  return c.json({ success: true, message: 'Receita atualizada!' })
})

// PATCH /api/receitas/:id — atualização parcial (qualquer subconjunto de campos)
// Diferente do PUT, não exige todos os campos obrigatórios.
// Útil para: atualizar apenas valor, data, categoria, observações, recorrente ou meio_pagamento.
// ATENÇÃO: deve ficar ANTES de DELETE /bulk e DELETE /:id
receitas.patch('/:id', requireAuth, async (c) => {
  const user = c.get('user')
  const id   = c.req.param('id')

  // Rejeitar IDs não-numéricos (evita capturar rotas estáticas futuras)
  if (!/^\d+$/.test(id)) return c.json({ error: 'ID inválido' }, 400)

  const existing = await c.env.DB.prepare(
    'SELECT * FROM receitas WHERE id = ? AND user_id = ?'
  ).bind(id, user.id).first() as any
  if (!existing) return c.json({ error: 'Receita não encontrada' }, 404)

  const body = await c.req.json()
  const { descricao, data, categoria: categoriaBody, valor,
    recorrente, frequencia, observacoes, meio_pagamento } = body

  // Validar valor apenas se foi enviado
  if (valor !== undefined) {
    const valorNum = parseValorPositivo(valor)
    if (valorNum === null) return c.json({ error: `Valor inválido — informe um número maior que zero e menor que R$ ${MAX_VALOR.toLocaleString('pt-BR')}.` }, 400)
  }
  if (descricao !== undefined) {
    const descTrim = String(descricao).trim()
    if (!descTrim) return c.json({ error: 'Descrição obrigatória.' }, 400)
    if (descTrim.length > MAX_DESCRICAO) return c.json({ error: `Descrição deve ter até ${MAX_DESCRICAO} caracteres.` }, 400)
  }
  const dataISO = data !== undefined ? normalizarData(data) : undefined
  if (data !== undefined && !dataISO) return c.json({ error: ERRO_DATA }, 400)

  // Normalizar categoria se enviada
  const categoriaNorm = categoriaBody ? normalizarCategoria(categoriaBody) : undefined

  // Montar UPDATE dinâmico — só atualiza os campos presentes no body
  const sets: string[] = []
  const vals: any[]    = []

  if (descricao    !== undefined) { sets.push('descricao = ?');     vals.push(String(descricao).trim()) }
  if (data         !== undefined) { sets.push('data = ?');          vals.push(dataISO) }
  if (categoriaNorm !== undefined){ sets.push('categoria = ?');     vals.push(categoriaNorm) }
  if (valor        !== undefined) { sets.push('valor = ?');         vals.push(parseValorPositivo(valor)) }
  if (recorrente   !== undefined) { sets.push('recorrente = ?');    vals.push(recorrente ? 1 : 0) }
  if (frequencia   !== undefined) { sets.push('frequencia = ?');    vals.push(frequencia || null) }
  if (observacoes  !== undefined) { sets.push('observacoes = ?');   vals.push(observacoes || null) }
  if (meio_pagamento !== undefined){ sets.push('meio_pagamento = ?'); vals.push(meio_pagamento || null) }

  if (sets.length === 0)
    return c.json({ error: 'Nenhum campo para atualizar' }, 400)

  vals.push(id, user.id)

  await c.env.DB.prepare(
    `UPDATE receitas SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`
  ).bind(...vals).run()

  if (categoriaNorm) {
    try { await sincronizarTagCategoriaReceita(c.env.DB, user.id, parseInt(id, 10), categoriaNorm) } catch {}
  }

  return c.json({ success: true, message: 'Receita atualizada!' })
})

// DELETE /api/receitas/bulk — excluir múltiplas receitas de uma vez
receitas.delete('/bulk', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const body = await c.req.json().catch(() => null)
  const ids = idsValidos(body?.ids)
  if (!ids) return c.json({ error: 'Informe de 1 a 200 IDs numéricos válidos.' }, 400)

  let excluidas = 0
  for (const id of ids) {
    const existing = await c.env.DB.prepare(
      'SELECT id FROM receitas WHERE id = ? AND user_id = ?'
    ).bind(id, user.id).first()
    if (!existing) continue
    await c.env.DB.prepare('DELETE FROM receitas WHERE id = ? AND user_id = ?').bind(id, user.id).run()
    excluidas++
  }

  return c.json({ success: true, excluidas, message: `${excluidas} receita(s) excluída(s).` })
})

// DELETE /api/receitas/:id
receitas.delete('/:id', requireAuth, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!/^\d+$/.test(id)) return c.json({ error: 'ID inválido' }, 400)

  const existing = await c.env.DB.prepare('SELECT id FROM receitas WHERE id = ? AND user_id = ?').bind(id, user.id).first()
  if (!existing) return c.json({ error: 'Receita não encontrada' }, 404)

  await c.env.DB.prepare('DELETE FROM receitas WHERE id = ? AND user_id = ?').bind(id, user.id).run()
  return c.json({ success: true, message: 'Receita excluída!' })
})

export default receitas
