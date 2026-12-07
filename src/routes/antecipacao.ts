import { agoraBR, anoBR, hojeBR, mesNumBR } from '../lib/hoje'
import { transacional } from '../lib/transacional'
import { Hono } from 'hono'
import { sqlLimiteDisponivel } from '../lib/limite-cartao'
import { requireAuth } from './auth'
import { corrigir, dividirParcial, type ParcelaRecebivel } from '../lib/recebiveis'
import { somarMeses } from '../lib/fatura'
import { ehDataISO } from '../lib/validacao'

type Bindings = { DB: D1Database }
type Variables = { user: { id: number; nome: string; plano: string } }

const antecipacao = new Hono<{ Bindings: Bindings; Variables: Variables }>()

// ─── Helpers de validação (AN4/AN5/AN6/AN8/AN14 · RP2/RP4/RP5/RP6/RP7) ───────
const MAX_VALOR = 1_000_000_000
const TIPOS_ANTECIPACAO = ['conta', 'parcela', 'fatura', 'fatura_cartao', 'emprestimo', 'financiamento']
const STATUS_ANTECIPACAO = ['pendente', 'antecipada', 'cancelada']
const TIPOS_RECEBIMENTO = ['venda', 'servico', 'aluguel', 'emprestimo_a_receber', 'contrato', 'outros']
// id de rota: só inteiro positivo, senão null → 400 (nunca 500)
function parseId(v: any): number | null {
  const t = String(v ?? '')
  return /^\d+$/.test(t) && parseInt(t, 10) > 0 ? parseInt(t, 10) : null
}
// valor > 0 e finito; inválido → null
function parseValorPos(v: any): number | null {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 && n <= MAX_VALOR ? Math.round(n * 100) / 100 : null
}
// valor >= 0 e finito; '' / null / undefined → 0; inválido → null
function parseValorNaoNeg(v: any): number | null {
  if (v === '' || v === null || v === undefined) return 0
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 && n <= MAX_VALOR ? Math.round(n * 100) / 100 : null
}
// data YYYY-MM-DD válida
/** Mesma armadilha do `dataIso` de cartoes.ts: `new Date` aceita 31/02. */
function dataValida(s: any): boolean {
  if (!s) return false
  return ehDataISO(String(s).slice(0, 10))
}

// Reverte os efeitos de uma antecipação confirmada (AN2): apaga a despesa
// "[Antecipado]" criada e restaura a original que havia sido cancelada.
// O marcador "#<id> " (com espaço/`]` após o id) evita colisão entre #1 e #10.
async function reverterAntecipacao(db: D1Database, userId: number, id: number) {
  // 1. remove a despesa [Antecipado] criada por esta antecipação
  await db.prepare(
    `DELETE FROM despesas WHERE user_id=? AND origem_tipo = 'antecipacao' AND origem_id = ?`
  ).bind(userId, Number(id)).run().catch(() => {})
  // 2. restaura as despesas originais que esta antecipação cancelou
  await db.prepare(
    `UPDATE despesas SET status='pendente' WHERE user_id=? AND status='cancelado' AND antecipacao_id = ?`
  ).bind(userId, Number(id)).run().catch(() => {})
}

// ── GET /api/antecipacao — listar antecipações ────────────────────────────
antecipacao.get('/', requireAuth, async (c) => {
  const user = c.get('user')
  const rows = await c.env.DB.prepare(
    `SELECT a.*, c.nome as cartao_nome, c.bandeira as cartao_bandeira
     FROM antecipacoes a
     LEFT JOIN cartoes c ON c.id = a.referencia_id AND a.referencia_tipo = 'cartao'
     WHERE a.user_id=? ORDER BY a.data_antecipacao DESC LIMIT 200`
  ).bind(user.id).all<any>()

  const items = rows.results || []
  const total_economizado = items
    .filter((a: any) => a.status === 'antecipada' && (a.economia_juros || 0) > 0)
    .reduce((s: number, a: any) => s + (a.economia_juros || 0), 0)
  const total_antecipado = items
    .filter((a: any) => a.status === 'antecipada')
    .reduce((s: number, a: any) => s + (a.valor_total || 0), 0)

  return c.json({
    antecipacoes: items,
    total_economizado: Math.round(total_economizado * 100) / 100,
    total_antecipado: Math.round(total_antecipado * 100) / 100
  })
})

