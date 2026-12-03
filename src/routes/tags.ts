import { anoBR } from '../lib/hoje'
import { baseIA, modeloIA, fetchIA } from '../lib/ia'
import { Hono } from 'hono'
import { competenciaData, competenciaMes, filtroDespesaDoMes, filtroNaoCancelada, filtroSemAporte } from '../lib/competencia'
import { requireAuth } from './auth'
import { ehViolacaoUnicidade } from '../lib/erros-banco'

type Bindings  = { DB: D1Database; OPENAI_API_KEY?: string; OPENAI_BASE_URL?: string }
type Variables = { user: { id: number; nome: string; plano: string } }

async function verificarConquista(db: D1Database, userId: number, codigo: string) {
  await db.prepare(
    `INSERT OR IGNORE INTO conquistas_usuario (user_id, conquista_codigo, data_conquista, visualizado)
     VALUES (?, ?, datetime('now'), 0)`
  ).bind(userId, codigo).run().catch(() => {})
}

const tags = new Hono<{ Bindings: Bindings; Variables: Variables }>()

// ─── GET /api/tags ───────────────────────────────────────────────────────────
// Retorna todas as tags do usuário com contagens separadas por tipo:
// usos_despesas, usos_receitas, usos_investimentos + totais por tipo
tags.get('/', requireAuth, async (c) => {
  const user = c.get('user')

  // 1. Tags base
  const tagRows = await c.env.DB.prepare(
    `SELECT id, nome, cor, created_at FROM tags WHERE user_id = ? ORDER BY nome ASC`
  ).bind(user.id).all<{id:number;nome:string;cor:string;created_at:string}>()
  const lista = tagRows.results || []
  if (lista.length === 0) return c.json([])

  // 2. Contagem e total por despesas (inclui Empréstimos, exclui Investimento/Aporte puro)
  const despRows = await c.env.DB.prepare(
    `SELECT dt.tag_id,
            COUNT(DISTINCT dt.despesa_id) as usos_despesas,
            COALESCE(SUM(CASE WHEN COALESCE(d.tipo,'normal') != 'aporte' THEN d.valor ELSE 0 END), 0) as total_despesas
     FROM despesa_tags dt
     JOIN despesas d ON d.id = dt.despesa_id
     WHERE d.user_id = ?
       AND d.categoria NOT IN ('Investimento','Aporte')
       AND COALESCE(d.tipo,'normal') != 'aporte'
     GROUP BY dt.tag_id`
  ).bind(user.id).all<{tag_id:number;usos_despesas:number;total_despesas:number}>()

  // 3. Contagem e total por receitas
  const recRows = await c.env.DB.prepare(
    `SELECT rt.tag_id,
            COUNT(DISTINCT rt.receita_id) as usos_receitas,
            COALESCE(SUM(r.valor), 0) as total_receitas
     FROM receita_tags rt
     JOIN receitas r ON r.id = rt.receita_id
     WHERE r.user_id = ?
     GROUP BY rt.tag_id`
  ).bind(user.id).all<{tag_id:number;usos_receitas:number;total_receitas:number}>().catch(() => ({results:[]}))

  // 4. Contagem e total por investimentos
  const invRows = await c.env.DB.prepare(
    `SELECT it.tag_id,
            COUNT(DISTINCT it.investimento_id) as usos_investimentos,
            COALESCE(SUM(i.valor_atual), 0) as total_investimentos
     FROM investimento_tags it
     JOIN investimentos i ON i.id = it.investimento_id
     WHERE i.user_id = ?
     GROUP BY it.tag_id`
  ).bind(user.id).all<{tag_id:number;usos_investimentos:number;total_investimentos:number}>().catch(() => ({results:[]}))

  // 5. Montar mapa por tag_id
  const mapDesp = new Map((despRows.results||[]).map(r => [r.tag_id, r]))
  const mapRec  = new Map((recRows.results||[]).map(r => [r.tag_id, r]))
  const mapInv  = new Map((invRows.results||[]).map(r => [r.tag_id, r]))

  const result = lista.map(t => {
    const d = mapDesp.get(t.id)
    const r = mapRec.get(t.id)
    const i = mapInv.get(t.id)
    const usos_despesas     = d?.usos_despesas || 0
    const usos_receitas     = r?.usos_receitas || 0
    const usos_investimentos = i?.usos_investimentos || 0
    const total_despesas    = parseFloat(String(d?.total_despesas || 0))
    const total_receitas    = parseFloat(String(r?.total_receitas || 0))
    const total_investimentos = parseFloat(String(i?.total_investimentos || 0))
    const usos              = usos_despesas + usos_receitas + usos_investimentos
    // total_valor mantido para compatibilidade com gráfico pizza (usa despesas)
    const total_valor       = total_despesas
    return {
      ...t,
      usos,
      usos_despesas,
      usos_receitas,
      usos_investimentos,
      total_despesas,
      total_receitas,
      total_investimentos,
      total_valor,
    }
  })

  // Ordenar: mais usados primeiro
  result.sort((a,b) => b.usos - a.usos || a.nome.localeCompare(b.nome, 'pt-BR'))

  return c.json(result)
})

// ─── POST /api/tags ──────────────────────────────────────────────────────────
tags.post('/', requireAuth, async (c) => {
  const user = c.get('user')
  const { nome, cor = '#10B981' } = await c.req.json()

  if (!nome || nome.trim().length < 1) {
    return c.json({ error: 'Nome da tag é obrigatório' }, 400)
  }
  if (nome.trim().length > 30) {
    return c.json({ error: 'Nome da tag deve ter até 30 caracteres' }, 400)
  }
  if (!/^#[0-9A-Fa-f]{6}$/.test(cor)) {
    return c.json({ error: 'Cor inválida (use formato hex #RRGGBB)' }, 400)
  }

  try {
    await c.env.DB.prepare(
      `INSERT INTO tags (user_id, nome, cor) VALUES (?, ?, ?)`
    ).bind(user.id, nome.trim(), cor).run()

    const created = await c.env.DB.prepare(
      `SELECT id, nome, cor FROM tags WHERE user_id=? AND nome=? ORDER BY id DESC LIMIT 1`
    ).bind(user.id, nome.trim()).first<{id:number;nome:string;cor:string}>()

    // Bloco 5: conquista primeira_tag
    const totalTags = await c.env.DB.prepare(
      `SELECT COUNT(*) as cnt FROM tags WHERE user_id=?`
    ).bind(user.id).first() as any
    if ((totalTags?.cnt || 0) >= 1) await verificarConquista(c.env.DB, user.id, 'primeira_tag')

    return c.json(created, 201)
  } catch (e: any) {
    // Postgres não diz "UNIQUE" na mensagem — diz "duplicate key ... unique
    // constraint", código 23505. Enquanto a checagem olhava só a palavra do
    // SQLite, este catch não pegava nada e o usuário via 500.
    if (ehViolacaoUnicidade(e)) {
      return c.json({ error: 'Você já tem uma tag com esse nome' }, 409)
    }
    throw e
  }
})

