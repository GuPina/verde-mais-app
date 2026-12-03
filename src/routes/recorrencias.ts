import { transacional } from '../lib/transacional'
import { baseIA, modeloIA, fetchIA } from '../lib/ia'
import { Hono } from 'hono'
import { requireAuth } from './auth'
import { ensureTag, COR_MODULO } from '../utils/tags-helper'
import { normalizarData, ERRO_DATA } from '../lib/validacao'
import { normalizarDescricao } from '../lib/identidade'
import {
  rastrear, linhaDoTempo, casaRegra, regraPadrao, temDono, CRITERIO, candidatosPara, aprenderApelidos, recorrenciaDe,
  type Regra, type Recorrencia, type TipoRec, type Candidato, type Lancamento,
} from '../lib/recorrencias'
import { compraQueVenceEm } from '../lib/fatura'
import { fluxoRecebimento, type FluxoRecebimento } from '../lib/recebiveis'
import {
  hojeBR, somarMesesISO, regraDeLinha, recorrenciaDeLinha, carregarRegras, carregarDispensas,
  carregarRecorrencias, carregarLancamentos, carregarVinculados, tabelaDe, mesOcupado,
} from '../lib/recorrencias-db'

type Bindings = { DB: D1Database; OPENAI_API_KEY?: string; OPENAI_BASE_URL?: string }
type Variables = { user: { id: number; nome: string; plano: string } }

const recorrencias = new Hono<{ Bindings: Bindings; Variables: Variables }>()

// ── Validação (Postgres é estrito: NaN passa no CHECK, id/dia não numérico 500).
const MAX_VALOR = 1_000_000_000
const MSG_FREE_REC = { error: 'Recorrências automáticas são exclusivas do plano Premium.', upgrade: true, feature: 'recorrencias' }
function parseValorPositivo(valor: unknown): number | null {
  if (typeof valor === 'string' && !/^\d+(\.\d+)?$/.test(valor.trim())) return null
  const n = typeof valor === 'number' ? valor : parseFloat(String(valor))
  if (!Number.isFinite(n) || n <= 0 || n > MAX_VALOR) return null
  return Math.round(n * 100) / 100
}
function parseId(valor: unknown): number | null {
  const t = String(valor ?? '')
  return /^\d+$/.test(t) && parseInt(t, 10) > 0 ? parseInt(t, 10) : null
}
function parseDia(valor: unknown): number | null {
  const n = Number(valor)
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : null
}