// ── POST /api/antecipacao — criar antecipação ─────────────────────────────
// Lógica: ao confirmar status='antecipada', cria despesa no mês atual e
// cancela/remove a despesa original do mês futuro (referencia_id/tipo='despesa')
antecipacao.post('/', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const body = await c.req.json()
  const {
    descricao, valor_total, data_vencimento_original,
    data_antecipacao, economia_juros,
    tipo = 'conta', referencia_id, referencia_tipo, observacoes,
    status = 'pendente',
    // Para fatura de cartão
    cartao_id, mes_fatura, ano_fatura,
    // Para financiamento/empréstimo: parcela a antecipar
    parcela_ref
  } = body

  if (!descricao || valor_total == null || valor_total === '' || !data_antecipacao) {
    return c.json({ error: 'Campos obrigatórios: descricao, valor_total, data_antecipacao' }, 400)
  }

  // AN4: valor precisa ser > 0 e finito (mata negativo e NaN)
  const valorTotal = parseValorPos(valor_total)
  if (valorTotal === null) return c.json({ error: 'Valor deve ser um número maior que zero.' }, 400)
  // AN5: tipo precisa ser válido (senão o CHECK do banco dá 500)
  if (!TIPOS_ANTECIPACAO.includes(tipo)) return c.json({ error: 'Tipo inválido.', tipos_validos: TIPOS_ANTECIPACAO }, 400)
  // AN6: status inválido é RECUSADO (não coagido silenciosamente para pendente)
  if (!STATUS_ANTECIPACAO.includes(status)) return c.json({ error: 'Status inválido.', status_validos: STATUS_ANTECIPACAO }, 400)
  // AN14: datas válidas
  if (!dataValida(data_antecipacao)) return c.json({ error: 'Data de antecipação inválida.' }, 400)
  if (data_vencimento_original && !dataValida(data_vencimento_original)) return c.json({ error: 'Data de vencimento original inválida.' }, 400)

  const dataVenc = data_vencimento_original || data_antecipacao
  // AN3/AN11: economia não vem crua do corpo — validada e capada ao valor antecipado
  const ecoRaw = economia_juros != null ? parseValorNaoNeg(economia_juros) : 0
  if (ecoRaw === null) return c.json({ error: 'Economia de juros inválida.' }, 400)
  const eco = Math.min(ecoRaw, valorTotal)
  const statusFinal = status

  // Determinar referência para cartão
  const refId   = referencia_id   || cartao_id   || null
  const refTipo = referencia_tipo || (cartao_id ? 'cartao' : null)

  // Para fatura_cartao: garantir mes_fatura/ano_fatura a partir do data_vencimento_original se não informado
  const mesFaturaFinal = mes_fatura || (tipo === 'fatura_cartao' && dataVenc ? parseInt(dataVenc.split('-')[1]) : null)
  const anoFaturaFinal = ano_fatura || (tipo === 'fatura_cartao' && dataVenc ? parseInt(dataVenc.split('-')[0]) : null)

  const res = await c.env.DB.prepare(
    `INSERT INTO antecipacoes (user_id, descricao, valor_total, data_vencimento_original, data_antecipacao, economia_juros, tipo, referencia_id, referencia_tipo, observacoes, status, mes_fatura, ano_fatura)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(user.id, descricao, valorTotal, dataVenc, data_antecipacao,
    eco, tipo, refId, refTipo, observacoes || null, statusFinal,
    mesFaturaFinal || null, anoFaturaFinal || null).run()

  const antecipacaoId = res.meta.last_row_id

  // ── LÓGICA CENTRAL: se status='antecipada', mover valor para o mês atual ──
  let despesaAntecipadaId: number | null = null
  if (statusFinal === 'antecipada') {
    // 1. Criar despesa no mês/dia da data_antecipacao
    const categ = tipo === 'fatura_cartao' ? 'Fatura Cartão'
                : tipo === 'financiamento'  ? 'Financiamento'
                : tipo === 'emprestimo'     ? 'Empréstimo'
                : tipo === 'parcela'        ? 'Parcelas'
                : 'Antecipação'

    const despRes = await c.env.DB.prepare(
      `INSERT INTO despesas (user_id, descricao, valor, data, vencimento, categoria, status, purchase_group_id, observacoes)
       VALUES (?, ?, ?, ?, ?, ?, 'pago', NULL, ?)`
    ).bind(user.id, `[Antecipado] ${descricao}`, valorTotal, data_antecipacao, data_antecipacao, categ, `[Antecipacao #${antecipacaoId} ]`).run()
    despesaAntecipadaId = despRes.meta.last_row_id

    // 2. Se havia despesa futura vinculada diretamente (referencia_tipo='despesa'), cancelá-la
    if (referencia_id && referencia_tipo === 'despesa') {
      await c.env.DB.prepare(
        `UPDATE despesas SET status='cancelado', observacoes=COALESCE(observacoes||' ','') || '[Antecipado - ver antecipacao #${antecipacaoId}]'
         WHERE id=? AND user_id=? AND status='pendente'`
      ).bind(referencia_id, user.id).run()
    }

    // 2b. Para empréstimo/financiamento sem referencia direta: cancelar despesa automática
    //     do mês original (gerada automaticamente pelo sistema de parcelas)
    if (!referencia_id && (tipo === 'emprestimo' || tipo === 'financiamento') && dataVenc) {
      const dtParts  = dataVenc.split('-')
      const anoStr   = dtParts[0] || ''
      const mesPad   = dtParts[1] || ''
      if (anoStr && mesPad) {
        await c.env.DB.prepare(
          `UPDATE despesas SET status='cancelado',
              observacoes=COALESCE(observacoes||' ','') || '[Antecipado - ver antecipacao #${antecipacaoId}]'
           WHERE user_id=? AND status='pendente'
             AND strftime('%m', COALESCE(vencimento, data)) = ?
             AND strftime('%Y', COALESCE(vencimento, data)) = ?
             AND ABS(valor - ?) < 0.02
             AND origem_tipo = ?`
        ).bind(user.id, mesPad, anoStr, valorTotal, tipo === 'emprestimo' ? 'emprestimo' : 'financiamento').run().catch(() => {})
      }
    }

    // 3. Se for fatura de cartão: cancelar despesas do cartão naquele mês E card_charges
    // Usa mes_fatura/ano_fatura (enviados pelo frontend) como fonte primária;
    // fallback para o mês/ano derivado do data_vencimento_original
    const mesFaturaCancel = mes_fatura || mesFaturaFinal
    const anoFaturaCancel = ano_fatura || anoFaturaFinal
    // Aceitar cartao_id direto ou via refId (referencia_id)
    const cartaoIdCancel = cartao_id || (referencia_tipo === 'cartao' ? referencia_id : null) || (refTipo === 'cartao' ? refId : null)
    if (tipo === 'fatura_cartao' && cartaoIdCancel && mesFaturaCancel && anoFaturaCancel) {
      const mesPad = String(mesFaturaCancel).padStart(2,'0')
      const anoStr = String(anoFaturaCancel)

      // 3a. Cancelar despesas pendentes do cartão naquele mês (billing_month/billing_year ou vencimento)
      await c.env.DB.prepare(
        `UPDATE despesas SET status='cancelado',
            observacoes=COALESCE(observacoes||' ','') || '[Fatura antecipada - ver antecipacao #${antecipacaoId}]'
         WHERE user_id=? AND cartao_id=? AND status='pendente'
           AND (
             (billing_month=? AND billing_year=?)
             OR (billing_month IS NULL AND strftime('%m', vencimento)=? AND strftime('%Y', vencimento)=?)
           )`
      ).bind(user.id, cartaoIdCancel, parseInt(mesPad), parseInt(anoStr), mesPad, anoStr).run().catch(() => {})

      // 3b. Marcar card_charges do cartão naquele mês como pago
      // AN1 (SEGURANÇA): restringe ao cartão DO PRÓPRIO usuário — sem isto uma
      // conta conseguia quitar a fatura do cartão de outra pelo card_id do corpo
      await c.env.DB.prepare(
        `UPDATE card_charges SET status='pago'
         WHERE card_id=? AND status='pendente'
           AND card_id IN (SELECT id FROM cartoes WHERE user_id=?)
           AND strftime('%m', data_vencimento)=? AND strftime('%Y', data_vencimento)=?`
      ).bind(cartaoIdCancel, user.id, mesPad, anoStr).run().catch(() => {})
    }
  }

  // Conquistas
  const total = await c.env.DB.prepare(
    `SELECT COUNT(*) as cnt FROM antecipacoes WHERE user_id=?`
  ).bind(user.id).first() as any
  if ((total?.cnt || 0) >= 1)
    await c.env.DB.prepare('INSERT OR IGNORE INTO conquistas_usuario (user_id, conquista_codigo, visualizado) VALUES (?,?,0)').bind(user.id, 'primeira_antecipacao').run()
  if ((total?.cnt || 0) >= 3)
    await c.env.DB.prepare('INSERT OR IGNORE INTO conquistas_usuario (user_id, conquista_codigo, visualizado) VALUES (?,?,0)').bind(user.id, '3_antecipacoes').run()

  return c.json({
    success: true,
    id: antecipacaoId,
    despesa_criada_id: despesaAntecipadaId,
    message: statusFinal === 'antecipada'
      ? `Antecipação confirmada! Despesa de R$ ${valorTotal.toFixed(2)} lançada no mês atual.`
      : 'Antecipação registrada como pendente.'
  })
})