// ─── PATCH /api/tags/:id ─────────────────────────────────────────────────────
tags.patch('/:id', requireAuth, async (c) => {
  const user   = c.get('user')
  const tagId  = parseInt(c.req.param('id'))
  if (!Number.isInteger(tagId) || tagId < 1) return c.json({ error: 'ID inválido.' }, 400)
  const { nome, cor } = await c.req.json()

  const tag = await c.env.DB.prepare(
    `SELECT id FROM tags WHERE id=? AND user_id=?`
  ).bind(tagId, user.id).first()

  if (!tag) return c.json({ error: 'Tag não encontrada' }, 404)

  const updates: string[] = []
  const vals: any[] = []
  if (nome) { updates.push('nome=?'); vals.push(nome.trim()) }
  if (cor)  { updates.push('cor=?');  vals.push(cor) }
  if (!updates.length) return c.json({ error: 'Nada a atualizar' }, 400)

  vals.push(tagId, user.id)
  try {
    await c.env.DB.prepare(
      `UPDATE tags SET ${updates.join(',')} WHERE id=? AND user_id=?`
    ).bind(...vals).run()
  } catch (e: any) {
    if (ehViolacaoUnicidade(e)) {
      return c.json({ error: 'Você já tem uma tag com esse nome' }, 409)
    }
    throw e
  }

  return c.json({ success: true })
})