// ─── GET /api/recorrencias ────────────────────────────────────────────────────
recorrencias.get('/', requireAuth, async (c) => {
  const user = c.get('user')
  const tipo = c.req.query('tipo') || ''

  let sql = `SELECT * FROM recorrencias WHERE user_id = ?`
  const params: any[] = [user.id]
  if (tipo) { sql += ` AND tipo = ?`; params.push(tipo) }
  sql += ` ORDER BY ativa DESC, dia_vencimento ASC`

  const result = await c.env.DB.prepare(sql).bind(...params).all()
  const rows   = result.results as any[]

  const hoje = new Date()
  const mes  = hoje.getMonth() + 1
  const ano  = hoje.getFullYear()

  const enriched = rows.map(r => ({
    ...r,
    valor:          Number(r.valor),
    ultimo_valor:   r.ultimo_valor ? Number(r.ultimo_valor) : null,
    valor_variavel: r.valor_variavel === 1 || r.valor_variavel === true,
    gerada_mes_atual: r.ultimo_gerado
      ? r.ultimo_gerado >= `${ano}-${String(mes).padStart(2,'0')}-01`
      : false
  }))

  const resumo = {
    total:          rows.length,
    ativas:         rows.filter(r => r.ativa).length,
    total_despesas: rows.filter(r => r.tipo === 'despesa' && r.ativa && !r.valor_variavel)
                        .reduce((s, r) => s + Number(r.valor), 0),
    total_receitas: rows.filter(r => r.tipo === 'receita' && r.ativa && !r.valor_variavel)
                        .reduce((s, r) => s + Number(r.valor), 0),
  }

  // Recebimentos parcelados ativos: entradas que se repetem, com fim. Lidos
  // das parcelas (não viram recorrência — a receita de cada parcela já é
  // criada quando ela é recebida, e duplicar seria contar duas vezes).
  let recebimentos: FluxoRecebimento[] = []
  try {
    const rs = await c.env.DB.prepare(
      `SELECT id, descricao, pagador FROM recebimentos_parcelados
        WHERE user_id = ? AND COALESCE(status, 'ativo') NOT IN ('cancelado', 'concluido') ORDER BY id`
    ).bind(user.id).all()
    const ids = ((rs.results || []) as any[]).map(r => Number(r.id))
    if (ids.length) {
      const ps = await c.env.DB.prepare(
        `SELECT id, recebimento_id, numero_parcela, valor, valor_previsto, data_prevista, data_recebimento, status
           FROM recebimentos_parcelas WHERE user_id = ? AND recebimento_id IN (${ids.map(() => '?').join(',')})`
      ).bind(user.id, ...ids).all()
      const por = new Map<number, any[]>()
      for (const p of (ps.results || []) as any[]) {
        const k = Number(p.recebimento_id)
        if (!por.has(k)) por.set(k, [])
        por.get(k)!.push({ ...p, id: Number(p.id), numero_parcela: Number(p.numero_parcela), valor: Number(p.valor),
          valor_previsto: p.valor_previsto == null ? null : Number(p.valor_previsto) })
      }
      const hojeStr = hojeBR()
      recebimentos = ((rs.results || []) as any[])
        .map(r => fluxoRecebimento({ id: Number(r.id), descricao: r.descricao, pagador: r.pagador }, por.get(Number(r.id)) || [], hojeStr))
        .filter(f => f.pendentes > 0)
    }
  } catch (e) {
    console.error('[recorrencias] recebimentos parcelados:', (e as Error)?.message)
  }

  return c.json({
    recorrencias: enriched,
    resumo: { ...resumo, total_recebimentos: Math.round(recebimentos.reduce((s, f) => s + f.valor_mensal, 0) * 100) / 100 },
    recebimentos,
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// S-R1: GET /api/recorrencias/resumo — visão consolidada
// ANTES de /:id para não ser capturado como parâmetro
// ─────────────────────────────────────────────────────────────────────────────
recorrencias.get('/resumo', requireAuth, async (c) => {
  const user = c.get('user')

  const rows = await c.env.DB.prepare(
    `SELECT tipo, valor, valor_variavel, ativa FROM recorrencias WHERE user_id = ?`
  ).bind(user.id).all()

  const all = rows.results as any[]
  const ativas = all.filter(r => r.ativa)

  const totalDespesas = ativas
    .filter(r => r.tipo === 'despesa' && !r.valor_variavel)
    .reduce((s, r) => s + Number(r.valor), 0)

  const totalReceitas = ativas
    .filter(r => r.tipo === 'receita' && !r.valor_variavel)
    .reduce((s, r) => s + Number(r.valor), 0)

  const variaveisPendentes = ativas.filter(r => r.valor_variavel).length

  return c.json({
    total: all.length,
    ativas: ativas.length,
    inativas: all.length - ativas.length,
    total_despesas: Math.round(totalDespesas * 100) / 100,
    total_receitas: Math.round(totalReceitas * 100) / 100,
    saldo_projetado: Math.round((totalReceitas - totalDespesas) * 100) / 100,
    variaveis_pendentes: variaveisPendentes,
    // projeção para os próximos 3 meses (só fixas)
    projecao_3meses: {
      despesas: Math.round(totalDespesas * 3 * 100) / 100,
      receitas: Math.round(totalReceitas * 3 * 100) / 100,
      saldo:    Math.round((totalReceitas - totalDespesas) * 3 * 100) / 100,
    }
  })
})

// ═════════════════════════════════════════════════════════════════════════════
// Rastreio, linha do tempo e regra de match — o motor está em lib/recorrencias.
// As rotas fixas (/rastrear/...) vêm antes das de /:id por clareza de leitura.
// ═════════════════════════════════════════════════════════════════════════════

const JANELA_RASTREIO_MESES = 13

async function rastrearTipo(db: D1Database, userId: number, tipo: TipoRec, hoje: string) {
  const [lancamentos, recs, regras, dispensadas] = await Promise.all([
    carregarLancamentos(db, userId, tipo, somarMesesISO(hoje, -JANELA_RASTREIO_MESES)),
    carregarRecorrencias(db, userId, tipo),
    carregarRegras(db, userId),
    carregarDispensas(db, userId),
  ])
  return rastrear({ tipo, lancamentos, recorrencias: recs, regras, dispensadas, hoje })
}

// ─── GET /api/recorrencias/rastrear?tipo=despesa|receita ─────────────────────
// Só lê. Devolve as recorrências novas que o histórico sugere e os
// lançamentos soltos que parecem pertencer a uma recorrência que já existe.
recorrencias.get('/rastrear', requireAuth, async (c) => {
  const user = c.get('user')
  const q = c.req.query('tipo')
  const tipos: TipoRec[] = q === 'despesa' || q === 'receita' ? [q] : ['despesa', 'receita']
  const hoje = hojeBR()
  const out: Record<string, any> = {}
  for (const t of tipos) out[t] = await rastrearTipo(c.env.DB, user.id, t, hoje)
  const novas = tipos.reduce((s, t) => s + out[t].novas.length, 0)
  const soltas = tipos.reduce((s, t) => s + out[t].soltas.length, 0)
  return c.json({ hoje, janela_meses: JANELA_RASTREIO_MESES, criterio: CRITERIO, novas, soltas, ...out })
})

// ─── POST /api/recorrencias/rastrear/criar ───────────────────────────────────
// Transforma uma sugestão em recorrência: cria, vincula os lançamentos que a
// originaram e grava a regra sugerida (que a pessoa pode ter ajustado).
recorrencias.post('/rastrear/criar', requireAuth, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)
  const b = await c.req.json().catch(() => ({})) as any

  const tipo: TipoRec | null = b.tipo === 'despesa' || b.tipo === 'receita' ? b.tipo : null
  if (!tipo) return c.json({ error: 'tipo deve ser despesa ou receita' }, 400)
  const descricao = String(b.descricao ?? '').trim().slice(0, 120)
  if (!descricao) return c.json({ error: 'Dê um nome à recorrência.' }, 400)
  const dia = parseDia(b.dia_vencimento)
  if (dia === null) return c.json({ error: 'dia_vencimento deve ser um inteiro entre 1 e 31.' }, 400)
  const variavel = b.valor_variavel === true || b.valor_variavel === 1
  const valor = parseValorPositivo(b.valor)
  if (!variavel && valor === null) return c.json({ error: 'Informe um valor maior que zero para recorrências fixas.' }, 400)
  const categoria = String(b.categoria ?? '').trim() || 'outros'
  const regra = validarRegra(b.regra, descricao)
  if (typeof regra === 'string') return c.json({ error: regra }, 400)

  // Os lançamentos de origem: só os do usuário, ainda sem recorrência.
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 400)
  const tabela = tabelaDe(tipo)
  const col = tipo === 'despesa' ? 'COALESCE(data, vencimento)' : 'data'
  let origem: any[] = []
  if (ids.length) {
    const r = await c.env.DB.prepare(
      `SELECT id, ${col} AS data FROM ${tabela}
        WHERE user_id = ? AND recorrencia_id IS NULL AND id IN (${ids.map(() => '?').join(',')})`
    ).bind(user.id, ...ids).all()
    origem = (r.results || []) as any[]
  }
  const datas = origem.map(o => String(o.data || '').slice(0, 10)).filter(Boolean).sort()
  const dataInicio = datas[0] || hojeBR()
  const ultimoMes = datas.length ? datas[datas.length - 1].slice(0, 7) + '-01' : null

  const res = await c.env.DB.prepare(
    `INSERT INTO recorrencias
       (user_id, tipo, descricao, valor, categoria, dia_vencimento, meio_pagamento,
        valor_variavel, data_inicio, ultimo_gerado, ultimo_valor, notas)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    user.id, tipo, descricao, valor ?? 0, categoria, dia,
    String(b.meio_pagamento || 'outros'), variavel ? 1 : 0, dataInicio,
    ultimoMes, valor ?? null, 'Criada pelo rastreio de recorrências',
  ).run()
  const recId = Number(res.meta.last_row_id)

  if (origem.length) {
    await c.env.DB.prepare(
      `UPDATE ${tabela} SET recorrencia_id = ?, recorrente = 1
        WHERE user_id = ? AND recorrencia_id IS NULL AND id IN (${origem.map(() => '?').join(',')})`
    ).bind(recId, user.id, ...origem.map(o => Number(o.id))).run()
  }
  await salvarRegra(c.env.DB, user.id, recId, regra)
  await verificarConquista(c.env.DB, user.id, 'primeira_recorrencia')

  return c.json({ success: true, id: recId, vinculados: origem.length })
})

// ─── POST /api/recorrencias/rastrear/dispensar ───────────────────────────────
// "Não é recorrência" / "não é desta". Guarda a chave para não sugerir de novo.
recorrencias.post('/rastrear/dispensar', requireAuth, async (c) => {
  const user = c.get('user')
  const b = await c.req.json().catch(() => ({})) as any
  const chave = String(b.chave || '')
  if (!/^(nova:(despesa|receita):.{1,200}|solta:\d+:\d+)$/.test(chave))
    return c.json({ error: 'chave inválida' }, 400)
  await c.env.DB.prepare(
    `INSERT INTO recorrencia_dispensas (user_id, chave) VALUES (?, ?) ON CONFLICT (user_id, chave) DO NOTHING`
  ).bind(user.id, chave).run()
  return c.json({ success: true })
})

// ─── DELETE /api/recorrencias/rastrear/dispensas ─────────────────────────────
// Desfaz todos os "não é recorrência": o próximo rastreio volta a sugerir.
recorrencias.delete('/rastrear/dispensas', requireAuth, async (c) => {
  const user = c.get('user')
  const r = await c.env.DB.prepare(`DELETE FROM recorrencia_dispensas WHERE user_id = ?`).bind(user.id).run()
  return c.json({ success: true, removidas: Number(r.meta?.changes ?? 0) })
})

// ─── GET /api/recorrencias/:id/linha-do-tempo?passados=12&futuros=6 ──────────
// Mês a mês, a partir dos lançamentos REAIS (com o valor que ficou depois de
// qualquer ajuste em Despesas/Receitas), mais os soltos que parecem desta.
recorrencias.get('/:id/linha-do-tempo', requireAuth, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id'))
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const row = await c.env.DB.prepare(`SELECT * FROM recorrencias WHERE id = ? AND user_id = ?`).bind(id, user.id).first() as any
  if (!row) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const rec = recorrenciaDeLinha(row)
  const passados = Math.min(Math.max(1, parseInt(c.req.query('passados') || '12', 10) || 12), 36)
  const futuros = Math.min(Math.max(0, parseInt(c.req.query('futuros') || '6', 10) || 6), 36)
  const hoje = hojeBR()

  const [vinculados, rast, regras] = await Promise.all([
    carregarVinculados(c.env.DB, user.id, rec),
    rastrearTipo(c.env.DB, user.id, rec.tipo, hoje),
    carregarRegras(c.env.DB, user.id),
  ])
  const soltas = rast.soltas.filter(s => s.recorrencia_id === id)
  const linha = linhaDoTempo({ recorrencia: rec, vinculados, soltas, hoje, meses_passados: passados, meses_futuros: futuros })

  return c.json({
    recorrencia: { ...rec, meio_pagamento: row.meio_pagamento, notas: row.notas },
    regra: regras.get(id) || regraPadrao(rec),
    regra_personalizada: regras.has(id),
    soltas,
    ...linha,
  })
})

// ─── GET/PUT/DELETE /api/recorrencias/:id/regra ──────────────────────────────
recorrencias.get('/:id/regra', requireAuth, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id'))
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const row = await c.env.DB.prepare(`SELECT * FROM recorrencias WHERE id = ? AND user_id = ?`).bind(id, user.id).first() as any
  if (!row) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const salva = await c.env.DB.prepare(`SELECT * FROM recorrencia_regras WHERE recorrencia_id = ? AND user_id = ?`).bind(id, user.id).first() as any
  return c.json({ regra: salva ? regraDeLinha(salva) : regraPadrao(recorrenciaDeLinha(row)), personalizada: !!salva })
})

recorrencias.put('/:id/regra', requireAuth, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)
  const id = parseId(c.req.param('id'))
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const row = await c.env.DB.prepare(`SELECT * FROM recorrencias WHERE id = ? AND user_id = ?`).bind(id, user.id).first() as any
  if (!row) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const b = await c.req.json().catch(() => ({})) as any
  const regra = validarRegra(b, row.descricao)
  if (typeof regra === 'string') return c.json({ error: regra }, 400)
  await salvarRegra(c.env.DB, user.id, id, regra)
  return c.json({ success: true, regra, ...(await testarRegra(c.env.DB, user.id, recorrenciaDeLinha(row), regra)) })
})

recorrencias.delete('/:id/regra', requireAuth, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id'))
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)
  await c.env.DB.prepare(`DELETE FROM recorrencia_regras WHERE recorrencia_id = ? AND user_id = ?`).bind(id, user.id).run()
  return c.json({ success: true })
})

// ─── POST /api/recorrencias/:id/regra/testar ─────────────────────────────────
// Antes de salvar: quais lançamentos dos últimos meses esta regra pegaria.
recorrencias.post('/:id/regra/testar', requireAuth, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id'))
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const row = await c.env.DB.prepare(`SELECT * FROM recorrencias WHERE id = ? AND user_id = ?`).bind(id, user.id).first() as any
  if (!row) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const b = await c.req.json().catch(() => ({})) as any
  const regra = validarRegra(b, row.descricao)
  if (typeof regra === 'string') return c.json({ error: regra }, 400)
  return c.json({ regra, ...(await testarRegra(c.env.DB, user.id, recorrenciaDeLinha(row), regra)) })
})

// ─── POST /api/recorrencias/:id/vincular ─────────────────────────────────────
// Liga lançamentos soltos a esta recorrência. Com `substituir`, o lançamento
// PREVISTO que a recorrência gerou naquele mês (despesa pendente, com o nome
// da recorrência) sai — o real ocupa o lugar dele. Pago nunca é tocado.
recorrencias.post('/:id/vincular', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)
  const id = parseId(c.req.param('id'))
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const row = await c.env.DB.prepare(`SELECT * FROM recorrencias WHERE id = ? AND user_id = ?`).bind(id, user.id).first() as any
  if (!row) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const b = await c.req.json().catch(() => ({})) as any
  const ids = (Array.isArray(b.lancamento_ids) ? b.lancamento_ids : [b.lancamento_id])
    .map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 200)
  if (!ids.length) return c.json({ error: 'Informe o lançamento.' }, 400)

  const tipo: TipoRec = row.tipo
  const tabela = tabelaDe(tipo)
  const col = tipo === 'despesa' ? 'COALESCE(data, vencimento)' : 'data'
  let vinculados = 0, substituidos = 0
  for (const lid of ids) {
    const l = await c.env.DB.prepare(
      `SELECT id, ${col} AS data FROM ${tabela} WHERE id = ? AND user_id = ? AND recorrencia_id IS NULL`
    ).bind(lid, user.id).first() as any
    if (!l) continue
    if (b.substituir && tipo === 'despesa') {
      const r = await c.env.DB.prepare(
        `DELETE FROM despesas
          WHERE user_id = ? AND recorrencia_id = ? AND status = 'pendente' AND descricao = ?
            AND substr(COALESCE(data, vencimento), 1, 7) = ? AND id <> ?`
      ).bind(user.id, id, row.descricao, String(l.data).slice(0, 7), lid).run()
      substituidos += Number(r.meta?.changes ?? 0)
    }
    await c.env.DB.prepare(
      `UPDATE ${tabela} SET recorrencia_id = ?, recorrente = 1 WHERE id = ? AND user_id = ? AND recorrencia_id IS NULL`
    ).bind(id, lid, user.id).run()
    vinculados++
  }
  return c.json({ success: true, vinculados, substituidos })
})

// ─── POST /api/recorrencias/:id/desvincular ──────────────────────────────────
// O lançamento continua existindo; só deixa de contar como desta recorrência.
recorrencias.post('/:id/desvincular', requireAuth, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id'))
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const row = await c.env.DB.prepare(`SELECT tipo FROM recorrencias WHERE id = ? AND user_id = ?`).bind(id, user.id).first() as any
  if (!row) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const lid = parseId((await c.req.json().catch(() => ({})) as any).lancamento_id)
  if (!lid) return c.json({ error: 'Informe o lançamento.' }, 400)
  const r = await c.env.DB.prepare(
    `UPDATE ${tabelaDe(row.tipo)} SET recorrencia_id = NULL WHERE id = ? AND user_id = ? AND recorrencia_id = ?`
  ).bind(lid, user.id, id).run()
  // Para o rastreio não sugerir de volta o que a pessoa acabou de tirar.
  await c.env.DB.prepare(
    `INSERT INTO recorrencia_dispensas (user_id, chave) VALUES (?, ?) ON CONFLICT (user_id, chave) DO NOTHING`
  ).bind(user.id, `solta:${id}:${lid}`).run()
  return c.json({ success: true, desvinculados: Number(r.meta?.changes ?? 0) })
})

// ═════════════════════════════════════════════════════════════════════════════
// Procurar lançamentos de UMA recorrência, lançar um mês que faltou, dividir.
// ═════════════════════════════════════════════════════════════════════════════

async function carregarRec(db: D1Database, userId: number, idBruto: string) {
  const id = parseId(idBruto)
  if (!id) return null
  const row = await db.prepare(`SELECT * FROM recorrencias WHERE id = ? AND user_id = ?`).bind(id, userId).first() as any
  return row ? { id, row, rec: recorrenciaDeLinha(row) } : null
}

/**
 * Segunda opinião da IA sobre os candidatos. Opcional: sem chave configurada,
 * ou se a chamada falhar, a lista sai só com a pontuação — nada depende dela.
 * A IA nunca decide; ela marca "provável" ou "improvável" e a pessoa escolhe.
 */
async function opiniaoDaIA(env: Bindings, rec: Recorrencia, exemplos: string[], cands: Candidato[]) {
  const apiKey = env.OPENAI_API_KEY
  if (!apiKey || !cands.length) return null
  const baseURL = baseIA(env)
  const prompt = `Você ajuda a organizar finanças pessoais no Brasil. Existe uma conta recorrente chamada "${rec.descricao}" (${rec.tipo}, ${rec.valor_variavel ? 'valor variável' : `cerca de R$ ${Number(rec.valor).toFixed(2)}`}, todo dia ${rec.dia_vencimento}, categoria ${rec.categoria || '—'}).
Lançamentos já confirmados dela: ${exemplos.length ? exemplos.map(e => `"${e}"`).join(', ') : 'nenhum'}.
Para cada lançamento abaixo, diga se ele É essa mesma conta escrita de outro jeito (ex.: "Juros de obra" e "Evolução de obra" são a mesma cobrança do financiamento na planta) ou se é outra coisa (ex.: "Claude" e "ChatGPT" são assinaturas diferentes, mesmo sendo as duas de IA).
${JSON.stringify(cands.map(c => ({ id: c.id, descricao: c.descricao, valor: c.valor, data: c.data, categoria: c.categoria })))}
Responda APENAS com um array JSON: [{"id":123,"mesma":true,"confianca":0-100,"motivo":"curto"}]`
  try {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), 20000)
    const res = await fetchIA(`${baseURL}/chat/completions`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: modeloIA(), messages: [{ role: 'user', content: prompt }], temperature: 0, max_tokens: 1500 }),
    }).finally(() => clearTimeout(t))
    if (!res.ok) return null
    const data = await res.json() as any
    const m = String(data?.choices?.[0]?.message?.content || '').match(/\[[\s\S]*\]/)
    if (!m) return null
    const arr = JSON.parse(m[0])
    const out = new Map<number, { mesma: boolean; confianca: number; motivo: string }>()
    for (const x of Array.isArray(arr) ? arr : []) {
      const id = Number(x?.id)
      if (Number.isInteger(id)) out.set(id, { mesma: !!x.mesma, confianca: Math.max(0, Math.min(100, Number(x.confianca) || 0)), motivo: String(x.motivo || '').slice(0, 140) })
    }
    return out
  } catch { return null }
}

// ─── GET /api/recorrencias/:id/candidatos?ia=1 ───────────────────────────────
recorrencias.get('/:id/candidatos', requireAuth, async (c) => {
  const user = c.get('user')
  const ctx = await carregarRec(c.env.DB, user.id, c.req.param('id'))
  if (!ctx) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const { id, rec } = ctx
  const hoje = hojeBR()
  const [lancs, regras, dispensadas] = await Promise.all([
    carregarLancamentos(c.env.DB, user.id, rec.tipo, somarMesesISO(hoje, -JANELA_RASTREIO_MESES)),
    carregarRegras(c.env.DB, user.id),
    carregarDispensas(c.env.DB, user.id),
  ])
  const regra = regras.get(id) || regraPadrao(rec)
  const cands = candidatosPara({ recorrencia: rec, regra, lancamentos: lancs, dispensadas })

  let ia: Map<number, any> | null = null
  if (c.req.query('ia') !== '0') {
    const exemplos = [...new Set(lancs.filter(l => recorrenciaDe(l) === id).map(l => String(l.descricao || '')))].slice(0, 6)
    ia = await opiniaoDaIA(c.env, rec, exemplos, cands.slice(0, 25))
  }
  const lista = cands.map(x => ({ ...x, ia: ia?.get(x.id) ?? null }))
  // Com opinião da IA, o "improvável com certeza" desce para o fim.
  if (ia) lista.sort((a, b) => Number(!!(b.ia?.mesma ?? true)) - Number(!!(a.ia?.mesma ?? true)) || b.pontos - a.pontos)
  return c.json({ recorrencia: rec, regra, ia_disponivel: !!c.env.OPENAI_API_KEY, ia_respondeu: !!ia, candidatos: lista })
})

// ─── POST /api/recorrencias/:id/candidatos/responder ─────────────────────────
// { sim: [ids], nao: [ids], aprender?: true, substituir?: true }
// Sim vincula (e, com `aprender`, o nome diferente vira apelido da regra);
// Não guarda a dispensa para a busca não mostrar de novo.
recorrencias.post('/:id/candidatos/responder', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)
  const ctx = await carregarRec(c.env.DB, user.id, c.req.param('id'))
  if (!ctx) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const { id, row, rec } = ctx
  const b = await c.req.json().catch(() => ({})) as any
  const ids = (v: unknown) => (Array.isArray(v) ? v : []).map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 200)
  const sim = ids(b.sim), nao = ids(b.nao)
  const tabela = tabelaDe(rec.tipo)
  const col = rec.tipo === 'despesa' ? 'COALESCE(data, vencimento)' : 'data'

  const confirmados: Lancamento[] = []
  let substituidos = 0
  for (const lid of sim) {
    const l = await c.env.DB.prepare(
      `SELECT id, descricao, valor, ${col} AS data FROM ${tabela} WHERE id = ? AND user_id = ? AND recorrencia_id IS NULL`
    ).bind(lid, user.id).first() as any
    if (!l) continue
    if (b.substituir !== false && rec.tipo === 'despesa') {
      const r = await c.env.DB.prepare(
        `DELETE FROM despesas
          WHERE user_id = ? AND recorrencia_id = ? AND status = 'pendente' AND descricao = ?
            AND substr(COALESCE(data, vencimento), 1, 7) = ? AND id <> ?`
      ).bind(user.id, id, row.descricao, String(l.data).slice(0, 7), lid).run()
      substituidos += Number(r.meta?.changes ?? 0)
    }
    await c.env.DB.prepare(
      `UPDATE ${tabela} SET recorrencia_id = ?, recorrente = 1 WHERE id = ? AND user_id = ? AND recorrencia_id IS NULL`
    ).bind(id, lid, user.id).run()
    confirmados.push({ id: lid, descricao: l.descricao, valor: Number(l.valor), data: String(l.data).slice(0, 10) })
  }
  for (const lid of nao) {
    await c.env.DB.prepare(
      `INSERT INTO recorrencia_dispensas (user_id, chave) VALUES (?, ?) ON CONFLICT (user_id, chave) DO NOTHING`
    ).bind(user.id, `solta:${id}:${lid}`).run()
  }

  let apelidos: string[] = []
  if (b.aprender !== false && confirmados.length) {
    const atual = (await carregarRegras(c.env.DB, user.id)).get(id) || regraPadrao(rec)
    apelidos = aprenderApelidos(atual, rec, confirmados)
    if (apelidos.length !== (atual.apelidos || []).length) await salvarRegra(c.env.DB, user.id, id, { ...atual, apelidos })
  }
  return c.json({ success: true, vinculados: confirmados.length, dispensados: nao.length, substituidos, apelidos })
})

// ─── Lançar um mês vazio (ou vários) com a cara dos outros ───────────────────
// Categoria, subcategoria, meio, cartão, tags e proporção de juros vêm do
// lançamento mais recente da recorrência. Mês que já passou entra pago; mês
// por vir entra pendente. No cartão, a despesa vai para a fatura que VENCE
// naquele mês, com o card_charge dela.

type CtxRec = { id: number; row: any; rec: Recorrencia }
type Preenchido = { ok: true; mes: string; id: number; data: string; status: string; cartao_id?: number | null; data_compra?: string | null }
type Falha = { ok: false; mes: string; http: 400 | 409; error: string }

async function carregarModelo(db: D1Database, userId: number, ctx: CtxRec) {
  return ctx.rec.tipo === 'despesa'
    ? await db.prepare(
        `SELECT d.*, (SELECT cc.data_compra FROM card_charges cc WHERE cc.expense_id = d.id LIMIT 1) AS cc_data_compra
           FROM despesas d WHERE d.user_id = ? AND d.recorrencia_id = ? AND COALESCE(d.status, '') <> 'cancelado'
          ORDER BY COALESCE(d.data, d.vencimento) DESC, d.id DESC LIMIT 1`).bind(userId, ctx.id).first() as any
    : await db.prepare(
        `SELECT * FROM receitas WHERE user_id = ? AND recorrencia_id = ? ORDER BY data DESC, id DESC LIMIT 1`).bind(userId, ctx.id).first() as any
}

async function preencherMes(db: D1Database, userId: number, ctx: CtxRec, mes: string, valorInformado: number | null, modelo: any): Promise<Preenchido | Falha> {
  const { id, row, rec } = ctx
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return { ok: false, mes, http: 400, error: 'Informe o mês no formato AAAA-MM.' }
  if (rec.data_fim && `${mes}-01` > String(rec.data_fim).slice(0, 10)) return { ok: false, mes, http: 400, error: 'Esse mês é depois do fim da recorrência.' }
  const tipo = rec.tipo
  if (await mesOcupado(db, userId, tipo, id, `${mes}-01`)) return { ok: false, mes, http: 409, error: 'Esse mês já tem um lançamento desta recorrência.' }

  let valor = valorInformado
  if (valor === null) valor = !rec.valor_variavel && Number(rec.valor) > 0 ? Number(rec.valor) : (modelo ? Number(modelo.valor) : null)
  if (!valor) return { ok: false, mes, http: 400, error: 'Recorrência de valor variável: informe o valor deste mês.' }

  const hoje = hojeBR()
  const [a, m] = mes.split('-').map(Number)
  const ult = new Date(Date.UTC(a, m, 0)).getUTCDate()
  const diaRec = Math.min(Number(rec.dia_vencimento) || 1, ult)
  const categoria = modelo?.categoria || row.categoria
  const meio = modelo?.meio_pagamento || row.meio_pagamento || 'pix'

  if (tipo === 'receita') {
    const data = `${mes}-${String(diaRec).padStart(2, '0')}`
    const r = await db.prepare(
      `INSERT INTO receitas (user_id, descricao, valor, categoria, data, recorrente, recorrencia_id, meio_pagamento, observacoes)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`
    ).bind(userId, rec.descricao, valor, categoria, data, id, meio, 'Lançado pela linha do tempo da recorrência').run()
    const nid = Number(r.meta.last_row_id)
    if (modelo) await db.prepare(
      `INSERT INTO receita_tags (receita_id, tag_id) SELECT ?, tag_id FROM receita_tags WHERE receita_id = ? ON CONFLICT DO NOTHING`
    ).bind(nid, modelo.id).run().catch(() => {})
    await marcarGerado(db, id, mes, valor)
    return { ok: true, mes, id: nid, data, status: data <= hoje ? 'recebido' : 'previsto' }
  }

  const cartaoId = modelo?.cartao_id ? Number(modelo.cartao_id) : null
  const noCartao = !!cartaoId && ['cartao_credito', 'parcelado_cartao'].includes(String(meio))
  let data = `${mes}-${String(diaRec).padStart(2, '0')}`
  let dataCompra = data
  let bMonth: number | null = null, bYear: number | null = null
  if (noCartao) {
    const cartao = await db.prepare(`SELECT * FROM cartoes WHERE id = ? AND user_id = ?`).bind(cartaoId, userId).first() as any
    if (!cartao) return { ok: false, mes, http: 400, error: 'O cartão dos lançamentos anteriores não existe mais.' }
    const diaCompra = modelo?.cc_data_compra ? Number(String(modelo.cc_data_compra).slice(8, 10)) : diaRec
    const f = compraQueVenceEm(mes, diaCompra, cartao.dia_fechamento, cartao.dia_vencimento)
    if (!f) return { ok: false, mes, http: 400, error: 'Nenhuma compra neste cartão vence nesse mês.' }
    data = f.vencimento; dataCompra = f.data_compra; bMonth = f.mes; bYear = f.ano
  }
  const status = data < hoje ? 'pago' : 'pendente'

  const r = await db.prepare(
    `INSERT INTO despesas (user_id, descricao, data, categoria, subcategoria, valor, parcelado, numero_parcelas,
       parcela_atual, status, fixa_ou_variavel, recorrente, vencimento, observacoes, cartao_id, meio_pagamento,
       billing_month, billing_year, tipo, recorrencia_id, data_pagamento)
     VALUES (?, ?, ?, ?, ?, ?, 0, 1, 1, ?, ?, 1, ?, ?, ?, ?, ?, ?, 'normal', ?, ?)`
  ).bind(
    userId, rec.descricao, data, categoria, modelo?.subcategoria ?? null, valor, status,
    modelo?.fixa_ou_variavel || 'fixa', data, 'Lançado pela linha do tempo da recorrência',
    noCartao ? cartaoId : null, meio, bMonth, bYear, id, status === 'pago' ? data : null,
  ).run()
  const nid = Number(r.meta.last_row_id)
  if (noCartao) {
    await db.prepare(
      `INSERT INTO card_charges (card_id, expense_id, descricao, valor, data_compra, data_vencimento,
         billing_month, billing_year, parcela_atual, total_parcelas, purchase_group_id, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`
    ).bind(cartaoId, nid, rec.descricao, valor, dataCompra, data, bMonth, bYear, status).run()
  }
  if (modelo) await db.prepare(
    `INSERT INTO despesa_tags (despesa_id, tag_id) SELECT ?, tag_id FROM despesa_tags WHERE despesa_id = ? ON CONFLICT DO NOTHING`
  ).bind(nid, modelo.id).run().catch(() => {})
  // Conta que vem com juros/taxa no cartão: o mês lançado carrega a mesma
  // proporção de acréscimo do modelo.
  if (modelo && Number(modelo.valor_juros) > 0 && Number(modelo.valor) > 0) {
    const juros = Math.round(valor * (Number(modelo.valor_juros) / Number(modelo.valor)) * 100) / 100
    await db.prepare('UPDATE despesas SET valor_juros = ? WHERE id = ? AND user_id = ?').bind(juros, nid, userId).run()
  }
  await marcarGerado(db, id, mes, valor)
  return { ok: true, mes, id: nid, data, status, cartao_id: noCartao ? cartaoId : null, data_compra: noCartao ? dataCompra : null }
}

function lerValor(b: any): number | null | false {
  if (b.valor === undefined || b.valor === null || b.valor === '') return null
  const v = parseValorPositivo(b.valor)
  return v === null ? false : v
}

// ─── POST /api/recorrencias/:id/preencher { mes: 'YYYY-MM', valor? } ─────────
recorrencias.post('/:id/preencher', requireAuth, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)
  const ctx = await carregarRec(c.env.DB, user.id, c.req.param('id'))
  if (!ctx) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const b = await c.req.json().catch(() => ({})) as any
  const valor = lerValor(b)
  if (valor === false) return c.json({ error: 'Valor inválido — deve ser maior que zero.' }, 400)
  const r = await preencherMes(c.env.DB, user.id, ctx, String(b.mes || ''), valor, await carregarModelo(c.env.DB, user.id, ctx))
  if (!r.ok) return c.json({ error: r.error }, r.http)
  const { ok, mes, ...resto } = r
  return c.json({ success: true, ...resto })
})

// ─── POST /api/recorrencias/:id/preencher-lote { de, ate: 'YYYY-MM', valor? } ──
// Vários meses de uma vez — o ano de 2027 inteiro, por exemplo. Mês que já
// tem lançamento é pulado (nunca duplica); para no fim da recorrência; até 36
// meses por vez.
recorrencias.post('/:id/preencher-lote', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)
  const ctx = await carregarRec(c.env.DB, user.id, c.req.param('id'))
  if (!ctx) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const b = await c.req.json().catch(() => ({})) as any
  const de = String(b.de || ''), ate = String(b.ate || '')
  const re = /^\d{4}-(0[1-9]|1[0-2])$/
  if (!re.test(de) || !re.test(ate)) return c.json({ error: 'Informe de e até no formato AAAA-MM.' }, 400)
  if (ate < de) return c.json({ error: 'O mês final vem antes do inicial.' }, 400)
  const meses: string[] = []
  for (let k = de; k <= ate; k = somarMesesISO(`${k}-01`, 1).slice(0, 7)) {
    meses.push(k)
    if (meses.length > 36) return c.json({ error: 'No máximo 36 meses por vez.' }, 400)
  }
  const valor = lerValor(b)
  if (valor === false) return c.json({ error: 'Valor inválido — deve ser maior que zero.' }, 400)

  const modelo = await carregarModelo(c.env.DB, user.id, ctx)
  const criados: Preenchido[] = [], pulados: Array<{ mes: string; motivo: string }> = []
  for (const mes of meses) {
    const r = await preencherMes(c.env.DB, user.id, ctx, mes, valor, modelo)
    if (r.ok) criados.push(r)
    else {
      pulados.push({ mes, motivo: r.error })
      // 409 = mês já lançado, segue. 400 (fim da recorrência, sem valor,
      // cartão que não existe) vale para os meses seguintes também: para aqui.
      if (r.http === 400) break
    }
  }
  return c.json({ success: criados.length > 0, criados, pulados,
    error: criados.length ? undefined : (pulados[0]?.motivo || 'Nada para lançar.') }, criados.length ? 200 : 400)
})

async function marcarGerado(db: D1Database, id: number, mes: string, valor: number) {
  const ref = `${mes}-01`
  await db.prepare(
    `UPDATE recorrencias SET ultimo_gerado = CASE WHEN ultimo_gerado IS NULL OR ultimo_gerado < ? THEN ? ELSE ultimo_gerado END,
            ultimo_valor = ?, total_gerado = COALESCE(total_gerado, 0) + 1 WHERE id = ?`
  ).bind(ref, ref, valor, id).run()
}

// ─── POST /api/recorrencias/:id/dividir ──────────────────────────────────────
// "IA (ChatGPT/Claude)" eram duas assinaturas numa recorrência só. Cria a
// segunda com a mesma configuração e leva para ela os lançamentos marcados.
recorrencias.post('/:id/dividir', requireAuth, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)
  const ctx = await carregarRec(c.env.DB, user.id, c.req.param('id'))
  if (!ctx) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const { id, row, rec } = ctx
  const b = await c.req.json().catch(() => ({})) as any
  const descricao = String(b.descricao ?? '').trim().slice(0, 120)
  if (!descricao) return c.json({ error: 'Dê um nome à nova recorrência.' }, 400)
  const dia = b.dia_vencimento === undefined ? rec.dia_vencimento : parseDia(b.dia_vencimento)
  if (dia === null) return c.json({ error: 'dia_vencimento deve ser um inteiro entre 1 e 31.' }, 400)
  const variavel = b.valor_variavel === true || b.valor_variavel === 1
  const valor = parseValorPositivo(b.valor)
  if (!variavel && valor === null) return c.json({ error: 'Informe o valor da nova recorrência (ou marque variável).' }, 400)
  const ids = (Array.isArray(b.lancamento_ids) ? b.lancamento_ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 400)

  const res = await c.env.DB.prepare(
    `INSERT INTO recorrencias (user_id, tipo, descricao, valor, categoria, dia_vencimento, meio_pagamento,
       valor_variavel, data_inicio, data_fim, notas, tags, ativa)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(user.id, rec.tipo, descricao, valor ?? 0, b.categoria || row.categoria, dia, row.meio_pagamento || 'outros',
    variavel ? 1 : 0, row.data_inicio, row.data_fim, `Dividida de "${row.descricao}"`, row.tags, row.ativa ?? 1).run()
  const novoId = Number(res.meta.last_row_id)

  let movidos = 0
  if (ids.length) {
    const r = await c.env.DB.prepare(
      `UPDATE ${tabelaDe(rec.tipo)} SET recorrencia_id = ?
        WHERE user_id = ? AND recorrencia_id = ? AND id IN (${ids.map(() => '?').join(',')})`
    ).bind(novoId, user.id, id, ...ids).run()
    movidos = Number(r.meta?.changes ?? 0)
  }
  return c.json({ success: true, id: novoId, movidos })
})

// ── Regra: validação, gravação e teste ───────────────────────────────────────

function validarRegra(b: any, descricaoPadrao: string): Regra | string {
  b = b || {}
  const texto = normalizarDescricao(String(b.texto ?? descricaoPadrao ?? ''))
  if (texto.length < 3) return 'O texto da regra precisa ter pelo menos 3 letras depois de normalizado.'
  const modo = b.modo ?? 'contem'
  if (!['contem', 'comeca', 'igual'].includes(modo)) return 'modo deve ser contem, comeca ou igual'
  let tol: number | null = null
  if (b.tol_valor_pct !== null && b.tol_valor_pct !== '' && b.tol_valor_pct !== undefined) {
    tol = Number(b.tol_valor_pct)
    if (!Number.isFinite(tol) || tol < 0 || tol > 100) return 'A tolerância de valor vai de 0 a 100%.'
  } else if (b.tol_valor_pct === undefined) tol = 10
  const dias = b.tol_dias === undefined || b.tol_dias === '' ? 5 : Number(b.tol_dias)
  if (!Number.isInteger(dias) || dias < 0 || dias > 15) return 'A folga de dias vai de 0 a 15.'
  const cartao = b.cartao_id === undefined || b.cartao_id === null || b.cartao_id === '' ? null : parseId(b.cartao_id)
  if (b.cartao_id && !cartao) return 'cartão inválido'
  const apelidos = Array.isArray(b.apelidos)
    ? [...new Set(b.apelidos.map((a: unknown) => normalizarDescricao(String(a ?? ''))).filter((a: string) => a.length >= 3))].slice(0, 12) as string[]
    : undefined
  return { texto, modo, tol_valor_pct: tol, tol_dias: dias, cartao_id: cartao,
    auto_vincular: b.auto_vincular !== false && b.auto_vincular !== 0, ...(apelidos ? { apelidos } : {}) }
}

/**
 * Grava a regra. Apelidos ausentes (`undefined`) preservam os que já estão
 * salvos: editar a tolerância no formulário não pode apagar o que a pessoa
 * ensinou confirmando lançamentos.
 */
async function salvarRegra(db: D1Database, userId: number, recId: number, r: Regra) {
  const apelidos = r.apelidos === undefined ? null : JSON.stringify(r.apelidos)
  await db.prepare(
    `INSERT INTO recorrencia_regras (recorrencia_id, user_id, texto, modo, tol_valor_pct, tol_dias, cartao_id, auto_vincular, apelidos, atualizado_em)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, to_char((now() AT TIME ZONE 'UTC'), 'YYYY-MM-DD HH24:MI:SS'))
     ON CONFLICT (recorrencia_id) DO UPDATE SET
       texto = EXCLUDED.texto, modo = EXCLUDED.modo, tol_valor_pct = EXCLUDED.tol_valor_pct,
       tol_dias = EXCLUDED.tol_dias, cartao_id = EXCLUDED.cartao_id,
       auto_vincular = EXCLUDED.auto_vincular,
       apelidos = COALESCE(EXCLUDED.apelidos, recorrencia_regras.apelidos),
       atualizado_em = EXCLUDED.atualizado_em`
  ).bind(recId, userId, r.texto, r.modo, r.tol_valor_pct, r.tol_dias, r.cartao_id ?? null, r.auto_vincular ? 1 : 0, apelidos).run()
}

/** Quais lançamentos dos últimos 13 meses a regra pegaria — e quais já são desta. */
async function testarRegra(db: D1Database, userId: number, rec: Recorrencia, regra: Regra) {
  // Formulário sem a lista de apelidos testa com os que já estão salvos.
  if (regra.apelidos === undefined) regra = { ...regra, apelidos: (await carregarRegras(db, userId)).get(rec.id)?.apelidos || [] }
  const ls = await carregarLancamentos(db, userId, rec.tipo, somarMesesISO(hojeBR(), -JANELA_RASTREIO_MESES))
  const pegaria: any[] = []
  const quase: any[] = []
  for (const l of ls) {
    if (temDono(l)) continue
    const m = casaRegra(l, rec, regra)
    if (!m.texto) continue
    const item = { id: l.id, descricao: l.descricao, data: l.data, valor: l.valor,
      ja_vinculado: Number(l.recorrencia_id) === rec.id, de_outra: !!l.recorrencia_id && Number(l.recorrencia_id) !== rec.id, criterios: m }
    ;(m.total ? pegaria : quase).push(item)
  }
  const ord = (a: any, b: any) => String(b.data).localeCompare(String(a.data))
  return { pegaria: pegaria.sort(ord).slice(0, 60), quase: quase.sort(ord).slice(0, 30) }
}

// ─────────────────────────────────────────────────────────────────────────────
// S-R2: GET /api/recorrencias/:id/projecao?meses=6
// Projeta lançamentos dos próximos N meses para uma recorrência
// ANTES de /:id/historico para clareza de roteamento
// ─────────────────────────────────────────────────────────────────────────────
recorrencias.get('/:id/projecao', requireAuth, async (c) => {
  const user  = c.get('user')
  const id    = parseId(c.req.param('id'))
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const meses = Math.min(Math.max(1, parseInt(c.req.query('meses') || '6', 10) || 6), 24)

  const rec = await c.env.DB.prepare(
    `SELECT * FROM recorrencias WHERE id = ? AND user_id = ?`
  ).bind(id, user.id).first() as any
  if (!rec) return c.json({ error: 'Recorrência não encontrada' }, 404)

  const hoje = new Date()
  const projecao = []
  let totalProjetado = 0

  for (let i = 0; i < meses; i++) {
    const d    = new Date(hoje.getFullYear(), hoje.getMonth() + i, 1)
    const mes  = d.getMonth() + 1
    const ano  = d.getFullYear()
    const mesStr = String(mes).padStart(2, '0')
    const lastDay = new Date(ano, mes, 0).getDate()
    const dia = Math.min(rec.dia_vencimento || 1, lastDay)
    const data = `${ano}-${mesStr}-${String(dia).padStart(2,'0')}`

    // Verificar se data_fim não passou
    const expirou = rec.data_fim && data > rec.data_fim
    // Verificar se já foi lançada
    const jaLancada = rec.ultimo_gerado && rec.ultimo_gerado >= `${ano}-${mesStr}-01`

    const valorMes = rec.valor_variavel ? null : Number(rec.valor)
    if (!expirou) totalProjetado += valorMes || 0   // RC15: não somar meses já expirados

    projecao.push({
      mes, ano,
      label: `${mesStr}/${ano}`,
      data,
      valor: valorMes,
      valor_variavel: rec.valor_variavel === 1,
      ja_lancada: !!jaLancada,
      expirada: !!expirou,
      status: expirou ? 'expirada' : jaLancada ? 'lancada' : 'pendente'
    })
  }

  return c.json({
    recorrencia_id: rec.id,
    descricao: rec.descricao,
    tipo: rec.tipo,
    categoria: rec.categoria,
    valor_fixo: rec.valor_variavel ? null : Number(rec.valor),
    meses,
    total_projetado: Math.round(totalProjetado * 100) / 100,
    projecao
  })
})

// ─── GET /api/recorrencias/:id/historico ─────────────────────────────────────
recorrencias.get('/:id/historico', requireAuth, async (c) => {
  const user  = c.get('user')
  const id    = parseId(c.req.param('id'))
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)
  const limit = Math.min(Math.max(1, parseInt(c.req.query('limit') || '6', 10) || 6), 200)   // RC8

  const rec = await c.env.DB.prepare(
    `SELECT id, descricao, tipo, valor_variavel FROM recorrencias WHERE id = ? AND user_id = ?`
  ).bind(id, user.id).first() as any
  if (!rec) return c.json({ error: 'Recorrência não encontrada' }, 404)

  const hist = await c.env.DB.prepare(
    `SELECT mes, ano, valor, observacao, lancado_em
     FROM recorrencias_historico
     WHERE recorrencia_id = ? AND user_id = ?
     ORDER BY ano DESC, mes DESC LIMIT ?`
  ).bind(id, user.id, limit).all()

  return c.json({
    recorrencia_id: rec.id,
    descricao:      rec.descricao,
    tipo:           rec.tipo,
    valor_variavel: rec.valor_variavel === 1,
    historico:      hist.results
  })
})

// ─── POST /api/recorrencias ───────────────────────────────────────────────────
recorrencias.post('/', requireAuth, async (c) => {
  const user = c.get('user')

  if (user.plano === 'free') {
    return c.json({
      error: 'Recorrências automáticas são exclusivas do plano Premium.',
      upgrade: true, feature: 'recorrencias'
    }, 403)
  }

  const body = await c.req.json()
  const {
    tipo, descricao, valor, categoria, dia_vencimento,
    meio_pagamento = 'outros', data_fim = null,
    valor_variavel = false,
    data_inicio = null,    // S-R3
    notas = null,          // S-R5
    tags = null            // S-R5
  } = body

  const descricaoLimpa = String(descricao ?? '').trim()   // RC18: só-espaços não passa
  if (!tipo || !descricaoLimpa || !categoria || dia_vencimento === undefined || dia_vencimento === null) {
    return c.json({ error: 'Campos obrigatórios: tipo, descricao, categoria, dia_vencimento' }, 400)
  }
  if (!['despesa', 'receita'].includes(tipo)) {
    return c.json({ error: 'tipo deve ser: despesa ou receita' }, 400)
  }
  const diaNum = parseDia(dia_vencimento)   // RC9: 99/-5/'abc' → 400 (era 500)
  if (diaNum === null) return c.json({ error: 'dia_vencimento deve ser um inteiro entre 1 e 31.' }, 400)

  // RC1: valor fixo validado (recusa NaN, ∞, negativo). Variável pode ficar sem valor.
  let valorSalvo = 0
  if (!valor_variavel) {
    const v = parseValorPositivo(valor)
    if (v === null) return c.json({ error: 'Informe um valor maior que zero para recorrências fixas.' }, 400)
    valorSalvo = v
  } else if (valor !== undefined && valor !== null && valor !== '') {
    valorSalvo = parseValorPositivo(valor) ?? 0
  }

  // RC17: valida data_inicio E data_fim (antes só data_inicio), e a ordem entre elas.
  let dataInicioISO: string | null = null
  if (data_inicio) {
    dataInicioISO = normalizarData(data_inicio)
    if (!dataInicioISO) return c.json({ error: `data_inicio: ${ERRO_DATA}` }, 400)
  }
  let dataFimISO: string | null = null
  if (data_fim) {
    dataFimISO = normalizarData(data_fim)
    if (!dataFimISO) return c.json({ error: `data_fim: ${ERRO_DATA}` }, 400)
  }
  if (dataInicioISO && dataFimISO && dataFimISO < dataInicioISO)
    return c.json({ error: 'data_fim não pode ser anterior à data_inicio.' }, 400)

  const tagsStr = Array.isArray(tags) ? JSON.stringify(tags) : (tags || null)

  const res = await c.env.DB.prepare(
    `INSERT INTO recorrencias
       (user_id, tipo, descricao, valor, categoria, dia_vencimento, meio_pagamento,
        data_fim, valor_variavel, data_inicio, notas, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    user.id, tipo, descricaoLimpa, valorSalvo, categoria, diaNum,
    meio_pagamento, dataFimISO, valor_variavel ? 1 : 0,
    dataInicioISO, notas || null, tagsStr
  ).run()

  await verificarConquista(c.env.DB, user.id, 'primeira_recorrencia')

  const count = await c.env.DB.prepare(
    `SELECT COUNT(*) as n FROM recorrencias WHERE user_id = ? AND ativa = 1`
  ).bind(user.id).first() as any
  if ((count?.n || 0) >= 3) await verificarConquista(c.env.DB, user.id, '3_recorrencias')

  // ── Tags automáticas para a recorrência ────────────────────────
  const recId = res.meta.last_row_id as number
  try {
    await ensureTag(c.env.DB, user.id, 'Recorrência', COR_MODULO.recorrencia)
    await ensureTag(c.env.DB, user.id, descricaoLimpa.slice(0, 30), COR_MODULO.recorrencia)
    if (categoria) {
      await ensureTag(c.env.DB, user.id, categoria.trim().slice(0, 30), COR_MODULO.recorrencia)
    }
  } catch (_) { /* best-effort */ }

  return c.json({ success: true, id: recId })
})

// ─── PUT /api/recorrencias/:id — S-R5: suporte a notas e tags ────────────────
recorrencias.put('/:id', requireAuth, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)   // RC22
  const id   = parseId(c.req.param('id'))                        // RC8
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)

  const recAtual = await c.env.DB.prepare(
    `SELECT * FROM recorrencias WHERE id = ? AND user_id = ?`
  ).bind(id, user.id).first() as any
  if (!recAtual) return c.json({ error: 'Recorrência não encontrada' }, 404)

  const body = await c.req.json()
  const { valor, meio_pagamento, data_fim, valor_variavel, data_inicio, notas, tags } = body

  // RC18: descrição só-espaços não zera o nome
  const descricao = body.descricao !== undefined ? String(body.descricao).trim() : recAtual.descricao
  if (!descricao) return c.json({ error: 'A descrição não pode ficar vazia.' }, 400)
  const categoria = body.categoria ?? recAtual.categoria

  // RC9: dia validado também na edição
  let dia_vencimento = recAtual.dia_vencimento
  if (body.dia_vencimento !== undefined) {
    const d = parseDia(body.dia_vencimento)
    if (d === null) return c.json({ error: 'dia_vencimento deve ser um inteiro entre 1 e 31.' }, 400)
    dia_vencimento = d
  }

  const vv = valor_variavel !== undefined ? valor_variavel : (recAtual.valor_variavel === 1)
  // RC1/RC7: o PUT não validava nada — valor:-999/'abc'/0 passavam com 200.
  let valorSalvo = Number(recAtual.valor)
  if (valor !== undefined) {
    if (vv) valorSalvo = (valor === '' || valor === null) ? 0 : (parseValorPositivo(valor) ?? 0)
    else {
      const v = parseValorPositivo(valor)
      if (v === null) return c.json({ error: 'Informe um valor maior que zero para recorrências fixas.' }, 400)
      valorSalvo = v
    }
  }
  const mpFinal = meio_pagamento ?? recAtual.meio_pagamento ?? 'outros'
  // RC17: valida datas na edição, e a ordem
  let dfFinal = recAtual.data_fim
  if (data_fim !== undefined) { dfFinal = data_fim ? normalizarData(data_fim) : null; if (data_fim && !dfFinal) return c.json({ error: `data_fim: ${ERRO_DATA}` }, 400) }
  let diFinal = recAtual.data_inicio
  if (data_inicio !== undefined) { diFinal = data_inicio ? normalizarData(data_inicio) : null; if (data_inicio && !diFinal) return c.json({ error: `data_inicio: ${ERRO_DATA}` }, 400) }
  if (diFinal && dfFinal && dfFinal < diFinal) return c.json({ error: 'data_fim não pode ser anterior à data_inicio.' }, 400)
  const notasFinal = notas !== undefined ? (notas || null) : recAtual.notas
  const tagsFinal  = tags !== undefined
    ? (Array.isArray(tags) ? JSON.stringify(tags) : (tags || null))
    : recAtual.tags

  await c.env.DB.prepare(
    `UPDATE recorrencias
     SET descricao=?, valor=?, categoria=?, dia_vencimento=?,
         meio_pagamento=?, data_fim=?, valor_variavel=?,
         data_inicio=?, notas=?, tags=?
     WHERE id = ? AND user_id = ?`
  ).bind(
    descricao, valorSalvo, categoria, dia_vencimento,
    mpFinal, dfFinal, vv ? 1 : 0,
    diFinal, notasFinal, tagsFinal, id, user.id
  ).run()

  // Propagar alterações para despesas/receitas futuras vinculadas a esta recorrência
  // Cobre lançamentos novos (recorrencia_id) E antigos (recorrencia_id NULL, por descrição+recorrente=1)
  const propagarPara = body.propagar_futuras ?? false
  if (propagarPara) {
    const hoje      = new Date().toISOString().split('T')[0]
    const descOrig  = recAtual.descricao.replace(/ \(Auto\)$/, '').trim()
    if (recAtual.tipo === 'receita') {
      await c.env.DB.prepare(
        `UPDATE receitas SET descricao=?, valor=?, categoria=?, meio_pagamento=?
         WHERE user_id=? AND data >= ?
           AND (recorrencia_id=?
                OR (recorrencia_id IS NULL AND recorrente=1
                    AND (descricao=? OR descricao=?)))`
      ).bind(descricao, valorSalvo, categoria, mpFinal,
             user.id, hoje, id, descOrig, descOrig + ' (Auto)').run()
    } else {
      await c.env.DB.prepare(
        `UPDATE despesas SET descricao=?, valor=?, categoria=?, meio_pagamento=?
         WHERE user_id=? AND vencimento >= ? AND status='pendente'
           AND (recorrencia_id=?
                OR (recorrencia_id IS NULL AND recorrente=1
                    AND (descricao=? OR descricao=?)))`
      ).bind(descricao, valorSalvo, categoria, mpFinal,
             user.id, hoje, id, descOrig, descOrig + ' (Auto)').run()
    }
  }

  return c.json({ success: true, propagadas: propagarPara })
})

// ─── PATCH /api/recorrencias/:id/toggle ──────────────────────────────────────
recorrencias.patch('/:id/toggle', requireAuth, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)   // RC22
  const id   = parseId(c.req.param('id'))                        // RC8
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)

  const rec = await c.env.DB.prepare(
    `SELECT id, ativa FROM recorrencias WHERE id = ? AND user_id = ?`
  ).bind(id, user.id).first() as any
  if (!rec) return c.json({ error: 'Recorrência não encontrada' }, 404)

  const nova = rec.ativa ? 0 : 1
  await c.env.DB.prepare(`UPDATE recorrencias SET ativa = ? WHERE id = ?`).bind(nova, id).run()

  return c.json({ success: true, ativa: nova === 1 })
})

// ─── DELETE /api/recorrencias/:id ────────────────────────────────────────────
// Ao excluir uma recorrência, remove TODOS os lançamentos vinculados a ela
// que ainda não foram pagos/recebidos — garantindo consistência total entre
// as telas de Recorrências, Despesas e Receitas.
// Nota: receitas não têm coluna 'status', logo remove todas as vinculadas.
//       despesas têm 'status', remove apenas as 'pendente' (não as já pagas).
recorrencias.delete('/:id', requireAuth, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)   // RC22
  const id   = parseId(c.req.param('id'))                        // RC8
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)

  const rec = await c.env.DB.prepare(
    `SELECT id, tipo, descricao FROM recorrencias WHERE id = ? AND user_id = ?`
  ).bind(id, user.id).first() as any
  if (!rec) return c.json({ error: 'Recorrência não encontrada' }, 404)

  const recTipo  = rec.tipo || 'despesa'
  const descLike  = (rec.descricao || '').replace(/ \(Auto\)$/, '').trim()
  const hojeDel   = new Date().toISOString().split('T')[0]

  // RC3: o modal promete remover só "lançamentos futuros pendentes". Antes a
  // exclusão de receita apagava receitas já recebidas do passado (jun/jul/dez).
  // Agora só toca o que ainda está por vir (data/vencimento >= hoje).
  if (recTipo === 'receita') {
    // Só o que a PRÓPRIA recorrência gerou (descrição dela). Um lançamento
    // real que o rastreio ou o vínculo automático ligou aqui — o salário
    // importado, com a descrição do banco — é dinheiro que entrou e fica.
    await c.env.DB.prepare(
      `DELETE FROM receitas
       WHERE user_id = ? AND date(data) >= date(?)
         AND (descricao = ? OR descricao = ?)
         AND (recorrencia_id = ? OR (recorrencia_id IS NULL AND recorrente = 1))`
    ).bind(user.id, hojeDel, descLike, descLike + ' (Auto)', id).run()
  } else {
    await c.env.DB.prepare(
      `DELETE FROM despesas
       WHERE user_id = ? AND status = 'pendente' AND date(COALESCE(vencimento, data)) >= date(?)
         AND (descricao = ? OR descricao = ?)
         AND (recorrencia_id = ? OR (recorrencia_id IS NULL AND recorrente = 1))`
    ).bind(user.id, hojeDel, descLike, descLike + ' (Auto)', id).run()
  }

  await c.env.DB.prepare(
    `DELETE FROM recorrencias WHERE id = ? AND user_id = ?`
  ).bind(id, user.id).run()

  return c.json({ success: true, futuros_excluidos: true })
})

// ─── POST /api/recorrencias/:id/lancar ───────────────────────────────────────
recorrencias.post('/:id/lancar', requireAuth, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)   // RC22
  const id   = parseId(c.req.param('id'))                        // RC8
  if (!id) return c.json({ error: 'Recorrência não encontrada' }, 404)

  const rec = await c.env.DB.prepare(
    `SELECT * FROM recorrencias WHERE id = ? AND user_id = ?`
  ).bind(id, user.id).first() as any
  if (!rec) return c.json({ error: 'Recorrência não encontrada' }, 404)
  if (!rec.ativa) return c.json({ error: 'Recorrência está pausada' }, 400)

  const body = await c.req.json()
  const hoje = new Date()
  const mes  = body.mes ? parseInt(body.mes) : (hoje.getMonth() + 1)
  const ano  = body.ano ? parseInt(body.ano) : hoje.getFullYear()
  const observacao = body.observacao || null

  // S-R3: respeitar data_inicio
  if (rec.data_inicio) {
    const mesStr0 = String(mes).padStart(2, '0')
    if (`${ano}-${mesStr0}-01` < rec.data_inicio.substring(0, 7) + '-01') {
      return c.json({ error: `Esta recorrência inicia em ${rec.data_inicio}` }, 400)
    }
  }

  const ehVariavel = rec.valor_variavel === 1 || rec.valor_variavel === true
  let valorLancar: number

  if (ehVariavel) {
    if (body.valor === undefined || body.valor === null || body.valor === '')
      return c.json({ error: 'Informe o valor para esta recorrência variável' }, 400)
    valorLancar = parseFloat(body.valor)
    if (isNaN(valorLancar) || valorLancar <= 0)
      return c.json({ error: 'Valor inválido — deve ser maior que zero' }, 400)
  } else {
    valorLancar = Number(rec.valor)
  }

  const mesStr  = String(mes).padStart(2, '0')
  const lastDay = new Date(ano, mes, 0).getDate()
  const dia     = Math.min(rec.dia_vencimento || 1, lastDay)
  const dataVenc = `${ano}-${mesStr}-${String(dia).padStart(2,'0')}`

  if (rec.tipo === 'despesa') {
    // RC5/RC6: dedupe por recorrencia_id (não LIKE 'descricao%', que barrava a
    // recorrência por causa de uma despesa manual com prefixo igual).
    const existe = await c.env.DB.prepare(
      `SELECT id FROM despesas WHERE user_id=? AND recorrencia_id=? AND strftime('%Y-%m',COALESCE(data,vencimento))=? LIMIT 1`
    ).bind(user.id, rec.id, `${ano}-${mesStr}`).first()
    if (existe) return c.json({ error: `Já existe um lançamento de "${rec.descricao}" em ${mes}/${ano}` }, 409)

    await c.env.DB.prepare(
      `INSERT INTO despesas
         (user_id, descricao, valor, categoria, vencimento, data, status,
          meio_pagamento, parcelado, numero_parcelas, parcela_atual, recorrente, recorrencia_id)
       VALUES (?, ?, ?, ?, ?, ?, 'pendente', ?, 0, 1, 1, 1, ?)`
    ).bind(user.id, rec.descricao, valorLancar, rec.categoria,
           dataVenc, dataVenc, rec.meio_pagamento || 'outros', rec.id).run()
  } else {
    const existe = await c.env.DB.prepare(
      `SELECT id FROM receitas WHERE user_id=? AND recorrencia_id=? AND strftime('%Y-%m',data)=? LIMIT 1`
    ).bind(user.id, rec.id, `${ano}-${mesStr}`).first()
    if (existe) return c.json({ error: `Já existe um lançamento de "${rec.descricao}" em ${mes}/${ano}` }, 409)

    await c.env.DB.prepare(
      `INSERT INTO receitas (user_id, descricao, valor, categoria, data, recorrente, recorrencia_id)
       VALUES (?, ?, ?, ?, ?, 1, ?)`
    ).bind(user.id, rec.descricao, valorLancar, rec.categoria, dataVenc, rec.id).run()
  }

  await c.env.DB.prepare(
    `INSERT OR REPLACE INTO recorrencias_historico
       (recorrencia_id, user_id, mes, ano, valor, observacao)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(rec.id, user.id, mes, ano, valorLancar, observacao).run()

  // RC2: gravar o mês GERADO (não o dia do clique). Antes, gerar um mês passado
  // marcava ultimo_gerado=hoje e travava o mês atual para sempre.
  const mesGeradoRef = `${ano}-${mesStr}-01`
  await c.env.DB.prepare(
    `UPDATE recorrencias
     SET ultimo_gerado = CASE WHEN ultimo_gerado IS NULL OR ultimo_gerado < ? THEN ? ELSE ultimo_gerado END,
         ultimo_valor = ?, total_gerado = total_gerado + 1
     WHERE id = ?`
  ).bind(mesGeradoRef, mesGeradoRef, valorLancar, rec.id).run()

  return c.json({ success: true, tipo: rec.tipo, valor: valorLancar, mes, ano, data: dataVenc })
})

// ─── POST /api/recorrencias/processar ── S-R4: gera transações automaticamente
recorrencias.post('/processar', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)   // RC22
  const body = await c.req.json().catch(() => ({})) as any

  const hoje    = new Date()
  const mes     = body.mes ? parseInt(body.mes) : (hoje.getMonth() + 1)
  const ano     = body.ano ? parseInt(body.ano) : hoje.getFullYear()
  const mesStr  = String(mes).padStart(2, '0')
  const mesRef  = `${ano}-${mesStr}-01`
  const dataHoje = hoje.toISOString().split('T')[0]

  const pendentes = await c.env.DB.prepare(
    `SELECT * FROM recorrencias
     WHERE user_id = ? AND ativa = 1
       AND (valor_variavel = 0 OR valor_variavel IS NULL)
       AND (data_fim IS NULL OR date(data_fim) >= ?)
       AND (data_inicio IS NULL OR date(data_inicio) <= ?)
       AND (ultimo_gerado IS NULL OR ultimo_gerado < ?)`
  ).bind(user.id, mesRef, mesRef, mesRef).all()

  let geradas = 0
  const geradasItems: any[] = []

  for (const rec of (pendentes.results as any[])) {
    const lastDay  = new Date(ano, mes, 0).getDate()
    const dia      = Math.min(rec.dia_vencimento || 1, lastDay)
    const dataVenc = `${ano}-${mesStr}-${String(dia).padStart(2,'0')}`

    // RC16: data_fim comparada com o vencimento real, não com o dia 1º do mês
    // (recorrência encerrada em 05/05 gerava conta em 25/05).
    if (rec.data_fim && dataVenc > rec.data_fim) continue

    if (rec.tipo === 'despesa') {
      const existe = await c.env.DB.prepare(
        `SELECT id FROM despesas WHERE user_id=? AND recorrencia_id=? AND strftime('%Y-%m',COALESCE(data,vencimento))=? LIMIT 1`
      ).bind(user.id, rec.id, `${ano}-${mesStr}`).first()
      if (existe) continue
      await c.env.DB.prepare(
        `INSERT INTO despesas (user_id, descricao, valor, categoria, vencimento, data, status, meio_pagamento, parcelado, numero_parcelas, parcela_atual, recorrente, recorrencia_id)
         VALUES (?, ?, ?, ?, ?, ?, 'pendente', ?, 0, 1, 1, 1, ?)`
      ).bind(user.id, rec.descricao, rec.valor, rec.categoria, dataVenc, dataVenc, rec.meio_pagamento || 'outros', rec.id).run()   // RC13: sem "(Auto)"
      geradasItems.push({ tipo: 'despesa', descricao: rec.descricao, valor: rec.valor })
    } else {
      const existe = await c.env.DB.prepare(
        `SELECT id FROM receitas WHERE user_id=? AND recorrencia_id=? AND strftime('%Y-%m',data)=? LIMIT 1`
      ).bind(user.id, rec.id, `${ano}-${mesStr}`).first()
      if (existe) continue
      await c.env.DB.prepare(
        `INSERT INTO receitas (user_id, descricao, valor, categoria, data, recorrente, recorrencia_id)
         VALUES (?, ?, ?, ?, ?, 1, ?)`
      ).bind(user.id, rec.descricao, rec.valor, rec.categoria, dataVenc, rec.id).run()   // RC13
      geradasItems.push({ tipo: 'receita', descricao: rec.descricao, valor: rec.valor })
    }

    // RC2: grava o mês gerado (mesRef), não o dia do clique (dataHoje).
    await c.env.DB.prepare(
      `UPDATE recorrencias SET ultimo_gerado = ?, ultimo_valor = ?, total_gerado = total_gerado + 1 WHERE id = ?`
    ).bind(mesRef, rec.valor, rec.id).run()
    geradas++
  }

  const varPendentes = await c.env.DB.prepare(
    `SELECT COUNT(*) as n FROM recorrencias
     WHERE user_id = ? AND ativa = 1 AND valor_variavel = 1
       AND (data_fim IS NULL OR date(data_fim) >= ?)
       AND (data_inicio IS NULL OR date(data_inicio) <= ?)
       AND (ultimo_gerado IS NULL OR ultimo_gerado < ?)`
  ).bind(user.id, mesRef, mesRef, mesRef).first() as any

  return c.json({
    success: true, geradas,
    variaveis_pendentes: varPendentes?.n || 0,
    mes, ano, items: geradasItems
  })
})

// ─── POST /api/recorrencias/processar-mes ────────────────────────────────────
recorrencias.post('/processar-mes', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  if (user.plano === 'free') return c.json(MSG_FREE_REC, 403)   // RC22
  const { mes, ano } = await c.req.json()
  if (!mes || !ano) return c.json({ error: 'mes e ano são obrigatórios' }, 400)

  const mesInt = parseInt(mes)
  const anoInt = parseInt(ano)
  const mesStr = String(mesInt).padStart(2, '0')
  const mesRef = `${anoInt}-${mesStr}-01`

  const pendentes = await c.env.DB.prepare(
    `SELECT * FROM recorrencias
     WHERE user_id = ? AND ativa = 1
       AND (valor_variavel = 0 OR valor_variavel IS NULL)
       AND (data_fim IS NULL OR date(data_fim) >= ?)
       AND (data_inicio IS NULL OR date(data_inicio) <= ?)`
  ).bind(user.id, mesRef, mesRef).all()

  const dataHojeMes = new Date().toISOString().split('T')[0]
  let geradas = 0
  for (const rec of (pendentes.results as any[])) {
    const lastDay  = new Date(anoInt, mesInt, 0).getDate()
    const dia      = Math.min(rec.dia_vencimento || 1, lastDay)
    const dataVenc = `${anoInt}-${mesStr}-${String(dia).padStart(2,'0')}`

    if (rec.data_fim && dataVenc > rec.data_fim) continue   // RC16

    if (rec.tipo === 'despesa') {
      const existe = await c.env.DB.prepare(
        `SELECT id FROM despesas WHERE user_id=? AND recorrencia_id=? AND strftime('%Y-%m',COALESCE(data,vencimento))=? LIMIT 1`
      ).bind(user.id, rec.id, `${anoInt}-${mesStr}`).first()
      if (existe) continue
      await c.env.DB.prepare(
        `INSERT INTO despesas (user_id, descricao, valor, categoria, vencimento, data, status, meio_pagamento, parcelado, numero_parcelas, parcela_atual, recorrente, recorrencia_id)
         VALUES (?, ?, ?, ?, ?, ?, 'pendente', ?, 0, 1, 1, 1, ?)`
      ).bind(user.id, rec.descricao, rec.valor, rec.categoria, dataVenc, dataVenc, rec.meio_pagamento || 'outros', rec.id).run()   // RC13
    } else {
      const existe = await c.env.DB.prepare(
        `SELECT id FROM receitas WHERE user_id=? AND recorrencia_id=? AND strftime('%Y-%m',data)=? LIMIT 1`
      ).bind(user.id, rec.id, `${anoInt}-${mesStr}`).first()
      if (existe) continue
      await c.env.DB.prepare(
        `INSERT INTO receitas (user_id, descricao, valor, categoria, data, recorrente, recorrencia_id)
         VALUES (?, ?, ?, ?, ?, 1, ?)`
      ).bind(user.id, rec.descricao, rec.valor, rec.categoria, dataVenc, rec.id).run()   // RC13
    }

    // RC14: manter ultimo_gerado/total_gerado em dia (o botão não fazia isso, e o
    // contador divergia do /processar).
    await c.env.DB.prepare(
      `UPDATE recorrencias SET ultimo_gerado = CASE WHEN ultimo_gerado IS NULL OR ultimo_gerado < ? THEN ? ELSE ultimo_gerado END,
              ultimo_valor = ?, total_gerado = total_gerado + 1 WHERE id = ?`
    ).bind(mesRef, mesRef, rec.valor, rec.id).run()
    geradas++
  }

  return c.json({ success: true, geradas, mes: mesInt, ano: anoInt })
})

async function verificarConquista(db: D1Database, userId: number, codigo: string) {
  await db.prepare(
    `INSERT OR IGNORE INTO conquistas_usuario (user_id, conquista_codigo, data_conquista, visualizado)
     VALUES (?, ?, datetime('now'), 0)`
  ).bind(userId, codigo).run()
}

export default recorrencias