// ── GET /api/antecipacao/fatura-cartao — valor da fatura de um mês ──────────
// ATENÇÃO: deve vir ANTES de /:id para evitar conflito de rota
antecipacao.get('/fatura-cartao', requireAuth, async (c) => {
  const user = c.get('user')
  const cartaoId = c.req.query('cartao_id')
  const mes      = c.req.query('mes')
  const ano      = c.req.query('ano')
  if (!cartaoId || !mes || !ano) return c.json({ error: 'Parâmetros obrigatórios: cartao_id, mes, ano' }, 400)

  const mesPad = String(mes).padStart(2, '0')

  // Verificar propriedade do cartão
  const cartao = await c.env.DB.prepare(
    `SELECT id, nome, bandeira, limite_total, dia_vencimento,
            ${sqlLimiteDisponivel('cartoes')} AS limite_disponivel
     FROM cartoes WHERE id=? AND user_id=?`
  ).bind(cartaoId, user.id).first() as any
  if (!cartao) return c.json({ error: 'Cartão não encontrado' }, 404)

  // Buscar total de despesas pendentes naquele mês (fatura)
  const faturaRow = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(valor),0) as total, COUNT(*) as qtd
     FROM despesas
     WHERE cartao_id=? AND user_id=? AND status='pendente'
       AND strftime('%m', vencimento)=? AND strftime('%Y', vencimento)=?`
  ).bind(cartaoId, user.id, mesPad, String(ano)).first() as any

  // Buscar total via card_charges também
  const chargesRow = await c.env.DB.prepare(
    `SELECT COALESCE(SUM(cc.valor),0) as total, COUNT(*) as qtd
     FROM card_charges cc
     WHERE cc.card_id=? AND cc.status='pendente'
       AND strftime('%m', cc.data_vencimento)=? AND strftime('%Y', cc.data_vencimento)=?`
  ).bind(cartaoId, mesPad, String(ano)).first() as any

  const totalFatura = Math.max(Number(faturaRow?.total || 0), Number(chargesRow?.total || 0))

  // Calcular data de vencimento da fatura para o mês/ano selecionado
  const diaVenc = cartao.dia_vencimento || 10
  const anoNum  = parseInt(ano)
  const mesNum  = parseInt(mes)
  const maxDia  = new Date(anoNum, mesNum, 0).getDate() // último dia do mês
  const diaFinal = Math.min(diaVenc, maxDia)
  const dataVencFatura = `${anoNum}-${mesPad}-${String(diaFinal).padStart(2,'0')}`

  return c.json({
    cartao: { id: cartao.id, nome: cartao.nome, bandeira: cartao.bandeira, dia_vencimento: diaVenc },
    mes: mesNum, ano: anoNum,
    valor_fatura: Math.round(totalFatura * 100) / 100,
    qtd_lancamentos: Number(chargesRow?.qtd || faturaRow?.qtd || 0),
    data_vencimento_fatura: dataVencFatura
  })
})

// ── GET /api/antecipacao/parcelas-disponiveis — parcelas de financ./empr. ────
// ATENÇÃO: deve vir ANTES de /:id para evitar conflito de rota
antecipacao.get('/parcelas-disponiveis', requireAuth, async (c) => {
  const user = c.get('user')
  const tipo = c.req.query('tipo') || 'financiamento' // financiamento | emprestimo
  const refId = c.req.query('ref_id')

  if (tipo === 'financiamento') {
    const where = refId ? 'AND f.id=?' : ''
    const params: any[] = refId ? [user.id, refId] : [user.id]
    const rows = await c.env.DB.prepare(
      `SELECT f.id, f.descricao, f.valor_parcela, f.saldo_devedor,
              f.parcelas_restantes, f.proximo_vencimento
       FROM financiamentos f
       WHERE f.user_id=? AND f.status='ativo' ${where}
       ORDER BY f.proximo_vencimento ASC LIMIT 20`
    ).bind(...params).all<any>()
    return c.json({ itens: rows.results || [] })
  } else {
    const where = refId ? 'AND e.id=?' : ''
    const params: any[] = refId ? [user.id, refId] : [user.id]
    const rows = await c.env.DB.prepare(
      `SELECT e.id, e.descricao, e.valor_parcela, e.saldo_devedor,
              e.parcelas_restantes, e.proximo_vencimento
       FROM emprestimos e
       WHERE e.user_id=? AND e.status='ativo' ${where}
       ORDER BY e.proximo_vencimento ASC LIMIT 20`
    ).bind(...params).all<any>()
    return c.json({ itens: rows.results || [] })
  }
})

// ── PUT /api/antecipacao/:id — editar antecipação ─────────────────────────
antecipacao.put('/:id', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id')) // AN8
  if (id === null) return c.json({ error: 'ID inválido.' }, 400)
  const ant = await c.env.DB.prepare(
    `SELECT * FROM antecipacoes WHERE id=? AND user_id=?`
  ).bind(id, user.id).first() as any
  if (!ant) return c.json({ error: 'Não encontrada' }, 404)

  const body = await c.req.json()
  // AN10: uma antecipação já confirmada não pode ter valor/tipo/referência trocados
  // por baixo (os efeitos já foram aplicados) — só descrição/observações/datas.
  const travada = ant.status === 'antecipada'
  const descricao      = body.descricao      ?? ant.descricao
  const valorRaw       = (!travada && body.valor_total != null) ? parseValorPos(body.valor_total) : ant.valor_total
  if (valorRaw === null) return c.json({ error: 'Valor deve ser um número maior que zero.' }, 400)
  const valor_total    = valorRaw
  const ecoRaw         = body.economia_juros != null ? parseValorNaoNeg(body.economia_juros) : ant.economia_juros
  if (ecoRaw === null) return c.json({ error: 'Economia de juros inválida.' }, 400)
  const economia_juros = Math.min(ecoRaw, valor_total)
  const data_antecipacao          = body.data_antecipacao          ?? ant.data_antecipacao
  const data_vencimento_original  = body.data_vencimento_original  ?? ant.data_vencimento_original
  if (body.data_antecipacao && !dataValida(body.data_antecipacao)) return c.json({ error: 'Data de antecipação inválida.' }, 400)
  const tipoRaw     = (!travada && body.tipo != null) ? body.tipo : ant.tipo
  if (!TIPOS_ANTECIPACAO.includes(tipoRaw)) return c.json({ error: 'Tipo inválido.' }, 400)
  const tipo        = tipoRaw
  const status      = ant.status // status muda só via PATCH /:id/status (que reverte corretamente)
  const observacoes = body.observacoes !== undefined ? (body.observacoes || null) : ant.observacoes
  const referencia_id   = travada ? ant.referencia_id   : (body.referencia_id   !== undefined ? (body.referencia_id || null)   : ant.referencia_id)
  const referencia_tipo = travada ? ant.referencia_tipo : (body.referencia_tipo !== undefined ? (body.referencia_tipo || null) : ant.referencia_tipo)

  await c.env.DB.prepare(
    `UPDATE antecipacoes
     SET descricao=?, valor_total=?, economia_juros=?, data_antecipacao=?,
         data_vencimento_original=?, tipo=?, status=?, observacoes=?,
         referencia_id=?, referencia_tipo=?
     WHERE id=? AND user_id=?`
  ).bind(descricao, valor_total, economia_juros, data_antecipacao,
    data_vencimento_original, tipo, status, observacoes,
    referencia_id, referencia_tipo, id, user.id).run()

  return c.json({ success: true, message: 'Antecipação atualizada!' })
})

// ── PATCH /api/antecipacao/:id/status ────────────────────────────────────
// Ao confirmar (status='antecipada'): cria despesa no mês atual e cancela original
antecipacao.patch('/:id/status', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id')) // AN8
  if (id === null) return c.json({ error: 'ID inválido.' }, 400)
  const { status } = await c.req.json()
  if (!STATUS_ANTECIPACAO.includes(status)) return c.json({ error: 'Status inválido' }, 400)

  const ant = await c.env.DB.prepare(
    `SELECT * FROM antecipacoes WHERE id=? AND user_id=?`
  ).bind(id, user.id).first() as any
  if (!ant) return c.json({ error: 'Antecipação não encontrada' }, 404)

  // AN2: cancelar uma antecipação confirmada REVERTE os efeitos
  if (status === 'cancelada' && ant.status === 'antecipada') {
    await reverterAntecipacao(c.env.DB, user.id, id)
  }

  await c.env.DB.prepare(
    `UPDATE antecipacoes SET status=? WHERE id=? AND user_id=?`
  ).bind(status, id, user.id).run()

  let despesaId: number | null = null

  // Ao confirmar: criar despesa no mês atual (se ainda não criada)
  if (status === 'antecipada' && ant.status !== 'antecipada') {
    const dataRef = ant.data_antecipacao || hojeBR()
    const categ = ant.tipo === 'fatura_cartao' ? 'Fatura Cartão'
                : ant.tipo === 'financiamento'  ? 'Financiamento'
                : ant.tipo === 'emprestimo'     ? 'Empréstimo'
                : ant.tipo === 'parcela'        ? 'Parcelas'
                : 'Antecipação'

    const dr = await c.env.DB.prepare(
      `INSERT INTO despesas (user_id, descricao, valor, data, vencimento, categoria, status, observacoes)
       VALUES (?, ?, ?, ?, ?, ?, 'pago', ?)`
    ).bind(user.id, `[Antecipado] ${ant.descricao}`, ant.valor_total, dataRef, dataRef, categ, `[Antecipacao #${id} ]`).run()
    despesaId = dr.meta.last_row_id

    // Cancelar despesa original futura se referenciada diretamente
    if (ant.referencia_id && ant.referencia_tipo === 'despesa') {
      await c.env.DB.prepare(
        `UPDATE despesas SET status='cancelado',
            observacoes=COALESCE(observacoes||' ','') || '[Antecipado - ver antecipacao #${id}]'
         WHERE id=? AND user_id=? AND status='pendente'`
      ).bind(ant.referencia_id, user.id).run()
    }

    // Para empréstimo/financiamento sem referencia direta: cancelar despesa automática
    // do mês original (gerada automaticamente pelo sistema de parcelas)
    if (!ant.referencia_id && (ant.tipo === 'emprestimo' || ant.tipo === 'financiamento') && ant.data_vencimento_original) {
      const dataVencOrig = ant.data_vencimento_original
      const dtParts      = dataVencOrig.split('-')
      const anoStr       = dtParts[0] || ''
      const mesPad       = dtParts[1] || ''
      if (anoStr && mesPad) {
        await c.env.DB.prepare(
          `UPDATE despesas SET status='cancelado',
              observacoes=COALESCE(observacoes||' ','') || '[Antecipado - ver antecipacao #${id}]'
           WHERE user_id=? AND status='pendente'
             AND strftime('%m', COALESCE(vencimento, data)) = ?
             AND strftime('%Y', COALESCE(vencimento, data)) = ?
             AND ABS(valor - ?) < 0.02
             AND origem_tipo = ?`
        ).bind(user.id, mesPad, anoStr, ant.valor_total, ant.tipo === 'emprestimo' ? 'emprestimo' : 'financiamento').run().catch(() => {})
      }
    }

    // Se for fatura de cartão: cancelar despesas do cartão naquele mês E card_charges
    if (ant.tipo === 'fatura_cartao' && ant.referencia_id && ant.referencia_tipo === 'cartao') {
      // Usar mes_fatura/ano_fatura armazenados como fonte primária (confiável)
      // Fallback: derivar do data_vencimento_original
      let mesPad: string
      let anoStr: string
      if (ant.mes_fatura && ant.ano_fatura) {
        mesPad = String(ant.mes_fatura).padStart(2,'0')
        anoStr = String(ant.ano_fatura)
      } else {
        const dataVenc = ant.data_vencimento_original || ant.data_antecipacao
        const dtParts  = dataVenc ? dataVenc.split('-') : []
        anoStr = dtParts[0] || String(anoBR())
        mesPad = dtParts[1] || String(mesNumBR()).padStart(2,'0')
      }
      const cartaoId = ant.referencia_id

      // Cancelar despesas pendentes do cartão naquele mês
      await c.env.DB.prepare(
        `UPDATE despesas SET status='cancelado',
            observacoes=COALESCE(observacoes||' ','') || '[Fatura antecipada - ver antecipacao #${id}]'
         WHERE user_id=? AND cartao_id=? AND status='pendente'
           AND (
             (billing_month=? AND billing_year=?)
             OR (billing_month IS NULL AND strftime('%m', vencimento)=? AND strftime('%Y', vencimento)=?)
           )`
      ).bind(user.id, cartaoId, parseInt(mesPad), parseInt(anoStr), mesPad, anoStr).run().catch(() => {})

      // Marcar card_charges do cartão naquele mês como pago
      // AN1 (SEGURANÇA): restringe ao cartão do próprio usuário
      await c.env.DB.prepare(
        `UPDATE card_charges SET status='pago'
         WHERE card_id=? AND status='pendente'
           AND card_id IN (SELECT id FROM cartoes WHERE user_id=?)
           AND strftime('%m', data_vencimento)=? AND strftime('%Y', data_vencimento)=?`
      ).bind(cartaoId, user.id, mesPad, anoStr).run().catch(() => {})
    }
  }

  return c.json({ success: true, despesa_criada_id: despesaId })
})