// ─── DELETE /api/tags/:id ────────────────────────────────────────────────────
tags.delete('/:id', requireAuth, async (c) => {
  const user  = c.get('user')
  const tagId = parseInt(c.req.param('id'))
  if (!Number.isInteger(tagId) || tagId < 1) return c.json({ error: 'ID inválido.' }, 400)

  const tag = await c.env.DB.prepare(
    `SELECT id FROM tags WHERE id=? AND user_id=?`
  ).bind(tagId, user.id).first()

  if (!tag) return c.json({ error: 'Tag não encontrada' }, 404)

  // Desvincular de despesas E receitas antes de remover
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM despesa_tags WHERE tag_id=?`).bind(tagId),
    c.env.DB.prepare(`DELETE FROM receita_tags  WHERE tag_id=?`).bind(tagId),
    c.env.DB.prepare(`DELETE FROM tags WHERE id=? AND user_id=?`).bind(tagId, user.id),
  ])

  return c.json({ success: true })
})

// ─── POST /api/tags/despesa/:despesaId ───────────────────────────────────────
// Vincular tags a uma despesa (substitui as existentes)
tags.post('/despesa/:despesaId', requireAuth, async (c) => {
  const user      = c.get('user')
  const despesaId = parseInt(c.req.param('despesaId'))
  if (!Number.isInteger(despesaId) || despesaId < 1) return c.json({ error: 'ID inválido.' }, 400)
  const { tag_ids } = await c.req.json() as { tag_ids: number[] }

  // Verificar que a despesa pertence ao usuário e não é de categoria bloqueada
  const despesa = await c.env.DB.prepare(
    `SELECT id, categoria, tipo FROM despesas WHERE id=? AND user_id=?`
  ).bind(despesaId, user.id).first()

  if (!despesa) return c.json({ error: 'Despesa não encontrada' }, 404)

  // Bloquear tags em despesas de financiamento, aporte ou investimento
  const categoriasBloquadas = ['Financiamento', 'Investimento', 'Aporte']
  if (categoriasBloquadas.includes((despesa as any).categoria) || (despesa as any).tipo === 'aporte') {
    return c.json({ error: 'Não é possível vincular tags a despesas de financiamento, aporte ou investimento' }, 400)
  }

  // Verificar que as tags pertencem ao usuário
  if (tag_ids && tag_ids.length > 0) {
    const tagRows = await c.env.DB.prepare(
      `SELECT id FROM tags WHERE id IN (${tag_ids.map(() => '?').join(',')}) AND user_id=?`
    ).bind(...tag_ids, user.id).all<{id:number}>()

    if ((tagRows.results?.length || 0) !== tag_ids.length) {
      return c.json({ error: 'Uma ou mais tags inválidas' }, 400)
    }
  }

  // Limpar vínculos anteriores
  await c.env.DB.prepare(
    `DELETE FROM despesa_tags WHERE despesa_id=?`
  ).bind(despesaId).run()

  // Inserir novos vínculos com batch
  if (tag_ids && tag_ids.length > 0) {
    await c.env.DB.batch(
      tag_ids.map(tid =>
        c.env.DB.prepare(`INSERT OR IGNORE INTO despesa_tags (despesa_id, tag_id) VALUES (?, ?)`).bind(despesaId, tid)
      )
    )

    // Conquista: 5+ tags em uso
    const totalTagged = await c.env.DB.prepare(
      `SELECT COUNT(DISTINCT despesa_id) as cnt FROM despesa_tags dt
       JOIN despesas d ON d.id = dt.despesa_id WHERE d.user_id=?`
    ).bind(user.id).first<{cnt:number}>()

    if ((totalTagged?.cnt || 0) >= 5) {
      await c.env.DB.prepare(
        `INSERT OR IGNORE INTO conquistas_usuario (user_id, conquista_codigo, data_conquista, visualizado)
         VALUES (?, 'tagger', datetime('now'), 0)`
      ).bind(user.id).run().catch(() => {})
    }

    // Bloco 5: mestre_tags — classificou 50+ despesas com tags
    if ((totalTagged?.cnt || 0) >= 50) {
      await verificarConquista(c.env.DB, user.id, 'mestre_tags')
    }
  }

  return c.json({ success: true, vinculadas: tag_ids?.length || 0 })
})

// ─── GET /api/tags/despesa/:despesaId ────────────────────────────────────────
tags.get('/despesa/:despesaId', requireAuth, async (c) => {
  const user      = c.get('user')
  const despesaId = parseInt(c.req.param('despesaId'))
  if (!Number.isInteger(despesaId) || despesaId < 1) return c.json({ error: 'ID inválido.' }, 400)

  const despesa = await c.env.DB.prepare(
    `SELECT id FROM despesas WHERE id=? AND user_id=?`
  ).bind(despesaId, user.id).first()

  if (!despesa) return c.json({ error: 'Despesa não encontrada' }, 404)

  const rows = await c.env.DB.prepare(
    `SELECT t.id, t.nome, t.cor FROM tags t
     JOIN despesa_tags dt ON dt.tag_id = t.id
     WHERE dt.despesa_id=?`
  ).bind(despesaId).all<{id:number;nome:string;cor:string}>()

  return c.json(rows.results || [])
})

// ─── GET /api/tags/autocomplete?q=texto ─────────────────────────────────────
// Buscar TAGS pelo nome (para autocomplete em formulários)
tags.get('/autocomplete', requireAuth, async (c) => {
  const user = c.get('user')
  const q    = c.req.query('q') || ''

  const rows = await c.env.DB.prepare(
    `SELECT id, nome, cor,
            (SELECT COUNT(*) FROM despesa_tags WHERE tag_id=t.id) as usos
     FROM tags t
     WHERE user_id=? AND nome LIKE ?
     ORDER BY usos DESC, nome ASC
     LIMIT 10`
  ).bind(user.id, `%${q}%`).all<{id:number;nome:string;cor:string;usos:number}>()

  return c.json(rows.results || [])
})

// ─── GET /api/tags/buscar ─────────────────────────────────────────────────────
// Retorna despesas, receitas e investimentos vinculados à tag
// ?tag_id=N  ou  ?q=texto
tags.get('/buscar', requireAuth, async (c) => {
  const user  = c.get('user')
  const tagId = parseInt(c.req.query('tag_id') || '0')
  const q     = c.req.query('q') || ''

  if (!tagId && !q) return c.json({ error: 'Informe tag_id ou q' }, 400)

  const tagCond  = tagId ? `t.id = ?`       : `t.nome LIKE ?`
  const tagParam = tagId ? tagId            : `%${q}%`

  // Despesas
  const despesas = await c.env.DB.prepare(
    `SELECT d.id, d.descricao, d.data, d.valor, d.categoria, d.status,
            d.parcela_atual, d.numero_parcelas, d.parcelado,
            t.nome as tag_nome, t.cor as tag_cor, 'despesa' as tipo_item
     FROM despesas d
     JOIN despesa_tags dt ON dt.despesa_id = d.id
     JOIN tags t ON t.id = dt.tag_id
     WHERE d.user_id = ? AND ${tagCond}
       AND COALESCE(d.tipo,'normal') != 'aporte'
     ORDER BY d.data DESC LIMIT 200`
  ).bind(user.id, tagParam).all<any>().catch(() => ({results:[]}))

  // Receitas
  const receitas = await c.env.DB.prepare(
    `SELECT r.id, r.descricao, r.data, r.valor, r.categoria,
            t.nome as tag_nome, t.cor as tag_cor, 'receita' as tipo_item
     FROM receitas r
     JOIN receita_tags rt ON rt.receita_id = r.id
     JOIN tags t ON t.id = rt.tag_id
     WHERE r.user_id = ? AND ${tagCond}
     ORDER BY r.data DESC LIMIT 200`
  ).bind(user.id, tagParam).all<any>().catch(() => ({results:[]}))

  // Investimentos
  const investimentos = await c.env.DB.prepare(
    `SELECT i.id, i.nome as descricao, i.data_inicio as data, i.valor_atual as valor,
            i.tipo as categoria, i.instituicao,
            t.nome as tag_nome, t.cor as tag_cor, 'investimento' as tipo_item
     FROM investimentos i
     JOIN investimento_tags it ON it.investimento_id = i.id
     JOIN tags t ON t.id = it.tag_id
     WHERE i.user_id = ? AND ${tagCond}
     ORDER BY i.data_inicio DESC LIMIT 200`
  ).bind(user.id, tagParam).all<any>().catch(() => ({results:[]}))

  return c.json({
    despesas:     despesas.results     || [],
    receitas:     receitas.results     || [],
    investimentos: investimentos.results || [],
  })
})

// ─── MELHORIA 3.3: Tags para Receitas ────────────────────────────────────────

// POST /api/tags/receita/:receitaId — vincular tag a receita
tags.post('/receita/:receitaId', requireAuth, async (c) => {
  const user     = c.get('user')
  const receitaId = parseInt(c.req.param('receitaId'))
  if (!Number.isInteger(receitaId) || receitaId < 1) return c.json({ error: 'ID inválido.' }, 400)
  const { tag_ids } = await c.req.json() as { tag_ids: number[] }

  const receita = await c.env.DB.prepare(
    `SELECT id FROM receitas WHERE id=? AND user_id=?`
  ).bind(receitaId, user.id).first()
  if (!receita) return c.json({ error: 'Receita não encontrada' }, 404)

  // Verificar tags do usuário
  if (tag_ids && tag_ids.length > 0) {
    const tagRows = await c.env.DB.prepare(
      `SELECT id FROM tags WHERE id IN (${tag_ids.map(() => '?').join(',')}) AND user_id=?`
    ).bind(...tag_ids, user.id).all<{id:number}>()
    if ((tagRows.results?.length || 0) !== tag_ids.length) {
      return c.json({ error: 'Uma ou mais tags inválidas' }, 400)
    }
  }

  // Limpar e reinserir com batch
  await c.env.DB.prepare(`DELETE FROM receita_tags WHERE receita_id=?`).bind(receitaId).run()
  if (tag_ids && tag_ids.length > 0) {
    await c.env.DB.batch(
      tag_ids.map(tid =>
        c.env.DB.prepare(`INSERT OR IGNORE INTO receita_tags (receita_id, tag_id) VALUES (?, ?)`).bind(receitaId, tid)
      )
    )
  }

  return c.json({ success: true, vinculadas: tag_ids?.length || 0 })
})

// GET /api/tags/receita/:receitaId — buscar tags de uma receita
tags.get('/receita/:receitaId', requireAuth, async (c) => {
  const user     = c.get('user')
  const receitaId = parseInt(c.req.param('receitaId'))
  if (!Number.isInteger(receitaId) || receitaId < 1) return c.json({ error: 'ID inválido.' }, 400)

  const receita = await c.env.DB.prepare(
    `SELECT id FROM receitas WHERE id=? AND user_id=?`
  ).bind(receitaId, user.id).first()
  if (!receita) return c.json({ error: 'Receita não encontrada' }, 404)

  const rows = await c.env.DB.prepare(
    `SELECT t.id, t.nome, t.cor FROM tags t
     JOIN receita_tags rt ON rt.tag_id = t.id
     WHERE rt.receita_id=?`
  ).bind(receitaId).all<{id:number;nome:string;cor:string}>()

  return c.json(rows.results || [])
})

// ─── PUT /api/tags/investimento/:investimentoId — vincula tags a um investimento ──
tags.put('/investimento/:investimentoId', requireAuth, async (c) => {
  const user          = c.get('user')
  const investimentoId = parseInt(c.req.param('investimentoId'))
  if (!Number.isInteger(investimentoId) || investimentoId < 1) return c.json({ error: 'ID inválido.' }, 400)
  const { tag_ids }   = await c.req.json().catch(() => ({} as any))

  const inv = await c.env.DB.prepare(
    `SELECT id FROM investimentos WHERE id=? AND user_id=?`
  ).bind(investimentoId, user.id).first()
  if (!inv) return c.json({ error: 'Investimento não encontrado' }, 404)

  await c.env.DB.prepare(`DELETE FROM investimento_tags WHERE investimento_id=?`).bind(investimentoId).run().catch(() => {})
  if (tag_ids && tag_ids.length > 0) {
    await c.env.DB.batch(
      tag_ids.map((tid: number) =>
        c.env.DB.prepare(`INSERT OR IGNORE INTO investimento_tags (investimento_id, tag_id) VALUES (?, ?)`).bind(investimentoId, tid)
      )
    ).catch(() => {})
  }
  return c.json({ success: true, vinculadas: tag_ids?.length || 0 })
})

// GET /api/tags/investimento/:investimentoId — buscar tags de um investimento
tags.get('/investimento/:investimentoId', requireAuth, async (c) => {
  const user          = c.get('user')
  const investimentoId = parseInt(c.req.param('investimentoId'))
  if (!Number.isInteger(investimentoId) || investimentoId < 1) return c.json({ error: 'ID inválido.' }, 400)

  const inv = await c.env.DB.prepare(
    `SELECT id FROM investimentos WHERE id=? AND user_id=?`
  ).bind(investimentoId, user.id).first()
  if (!inv) return c.json({ error: 'Investimento não encontrado' }, 404)

  const rows = await c.env.DB.prepare(
    `SELECT t.id, t.nome, t.cor FROM tags t
     JOIN investimento_tags it ON it.tag_id = t.id
     WHERE it.investimento_id=?`
  ).bind(investimentoId).all<{id:number;nome:string;cor:string}>().catch(() => ({ results: [] }))

  return c.json(rows.results || [])
})

// ─── POST /api/tags/sugerir-ia — Sugere tag via IA para qualquer tipo de lançamento ──
// Body: { descricao, categoria, tipo: 'despesa'|'receita'|'investimento' }
tags.post('/sugerir-ia', requireAuth, async (c) => {
  const user = c.get('user')
  const body = await c.req.json().catch(() => ({} as any))
  const { descricao = '', categoria = '', tipo = 'despesa' } = body

  if (!descricao && !categoria) return c.json({ error: 'Informe descricao ou categoria' }, 400)

  // Buscar tags do usuário para contexto
  const tagsRows = await c.env.DB.prepare(
    `SELECT id, nome, cor FROM tags WHERE user_id = ? ORDER BY nome LIMIT 50`
  ).bind(user.id).all<{id:number;nome:string;cor:string}>()
  const tagsLista = tagsRows.results || []
  const tagsNomes = tagsLista.map(t => t.nome).join(', ')

  const prompt = `Você é um assistente financeiro. O usuário tem as seguintes tags: [${tagsNomes || 'nenhuma ainda'}].
Ele está cadastrando um(a) ${tipo} com:
- Descrição: "${descricao}"
- Categoria: "${categoria}"

Sua tarefa:
1. Se alguma tag existente se encaixa semanticamente, retorne ela EXATAMENTE como está na lista.
2. Se nenhuma tag existente faz sentido, sugira uma nova tag curta (1-3 palavras em português).

Responda APENAS com JSON, sem markdown:
{"acao":"usar_existente","tag":"nome exato da tag"} 
OU
{"acao":"criar_nova","tag":"Nome Sugerido"}`

  const apiKey = (c.env as any).OPENAI_API_KEY
  const baseUrl = baseIA((c.env as any))

  if (!apiKey) {
    // Fallback sem IA: sugerir pela categoria
    const tagFallback = tagsLista.find(t =>
      t.nome.toLowerCase() === categoria.toLowerCase() ||
      t.nome.toLowerCase() === descricao.toLowerCase().slice(0, 30)
    )
    if (tagFallback) return c.json({ tag_sugerida: tagFallback.nome, tag: tagFallback, metodo: 'fallback' })
    return c.json({ tag_sugerida: categoria.slice(0, 30), sugestao: categoria.slice(0, 30), metodo: 'fallback', nova_tag: categoria.slice(0, 30) })
  }

  try {
    const res = await fetchIA(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: modeloIA(),
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 80,
        temperature: 0.1,
      })
    })
    if (!res.ok) throw new Error(`AI HTTP ${res.status}`)
    const data: any = await res.json()
    const raw = (data?.choices?.[0]?.message?.content || '').trim()
    const match = raw.match(/\{[\s\S]*\}/)
    if (!match) throw new Error('Sem JSON')
    const parsed = JSON.parse(match[0])

    if (parsed.acao === 'usar_existente' && parsed.tag) {
      const tagValida = tagsLista.find(t => t.nome.toLowerCase() === parsed.tag.toLowerCase())
      if (tagValida) return c.json({ tag_sugerida: tagValida.nome, tag: tagValida, metodo: 'ia', nova_tag: null })
    }
    // criar nova
    const nomeSugerido = (parsed.tag || categoria).trim().slice(0, 30)
    return c.json({ tag_sugerida: nomeSugerido, tag: null, metodo: 'ia', nova_tag: nomeSugerido })
  } catch (_) {
    // Fallback: categoria
    const nomeFallback = categoria.trim().slice(0, 30) || descricao.trim().slice(0, 30)
    const tagExist = tagsLista.find(t => t.nome.toLowerCase() === nomeFallback.toLowerCase())
    return c.json({ tag_sugerida: nomeFallback, tag: tagExist || null, metodo: 'fallback', nova_tag: tagExist ? null : nomeFallback })
  }
})

// ─── GET /api/tags/analise — Top gastos por tag (Melhoria 3.3 Dashboard)
tags.get('/analise', requireAuth, async (c) => {
  const user = c.get('user')
  const { mes, ano, limit = '10' } = c.req.query()

  // Default: mês e ano atuais se não fornecidos
  const now = new Date()
  const mesStr = mes ? String(mes).padStart(2, '0') : String(now.getMonth() + 1).padStart(2, '0')
  const anoStr = ano || String(now.getFullYear())

  // Análise de despesas por tag no período
  const sqlDespesas = `
    SELECT t.id, t.nome, t.cor,
           COUNT(DISTINCT dt.despesa_id) as qtd_despesas,
           COALESCE(SUM(d.valor), 0) as total_gasto
    FROM tags t
    JOIN despesa_tags dt ON dt.tag_id = t.id
    JOIN despesas d ON d.id = dt.despesa_id
    WHERE t.user_id = ? AND d.user_id = ?
      AND strftime('%m', d.data) = ? AND strftime('%Y', d.data) = ?
      AND d.status != 'cancelado'
    GROUP BY t.id, t.nome, t.cor
    ORDER BY total_gasto DESC
    LIMIT ?
  `
  const rowsDesp = await c.env.DB.prepare(sqlDespesas)
    .bind(user.id, user.id, mesStr, anoStr, parseInt(limit)).all()

  // Análise de receitas por tag no período
  const sqlReceitas = `
    SELECT t.id, t.nome, t.cor,
           COUNT(DISTINCT rt.receita_id) as qtd_receitas,
           COALESCE(SUM(r.valor), 0) as total_receita
    FROM tags t
    JOIN receita_tags rt ON rt.tag_id = t.id
    JOIN receitas r ON r.id = rt.receita_id
    WHERE t.user_id = ? AND r.user_id = ?
      AND strftime('%m', r.data) = ? AND strftime('%Y', r.data) = ?
    GROUP BY t.id, t.nome, t.cor
    ORDER BY total_receita DESC
    LIMIT ?
  `
  let rowsRec: any = { results: [] }
  try {
    rowsRec = await c.env.DB.prepare(sqlReceitas)
      .bind(user.id, user.id, mesStr, anoStr, parseInt(limit)).all()
  } catch(_) {}

  // Totais gerais do período para calcular percentuais
  const totals = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(valor),0) as total FROM despesas WHERE user_id=? ${filtroDespesaDoMes()}`
  ).bind(user.id, mesStr, anoStr).first() as any
  const totalGeral = parseFloat(totals?.total || 0)

  const tags_analise = (rowsDesp.results || []).map((t: any) => ({
    ...t,
    total_gasto: parseFloat(t.total_gasto || 0),
    percentual: totalGeral > 0 ? Math.round((parseFloat(t.total_gasto || 0) / totalGeral) * 100) : 0,
  }))

  return c.json({
    tags_analise,
    tags_receita: rowsRec.results || [],
    mes: parseInt(mesStr),
    ano: parseInt(anoStr),
    total_despesas_periodo: totalGeral,
  })
})

