/**
 * VerdeMais — Busca Global (`GET /api/busca`)
 * ============================================================================
 * Rota autenticada e 100% somente leitura, filtrada por `user_id` em todas as
 * consultas. Alimenta a seção "Seus dados" da Paleta de Comandos (Ctrl+K).
 */
import { Hono } from 'hono'
import { requireAuth } from './auth'

type Bindings = { DB: D1Database }
type Variables = { user: any }

const busca = new Hono<{ Bindings: Bindings; Variables: Variables }>()

export type TipoItemBusca =
  | 'despesa'
  | 'receita'
  | 'cartao'
  | 'meta'
  | 'recorrencia'
  | 'financiamento'

export interface ItemBusca {
  id: number
  tipo: TipoItemBusca
  titulo: string
  subtitulo: string
  valor: number | null
  data: string | null
  status: string | null
  rota: string
}

export interface GruposBusca {
  despesas: ItemBusca[]
  receitas: ItemBusca[]
  cartoes: ItemBusca[]
  metas: ItemBusca[]
  recorrencias: ItemBusca[]
  financiamentos: ItemBusca[]
}

export interface ResultadoBusca {
  q: string
  total: number
  itens: ItemBusca[]
  grupos: GruposBusca
}

export function normalizarTermoBusca(raw: string | undefined | null): string {
  return String(raw || '')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

function semAcentoMin(s: string): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function pontuarRelevancia(item: ItemBusca, termoNorm: string): number {
  const titulo = semAcentoMin(item.titulo)
  const sub = semAcentoMin(item.subtitulo)
  let score = 0
  if (titulo === termoNorm) score += 100
  else if (titulo.startsWith(termoNorm)) score += 70
  else if (titulo.includes(termoNorm)) score += 45
  else if (sub.includes(termoNorm)) score += 20

  // Desempate leve por tipo e recência de data
  if (item.tipo === 'cartao' || item.tipo === 'meta' || item.tipo === 'financiamento') score += 5
  return score
}

export function montarResultadoBusca(
  q: string,
  grupos: GruposBusca,
  limiteTotal = 8,
): ResultadoBusca {
  const termoNorm = semAcentoMin(q)
  const lim = Math.min(Math.max(Math.floor(limiteTotal) || 8, 1), 30)

  const todos: ItemBusca[] = [
    ...grupos.despesas,
    ...grupos.receitas,
    ...grupos.cartoes,
    ...grupos.metas,
    ...grupos.recorrencias,
    ...grupos.financiamentos,
  ]

  const ordenados = [...todos].sort((a, b) => {
    const diffScore = pontuarRelevancia(b, termoNorm) - pontuarRelevancia(a, termoNorm)
    if (diffScore !== 0) return diffScore
    const da = a.data || ''
    const db = b.data || ''
    if (da !== db) return db.localeCompare(da)
    return b.id - a.id
  })

  return {
    q,
    total: ordenados.length,
    itens: ordenados.slice(0, lim),
    grupos,
  }
}

function gruposVazios(): GruposBusca {
  return {
    despesas: [],
    receitas: [],
    cartoes: [],
    metas: [],
    recorrencias: [],
    financiamentos: [],
  }
}

export function escaparLike(termo: string): string {
  return String(termo || '').replace(/[\\%_]/g, '\\$&')
}

export const QUERIES_BUSCA = {
  despesas: `SELECT id, descricao, categoria, valor, COALESCE(vencimento, data) AS data, status
             FROM despesas
             WHERE user_id = ?
               AND (LOWER(descricao) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(categoria, '')) LIKE LOWER(?) ESCAPE '\\')
             ORDER BY COALESCE(vencimento, data) DESC, id DESC
             LIMIT 6`,
  receitas: `SELECT id, descricao, categoria, valor, data
             FROM receitas
             WHERE user_id = ?
               AND (LOWER(descricao) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(categoria, '')) LIKE LOWER(?) ESCAPE '\\')
             ORDER BY data DESC, id DESC
             LIMIT 6`,
  cartoes: `SELECT id, nome, apelido, banco, bandeira, limite_total
            FROM cartoes
            WHERE user_id = ?
              AND ativo = 1
              AND (LOWER(nome) LIKE LOWER(?) ESCAPE '\\'
                   OR LOWER(COALESCE(apelido, '')) LIKE LOWER(?) ESCAPE '\\'
                   OR LOWER(COALESCE(banco, '')) LIKE LOWER(?) ESCAPE '\\'
                   OR LOWER(COALESCE(bandeira, '')) LIKE LOWER(?) ESCAPE '\\')
            ORDER BY id DESC
            LIMIT 5`,
  metas: `SELECT id, nome, descricao, categoria, valor_objetivo, valor_atual, status, data_meta
          FROM metas
          WHERE user_id = ?
            AND (LOWER(nome) LIKE LOWER(?) ESCAPE '\\'
                 OR LOWER(COALESCE(descricao, '')) LIKE LOWER(?) ESCAPE '\\'
                 OR LOWER(COALESCE(categoria, '')) LIKE LOWER(?) ESCAPE '\\')
          ORDER BY id DESC
          LIMIT 5`,
  recorrencias: `SELECT id, tipo, descricao, categoria, valor, dia_vencimento, ativa
                 FROM recorrencias
                 WHERE user_id = ?
                   AND ativa = 1
                   AND (LOWER(descricao) LIKE LOWER(?) ESCAPE '\\' OR LOWER(COALESCE(categoria, '')) LIKE LOWER(?) ESCAPE '\\')
                 ORDER BY id DESC
                 LIMIT 5`,
  financiamentos: `SELECT id, descricao, tipo_imovel, banco, valor_parcela, saldo_devedor, status
                   FROM financiamentos
                   WHERE user_id = ?
                     AND (LOWER(descricao) LIKE LOWER(?) ESCAPE '\\'
                          OR LOWER(COALESCE(banco, '')) LIKE LOWER(?) ESCAPE '\\'
                          OR LOWER(COALESCE(tipo_imovel, '')) LIKE LOWER(?) ESCAPE '\\')
                   ORDER BY id DESC
                   LIMIT 5`,
} as const

// GET /api/busca?q=<termo>&limit=8
busca.get('/', requireAuth, async (c) => {
  const user = c.get('user')
  const q = normalizarTermoBusca(c.req.query('q'))
  const limitParam = parseInt(c.req.query('limit') || '8', 10)
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 30) : 8

  if (q.length < 2) {
    return c.json({
      q,
      total: 0,
      itens: [],
      grupos: gruposVazios(),
    })
  }

  const padrao = `%${escaparLike(q)}%`

  const [despRes, recRes, cartRes, metaRes, recorrRes, finRes] = await Promise.all([
    c.env.DB.prepare(QUERIES_BUSCA.despesas).bind(user.id, padrao, padrao).all(),
    c.env.DB.prepare(QUERIES_BUSCA.receitas).bind(user.id, padrao, padrao).all(),
    c.env.DB.prepare(QUERIES_BUSCA.cartoes).bind(user.id, padrao, padrao, padrao, padrao).all(),
    c.env.DB.prepare(QUERIES_BUSCA.metas).bind(user.id, padrao, padrao, padrao).all(),
    c.env.DB.prepare(QUERIES_BUSCA.recorrencias).bind(user.id, padrao, padrao).all(),
    c.env.DB.prepare(QUERIES_BUSCA.financiamentos).bind(user.id, padrao, padrao, padrao).all(),
  ])

  const grupos: GruposBusca = {
    despesas: ((despRes.results || []) as any[]).map((r) => ({
      id: Number(r.id),
      tipo: 'despesa',
      titulo: String(r.descricao || ''),
      subtitulo: [r.categoria || 'Outros', r.status || 'pendente'].filter(Boolean).join(' · '),
      valor: r.valor != null ? Number(r.valor) : null,
      data: r.data ? String(r.data).slice(0, 10) : null,
      status: r.status ? String(r.status) : null,
      rota: '#despesas',
    })),
    receitas: ((recRes.results || []) as any[]).map((r) => ({
      id: Number(r.id),
      tipo: 'receita',
      titulo: String(r.descricao || ''),
      subtitulo: [r.categoria || 'Receita', 'recebido'].filter(Boolean).join(' · '),
      valor: r.valor != null ? Number(r.valor) : null,
      data: r.data ? String(r.data).slice(0, 10) : null,
      status: 'recebido',
      rota: '#receitas',
    })),
    cartoes: ((cartRes.results || []) as any[]).map((r) => ({
      id: Number(r.id),
      tipo: 'cartao',
      titulo: String(r.apelido || r.nome || ''),
      subtitulo: [r.banco, r.bandeira].filter(Boolean).join(' · ') || 'Cartão de crédito',
      valor: r.limite_total != null ? Number(r.limite_total) : null,
      data: null,
      status: 'ativo',
      rota: '#cartoes',
    })),
    metas: ((metaRes.results || []) as any[]).map((r) => ({
      id: Number(r.id),
      tipo: 'meta',
      titulo: String(r.nome || ''),
      subtitulo: [r.categoria || 'Meta', r.status || 'ativa'].filter(Boolean).join(' · '),
      valor: r.valor_objetivo != null ? Number(r.valor_objetivo) : null,
      data: r.data_meta ? String(r.data_meta).slice(0, 10) : null,
      status: r.status ? String(r.status) : null,
      rota: '#metas',
    })),
    recorrencias: ((recorrRes.results || []) as any[]).map((r) => ({
      id: Number(r.id),
      tipo: 'recorrencia',
      titulo: String(r.descricao || ''),
      subtitulo: [r.tipo === 'receita' ? 'Receita fixa' : 'Conta fixa', `dia ${r.dia_vencimento}`].join(' · '),
      valor: r.valor != null ? Number(r.valor) : null,
      data: null,
      status: 'ativa',
      rota: '#recorrencias',
    })),
    financiamentos: ((finRes.results || []) as any[]).map((r) => ({
      id: Number(r.id),
      tipo: 'financiamento',
      titulo: String(r.descricao || ''),
      subtitulo: [r.banco, r.tipo_imovel, r.status].filter(Boolean).join(' · ') || 'Financiamento',
      valor: r.saldo_devedor != null ? Number(r.saldo_devedor) : null,
      data: null,
      status: r.status ? String(r.status) : null,
      rota: '#financiamentos',
    })),
  }

  return c.json(montarResultadoBusca(q, grupos, limit))
})

export default busca