// ── DELETE /api/antecipacao/:id ───────────────────────────────────────────
antecipacao.delete('/:id', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id')) // AN8
  if (id === null) return c.json({ error: 'ID inválido.' }, 400)

  // AN7: confere existência antes (não mente "success" para o que não existe)
  const ant = await c.env.DB.prepare(
    `SELECT id, status FROM antecipacoes WHERE id=? AND user_id=?`
  ).bind(id, user.id).first() as any
  if (!ant) return c.json({ error: 'Antecipação não encontrada' }, 404)

  // AN2: excluir uma antecipação confirmada também reverte os efeitos
  if (ant.status === 'antecipada') {
    await reverterAntecipacao(c.env.DB, user.id, id)
  }

  await c.env.DB.prepare(`DELETE FROM antecipacoes WHERE id=? AND user_id=?`).bind(id, user.id).run()
  return c.json({ success: true })
})

// ── GET /api/antecipacao/sugestoes — contas próximas de vencer ────────────
antecipacao.get('/sugestoes', requireAuth, async (c) => {
  const user = c.get('user')
  // Buscar despesas pendentes nos próximos 60 dias que ainda não foram antecipadas
  const rows = await c.env.DB.prepare(
    `SELECT d.id, d.descricao, d.valor, d.vencimento, d.categoria,
            d.cartao_id, c.nome as cartao_nome
     FROM despesas d
     LEFT JOIN cartoes c ON c.id = d.cartao_id
     WHERE d.user_id=? AND d.status='pendente'
       AND d.vencimento IS NOT NULL
       AND d.vencimento BETWEEN date('now') AND date('now', '+60 days')
       AND d.id NOT IN (SELECT referencia_id FROM antecipacoes WHERE user_id=? AND referencia_tipo='despesa' AND status != 'cancelada')
     ORDER BY d.vencimento ASC
     LIMIT 20`
  ).bind(user.id, user.id).all<any>()

  // Calcular economia estimada (1% do valor por mês antecipado como estimativa)
  const hoje = agoraBR()
  const sugestoes = (rows.results || []).map((d: any) => {
    const venc = new Date(d.vencimento + 'T12:00:00')
    const diasAntecipados = Math.max(1, Math.floor((venc.getTime() - hoje.getTime()) / 86400000))
    const economia_estimada = Math.round(d.valor * 0.01 * (diasAntecipados / 30) * 100) / 100
    return { ...d, dias_ate_vencimento: diasAntecipados, economia_estimada }
  })

  return c.json({ sugestoes })
})