// ─── GET /api/tags/analise-anual — Top gastos por tag no ano inteiro ─────────
tags.get('/analise-anual', requireAuth, async (c) => {
  const user = c.get('user')
  const { ano } = c.req.query()
  const anoStr = ano || String(anoBR())

  const rows = await c.env.DB.prepare(`
    SELECT t.id, t.nome, t.cor,
           COUNT(DISTINCT dt.despesa_id) as usos,
           COALESCE(SUM(d.valor), 0) as total_valor
    FROM tags t
    JOIN despesa_tags dt ON dt.tag_id = t.id
    JOIN despesas d ON d.id = dt.despesa_id
    WHERE t.user_id = ? AND d.user_id = ?
      AND strftime('%Y', d.data) = ?
      AND d.status != 'cancelado'
      AND d.categoria NOT IN ('Financiamento','Investimento','Aporte')
      AND COALESCE(d.tipo,'normal') != 'aporte'
    GROUP BY t.id, t.nome, t.cor
    ORDER BY total_valor DESC
    LIMIT 20
  `).bind(user.id, user.id, anoStr).all<any>()

  return c.json((rows.results || []).map((t: any) => ({
    ...t,
    total_valor: parseFloat(t.total_valor || 0),
    usos: parseInt(t.usos || 0),
  })))
})