// ── GET /api/recebimentos — listar recebimentos parcelados ────────────────
antecipacao.get('/recebimentos', requireAuth, async (c) => {
  const user = c.get('user')
  const rows = await c.env.DB.prepare(
    `SELECT r.*,
            COUNT(p.id) as total_parcelas_count,
            SUM(CASE WHEN p.status='recebida' THEN 1 ELSE 0 END) as parcelas_recebidas,
            SUM(CASE WHEN p.status='recebida' THEN p.valor ELSE 0 END) as total_recebido
     FROM recebimentos_parcelados r
     LEFT JOIN recebimentos_parcelas p ON p.recebimento_id = r.id
     WHERE r.user_id=?
     GROUP BY r.id
     ORDER BY r.created_at DESC`
  ).bind(user.id).all<any>()

  const recs = (rows.results || []) as any[]

  // ── O total deixa de ser o que está gravado ───────────────────────────────
  //
  // `valor_total` é o CONTRATADO, sem índice, e continua sendo — é o piso, e
  // não muda nunca. O que a tela mostra como total é ele mais a correção já
  // recebida, que sobe a cada parcela lançada acima do mínimo. Enquanto os dois
  // eram o mesmo campo, a tela dizia "Total: R$ 39.009,35" para um contrato com
  // cinco parcelas já recebidas acima disso.
  //
  // A conta sai de lib/recebiveis.ts, e é a mesma que a tela do contrato usa.
  if (recs.length) {
    const todas = await c.env.DB.prepare(
      `SELECT recebimento_id, numero_parcela, valor, valor_previsto, status
       FROM recebimentos_parcelas WHERE user_id=?`
    ).bind(user.id).all<any>()
    const porContrato = new Map<number, ParcelaRecebivel[]>()
    for (const p of (todas.results || []) as any[]) {
      const k = Number(p.recebimento_id)
      if (!porContrato.has(k)) porContrato.set(k, [])
      porContrato.get(k)!.push(p)
    }
    for (const r of recs) {
      r.correcao = corrigir(Number(r.valor_total) || 0, porContrato.get(Number(r.id)) || [])
    }
  }

  return c.json({ recebimentos: recs })
})

// ── POST /api/recebimentos — criar recebimento parcelado ──────────────────
antecipacao.post('/recebimentos', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const body = await c.req.json()
  const { descricao, valor_total, numero_parcelas, valor_parcela,
    data_inicio, tipo = 'venda', pagador, observacoes } = body

  if (!descricao || valor_total == null || valor_total === '' || !numero_parcelas || !data_inicio) {
    return c.json({ error: 'Campos obrigatórios: descricao, valor_total, numero_parcelas, data_inicio' }, 400)
  }

  // RP5: valor_total > 0 e finito (mata NaN)
  const vTotal = parseValorPos(valor_total)
  if (vTotal === null) return c.json({ error: 'Valor total deve ser um número maior que zero.' }, 400)
  // RP4: numero_parcelas inteiro >= 1 (barra negativo e 0)
  const nParcelas = parseInt(numero_parcelas)
  if (!Number.isInteger(nParcelas) || nParcelas < 1 || nParcelas > 360)
    return c.json({ error: 'Número de parcelas deve ser um inteiro entre 1 e 360.' }, 400)
  // RP10: tipo e data válidos
  if (!TIPOS_RECEBIMENTO.includes(tipo)) return c.json({ error: 'Tipo inválido.', tipos_validos: TIPOS_RECEBIMENTO }, 400)
  if (!dataValida(data_inicio)) return c.json({ error: 'Data de início inválida.' }, 400)
  const vParcelaRaw = valor_parcela ? parseValorPos(valor_parcela) : Math.round((vTotal / nParcelas) * 100) / 100
  if (vParcelaRaw === null) return c.json({ error: 'Valor da parcela inválido.' }, 400)
  const vParcela = vParcelaRaw
  const dataInicio = new Date(data_inicio + 'T12:00:00')
  const dataFim = new Date(dataInicio)
  dataFim.setMonth(dataFim.getMonth() + nParcelas - 1)

  const res = await c.env.DB.prepare(
    `INSERT INTO recebimentos_parcelados (user_id, descricao, valor_total, numero_parcelas, valor_parcela, data_inicio, data_fim, tipo, pagador, observacoes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(user.id, descricao, vTotal, nParcelas, vParcela,
    data_inicio, dataFim.toISOString().split('T')[0], tipo, pagador || null, observacoes || null).run()

  const recId = res.meta.last_row_id

  // Criar parcelas automaticamente (mensalmente)
  const batch = []
  for (let i = 0; i < nParcelas; i++) {
    const dataParcela = somarMeses(String(data_inicio).slice(0, 10), i)
    batch.push(c.env.DB.prepare(
      `INSERT INTO recebimentos_parcelas (recebimento_id, user_id, numero_parcela, valor, valor_previsto, data_prevista)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(recId, user.id, i + 1, vParcela, vParcela, dataParcela))
  }
  if (batch.length > 0) await c.env.DB.batch(batch)

  // Conquista
  await c.env.DB.prepare('INSERT OR IGNORE INTO conquistas_usuario (user_id, conquista_codigo, visualizado) VALUES (?,?,0)').bind(user.id, 'primeiro_recebimento_parcelado').run()

  return c.json({ success: true, id: recId, parcelas_criadas: nParcelas, message: `Recebimento criado com ${nParcelas} parcela(s)!` })
})

// ── GET /api/recebimentos/:id/parcelas ────────────────────────────────────
antecipacao.get('/recebimentos/:id/parcelas', requireAuth, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id')) // RP7
  if (id === null) return c.json({ error: 'ID inválido.' }, 400)

  const rec = await c.env.DB.prepare(
    `SELECT * FROM recebimentos_parcelados WHERE id=? AND user_id=?`
  ).bind(id, user.id).first() as any
  if (!rec) return c.json({ error: 'Recebimento não encontrado' }, 404)

  const parcelas = await c.env.DB.prepare(
    `SELECT * FROM recebimentos_parcelas WHERE recebimento_id=? ORDER BY numero_parcela ASC, id ASC`
  ).bind(id).all<any>()

  const lista = (parcelas.results || []) as any[]
  return c.json({
    recebimento: rec,
    parcelas: lista,
    correcao: corrigir(Number(rec.valor_total) || 0, lista),
  })
})

// ── POST /api/recebimentos/:id/reorganizar ─────────────────────────────────
//
// Refaz o que FALTA receber, sem encostar no que já entrou.
//
// Um contrato longo não termina como começou: o índice reajusta, a cooperativa
// renegocia, o número de parcelas muda. A Restituição do Gustavo nasceu 34 ×
// R$ 1.147,33 e nada obriga as 29 que faltam a continuarem 29, nem a continuarem
// valendo 1.147,33.
//
// ── A REGRA QUE NÃO SE NEGOCIA ─────────────────────────────────────────────
//
// Parcela RECEBIDA é fato consumado: não é apagada, não é renumerada, não tem o
// valor mexido. Ela já virou receita lançada, e reescrever o passado aqui faria
// o extrato do mês passado mudar sozinho. O que esta rota troca é só a previsão
// do que ainda não aconteceu.
//
// O `valor_total` do contrato também não se mexe: é a referência histórica, o
// que foi combinado lá atrás. O que muda é o PLANO — quantas faltam e de quanto.
antecipacao.post('/recebimentos/:id/reorganizar', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id'))
  if (id === null) return c.json({ error: 'ID inválido.' }, 400)
  const body = await c.req.json().catch(() => ({}))
  const { numero_parcelas, valor_parcela, data_inicio, simular } = body

  const rec = await c.env.DB.prepare(
    `SELECT * FROM recebimentos_parcelados WHERE id=? AND user_id=?`
  ).bind(id, user.id).first() as any
  if (!rec) return c.json({ error: 'Recebimento não encontrado' }, 404)

  const nNovas = parseInt(numero_parcelas)
  if (!Number.isInteger(nNovas) || nNovas < 1 || nNovas > 360)
    return c.json({ error: 'Número de parcelas deve ser um inteiro entre 1 e 360.' }, 400)
  const vNova = parseValorPos(valor_parcela)
  if (vNova === null) return c.json({ error: 'Valor da parcela deve ser maior que zero.' }, 400)
  if (data_inicio && !dataValida(data_inicio))
    return c.json({ error: 'Data de início inválida.' }, 400)

  const todas = await c.env.DB.prepare(
    `SELECT id, numero_parcela, valor, valor_previsto, status, data_prevista, data_recebimento
     FROM recebimentos_parcelas WHERE recebimento_id=? AND user_id=? ORDER BY numero_parcela ASC`
  ).bind(id, user.id).all<any>()
  const lista = (todas.results || []) as any[]
  const recebidas = lista.filter(p => p.status === 'recebida')
  const pendentes = lista.filter(p => p.status !== 'recebida')

  // A primeira data nova: a que o usuário mandar, ou a da próxima pendente, ou
  // um mês depois da última recebida. Nunca antes do que já aconteceu.
  const ultRec = recebidas[recebidas.length - 1]
  const ultimaRecebida = ultRec
    ? String(ultRec.data_prevista || ultRec.data_recebimento || hojeBR()).slice(0, 10) : null
  const comData = pendentes.filter(p => p.data_prevista)
  const proximaPendente = comData.length
    ? String(comData[0].data_prevista).slice(0, 10) : null
  const inicio = data_inicio
    || proximaPendente
    || (ultimaRecebida ? somarMeses(ultimaRecebida, 1) : hojeBR())

  const base = recebidas.length
    ? Math.max(...recebidas.map(p => Number(p.numero_parcela) || 0)) : 0
  const novas = Array.from({ length: nNovas }, (_, i) => ({
    numero_parcela: base + i + 1,
    valor: vNova,
    data_prevista: somarMeses(inicio, i),
  }))

  const totalRecebido = Math.round(
    recebidas.reduce((s, p) => s + (Number(p.valor) || 0), 0) * 100) / 100
  const aReceber = Math.round(vNova * nNovas * 100) / 100

  const resumo = {
    contratado: Number(rec.valor_total) || 0,
    recebidas: recebidas.length,
    total_recebido: totalRecebido,
    pendentes_antes: pendentes.length,
    valor_antes: pendentes.length ? Number(pendentes[0].valor_previsto ?? pendentes[0].valor) : null,
    pendentes_depois: nNovas,
    valor_depois: vNova,
    a_receber: aReceber,
    total_previsto: Math.round((totalRecebido + aReceber) * 100) / 100,
    primeira_nova: novas[0]?.data_prevista || null,
    ultima_nova: novas[novas.length - 1]?.data_prevista || null,
  }

  // Simular é o padrão do bom senso: a tela mostra o antes e o depois, e só
  // escreve depois que a pessoa confirmou o que vai acontecer.
  if (simular === true) return c.json({ success: true, simulacao: true, resumo, parcelas: novas })

  // Apaga SÓ as pendentes. A cláusula de status é a trava: sem ela, um erro
  // aqui apagaria recebimento já lançado como receita.
  await c.env.DB.prepare(
    `DELETE FROM recebimentos_parcelas
     WHERE recebimento_id=? AND user_id=? AND status NOT IN ('recebida')`
  ).bind(id, user.id).run()

  const lote = novas.map(p => c.env.DB.prepare(
    `INSERT INTO recebimentos_parcelas
       (recebimento_id, user_id, numero_parcela, valor, valor_previsto, data_prevista, status)
     VALUES (?, ?, ?, ?, ?, ?, 'pendente')`
  ).bind(id, user.id, p.numero_parcela, p.valor, p.valor, p.data_prevista))
  if (lote.length) await c.env.DB.batch(lote)

  // O cabeçalho do contrato acompanha o novo plano — menos o `valor_total`,
  // que é o combinado original e continua sendo a referência da tela.
  const fim = novas.length ? novas[novas.length - 1].data_prevista : rec.data_fim
  await c.env.DB.prepare(
    `UPDATE recebimentos_parcelados
     SET numero_parcelas=?, valor_parcela=?, data_fim=?, status='ativo'
     WHERE id=? AND user_id=?`
  ).bind(recebidas.length + nNovas, vNova, fim, id, user.id).run()

  return c.json({
    success: true,
    resumo,
    message: `Fluxo reorganizado: ${nNovas} parcela(s) de ${vNova.toFixed(2)} a partir de ${inicio}. ` +
             `As ${recebidas.length} já recebidas ficaram como estavam.`,
  })
})

// ── PATCH /api/recebimentos/parcelas/:id/receber ─────────────────────────
// ── PATCH /api/recebimentos/parcelas/:id/valor — ajustar valor previsto ─────
antecipacao.patch('/recebimentos/parcelas/:id/valor', requireAuth, async (c) => {
  const user = c.get('user')
  const parcelaId = parseId(c.req.param('id')) // RP7
  if (parcelaId === null) return c.json({ error: 'ID inválido.' }, 400)
  const { valor } = await c.req.json()
  // RP6: valor > 0 (não aceita negativo)
  const valorNovo = parseValorPos(valor)
  if (valorNovo === null) return c.json({ error: 'Valor deve ser maior que zero.' }, 400)

  const parcela = await c.env.DB.prepare(
    `SELECT p.id FROM recebimentos_parcelas p
     JOIN recebimentos_parcelados r ON r.id = p.recebimento_id
     WHERE p.id=? AND p.user_id=? AND p.status='pendente'`
  ).bind(parcelaId, user.id).first()
  if (!parcela) return c.json({ error: 'Parcela não encontrada ou já recebida' }, 404)

  // Parcela pendente: mexer no valor é mexer no PREVISTO, não no recebido.
  // Os dois andam juntos aqui, senão a correção da parcela nasceria como a
  // diferença entre o novo previsto e o previsto antigo.
  await c.env.DB.prepare(
    `UPDATE recebimentos_parcelas SET valor=?, valor_previsto=? WHERE id=? AND user_id=?`
  ).bind(valorNovo, valorNovo, parcelaId, user.id).run()

  return c.json({ success: true, message: 'Valor previsto da parcela atualizado!' })
})