// ─── POST /api/tags/mesclar — Mesclar tags: migra lançamentos da tag origem para destino ──
// Body: { tag_origem_id: number, tag_destino_id: number }
tags.post('/mesclar', requireAuth, async (c) => {
  const user = c.get('user')
  const { tag_origem_id, tag_destino_id } = await c.req.json().catch(() => ({} as any))

  if (!tag_origem_id || !tag_destino_id)
    return c.json({ error: 'tag_origem_id e tag_destino_id são obrigatórios' }, 400)
  if (tag_origem_id === tag_destino_id)
    return c.json({ error: 'As tags de origem e destino devem ser diferentes' }, 400)

  // Verificar que ambas pertencem ao usuário
  const origem = await c.env.DB.prepare(
    `SELECT id, nome FROM tags WHERE id = ? AND user_id = ?`
  ).bind(tag_origem_id, user.id).first() as any
  if (!origem) return c.json({ error: 'Tag de origem não encontrada' }, 404)

  const destino = await c.env.DB.prepare(
    `SELECT id, nome FROM tags WHERE id = ? AND user_id = ?`
  ).bind(tag_destino_id, user.id).first() as any
  if (!destino) return c.json({ error: 'Tag de destino não encontrada' }, 404)

  // Migrar despesa_tags: se já existe associação com destino, apenas remover a origem
  // Se não existe, atualizar origem → destino
  const despesasComDestino = await c.env.DB.prepare(
    `SELECT despesa_id FROM despesa_tags WHERE tag_id = ? AND despesa_id IN
     (SELECT despesa_id FROM despesa_tags WHERE tag_id = ?)`
  ).bind(tag_destino_id, tag_origem_id).all<any>()

  const dupDespesas = new Set((despesasComDestino.results || []).map((r: any) => r.despesa_id))

  // Atualizar as que não têm duplicata
  await c.env.DB.prepare(
    `UPDATE despesa_tags SET tag_id = ? WHERE tag_id = ? AND despesa_id NOT IN
     (SELECT despesa_id FROM despesa_tags WHERE tag_id = ?)`
  ).bind(tag_destino_id, tag_origem_id, tag_destino_id).run()

  // Remover os que eram duplicatas
  await c.env.DB.prepare(
    `DELETE FROM despesa_tags WHERE tag_id = ?`
  ).bind(tag_origem_id).run()

  // Migrar receita_tags da mesma forma
  await c.env.DB.prepare(
    `UPDATE receita_tags SET tag_id = ? WHERE tag_id = ? AND receita_id NOT IN
     (SELECT receita_id FROM receita_tags WHERE tag_id = ?)`
  ).bind(tag_destino_id, tag_origem_id, tag_destino_id).run()
  await c.env.DB.prepare(
    `DELETE FROM receita_tags WHERE tag_id = ?`
  ).bind(tag_origem_id).run()

  // Migrar investimento_tags
  await c.env.DB.prepare(
    `UPDATE investimento_tags SET tag_id = ? WHERE tag_id = ? AND investimento_id NOT IN
     (SELECT investimento_id FROM investimento_tags WHERE tag_id = ?)`
  ).bind(tag_destino_id, tag_origem_id, tag_destino_id).run().catch(() => {})
  await c.env.DB.prepare(
    `DELETE FROM investimento_tags WHERE tag_id = ?`
  ).bind(tag_origem_id).run().catch(() => {})

  // Migrar meta_tags
  await c.env.DB.prepare(
    `UPDATE meta_tags SET tag_id = ? WHERE tag_id = ? AND meta_id NOT IN
     (SELECT meta_id FROM meta_tags WHERE tag_id = ?)`
  ).bind(tag_destino_id, tag_origem_id, tag_destino_id).run().catch(() => {})
  await c.env.DB.prepare(`DELETE FROM meta_tags WHERE tag_id = ?`).bind(tag_origem_id).run().catch(() => {})

  // Migrar reserva_tags
  await c.env.DB.prepare(
    `UPDATE reserva_tags SET tag_id = ? WHERE tag_id = ? AND reserva_id NOT IN
     (SELECT reserva_id FROM reserva_tags WHERE tag_id = ?)`
  ).bind(tag_destino_id, tag_origem_id, tag_destino_id).run().catch(() => {})
  await c.env.DB.prepare(`DELETE FROM reserva_tags WHERE tag_id = ?`).bind(tag_origem_id).run().catch(() => {})

  // Deletar a tag de origem
  await c.env.DB.prepare(
    `DELETE FROM tags WHERE id = ? AND user_id = ?`
  ).bind(tag_origem_id, user.id).run()

  return c.json({
    success: true,
    origem: origem.nome,
    destino: destino.nome,
    message: `Tag "${origem.nome}" mesclada em "${destino.nome}" com sucesso`
  })
})