antecipacao.patch('/recebimentos/parcelas/:id/receber', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const parcelaId = parseId(c.req.param('id')) // RP7
  if (parcelaId === null) return c.json({ error: 'ID inválido.' }, 400)
  const body = await c.req.json()
  // valor_real: permite informar o valor efetivamente recebido (reajuste INCC, etc)
  const { data_recebimento, criar_receita = true, valor_real, observacoes, valor_original, gerar_saldo, data_saldo } = body

  const parcela = await c.env.DB.prepare(
    `SELECT p.*, r.descricao as rec_descricao, r.tipo as rec_tipo
     FROM recebimentos_parcelas p
     JOIN recebimentos_parcelados r ON r.id = p.recebimento_id
     WHERE p.id=? AND p.user_id=?`
  ).bind(parcelaId, user.id).first() as any
  if (!parcela) return c.json({ error: 'Parcela não encontrada' }, 404)

  // RP1: idempotência — receber uma parcela já recebida NÃO cria segunda receita
  if (parcela.status === 'recebida')
    return c.json({ error: 'Esta parcela já foi recebida.' }, 400)

  const dataRec = data_recebimento || hojeBR()
  if (data_recebimento && !dataValida(data_recebimento)) return c.json({ error: 'Data de recebimento inválida.' }, 400)
  // RP2: valor_real, quando informado, precisa ser > 0 (não cria receita negativa)
  // O previsto é o MÍNIMO contratual desta parcela. Antes da migração 0009 ele
  // vivia no mesmo campo que o recebido e era destruído no primeiro lançamento
  // acima do combinado — e com ele ia embora a única forma de saber quanto o
  // índice acrescentou.
  const valorPrevisto = parcela.valor_previsto == null
    ? Number(parcela.valor)
    : Number(parcela.valor_previsto)

  let valorEfetivo = valorPrevisto
  if (valor_real !== undefined && valor_real !== null && valor_real !== '') {
    const vr = parseValorPos(valor_real)
    if (vr === null) return c.json({ error: 'Valor recebido deve ser maior que zero.' }, 400)
    valorEfetivo = vr
  }
  const diferenca = Math.round((valorEfetivo - valorPrevisto) * 100) / 100

  // Recebimento parcial: entrou menos do que a parcela devia trazer. O que
  // falta vira uma parcela nova (ver dividirParcial em lib/recebiveis).
  let valorOriginal: number | null = null
  if (valor_original !== undefined && valor_original !== null && valor_original !== '') {
    valorOriginal = parseValorPos(valor_original)
    if (valorOriginal === null) return c.json({ error: 'Valor original da parcela deve ser maior que zero.' }, 400)
  }
  const divisao = valorOriginal != null && gerar_saldo !== false
    ? dividirParcial({ previsto: valorPrevisto, original: valorOriginal, pago: valorEfetivo })
    : null
  // O saldo fica sem data (em aberto) a menos que a data venha informada.
  if (divisao && data_saldo && !dataValida(data_saldo)) return c.json({ error: 'Data da parcela do saldo inválida.' }, 400)
  const dataSaldo: string | null = divisao && data_saldo ? String(data_saldo).slice(0, 10) : null

  // Criar receita automaticamente se solicitado
  let receitaId = null
  if (criar_receita) {
    const descReceita = divisao
      ? `${parcela.rec_descricao} — Parcela ${parcela.numero_parcela} (parcial)`
      : diferenca !== 0
      ? `${parcela.rec_descricao} — Parcela ${parcela.numero_parcela} (reaj. ${diferenca > 0 ? '+' : ''}${diferenca.toFixed(2)})`
      : `${parcela.rec_descricao} — Parcela ${parcela.numero_parcela}`
    // RP8: grava o vínculo de volta (recebimento/parcela) na própria receita
    const res = await c.env.DB.prepare(
      `INSERT INTO receitas (user_id, descricao, valor, data, categoria, tipo, observacoes)
       VALUES (?, ?, ?, ?, 'Recebimento Parcelado', 'receita', ?)`
    ).bind(user.id, descReceita, valorEfetivo, dataRec, `[recebimento #${parcela.recebimento_id} parcela #${parcelaId} ]`).run()
    receitaId = res.meta.last_row_id
  }

  // `valor` passa a ser o recebido; `valor_previsto` fica como estava — é ele
  // que guarda o mínimo contratado e sustenta a conta da correção.
  await c.env.DB.prepare(
    `UPDATE recebimentos_parcelas
     SET status='recebida', data_recebimento=?, receita_id=?, valor=?,
         valor_previsto=?, valor_original=?, observacoes=?
     WHERE id=? AND user_id=?`
  ).bind(dataRec, receitaId, valorEfetivo, divisao ? divisao.previsto_recebida : valorPrevisto, valorOriginal,
         observacoes || parcela.observacoes || null, parcelaId, user.id).run()

  let saldo: any = null
  if (divisao) saldo = await criarSaldo(c.env.DB, user.id, parcela, parcelaId, divisao, dataSaldo, dataRec)

  // Verificar se todas as parcelas foram recebidas
  const pendentes = await c.env.DB.prepare(
    `SELECT COUNT(*) as cnt FROM recebimentos_parcelas
     WHERE recebimento_id=? AND status NOT IN ('recebida','cancelada')`
  ).bind(parcela.recebimento_id).first() as any

  if ((pendentes?.cnt || 0) === 0) {
    await c.env.DB.prepare(
      `UPDATE recebimentos_parcelados SET status='concluido' WHERE id=?`
    ).bind(parcela.recebimento_id).run()
    await c.env.DB.prepare('INSERT OR IGNORE INTO conquistas_usuario (user_id, conquista_codigo, visualizado) VALUES (?,?,0)').bind(user.id, 'recebimento_concluido').run()
  }

  return c.json({
    success: true, receita_id: receitaId, saldo,
    message: saldo
      ? `Parcela ${parcela.numero_parcela}: ${brl(valorEfetivo)} recebidos. Os ${brl(saldo.valor)} restantes viraram a parcela ${saldo.numero_parcela}${descData(saldo.data_prevista)}.`
      : `Parcela ${parcela.numero_parcela} marcada como recebida!`,
  })
})

// ── POST /api/recebimentos/parcelas/:id/parcial { valor_original, data_saldo? } ──
// Para a parcela JÁ recebida a menos, antes de existir o campo de valor
// original: informa quanto ela deveria ter trazido e o restante vira parcela.
// A receita lançada não muda — o dinheiro que entrou continua o mesmo.
antecipacao.post('/recebimentos/parcelas/:id/parcial', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const parcelaId = parseId(c.req.param('id'))
  if (parcelaId === null) return c.json({ error: 'ID inválido.' }, 400)
  const b = await c.req.json().catch(() => ({})) as any
  const valorOriginal = parseValorPos(b.valor_original)
  if (valorOriginal === null) return c.json({ error: 'Informe o valor original da parcela.' }, 400)

  const parcela = await c.env.DB.prepare(
    `SELECT p.*, r.descricao as rec_descricao FROM recebimentos_parcelas p
       JOIN recebimentos_parcelados r ON r.id = p.recebimento_id
      WHERE p.id=? AND p.user_id=?`
  ).bind(parcelaId, user.id).first() as any
  if (!parcela) return c.json({ error: 'Parcela não encontrada' }, 404)
  if (parcela.status !== 'recebida') return c.json({ error: 'Esta parcela ainda não foi recebida — registre o recebimento informando o valor original.' }, 400)
  const ja = await c.env.DB.prepare('SELECT id FROM recebimentos_parcelas WHERE saldo_de=? AND user_id=?').bind(parcelaId, user.id).first()
  if (ja) return c.json({ error: 'Esta parcela já tem um saldo criado.' }, 409)

  const pago = Number(parcela.valor)
  const previsto = parcela.valor_previsto == null ? pago : Number(parcela.valor_previsto)
  const divisao = dividirParcial({ previsto, original: valorOriginal, pago })
  if (!divisao) return c.json({ error: `O valor original precisa ser maior que o recebido (${brl(pago)}).` }, 400)
  if (b.data_saldo && !dataValida(b.data_saldo)) return c.json({ error: 'Data da parcela do saldo inválida.' }, 400)
  const dataRec = String(parcela.data_recebimento || hojeBR()).slice(0, 10)
  const dataSaldo = b.data_saldo ? String(b.data_saldo).slice(0, 10) : null

  if (b.simular) {
    const total = await totalParcelas(c.env.DB, user.id, parcela.recebimento_id)
    return c.json({ simular: true, recebida: { valor: pago, previsto_antes: previsto, previsto_depois: divisao.previsto_recebida },
      saldo: { valor: divisao.restante, valor_previsto: divisao.previsto_saldo, data_prevista: dataSaldo, numero_parcela: total.ultimo + 1 },
      total_parcelas: { antes: total.contrato, depois: total.contrato + 1 } })
  }

  await c.env.DB.prepare('UPDATE recebimentos_parcelas SET valor_previsto=?, valor_original=? WHERE id=? AND user_id=?')
    .bind(divisao.previsto_recebida, valorOriginal, parcelaId, user.id).run()
  const saldo = await criarSaldo(c.env.DB, user.id, parcela, parcelaId, divisao, dataSaldo, dataRec)
  // O contrato pode ter sido dado como concluído: com o saldo, ele volta a ter o que receber.
  await c.env.DB.prepare(`UPDATE recebimentos_parcelados SET status='ativo' WHERE id=? AND user_id=? AND status='concluido'`)
    .bind(parcela.recebimento_id, user.id).run()
  return c.json({ success: true, saldo,
    message: `Os ${brl(saldo.valor)} que faltaram da parcela ${parcela.numero_parcela} viraram a parcela ${saldo.numero_parcela}${descData(saldo.data_prevista)}.` })
})

const brl = (v: number) => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const descData = (d: string | null) => d ? `, prevista para ${d.split('-').reverse().join('/')}` : ', em aberto (sem data)'

/** Quantas parcelas o contrato tem e qual o maior número já usado. */
async function totalParcelas(db: D1Database, userId: number, recId: number) {
  const r = await db.prepare(
    `SELECT r.numero_parcelas AS contrato, COALESCE(MAX(p.numero_parcela), 0) AS ultimo
       FROM recebimentos_parcelados r LEFT JOIN recebimentos_parcelas p ON p.recebimento_id = r.id
      WHERE r.id = ? AND r.user_id = ? GROUP BY r.numero_parcelas`
  ).bind(recId, userId).first() as any
  const ultimo = Number(r?.ultimo) || 0
  return { ultimo, contrato: Math.max(Number(r?.contrato) || 0, ultimo) }
}

/**
 * O que faltou de uma parcela vira uma parcela A MAIS no contrato: ganha o
 * próximo número (34 → 35), fica sem data até o pagador acertar e o total de
 * parcelas sobe um. O vínculo com a parcela de origem fica em `saldo_de`.
 */
async function criarSaldo(db: D1Database, userId: number, parcela: any, parcelaId: number,
                          d: { restante: number; previsto_saldo: number }, dataSaldo: string | null, dataRec: string) {
  const total = await totalParcelas(db, userId, parcela.recebimento_id)
  const numero = total.ultimo + 1
  const obs = `Saldo da parcela ${parcela.numero_parcela} (recebimento parcial em ${dataRec.split('-').reverse().join('/')})`
  const r = await db.prepare(
    `INSERT INTO recebimentos_parcelas (recebimento_id, user_id, numero_parcela, valor, valor_previsto, data_prevista, status, observacoes, saldo_de)
     VALUES (?, ?, ?, ?, ?, ?, 'pendente', ?, ?)`
  ).bind(parcela.recebimento_id, userId, numero, d.restante, d.previsto_saldo, dataSaldo, obs, parcelaId).run()
  await db.prepare(`UPDATE recebimentos_parcelados SET numero_parcelas = ? WHERE id = ? AND user_id = ?`)
    .bind(Math.max(total.contrato + 1, numero), parcela.recebimento_id, userId).run()
  return { id: Number(r.meta.last_row_id), numero_parcela: numero, saldo_da_parcela: parcela.numero_parcela,
           valor: d.restante, valor_previsto: d.previsto_saldo, data_prevista: dataSaldo }
}

// ── POST /api/recebimentos/parcelas/:id/saldo-em-aberto { simular? } ──────
// Saldo criado antes desta versão: tinha data ("um mês depois") e repetia o
// número da parcela de origem. Aqui ele passa a ser como os novos — sem data e
// como parcela a mais no total. Só mexe em saldo ainda não recebido.
antecipacao.post('/recebimentos/parcelas/:id/saldo-em-aberto', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id'))
  if (id === null) return c.json({ error: 'ID inválido.' }, 400)
  const b = await c.req.json().catch(() => ({})) as any
  const p = await c.env.DB.prepare(
    `SELECT p.*, o.numero_parcela AS origem_numero FROM recebimentos_parcelas p
       LEFT JOIN recebimentos_parcelas o ON o.id = p.saldo_de
      WHERE p.id = ? AND p.user_id = ?`
  ).bind(id, user.id).first() as any
  if (!p || !p.saldo_de) return c.json({ error: 'Parcela de saldo não encontrada.' }, 404)
  if (p.status === 'recebida') return c.json({ error: 'Este saldo já foi recebido.' }, 400)

  const total = await totalParcelas(c.env.DB, user.id, p.recebimento_id)
  const repete = Number(p.numero_parcela) === Number(p.origem_numero)
  const depois = {
    numero_parcela: repete ? total.ultimo + 1 : Number(p.numero_parcela),
    data_prevista: null as string | null,
    total_parcelas: repete ? total.contrato + 1 : total.contrato,
  }
  const antes = { numero_parcela: Number(p.numero_parcela), data_prevista: p.data_prevista || null, total_parcelas: total.contrato }
  if (b.simular) return c.json({ simular: true, antes, depois, valor: Number(p.valor) })

  await c.env.DB.prepare(`UPDATE recebimentos_parcelas SET numero_parcela = ?, data_prevista = NULL WHERE id = ? AND user_id = ?`)
    .bind(depois.numero_parcela, id, user.id).run()
  if (repete) {
    await c.env.DB.prepare(`UPDATE recebimentos_parcelados SET numero_parcelas = ? WHERE id = ? AND user_id = ?`)
      .bind(depois.total_parcelas, p.recebimento_id, user.id).run()
  }
  return c.json({ success: true, antes, depois,
    message: `O saldo de ${brl(Number(p.valor))} agora é a parcela ${depois.numero_parcela} de ${depois.total_parcelas}, em aberto (sem data).` })
})

// ── DELETE /api/recebimentos/:id ──────────────────────────────────────────
antecipacao.delete('/recebimentos/:id', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const id = parseId(c.req.param('id')) // RP7
  if (id === null) return c.json({ error: 'ID inválido.' }, 400)

  const rec = await c.env.DB.prepare(
    `SELECT id FROM recebimentos_parcelados WHERE id=? AND user_id=?`
  ).bind(id, user.id).first() as any
  if (!rec) return c.json({ error: 'Recebimento não encontrado' }, 404)

  // RP3: cascata de verdade — estorna as receitas geradas e remove as parcelas
  await c.env.DB.prepare(
    `DELETE FROM receitas WHERE user_id=? AND categoria='Recebimento Parcelado' AND origem_tipo = 'recebimento' AND origem_id = ?`
  ).bind(user.id, Number(id)).run().catch(() => {})
  await c.env.DB.prepare(
    `DELETE FROM recebimentos_parcelas WHERE recebimento_id=? AND user_id=?`
  ).bind(id, user.id).run().catch(() => {})
  await c.env.DB.prepare(`DELETE FROM recebimentos_parcelados WHERE id=? AND user_id=?`).bind(id, user.id).run()
  return c.json({ success: true })
})

export default antecipacao