// ─── GET /api/tags/sugestoes-mesclar — Detecta tags similares para sugerir mesclagem ──
tags.get('/sugestoes-mesclar', requireAuth, async (c) => {
  const user = c.get('user')

  const allTags = await c.env.DB.prepare(
    `SELECT t.id, t.nome, t.cor, COUNT(dt.despesa_id) as uso
     FROM tags t
     LEFT JOIN despesa_tags dt ON dt.tag_id = t.id
     WHERE t.user_id = ?
     GROUP BY t.id ORDER BY t.nome`
  ).bind(user.id).all<any>()

  const tags_list = allTags.results || []

  // ── Helpers de similaridade ────────────────────────────────────────────────
  const normalizar = (s: string) =>
    s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, '').trim()

  // Levenshtein para detectar erros de digitação
  function levenshtein(a: string, b: string): number {
    const m = a.length, n = b.length
    const dp: number[][] = Array.from({ length: m + 1 }, (_, i) => [i])
    for (let j = 0; j <= n; j++) dp[0][j] = j
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = a[i-1] === b[j-1]
          ? dp[i-1][j-1]
          : 1 + Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1])
      }
    }
    return dp[m][n]
  }

  // Dice coefficient de bigramas (detecta palavras em ordem diferente e substrings)
  function diceBigramas(a: string, b: string): number {
    if (a.length < 2 || b.length < 2) return a === b ? 1 : 0
    const bigrams = (s: string) => {
      const set = new Set<string>()
      for (let i = 0; i < s.length - 1; i++) set.add(s[i] + s[i+1])
      return set
    }
    const bA = bigrams(a), bB = bigrams(b)
    let inter = 0
    bA.forEach(b => { if (bB.has(b)) inter++ })
    return (2 * inter) / (bA.size + bB.size)
  }

  // Conjunto de palavras em comum (detecta "Mercado Mensal" vs "Mensal Mercado")
  function palavrasComuns(a: string, b: string): number {
    const wA = new Set(a.split(/\s+/).filter(w => w.length >= 3))
    const wB = new Set(b.split(/\s+/).filter(w => w.length >= 3))
    let inter = 0
    wA.forEach(w => { if (wB.has(w)) inter++ })
    const union = new Set([...wA, ...wB]).size
    return union > 0 ? inter / union : 0
  }

  const sugestoes: Array<{ tag_a: any; tag_b: any; similaridade: string; score: number }> = []
  const processados = new Set<string>()

  for (let i = 0; i < tags_list.length; i++) {
    for (let j = i + 1; j < tags_list.length; j++) {
      const a = tags_list[i], b = tags_list[j]
      // Normaliza removendo acentos e especiais, mantém espaços
      const nA = normalizar(a.nome), nB = normalizar(b.nome)
      // Versão compacta (sem espaços) para Levenshtein
      const cA = nA.replace(/\s+/g, ''), cB = nB.replace(/\s+/g, '')
      const chave = `${Math.min(a.id,b.id)}-${Math.max(a.id,b.id)}`
      if (processados.has(chave)) continue

      let motivo = ''
      let score = 0

      // 1. Idênticos após normalização completa
      if (cA === cB) {
        motivo = 'Nomes idênticos (apenas acentuação diferente)'
        score = 100
      }
      // 2. Um contém o outro (substring)
      else if (cA.length >= 3 && cB.includes(cA)) {
        motivo = `"${b.nome}" contém "${a.nome}"`
        score = 90
      }
      else if (cB.length >= 3 && cA.includes(cB)) {
        motivo = `"${a.nome}" contém "${b.nome}"`
        score = 90
      }
      // 3. Levenshtein ≤ 2 (erros de digitação, letras trocadas)
      else if (cA.length >= 4 && cB.length >= 4) {
        const dist = levenshtein(cA, cB)
        const maxLen = Math.max(cA.length, cB.length)
        if (dist <= 2 && dist / maxLen <= 0.25) {
          motivo = `Erro de digitação (diferença de ${dist} caracter${dist > 1 ? 'es' : ''})`
          score = Math.round((1 - dist / maxLen) * 100)
        }
      }

      // 4. Se ainda sem motivo: Dice coefficient ≥ 0.75
      if (!motivo) {
        const dice = diceBigramas(cA, cB)
        if (dice >= 0.75) {
          motivo = `Muito similares (${Math.round(dice * 100)}% de semelhança)`
          score = Math.round(dice * 100)
        }
      }

      // 5. Palavras em comum ≥ 0.67 (ex: "Mercado Mensal" vs "Mensal Mercado")
      if (!motivo && nA.includes(' ') && nB.includes(' ')) {
        const jaccard = palavrasComuns(nA, nB)
        if (jaccard >= 0.67) {
          motivo = `Mesmas palavras, ordem diferente (${Math.round(jaccard * 100)}% de sobreposição)`
          score = Math.round(jaccard * 100)
        }
      }

      // 6. Prefixo comum longo (fallback anterior, mantido)
      if (!motivo) {
        const minLen = Math.min(cA.length, cB.length)
        let prefixo = 0
        for (let k = 0; k < minLen; k++) { if (cA[k] === cB[k]) prefixo++; else break }
        if (prefixo >= 4 && prefixo >= minLen * 0.75) {
          motivo = `Início idêntico: "${cA.substring(0, prefixo)}"`
          score = Math.round(prefixo / Math.max(cA.length, cB.length) * 100)
        }
      }

      if (motivo) {
        processados.add(chave)
        sugestoes.push({ tag_a: a, tag_b: b, similaridade: motivo, score })
      }
    }
  }

  // Ordenar por score decrescente (mais similares primeiro)
  sugestoes.sort((a, b) => b.score - a.score)

  return c.json({ sugestoes, total: sugestoes.length })
})

// ─── GET /api/tags/despesas-sem-tag ──────────────────────────────────────────
// Lista despesas sem nenhuma tag vinculada, com paginação (20/página).
// Parcelas do mesmo grupo são AGRUPADAS em 1 linha (mostra a 1ª parcela como representante).
// Query params: pagina (default 1), limit (default 20, max 50)
tags.get('/despesas-sem-tag', requireAuth, async (c) => {
  const user   = c.get('user')
  const pagina = Math.max(1, parseInt(c.req.query('pagina') || '1'))
  const limit  = Math.min(50, Math.max(1, parseInt(c.req.query('limit') || '20')))
  const offset = (pagina - 1) * limit

  // Busca todas as despesas sem tag do usuário (sem paginação ainda — precisamos agrupar em memória)
  // Para evitar full-scan em tabelas grandes, limitamos a 5000 para agrupar
  const allRows = await c.env.DB.prepare(
    `SELECT d.id, d.descricao, d.data, d.valor, d.categoria, d.status,
            d.vencimento, d.parcela_atual, d.numero_parcelas, d.parcelado,
            d.purchase_group_id
     FROM despesas d
     WHERE d.user_id = ?
       AND COALESCE(d.tipo,'normal') != 'aporte'
       AND d.categoria NOT IN ('Financiamento','Investimento','Aporte')
       AND NOT EXISTS (
         SELECT 1 FROM despesa_tags dt WHERE dt.despesa_id = d.id
       )
     ORDER BY d.data DESC, d.id DESC
     LIMIT 5000`
  ).bind(user.id).all<any>()

  const allDespesas = allRows.results || []

  // Agrupar parcelas: chave = purchase_group_id (se existir e não for null)
  // Ou, para parcelas antigas sem purchase_group_id, agrupar por descrição-base (removendo sufixo " (N/M)")
  const grupos = new Map<string, any>()   // chave → representante
  const grupoIds = new Map<string, number[]>() // chave → lista de ids do grupo

  for (const d of allDespesas) {
    let chave: string

    if (d.purchase_group_id && d.purchase_group_id !== 'null') {
      // Grupo explícito
      chave = `grp:${d.purchase_group_id}`
    } else if (d.parcelado) {
      // Agrupar por descrição-base: remove sufixo " (N/M)"
      const baseDesc = d.descricao.replace(/\s*\(\d+\/\d+\)\s*$/, '').trim()
      chave = `desc:${baseDesc}:${d.categoria}`
    } else {
      // Despesa simples — cada uma é única
      chave = `id:${d.id}`
    }

    if (!grupos.has(chave)) {
      grupos.set(chave, d)
      grupoIds.set(chave, [d.id])
    } else {
      grupoIds.get(chave)!.push(d.id)
    }
  }

  // Converter Map em array, preservando ordem (já está ordenado por data DESC)
  const gruposArray = Array.from(grupos.entries()).map(([chave, rep]) => {
    const ids  = grupoIds.get(chave)!
    const total_parcelas = ids.length
    const baseDesc = rep.descricao.replace(/\s*\(\d+\/\d+\)\s*$/, '').trim()
    return {
      ...rep,
      // Normalizar descrição para mostrar sem o sufixo de parcela
      descricao_base: baseDesc,
      // Se for grupo de parcelas, exibir a descrição limpa
      descricao: total_parcelas > 1 ? baseDesc : rep.descricao,
      grupo_ids:      ids,           // todos os IDs do grupo (para aplicar tag em todos)
      total_parcelas,
      eh_grupo:       total_parcelas > 1,
    }
  })

  const total = gruposArray.length
  const paginados = gruposArray.slice(offset, offset + limit)

  // Buscar todas as tags do usuário para o dropdown
  const tagsUsuario = await c.env.DB.prepare(
    `SELECT id, nome, cor FROM tags WHERE user_id = ? ORDER BY nome ASC`
  ).bind(user.id).all<any>()

  return c.json({
    despesas:     paginados,
    tags_usuario: tagsUsuario.results || [],
    total,
    pagina,
    limit,
    total_paginas: Math.max(1, Math.ceil(total / limit)),
  })
})

// ─── POST /api/tags/aplicar-em-lote ──────────────────────────────────────────
// Vincula tags em múltiplas despesas de uma vez.
// Cria automaticamente tags novas se necessário.
// Se vier grupo_ids (array de IDs de parcelas), aplica em TODAS as parcelas do grupo.
// Body: { aplicacoes: [{ despesa_id, grupo_ids?, tag_nome?, tag_id? }] }
tags.post('/aplicar-em-lote', requireAuth, async (c) => {
  const user = c.get('user')
  const { aplicacoes } = await c.req.json().catch(() => ({ aplicacoes: [] }))

  if (!Array.isArray(aplicacoes) || aplicacoes.length === 0)
    return c.json({ error: 'aplicacoes deve ser um array não vazio' }, 400)

  // Limitar a 200 por vez (grupo pode ter muitas parcelas)
  const lista = aplicacoes.slice(0, 200)

  let vinculadas  = 0
  let criadas     = 0
  const erros: string[] = []

  // Cache de tags criadas nesta operação (nome → id)
  const tagCache: Record<string, number> = {}

  // Helper: resolver tag_id a partir de tag_id direto ou tag_nome
  const resolverTagId = async (item: any): Promise<number | null> => {
    let tagId: number | null = item.tag_id ? parseInt(item.tag_id) : null

    if (tagId) {
      const tagExiste = await c.env.DB.prepare(
        `SELECT id FROM tags WHERE id = ? AND user_id = ?`
      ).bind(tagId, user.id).first<{ id: number }>()
      if (!tagExiste) tagId = null
    }

    if (!tagId && item.tag_nome) {
      const nomeNorm = item.tag_nome.trim().substring(0, 30)
      if (tagCache[nomeNorm]) return tagCache[nomeNorm]

      const existing = await c.env.DB.prepare(
        `SELECT id FROM tags WHERE user_id = ? AND LOWER(nome) = LOWER(?)`
      ).bind(user.id, nomeNorm).first<{ id: number }>()

      if (existing) {
        tagCache[nomeNorm] = existing.id
        return existing.id
      }

      // Criar nova tag com cor aleatória
      const cores = ['#10B981','#3B82F6','#8B5CF6','#F59E0B','#F43F5E','#06B6D4','#84CC16','#EC4899']
      const cor   = cores[Math.floor(Math.random() * cores.length)]
      const nova  = await c.env.DB.prepare(
        `INSERT INTO tags (user_id, nome, cor) VALUES (?, ?, ?) RETURNING id`
      ).bind(user.id, nomeNorm, cor).first<{ id: number }>()
      if (nova?.id) {
        tagCache[nomeNorm] = nova.id
        criadas++
        return nova.id
      }
    }
    return tagId
  }

  for (const item of lista) {
    try {
      // Lista de IDs a vincular: grupo_ids (todas as parcelas) ou apenas despesa_id
      const idsParaVincular: number[] = []

      if (Array.isArray(item.grupo_ids) && item.grupo_ids.length > 0) {
        // Aplicar em todas as parcelas do grupo — verificar que todas pertencem ao usuário
        const ids = item.grupo_ids.map((x: any) => parseInt(x)).filter((x: number) => !isNaN(x))
        for (const gid of ids) {
          const ok = await c.env.DB.prepare(
            `SELECT id FROM despesas WHERE id = ? AND user_id = ?`
          ).bind(gid, user.id).first<{ id: number }>()
          if (ok) idsParaVincular.push(gid)
        }
      } else if (item.despesa_id) {
        const ok = await c.env.DB.prepare(
          `SELECT id FROM despesas WHERE id = ? AND user_id = ?`
        ).bind(item.despesa_id, user.id).first<{ id: number }>()
        if (ok) idsParaVincular.push(parseInt(item.despesa_id))
      }

      if (idsParaVincular.length === 0) continue

      const tagId = await resolverTagId(item)
      if (!tagId) continue

      for (const despId of idsParaVincular) {
        await c.env.DB.prepare(
          `INSERT OR IGNORE INTO despesa_tags (despesa_id, tag_id) VALUES (?, ?)`
        ).bind(despId, tagId).run()
        vinculadas++
      }
    } catch (e: any) {
      erros.push(`despesa ${item.despesa_id}: ${e?.message || 'erro'}`)
    }
  }

  return c.json({
    success:   true,
    vinculadas,
    criadas,
    erros,
    message:   `${vinculadas} despesa${vinculadas !== 1 ? 's' : ''} atualizada${vinculadas !== 1 ? 's' : ''}${criadas > 0 ? `, ${criadas} tag${criadas !== 1 ? 's' : ''} criada${criadas !== 1 ? 's' : ''}` : ''}`
  })
})

export default tags
