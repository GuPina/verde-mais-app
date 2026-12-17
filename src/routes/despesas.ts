import { hojeBR, mesBR } from '../lib/hoje'
import { transacional } from '../lib/transacional'
import { Hono } from 'hono'
import { requireAuth } from './auth'
import { faturaDaCompra, faturaDaParcela, faturaDaParcelaAncorada, somarMeses } from '../lib/fatura'
import { ERRO_DATA, normalizarData } from '../lib/validacao'
import { getLimites, MSG_UPGRADE } from './planos'
import { filtroCompetencia, filtroCompetenciaAno, filtroNaoCancelada, filtroSemAporte } from '../lib/competencia'
import { autoVincular } from '../lib/recorrencias-db'
import { registrarJurosDoGrupo, jurosDeUmaLinha, rendimentoMensalReserva } from '../lib/juros-db'
import { separarJuros, compararComReserva } from '../lib/juros'
import { validarDataPagamentoNaoFutura } from '../lib/pendencias-passadas'

type Bindings = { DB: D1Database }
type Variables = { user: { id: number; nome: string; email: string; plano: string } }

const despesas = new Hono<{ Bindings: Bindings; Variables: Variables }>()
const MAX_DESCRICAO = 500
const MAX_VALOR = 1_000_000_000
const MAX_LIMIT = 10_000
const STATUS_VALIDOS = ['pago', 'pendente', 'cancelado']
const MEIOS_VALIDOS = ['dinheiro', 'pix', 'cartao_debito', 'cartao_credito', 'boleto', 'transferencia', 'parcelado_cartao']
/** Os dois meios que geram fatura — o resto não encosta em card_charges. */
const MEIOS_CARTAO = ['cartao_credito', 'parcelado_cartao']
const TIPOS_DESPESA_VALIDOS = ['fixa', 'variavel']
const TIPOS_LANCAMENTO_VALIDOS = ['normal', 'aporte']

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

function parseInteiroNaoNegativo(valor: unknown): number | null {
  if (typeof valor !== 'string' && typeof valor !== 'number') return null
  const texto = String(valor)
  if (!/^\d+$/.test(texto)) return null
  const n = parseInt(texto, 10)
  return n >= 0 ? n : null
}

function parsePaginacao(limit: string, offset: string): { limitNum: number; offsetNum: number } | { error: string } {
  const limitNum = parseInteiroPositivo(limit)
  const offsetNum = parseInteiroNaoNegativo(offset)
  if (!limitNum || offsetNum === null || limitNum > MAX_LIMIT) return { error: `limit deve ficar entre 1 e ${MAX_LIMIT}, e offset deve ser 0 ou maior.` }
  return { limitNum, offsetNum }
}

function validarAno(ano?: string): boolean {
  if (!ano) return true
  if (!/^\d{4}$/.test(ano)) return false
  const n = parseInt(ano, 10)
  return n >= 1900 && n <= 2100
}

function validarMesAno(mes?: string, ano?: string): { mesParam?: string; anoParam?: string; error?: string } {
  if (mes) {
    if (!/^\d{1,2}$/.test(mes)) return { error: 'Mês inválido. Use 1 a 12.' }
    const mesNum = parseInt(mes, 10)
    if (mesNum < 1 || mesNum > 12) return { error: 'Mês inválido. Use 1 a 12.' }
    if (!ano) return { error: 'Ano é obrigatório ao filtrar por mês.' }
    if (!validarAno(ano)) return { error: 'Ano inválido. Use um ano entre 1900 e 2100.' }
    return { mesParam: String(mesNum).padStart(2, '0'), anoParam: ano }
  }
  if (!validarAno(ano)) return { error: 'Ano inválido. Use um ano entre 1900 e 2100.' }
  return { anoParam: ano }
}

function idsValidos(ids: unknown): number[] | null {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200) return null
  const parsed = ids.map(parseInteiroPositivo)
  if (parsed.some(id => !id)) return null
  return [...new Set(parsed as number[])]
}

// ── Utilitários de categoria ─────────────────────────────────────────────────

// Mapa: chave lowercase/sem-acento → label canônico do frontend
const CATEGORIA_NORMALIZE_DESP: Record<string, string> = {
  'alimentacao':        'Alimentação',
  'alimentação':        'Alimentação',
  'transporte':         'Transporte',
  'moradia':            'Moradia',
  'saude':              'Saúde',
  'saúde':              'Saúde',
  'educacao':           'Educação',
  'educação':           'Educação',
  'lazer':              'Lazer',
  'roupas':             'Roupas',
  'vestuario':          'Vestuário',
  'vestuário':          'Vestuário',
  'assinaturas':        'Assinaturas',
  'assinatura':         'Assinaturas',
  'streaming':          'Streaming',
  'utilidades':         'Utilidades',
  'utilities':          'Utilidades',
  'pessoal':            'Pessoal',
  'pets':               'Pets',
  'beleza':             'Beleza',
  'tecnologia':         'Tecnologia',
  'viagem':             'Viagem',
  'academia':           'Academia',
  'servicos':           'Serviços',
  'serviços':           'Serviços',
  'presentes':          'Presentes',
  'emprestimo':         'Empréstimo',
  'empréstimo':         'Empréstimo',
  'emprestimos':        'Empréstimo',
  'empréstimos':        'Empréstimo',
  'fatura cartao':      'Fatura Cartão',
  'fatura cartão':      'Fatura Cartão',
  'investimento':       'Investimento',
  'outros':             'Outros',
}

// Aliases para cada categoria normalizada — usados para construir filtro SQL IN(...)
const CATEGORIA_ALIASES_DESP: Record<string, string[]> = {
  'Alimentação':   ['Alimentação','alimentação','Alimentacao','alimentacao'],
  'Transporte':    ['Transporte','transporte'],
  'Moradia':       ['Moradia','moradia'],
  'Saúde':         ['Saúde','saúde','Saude','saude'],
  'Educação':      ['Educação','educação','Educacao','educacao'],
  'Lazer':         ['Lazer','lazer'],
  'Roupas':        ['Roupas','roupas','Vestuário','vestuário','Vestuario','vestuario'],
  'Vestuário':     ['Vestuário','vestuário','Vestuario','vestuario','Roupas','roupas'],
  'Assinaturas':   ['Assinaturas','assinaturas','Assinatura','assinatura','Streaming','streaming'],
  'Streaming':     ['Streaming','streaming','Assinaturas','assinaturas','Assinatura','assinatura'],
  'Utilidades':    ['Utilidades','utilidades','Utilities','utilities'],
  'Pessoal':       ['Pessoal','pessoal'],
  'Pets':          ['Pets','pets'],
  'Beleza':        ['Beleza','beleza'],
  'Tecnologia':    ['Tecnologia','tecnologia'],
  'Viagem':        ['Viagem','viagem'],
  'Academia':      ['Academia','academia'],
  'Serviços':      ['Serviços','serviços','Servicos','servicos'],
  'Presentes':     ['Presentes','presentes'],
  'Empréstimo':    ['Empréstimo','empréstimo','Emprestimo','emprestimo','Empréstimos','empréstimos','Emprestimos','emprestimos'],
  'Fatura Cartão': ['Fatura Cartão','fatura cartão','Fatura Cartao','fatura cartao'],
  'Investimento':  ['Investimento','investimento'],
  'Outros':        ['Outros','outros'],
}

function normalizarCategoriaDesp(cat: string): string {
  const key = cat.toLowerCase().trim()
  return CATEGORIA_NORMALIZE_DESP[key] || cat
}

// Gera expressão CASE para normalizar categorias no SQL (GROUP BY e SELECT)
function gerarCaseCategoriaDesp(): string {
  const linhas: string[] = []
  for (const [normalizado, aliases] of Object.entries(CATEGORIA_ALIASES_DESP)) {
    const inList = aliases.map(a => `'${a.replace(/'/g, "''")}'`).join(',')
    linhas.push(`WHEN categoria IN (${inList}) THEN '${normalizado.replace(/'/g, "''")}'`)
  }
  return `CASE ${linhas.join(' ')} ELSE categoria END`
}

// Gera cláusula WHERE para filtrar por categoria (case-insensitive, cobre aliases legados)
function filtroCategoriaDespaSQL(categoria: string): string {
  // Encontrar lista de aliases para esta categoria
  const normalized = normalizarCategoriaDesp(categoria)
  const aliases = CATEGORIA_ALIASES_DESP[normalized]
  if (aliases && aliases.length > 0) {
    const inList = aliases.map(a => `'${a.replace(/'/g, "''")}'`).join(',')
    return ` AND categoria IN (${inList})`
  }
  // Fallback: case-insensitive simples
  return ` AND LOWER(TRIM(categoria)) = LOWER('${categoria.replace(/'/g, "''")}')`
}

// ─── GET /api/despesas/categorias-disponiveis ────────────────────────────────
// (Existe um /categorias mais abaixo, que é o breakdown por período usado nos
// gráficos. Este aqui é o catálogo para o formulário — nomes diferentes para
// um não capturar a rota do outro.)
//
// As categorias que ESTE usuário usa, com quantas vezes e quanto somam, mais
// as padrão que ele ainda não usou.
//
// A tela oferecia 22 categorias fixas e nada além disso. Quem tem "Pós-
// Graduação", "Taxas Bancárias" ou "Compras Online" — categorias que aparecem
// nas próprias faturas do app — era obrigado a jogar tudo em "Outros". O
// backend sempre aceitou texto livre (normalizarCategoriaDesp devolve a
// string quando não conhece), então só faltava a tela deixar.
despesas.get('/categorias-disponiveis', requireAuth, async (c) => {
  const user = c.get('user')
  const usadas = await c.env.DB.prepare(
    `SELECT categoria, COUNT(*) as usos, COALESCE(SUM(valor),0) as total,
            MAX(data) as ultimo_uso
     FROM despesas
     WHERE user_id = ? AND categoria IS NOT NULL AND TRIM(categoria) != ''
     GROUP BY categoria
     ORDER BY usos DESC, total DESC`
  ).bind(user.id).all()

  const lista = ((usadas.results as any[]) || []).map(r => ({
    nome: String(r.categoria),
    usos: Number(r.usos) || 0,
    total: Math.round(Number(r.total) * 100) / 100,
    ultimo_uso: r.ultimo_uso || null,
    propria: !CATEGORIA_ALIASES_DESP[normalizarCategoriaDesp(String(r.categoria))],
  }))

  const jaTem = new Set(lista.map(x => x.nome.toLowerCase()))
  const sugeridas = Object.keys(CATEGORIA_ALIASES_DESP)
    .filter(n => !jaTem.has(n.toLowerCase()))
    .map(n => ({ nome: n, usos: 0, total: 0, ultimo_uso: null, propria: false }))

  return c.json({
    categorias: lista,
    sugeridas,
    // Tudo junto, na ordem em que a tela deve oferecer: o que a pessoa mais
    // usa primeiro, o resto do catálogo depois.
    todas: [...lista, ...sugeridas].map(x => x.nome),
  })
})

// GET /api/despesas
// ─── Juros de parcelamento ───────────────────────────────────────────────────
// Registradas antes de '/:id' para o roteador não ler "juros" como um id.

// GET /api/despesas/juros?ano=2026&mes=11 — quanto de juros de parcelamento
// cai no mês e no ano, e as compras que geraram esses juros.
despesas.get('/juros', requireAuth, async (c) => {
  const user = c.get('user')
  const hoje = hojeBR()
  const ano = /^\d{4}$/.test(c.req.query('ano') || '') ? c.req.query('ano')! : hoje.slice(0, 4)
  const mes = /^(0?[1-9]|1[0-2])$/.test(c.req.query('mes') || '') ? String(Number(c.req.query('mes'))).padStart(2, '0') : null
  const linhas = await c.env.DB.prepare(
    `SELECT id, COALESCE(purchase_group_id, 'id:' || id) AS purchase_group_id, purchase_group_id IS NULL AS avulsa,
            descricao, valor, valor_juros, COALESCE(data, vencimento) AS data, parcela_atual, numero_parcelas, status
       FROM despesas WHERE user_id = ? AND valor_juros IS NOT NULL AND COALESCE(status, '') <> 'cancelado'`
  ).bind(user.id).all()
  const rows = (linhas.results || []) as any[]
  const noAno = rows.filter(r => String(r.data).startsWith(ano))
  const porMes = Array.from({ length: 12 }, (_, k) => Math.round(noAno.filter(r => Number(String(r.data).slice(5, 7)) === k + 1)
    .reduce((s, r) => s + Number(r.valor_juros || 0), 0) * 100) / 100)
  const grupos = new Map<string, any>()
  for (const r of rows) {
    const g = grupos.get(r.purchase_group_id) || { purchase_group_id: r.purchase_group_id, descricao: String(r.descricao || '').replace(/\s*\(\d+\/\d+\)\s*$/, ''),
      parcelas: Number(r.numero_parcelas) || 1, total: 0, juros: 0, juros_pagos: 0, primeira: r.data,
      despesa_id: r.avulsa ? Number(r.id) : null }
    g.total += Number(r.valor); g.juros += Number(r.valor_juros || 0)
    if (r.status === 'pago') g.juros_pagos += Number(r.valor_juros || 0)
    if (String(r.data) < String(g.primeira)) g.primeira = r.data
    grupos.set(r.purchase_group_id, g)
  }
  const cent2 = (v: number) => Math.round(v * 100) / 100
  const compras = [...grupos.values()].map(g => ({ ...g, total: cent2(g.total), juros: cent2(g.juros), juros_pagos: cent2(g.juros_pagos), a_vista: cent2(g.total - g.juros) }))
    .sort((a, b) => b.juros - a.juros)
  return c.json({
    ano, mes,
    juros_ano: cent2(porMes.reduce((s, v) => s + v, 0)),
    juros_mes: mes ? porMes[Number(mes) - 1] : null,
    por_mes: porMes, compras,
  })
})

// POST /api/despesas/simular-parcelamento { valor_a_vista, numero_parcelas, valor_parcela | valor_total }
despesas.post('/simular-parcelamento', requireAuth, async (c) => {
  const b = await c.req.json().catch(() => ({})) as any
  const aVista = Number(b.valor_a_vista), n = parseInt(String(b.numero_parcelas), 10)
  if (!(aVista > 0) || !(n >= 2 && n <= 200)) return c.json({ error: 'Informe o valor à vista e o número de parcelas (2 a 200).' }, 400)
  const parcela = Number(b.valor_parcela) > 0 ? Number(b.valor_parcela) : Number(b.valor_total) / n
  if (!(parcela > 0)) return c.json({ error: 'Informe o valor da parcela ou o total parcelado.' }, 400)
  const pmts = Array.from({ length: n }, () => Math.round(parcela * 100) / 100)
  const sep = separarJuros(aVista, pmts)!
  const rend = await rendimentoMensalReserva(c.env.DB)
  return c.json({ ...sep, juros: undefined, parcela: pmts[0], reserva: { ...compararComReserva(aVista, pmts, rend.mensal), cdi_anual: rend.cdi_anual, fonte: rend.fonte } })
})

// PATCH /api/despesas/:id/juros { valor_a_vista | null }
// Compra no cartão em 1x (ou conta paga com cartão) que veio com acréscimo.
// Se a despesa for parcela de uma compra, vale para a compra inteira.
despesas.patch('/:id/juros', requireAuth, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!/^\d+$/.test(id)) return c.json({ error: 'ID inválido' }, 400)
  const d = await c.env.DB.prepare('SELECT id, purchase_group_id, numero_parcelas FROM despesas WHERE id = ? AND user_id = ?').bind(id, user.id).first() as any
  if (!d) return c.json({ error: 'Despesa não encontrada' }, 404)
  const b = await c.req.json().catch(() => ({})) as any
  const limpar = b.valor_a_vista === null || b.valor_a_vista === ''
  const aVista = limpar ? null : Number(b.valor_a_vista)
  if (!limpar && (!Number.isFinite(aVista) || !(aVista! > 0))) return c.json({ error: 'Valor inválido.' }, 400)
  const r = d.purchase_group_id
    ? await registrarJurosDoGrupo(c.env.DB, user.id, String(d.purchase_group_id), aVista)
    : await jurosDeUmaLinha(c.env.DB, user.id, Number(d.id), aVista)
  if (!r) return c.json({ error: 'Não foi possível calcular.' }, 400)
  return c.json({ success: true, ...r })
})

// PATCH /api/despesas/grupo/:groupId/juros { valor_a_vista | null }
// Para a compra que já foi lançada: informa o à vista depois.
despesas.patch('/grupo/:groupId/juros', requireAuth, async (c) => {
  const user = c.get('user')
  const groupId = String(c.req.param('groupId') || '')
  if (!/^[0-9a-zA-Z-]{6,64}$/.test(groupId)) return c.json({ error: 'Compra inválida.' }, 400)
  const b = await c.req.json().catch(() => ({})) as any
  const limpar = b.valor_a_vista === null || b.valor_a_vista === ''
  const aVista = limpar ? null : Number(b.valor_a_vista)
  if (!limpar && (!Number.isFinite(aVista) || !(aVista! > 0))) return c.json({ error: 'Valor à vista inválido.' }, 400)
  const r = await registrarJurosDoGrupo(c.env.DB, user.id, groupId, aVista)
  if (!r) return c.json({ error: 'Compra parcelada não encontrada.' }, 404)
  return c.json({ success: true, ...r })
})

despesas.get('/', requireAuth, async (c) => {
  const user = c.get('user')
  const { mes, ano, categoria, status, busca, limit = '50', offset = '0', purchase_group_id, meio_pagamento, cartao_id, sem_cartao, com_cartao, tag_id, sem_tag, parcelas } = c.req.query()

  const paginacao = parsePaginacao(limit, offset)
  if ('error' in paginacao) return c.json({ error: paginacao.error }, 400)
  const periodo = validarMesAno(mes, ano)
  if (periodo.error) return c.json({ error: periodo.error }, 400)
  if (status && !STATUS_VALIDOS.includes(status)) return c.json({ error: `Status inválido. Use: ${STATUS_VALIDOS.join(', ')}` }, 400)
  if (meio_pagamento && !MEIOS_VALIDOS.includes(meio_pagamento)) return c.json({ error: `Meio de pagamento inválido. Use: ${MEIOS_VALIDOS.join(', ')}` }, 400)
  const cartaoIdNum = cartao_id ? parseInteiroPositivo(cartao_id) : null
  if (cartao_id && !cartaoIdNum) return c.json({ error: 'cartao_id inválido.' }, 400)
  const tagIdNum = tag_id ? parseInteiroPositivo(tag_id) : null
  if (tag_id && !tagIdNum) return c.json({ error: 'tag_id inválido.' }, 400)

  // Filtro por número de parcelas: 'multi' = todas parceladas (2x+); 'avista' = à vista (1x);
  // um inteiro N (1..60) = exatamente N parcelas. Devolve {clause, bind}.
  let parcelasClause = ''
  let parcelasBind: number | null = null
  if (parcelas === 'multi') {
    parcelasClause = ' AND COALESCE(numero_parcelas, 1) > 1'
  } else if (parcelas === 'avista') {
    parcelasClause = ' AND COALESCE(numero_parcelas, 1) = 1'
  } else if (parcelas && /^\d+$/.test(parcelas)) {
    const n = parseInt(parcelas, 10)
    if (n < 1 || n > 60) return c.json({ error: 'Número de parcelas inválido (use 1 a 60).' }, 400)
    parcelasClause = ' AND COALESCE(numero_parcelas, 1) = ?'
    parcelasBind = n
  } else if (parcelas) {
    return c.json({ error: 'Filtro de parcelas inválido.' }, 400)
  }

  // data_compra vem do charge: para despesa de cartão, `data` guarda o
  // VENCIMENTO da fatura, e o formulário de edição precisa saber qual foi a
  // data real da compra para poder corrigi-la sem chutar.
  // data_compra vem do charge: para despesa de cartão, `data` guarda o
  // VENCIMENTO da fatura, e o formulário de edição precisa saber qual foi a
  // data real da compra para poder corrigi-la sem chutar. Subconsulta
  // correlacionada, sem alias na tabela — os filtros abaixo (competência,
  // tags) referenciam `despesas` pelo nome.
  let query = `SELECT despesas.*,
      (SELECT cc.data_compra FROM card_charges cc WHERE cc.expense_id = despesas.id LIMIT 1) as data_compra
    FROM despesas WHERE user_id = ? AND ` + filtroSemAporte()
  const params: any[] = [user.id]

  if (purchase_group_id) {
    query += ' AND purchase_group_id = ?'
    params.push(purchase_group_id)
    query += ' ORDER BY data ASC, id ASC LIMIT 100'
    const result = await c.env.DB.prepare(query).bind(...params).all()
    return c.json({ despesas: result.results || [], total: (result.results || []).length })
  }

  if (periodo.mesParam && periodo.anoParam) {
    query += ' AND ' + filtroCompetencia()
    params.push(periodo.mesParam, periodo.anoParam)
  } else if (periodo.anoParam) {
    query += ' AND ' + filtroCompetenciaAno()
    params.push(periodo.anoParam)
  }

  // Filtro de categoria: case-insensitive cobrindo aliases legados
  if (categoria) { query += filtroCategoriaDespaSQL(categoria) }
  if (status)    { query += ' AND status = ?';    params.push(status) }
  else            { query += ' AND ' + filtroNaoCancelada() }
  if (meio_pagamento) { query += ' AND meio_pagamento = ?'; params.push(meio_pagamento) }
  if (cartaoIdNum)        { query += ' AND cartao_id = ?';                    params.push(cartaoIdNum) }
  if (sem_cartao === '1') { query += ' AND (cartao_id IS NULL OR cartao_id = 0)' }
  if (com_cartao === '1') { query += ' AND cartao_id IS NOT NULL AND cartao_id != 0' }
  if (busca) {
    query += ' AND descricao LIKE ?'
    params.push(`%${busca.replace(/'/g, "''")}%`)
  }
  if (tag_id) {
    query += ' AND EXISTS (SELECT 1 FROM despesa_tags dt WHERE dt.despesa_id = despesas.id AND dt.tag_id = ?)'
    params.push(tagIdNum)
  }
  if (sem_tag === '1') {
    query += ' AND NOT EXISTS (SELECT 1 FROM despesa_tags dt WHERE dt.despesa_id = despesas.id)'
  }
  if (parcelasClause) { query += parcelasClause; if (parcelasBind !== null) params.push(parcelasBind) }

  query += ' ORDER BY data DESC, id DESC LIMIT ? OFFSET ?'
  params.push(paginacao.limitNum, paginacao.offsetNum)

  const result = await c.env.DB.prepare(query).bind(...params).all()

  // totais por status respeitando filtros (sem busca para não distorcer o total do mês)
  let baseFilter = 'FROM despesas WHERE user_id = ? AND ' + filtroSemAporte()
  const baseParams: any[] = [user.id]
  if (periodo.mesParam && periodo.anoParam) {
    baseFilter += ' AND ' + filtroCompetencia()
    baseParams.push(periodo.mesParam, periodo.anoParam)
  } else if (periodo.anoParam) {
    baseFilter += ' AND ' + filtroCompetenciaAno()
    baseParams.push(periodo.anoParam)
  }
  if (categoria)   { baseFilter += filtroCategoriaDespaSQL(categoria) }
  if (status)      { baseFilter += ' AND status = ?';          baseParams.push(status) }
  else             { baseFilter += ' AND ' + filtroNaoCancelada() }
  if (meio_pagamento) { baseFilter += ' AND meio_pagamento = ?'; baseParams.push(meio_pagamento) }
  if (cartaoIdNum)        { baseFilter += ' AND cartao_id = ?';                    baseParams.push(cartaoIdNum) }
  if (sem_cartao === '1') { baseFilter += ' AND (cartao_id IS NULL OR cartao_id = 0)' }
  if (com_cartao === '1') { baseFilter += ' AND cartao_id IS NOT NULL AND cartao_id != 0' }
  if (busca)       { baseFilter += ' AND descricao LIKE ?';    baseParams.push(`%${busca.replace(/'/g, "''")}%`) }
  if (tagIdNum)    { baseFilter += ' AND EXISTS (SELECT 1 FROM despesa_tags dt WHERE dt.despesa_id = despesas.id AND dt.tag_id = ?)'; baseParams.push(tagIdNum) }
  if (sem_tag === '1') { baseFilter += ' AND NOT EXISTS (SELECT 1 FROM despesa_tags dt WHERE dt.despesa_id = despesas.id)' }
  if (parcelasClause) { baseFilter += parcelasClause; if (parcelasBind !== null) baseParams.push(parcelasBind) }

  const caseExpr = gerarCaseCategoriaDesp()

  const [totPago, totPendente, totGeral, catBreakdownR] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT COALESCE(SUM(valor),0) as v, COUNT(*) as n ${baseFilter} AND status='pago'`).bind(...baseParams),
    c.env.DB.prepare(`SELECT COALESCE(SUM(valor),0) as v, COUNT(*) as n ${baseFilter} AND status='pendente'`).bind(...baseParams),
    c.env.DB.prepare(`SELECT COALESCE(SUM(valor),0) as v, COUNT(*) as n ${baseFilter}`).bind(...baseParams),
    // breakdown por categoria normalizada (sem filtro de categoria pura para mostrar todas do período)
    (() => {
      let cbFilter = 'FROM despesas WHERE user_id = ? AND ' + filtroSemAporte()
      const cbParams: any[] = [user.id]
      if (periodo.mesParam && periodo.anoParam) { cbFilter += ' AND ' + filtroCompetencia(); cbParams.push(periodo.mesParam, periodo.anoParam) }
      else if (periodo.anoParam) { cbFilter += ' AND ' + filtroCompetenciaAno(); cbParams.push(periodo.anoParam) }
      if (status) { cbFilter += ' AND status = ?'; cbParams.push(status) }
      else { cbFilter += ' AND ' + filtroNaoCancelada() }
      if (busca) { cbFilter += ' AND descricao LIKE ?'; cbParams.push(`%${busca.replace(/'/g,"''")}%`) }
      return c.env.DB.prepare(
        `SELECT ${caseExpr} as categoria, COALESCE(SUM(valor),0) as total, COUNT(*) as qtd ${cbFilter} GROUP BY ${caseExpr} ORDER BY total DESC LIMIT 10`
      ).bind(...cbParams)
    })(),
  ])

  const rPago     = (totPago.results?.[0]     as any) || { v: 0, n: 0 }
  const rPendente = (totPendente.results?.[0]  as any) || { v: 0, n: 0 }
  const rGeral    = (totGeral.results?.[0]     as any) || { v: 0, n: 0 }

  // Buscar tags de cada despesa retornada
  const despesasResult = result.results || []
  let tagsMap: Record<number, {id:number;nome:string;cor:string}[]> = {}
  if (despesasResult.length > 0) {
    const ids = (despesasResult as any[]).map((d: any) => d.id)
    const inPlaceholders = ids.map(() => '?').join(',')
    const tagsRows = await c.env.DB.prepare(
      `SELECT dt.despesa_id, t.id, t.nome, t.cor
       FROM despesa_tags dt JOIN tags t ON t.id = dt.tag_id
       WHERE dt.despesa_id IN (${inPlaceholders})
       ORDER BY t.nome ASC`
    ).bind(...ids).all<{despesa_id:number;id:number;nome:string;cor:string}>()
    for (const row of (tagsRows.results || [])) {
      if (!tagsMap[row.despesa_id]) tagsMap[row.despesa_id] = []
      tagsMap[row.despesa_id].push({ id: row.id, nome: row.nome, cor: row.cor })
    }
  }

  // Normalizar meio_pagamento nulo e injetar tags
  const despesasNorm = despesasResult.map((d: any) => ({
    ...d,
    meio_pagamento: d.meio_pagamento || 'dinheiro',
    categoria: normalizarCategoriaDesp(d.categoria || 'outros'),
    tags: tagsMap[d.id] || [],
  }))

  return c.json({ 
    despesas:       despesasNorm, 
    total:          arredondarCentavos(rGeral.v),
    count:          despesasNorm.length,
    total_count:    rGeral.n,
    total_pago:     arredondarCentavos(rPago.v),
    count_pago:     rPago.n,
    total_pendente: arredondarCentavos(rPendente.v),
    count_pendente: rPendente.n,
    categorias_breakdown: catBreakdownR.results || [],
  })
})

// POST /api/despesas
despesas.post('/', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const body = await c.req.json()
  const {
    data, subcategoria, valor,
    parcelado = false, status = 'pendente',
    fixa_ou_variavel = 'variavel', recorrente = false, vencimento, observacoes,
    cartao_id = null, meio_pagamento = 'dinheiro',
    valor_parcela_override = null,
    parcelas_total_original = null,
    tipo = 'normal',
    eh_aporte_patrimonial = false
  } = body
  const descricao = String(body.descricao || '').trim()
  let categoria = body.categoria

  if (!descricao || !data || !categoria || valor === undefined || valor === null) {
    return c.json({ error: 'Campos obrigatórios: descricao, data, categoria, valor' }, 400)
  }
  if (descricao.length > MAX_DESCRICAO) return c.json({ error: `Descrição deve ter até ${MAX_DESCRICAO} caracteres.` }, 400)
  // Valor à vista da compra parcelada: separa os juros de cada parcela.
  let valorAVista: number | null = null
  if (body.valor_a_vista !== undefined && body.valor_a_vista !== null && body.valor_a_vista !== '') {
    valorAVista = Number(body.valor_a_vista)
    if (!Number.isFinite(valorAVista) || valorAVista <= 0 || valorAVista > MAX_VALOR)
      return c.json({ error: 'Valor à vista inválido — informe um número maior que zero.' }, 400)
  }
  categoria = normalizarCategoriaDesp(String(categoria).trim())
  if (!categoria) return c.json({ error: 'Categoria obrigatória.' }, 400)
  if (!STATUS_VALIDOS.includes(status)) return c.json({ error: `Status inválido. Use: ${STATUS_VALIDOS.join(', ')}` }, 400)
  if (!TIPOS_DESPESA_VALIDOS.includes(fixa_ou_variavel)) return c.json({ error: `Tipo inválido. Use: ${TIPOS_DESPESA_VALIDOS.join(', ')}` }, 400)

  // Data fora do ISO virava registro invisível — ver src/lib/validacao.ts.
  const dataISO = normalizarData(data)
  if (!dataISO) return c.json({ error: ERRO_DATA }, 400)
  // M-D3: rejeitar valor negativo ou zero
  const valorNum = parseValorPositivo(valor)
  if (valorNum === null) return c.json({ error: `Valor inválido — informe um número maior que zero e menor que R$ ${MAX_VALOR.toLocaleString('pt-BR')}.` }, 400)

  // ── Normalizar meio_pagamento: mapear aliases do frontend para valores canônicos ──
  // 'debito' é alias de 'cartao_debito'
  // 'parcelado_sem_juros' é alias de 'parcelado_cartao'
  const normalizarMeioPagamento = (mp: string): string => {
    const mapa: Record<string, string> = {
      'debito': 'cartao_debito',
      'parcelado_sem_juros': 'parcelado_cartao',
    }
    return mapa[mp] ?? mp
  }
  const meioPagamentoNorm = normalizarMeioPagamento(meio_pagamento)
  if (!MEIOS_VALIDOS.includes(meioPagamentoNorm)) return c.json({ error: `Meio de pagamento inválido. Use: ${MEIOS_VALIDOS.join(', ')}` }, 400)

  if (tipo !== undefined && !TIPOS_LANCAMENTO_VALIDOS.includes(tipo)) return c.json({ error: `Tipo de lançamento inválido. Use: ${TIPOS_LANCAMENTO_VALIDOS.join(', ')}` }, 400)
  const tipoLancamento = (tipo === 'aporte' || eh_aporte_patrimonial === true || eh_aporte_patrimonial === 1) ? 'aporte' : 'normal'

  // Validar: se meio de pagamento é cartão, cartao_id é obrigatório
  const meioPagamentoCartaoCheck = ['cartao_credito', 'parcelado_cartao']
  if (meioPagamentoCartaoCheck.includes(meioPagamentoNorm) && !cartao_id) {
    return c.json({ error: 'Selecione um cartão para pagamentos com cartão de crédito.' }, 400)
  }
  const cartaoIdNum = cartao_id ? parseInteiroPositivo(cartao_id) : null
  if (cartao_id && !cartaoIdNum) return c.json({ error: 'cartao_id inválido.' }, 400)

  if (parcelado && !body.numero_parcelas) return c.json({ error: 'Informe o número de parcelas.' }, 400)
  const totalParcelas = parcelado ? parseInteiroPositivo(body.numero_parcelas) : 1
  if (!totalParcelas) return c.json({ error: 'Número de parcelas inválido.' }, 400)

  // Teto de parcelas: o formulário já limita a 60 (max="60" no input), mas a
  // API aceitava qualquer número. Um `999` digitado por engano criava 999
  // linhas com datas até 2109 — e não havia como desfazer em bloco.
  const TETO_PARCELAS = 60
  if (totalParcelas < 1 || totalParcelas > TETO_PARCELAS) {
    return c.json({ error: `Número de parcelas deve ficar entre 1 e ${TETO_PARCELAS}.` }, 400)
  }
  if (parcelado && totalParcelas < 2) return c.json({ error: 'Parcelamento precisa ter pelo menos 2 parcelas.' }, 400)
  const totalParcelasLabel = parcelas_total_original ? parseInteiroPositivo(parcelas_total_original) : totalParcelas
  if (!totalParcelasLabel || totalParcelasLabel < totalParcelas || totalParcelasLabel > TETO_PARCELAS) {
    return c.json({ error: `Total original de parcelas deve ficar entre ${totalParcelas} e ${TETO_PARCELAS}.` }, 400)
  }
  const valorParcelaOverrideNum = valor_parcela_override !== null && valor_parcela_override !== undefined
    ? parseValorPositivo(valor_parcela_override)
    : null
  if (valor_parcela_override !== null && valor_parcela_override !== undefined && valorParcelaOverrideNum === null) {
    return c.json({ error: 'Valor da parcela inválido.' }, 400)
  }

  // ── Limite de plano: conta o mês do lançamento, não o mês atual ──
  const lim = getLimites(user.plano)
  if (lim.despesas_mes !== Infinity) {
    const mesLanc = dataISO.slice(5, 7)
    const anoLanc = dataISO.slice(0, 4)
    const count = await c.env.DB.prepare(
      `SELECT COUNT(*) as n FROM despesas WHERE user_id = ? AND strftime('%m', data) = ? AND strftime('%Y', data) = ?`
    ).bind(user.id, mesLanc, anoLanc).first() as any
    if ((count?.n || 0) >= lim.despesas_mes)
      return c.json({ error: MSG_UPGRADE.despesas_mes, upgrade: true, limite: lim.despesas_mes, feature: 'despesas_mes' }, 403)
  }

  // Arredondamento: R$ 100 em 3x gravava 33.333333333333336 em cada parcela —
  // a soma dava R$ 100,000…008 e a tela mostrava um dízimo. O módulo de
  // cartões já fazia certo; este não. Agora as parcelas saem com 2 casas e a
  // diferença de centavos vai para a ÚLTIMA, como faz qualquer banco:
  // R$ 100 em 3x = 33,33 + 33,33 + 33,34.
  const valorParcela = valor_parcela_override
    ? valorParcelaOverrideNum as number
    : Math.round((valorNum / totalParcelas) * 100) / 100
  const sobraCentavos = valor_parcela_override
    ? 0
    : Math.round((valorNum - valorParcela * totalParcelas) * 100) / 100
  const ids: number[] = []

  // Buscar dados do cartão para calcular billing correto
  let cartaoInfo: any = null
  const meioPagamentoCartao = MEIOS_CARTAO
  if (cartaoIdNum && meioPagamentoCartao.includes(meioPagamentoNorm)) {
    cartaoInfo = await c.env.DB.prepare(
      'SELECT * FROM cartoes WHERE id = ? AND user_id = ?'
    ).bind(cartaoIdNum, user.id).first() as any
    if (!cartaoInfo) return c.json({ error: 'Cartão não encontrado.' }, 404)
  }

  // Gerar UUID simples para agrupar parcelas (S3: gerado para qualquer parcelamento >= 2)
  const groupId = totalParcelas > 1
    ? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,
        c2 => { const r=(Math.random()*16)|0; return (c2==='x'?r:(r&0x3)|0x8).toString(16) })
    : null

  const parcelaInicialLabel = totalParcelasLabel - totalParcelas + 1
  for (let i = 0; i < totalParcelas; i++) {
    // A fatura desta parcela SEGUE A SÉRIE: parcela N entra N faturas depois
    // da primeira. Recalcular a fatura a partir da data deslocada empilhava
    // duas parcelas na mesma fatura e deixava o mês seguinte vazio — ver
    // faturaDaParcela() em src/lib/fatura.ts.
    const fParcela = cartaoInfo
      ? faturaDaParcela(dataISO, cartaoInfo.dia_fechamento, cartaoInfo.dia_vencimento, i)
      : null
    const dataParcela = fParcela ? fParcela.data_parcela : somarMeses(dataISO, i)
    const parcelaAtualLabel = parcelaInicialLabel + i
    // A última parcela absorve a diferença do arredondamento.
    const valorDestaParcela = (i === totalParcelas - 1)
      ? Math.round((valorParcela + sobraCentavos) * 100) / 100
      : valorParcela

    // Calcular billing_month/year se houver cartão
    let bMonth: number | null = null
    let bYear:  number | null = null
    let dataVenc: string | null = vencimento || null

    if (fParcela) {
      bMonth = fParcela.mes; bYear = fParcela.ano; dataVenc = fParcela.vencimento
    }

    // ── Campo 'data' da despesa ─────────────────────────────────────────────────
    // Para cartão de crédito: usar dataVenc (data de vencimento da fatura)
    //   → a tela de Despesas filtra por 'data', então a despesa precisa aparecer
    //     no mês em que a fatura vence, não no mês em que a compra foi feita.
    // Para outros meios: usar dataParcela (data real da compra/débito).
    const dataParaGravar = (cartaoInfo && dataVenc) ? dataVenc : dataParcela

    const result = await c.env.DB.prepare(
      `INSERT INTO despesas (user_id, descricao, data, categoria, subcategoria, valor,
       parcelado, numero_parcelas, parcela_atual, status, fixa_ou_variavel, recorrente,
       vencimento, observacoes, cartao_id, meio_pagamento, billing_month, billing_year, purchase_group_id,
       tipo, eh_aporte_patrimonial, data_pagamento)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      user.id,
      totalParcelas > 1 ? `${descricao} (${parcelaAtualLabel}/${totalParcelasLabel})` : descricao,
      dataParaGravar, categoria, subcategoria || null, valorDestaParcela,
      parcelado ? 1 : 0, totalParcelasLabel, parcelaAtualLabel, status,
      fixa_ou_variavel, recorrente ? 1 : 0, dataVenc || null, observacoes || null,
      cartaoIdNum, meioPagamentoNorm,
      bMonth, bYear, groupId, tipoLancamento, tipoLancamento === 'aporte' ? 1 : 0,
      status === 'pago' ? dataISO : null
    ).run()
    ids.push(result.meta.last_row_id as number)

    // Criar card_charge vinculado se for cartão de crédito
    if (cartaoInfo && bMonth && bYear) {
      const descParcela = totalParcelas > 1
        ? `${descricao} (${parcelaAtualLabel}/${totalParcelasLabel})` : descricao
      await c.env.DB.prepare(
        `INSERT INTO card_charges (card_id, expense_id, descricao, valor, data_compra,
         data_vencimento, billing_month, billing_year, parcela_atual, total_parcelas,
         purchase_group_id, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        cartaoIdNum, result.meta.last_row_id, descParcela, valorParcela,
        dataParcela, dataVenc, bMonth, bYear,
        totalParcelas > 1 ? parcelaAtualLabel : null,
        totalParcelas > 1 ? totalParcelasLabel : null,
        groupId, status === 'pago' ? 'pago' : 'pendente'
      ).run()
    }
  }

  // Reduzir limite do cartão pelo total de parcelas pendentes
  if (cartaoInfo && meioPagamentoCartao.includes(meioPagamentoNorm) && status !== 'pago') {
    const valorDesconto = valorParcela * totalParcelas
  }

  // Lançamento avulso que bate na regra de uma recorrência entra já vinculado
  // (só quando não há dúvida — ver lib/recorrencias-db).
  const recorrencia = await autoVincular(c.env.DB, user.id, 'despesa', ids)
  // Parcelada: juros distribuídos pela amortização. À vista no cartão (ou
  // boleto pago com cartão): o acréscimo inteiro é juros/taxa dessa linha.
  const juros = valorAVista == null ? null
    : groupId ? await registrarJurosDoGrupo(c.env.DB, user.id, groupId, valorAVista)
    : await jurosDeUmaLinha(c.env.DB, user.id, ids[0], valorAVista)

  return c.json({ 
    success: true, 
    ids, 
    recorrencia,
    juros,
    parcelas: totalParcelas,
    parcelas_total_original: totalParcelasLabel,
    message: totalParcelas > 1 ? `${totalParcelas} parcelas criadas! (${parcelaInicialLabel}/${totalParcelasLabel} a ${totalParcelas + parcelaInicialLabel - 1}/${totalParcelasLabel})` : 'Despesa adicionada!'
  }, 201)
})

// PATCH /api/despesas/batch-status — S2: marcar todas como pagas em lote (registro ANTES de /:id)
despesas.patch('/batch-status', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const { mes, ano, status } = await c.req.json()

  if (!status || !STATUS_VALIDOS.includes(status)) return c.json({ error: `Status inválido. Use: ${STATUS_VALIDOS.join(', ')}` }, 400)
  const periodo = validarMesAno(String(mes || ''), String(ano || ''))
  if (periodo.error || !periodo.anoParam) return c.json({ error: periodo.error || 'Ano é obrigatório' }, 400)

  const filtroPeriodo = periodo.mesParam && periodo.anoParam ? filtroCompetencia() : filtroCompetenciaAno()
  const paramsPeriodo = periodo.mesParam && periodo.anoParam
    ? [user.id, periodo.mesParam, periodo.anoParam]
    : [user.id, periodo.anoParam]

  const pendentes = await c.env.DB.prepare(
    `SELECT * FROM despesas WHERE user_id = ? AND ${filtroSemAporte()} AND ${filtroPeriodo} AND status = 'pendente'`
  ).bind(...paramsPeriodo).all()

  const rows = (pendentes.results || []) as any[]
  if (rows.length === 0) return c.json({ success: true, atualizadas: 0, message: 'Nenhuma despesa pendente encontrada.' })

  let atualizadas = 0
  const dataPagamento = hojeBR()
  for (const d of rows) {
    await c.env.DB.prepare('UPDATE despesas SET status = ?, data_pagamento = ? WHERE id = ? AND user_id = ?').bind(status, status === 'pago' ? dataPagamento : null, d.id, user.id).run()
    if (d.cartao_id && status === 'pago') {
      await c.env.DB.prepare('UPDATE card_charges SET status = ? WHERE expense_id = ?').bind('pago', d.id).run()
    }
    atualizadas++
  }
  return c.json({ success: true, atualizadas, message: `${atualizadas} despesa(s) marcada(s) como ${status}!` })
})

// PATCH /api/despesas/bulk-pagar — marcar multiplas despesas como pagas
// ATENÇÃO: deve ficar ANTES de PATCH /:id para não ser interceptado pelo handler genérico
despesas.patch('/bulk-pagar', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const body = await c.req.json().catch(() => null)
  const ids = idsValidos(body?.ids)
  if (!ids) return c.json({ error: 'Informe de 1 a 200 IDs numéricos válidos.' }, 400)

  const dataPagamento = body?.data_pagamento !== undefined
    ? normalizarData(body.data_pagamento)
    : hojeBR()
  if (!dataPagamento) return c.json({ error: ERRO_DATA }, 400)
  const naoFutura = validarDataPagamentoNaoFutura(dataPagamento)
  if (!naoFutura.ok) return c.json({ error: naoFutura.error }, 400)
  let atualizadas = 0
  for (const id of ids) {
    // Buscar dados antes de atualizar para sincronizar cartão
    const desp = await c.env.DB.prepare(
      'SELECT * FROM despesas WHERE id=? AND user_id=? AND status=\'pendente\''
    ).bind(id, user.id).first() as any
    if (!desp) continue

    const res = await c.env.DB.prepare(
      `UPDATE despesas SET status='pago', data_pagamento=? WHERE id=? AND user_id=? AND status='pendente'`
    ).bind(dataPagamento, id, user.id).run()
    if (res.meta.changes > 0) {
      atualizadas++
      // Sincronizar cartão de crédito vinculado
      if (desp.cartao_id) {
        await c.env.DB.prepare('UPDATE card_charges SET status=\'pago\' WHERE expense_id=?').bind(id).run()
      }
    }
  }

  return c.json({ success: true, atualizadas, message: `${atualizadas} despesa(s) marcada(s) como paga(s).` })
})

// PATCH /api/despesas/bulk-pendente — reverter múltiplas despesas para pendente
// ATENÇÃO: deve ficar ANTES de PATCH /:id para não ser interceptado pelo handler genérico
despesas.patch('/bulk-pendente', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const body = await c.req.json().catch(() => null)
  const ids = idsValidos(body?.ids)
  if (!ids) return c.json({ error: 'Informe de 1 a 200 IDs numéricos válidos.' }, 400)

  let atualizadas = 0
  for (const id of ids) {
    const desp = await c.env.DB.prepare(
      'SELECT * FROM despesas WHERE id=? AND user_id=? AND status IN (\'pago\',\'cancelado\')'
    ).bind(id, user.id).first() as any
    if (!desp) continue

    const res = await c.env.DB.prepare(
      `UPDATE despesas SET status='pendente', data_pagamento=NULL WHERE id=? AND user_id=?`
    ).bind(id, user.id).run()
    if (res.meta.changes > 0) {
      atualizadas++
      // Reverter charge vinculado e limite do cartão
      if (desp.cartao_id && desp.status === 'pago') {
        await c.env.DB.prepare('UPDATE card_charges SET status=\'pendente\' WHERE expense_id=?').bind(id).run()
      }
    }
  }

  return c.json({ success: true, atualizadas, message: `${atualizadas} despesa(s) revertida(s) para pendente.` })
})

// GET /api/despesas/categorias
// ATENÇÃO: deve ficar ANTES de PUT /:id e DELETE /:id para não ser interceptado
despesas.get('/categorias', requireAuth, async (c) => {
  const user = c.get('user')
  const { mes, ano } = c.req.query()
  const periodo = validarMesAno(mes, ano)
  if (periodo.error) return c.json({ error: periodo.error }, 400)
  
  const caseExpr = gerarCaseCategoriaDesp()
  let query = `SELECT ${caseExpr} as categoria, COALESCE(SUM(valor), 0) as total, COUNT(*) as count FROM despesas WHERE user_id = ? AND ${filtroSemAporte()} AND ${filtroNaoCancelada()}`
  const params: any[] = [user.id]
  
  if (periodo.mesParam && periodo.anoParam) {
    query += ' AND ' + filtroCompetencia()
    params.push(periodo.mesParam, periodo.anoParam)
  } else if (periodo.anoParam) {
    query += ' AND ' + filtroCompetenciaAno()
    params.push(periodo.anoParam)
  }
  
  query += ` GROUP BY ${caseExpr} ORDER BY total DESC`
  const result = await c.env.DB.prepare(query).bind(...params).all()
  return c.json({ categorias: result.results })
})

// PUT /api/despesas/:id
/**
 * A primeira parcela do grupo — a única cujo `data_compra` é a data da compra.
 *
 * Ver `faturaDaParcelaAncorada` em src/lib/fatura.ts: recalcular a fatura de
 * uma parcela a partir do `data_compra` DELA empilha duas num mês e esvazia o
 * anterior. Toda conta de fatura de parcela precisa passar por aqui.
 */
async function ancoraDoGrupo(db: D1Database, groupId: string | null) {
  if (!groupId) return null
  const r = await db.prepare(
    `SELECT data_compra, parcela_atual FROM card_charges
     WHERE purchase_group_id = ? AND data_compra IS NOT NULL
     ORDER BY COALESCE(parcela_atual, 1) ASC LIMIT 1`
  ).bind(groupId).first() as any
  return r?.data_compra
    ? { data_compra: String(r.data_compra).slice(0, 10), parcela_atual: Number(r.parcela_atual) || 1 }
    : null
}

despesas.put('/:id', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!/^\d+$/.test(id)) return c.json({ error: 'ID inválido' }, 400)
  const body = await c.req.json()

  const existing = await c.env.DB.prepare('SELECT id FROM despesas WHERE id = ? AND user_id = ?').bind(id, user.id).first()
  if (!existing) return c.json({ error: 'Despesa não encontrada' }, 404)

  const { data, subcategoria, valor, status, data_pagamento,
    fixa_ou_variavel, tipo: tipoLancamentoEdit, meio_pagamento: meioPagEdit,
    vencimento, observacoes, eh_aporte_patrimonial } = body
  const descricao = String(body.descricao || '').trim()
  let categoria = body.categoria
  const fixaOuVariavelFinal = fixa_ou_variavel ?? null

  // B7: validar campos obrigatórios e valor
  if (!descricao || !data || !categoria || valor === undefined) {
    return c.json({ error: 'Campos obrigatórios: descricao, data, categoria, valor' }, 400)
  }
  if (descricao.length > MAX_DESCRICAO) return c.json({ error: `Descrição deve ter até ${MAX_DESCRICAO} caracteres.` }, 400)
  categoria = normalizarCategoriaDesp(String(categoria).trim())
  if (!categoria) return c.json({ error: 'Categoria obrigatória.' }, 400)

  // Data fora do ISO virava registro invisível — ver src/lib/validacao.ts.
  const dataISO = normalizarData(data)
  if (!dataISO) return c.json({ error: ERRO_DATA }, 400)
  const dataPagamentoISO = data_pagamento !== undefined && data_pagamento !== null && data_pagamento !== ''
    ? normalizarData(data_pagamento)
    : hojeBR()
  if (status === 'pago') {
    if (!dataPagamentoISO) return c.json({ error: ERRO_DATA }, 400)
    const naoFutura = validarDataPagamentoNaoFutura(dataPagamentoISO)
    if (!naoFutura.ok) return c.json({ error: naoFutura.error }, 400)
  }
  const valorEditNum = parseValorPositivo(valor)
  if (valorEditNum === null) return c.json({ error: `Valor inválido — informe um número maior que zero e menor que R$ ${MAX_VALOR.toLocaleString('pt-BR')}.` }, 400)
  // B8/M-D2: validar enum de status
  if (status && !STATUS_VALIDOS.includes(status)) return c.json({ error: `Status inválido. Use: ${STATUS_VALIDOS.join(', ')}` }, 400)
  if (fixaOuVariavelFinal !== null && !TIPOS_DESPESA_VALIDOS.includes(fixaOuVariavelFinal)) return c.json({ error: `Tipo inválido. Use: ${TIPOS_DESPESA_VALIDOS.join(', ')}` }, 400)
  if (meioPagEdit !== undefined && !MEIOS_VALIDOS.includes(meioPagEdit)) return c.json({ error: `Meio de pagamento inválido. Use: ${MEIOS_VALIDOS.join(', ')}` }, 400)
  const tipoLancamento = (tipoLancamentoEdit === 'aporte' || eh_aporte_patrimonial === true || eh_aporte_patrimonial === 1) ? 'aporte' : (tipoLancamentoEdit === 'normal' || tipoLancamentoEdit === undefined ? 'normal' : null)
  if (!tipoLancamento) return c.json({ error: `Tipo de lançamento inválido. Use: ${TIPOS_LANCAMENTO_VALIDOS.join(', ')}` }, 400)

  // Buscar dados atuais da despesa (para comparar valor e cartao)
  const despesaAtual = await c.env.DB.prepare('SELECT * FROM despesas WHERE id=? AND user_id=?').bind(id, user.id).first() as any

  // Montar update dinâmico para campos opcionais
  const updateFields = ['descricao=?','data=?','categoria=?','subcategoria=?','valor=?']
  const updateVals: any[] = [descricao, dataISO, categoria, subcategoria || null, valorEditNum]

  if (status !== undefined)           { updateFields.push('status=?');          updateVals.push(status) }
  if (fixaOuVariavelFinal !== null)   { updateFields.push('fixa_ou_variavel=?'); updateVals.push(fixaOuVariavelFinal) }
  if (meioPagEdit !== undefined)      { updateFields.push('meio_pagamento=?');  updateVals.push(meioPagEdit) }
  if (vencimento !== undefined)       { updateFields.push('vencimento=?');       updateVals.push(vencimento || null) }
  if (observacoes !== undefined)      { updateFields.push('observacoes=?');      updateVals.push(observacoes || null) }
  if (tipoLancamentoEdit !== undefined || eh_aporte_patrimonial !== undefined) {
    updateFields.push('tipo=?', 'eh_aporte_patrimonial=?')
    updateVals.push(tipoLancamento, tipoLancamento === 'aporte' ? 1 : 0)
  }
  if (status !== undefined) {
    updateFields.push('data_pagamento=?')
    updateVals.push(status === 'pago' ? dataPagamentoISO : null)
  }

  updateVals.push(id, user.id)

  await c.env.DB.prepare(
    `UPDATE despesas SET ${updateFields.join(', ')} WHERE id=? AND user_id=?`
  ).bind(...updateVals).run()

  // ── Cartão: trocar de cartão, recalcular a fatura e manter o charge ────────
  //
  // Este bloco não existia. O update mexia em descrição, valor, categoria e
  // status e ignorava cartao_id, billing_month, billing_year e vencimento —
  // então:
  //
  //   • trocar o cartão de uma compra era impossível: o campo simplesmente
  //     não era gravado, e a tela voltava mostrando o cartão antigo;
  //   • mudar a data de uma compra de cartão gravava a data digitada em
  //     `data`, mas para cartão `data` é o VENCIMENTO da fatura (é assim que
  //     o POST grava, e é o que faz a despesa aparecer no mês em que ela
  //     realmente é paga). A fatura antiga ficava em billing_month e o
  //     vencimento antigo em `vencimento`. Resultado: a despesa aparecia num
  //     mês, a fatura em outro, e a competência (que usa `vencimento` para
  //     pendentes) marcava como atrasada uma compra que estava em dia.
  //
  // Agora o update refaz exatamente o que o insert faz.
  const chargeAtual = await c.env.DB.prepare(
    'SELECT * FROM card_charges WHERE expense_id = ?'
  ).bind(id).first() as any

  const meioFinal = meioPagEdit !== undefined ? meioPagEdit : despesaAtual?.meio_pagamento
  const usaCartao = MEIOS_CARTAO.includes(meioFinal)
  // cartao_id ausente no corpo = "não mexer"; null explícito = "tirar o cartão".
  const cartaoIdEdit = body.cartao_id === undefined
    ? (despesaAtual?.cartao_id ?? null)
    : (body.cartao_id === null || body.cartao_id === '' ? null : parseInteiroPositivo(body.cartao_id))
  if (body.cartao_id !== undefined && body.cartao_id !== null && body.cartao_id !== '' && !cartaoIdEdit) {
    return c.json({ error: 'cartao_id inválido.' }, 400)
  }

  if (usaCartao && cartaoIdEdit) {
    const cartaoEdit = await c.env.DB.prepare(
      'SELECT * FROM cartoes WHERE id = ? AND user_id = ?'
    ).bind(cartaoIdEdit, user.id).first() as any
    if (!cartaoEdit) return c.json({ error: 'Cartão não encontrado.' }, 404)

    // A data da compra é o que define a fatura. O formulário de edição mostra
    // `data`, que para cartão é o vencimento — por isso a compra vem do
    // charge, e só o `data_compra` explícito a substitui.
    const dataCompra = normalizarData(body.data_compra) || chargeAtual?.data_compra || dataISO

    // Se esta linha é uma parcela, a fatura dela NÃO sai do `data_compra` dela
    // — ver faturaDaParcelaAncorada(). Sai da primeira parcela do grupo mais a
    // distância até ela. Recalcular a partir da própria data foi o que apagou
    // as parcelas de outubro numa edição que só trocava a categoria.
    const anc = (chargeAtual && Number(chargeAtual.total_parcelas) > 1)
      ? await ancoraDoGrupo(c.env.DB, chargeAtual.purchase_group_id)
      : null
    const f = anc
      ? faturaDaParcelaAncorada(anc.data_compra, anc.parcela_atual,
          chargeAtual.parcela_atual, cartaoEdit.dia_fechamento, cartaoEdit.dia_vencimento)
      : faturaDaCompra(dataCompra, cartaoEdit.dia_fechamento, cartaoEdit.dia_vencimento)
    // Uma parcela também não muda de data: a data dela é a da série.
    const dataDoCharge = anc ? (f as any).data_parcela : dataCompra

    await c.env.DB.prepare(
      `UPDATE despesas SET cartao_id = ?, billing_month = ?, billing_year = ?,
       vencimento = ?, data = ? WHERE id = ? AND user_id = ?`
    ).bind(cartaoIdEdit, f.mes, f.ano, f.vencimento, f.vencimento, id, user.id).run()

    if (chargeAtual) {
      await c.env.DB.prepare(
        `UPDATE card_charges SET card_id = ?, descricao = ?, valor = ?, data_compra = ?,
         data_vencimento = ?, billing_month = ?, billing_year = ?, status = ?
         WHERE expense_id = ?`
      ).bind(cartaoIdEdit, descricao, valorEditNum, dataDoCharge, f.vencimento,
             f.mes, f.ano, status === 'pago' ? 'pago' : 'pendente', id).run()
    } else {
      // A despesa virou de cartão agora: o charge precisa nascer, senão ela
      // some da fatura e do limite.
      await c.env.DB.prepare(
        `INSERT INTO card_charges (card_id, expense_id, descricao, valor, data_compra,
         data_vencimento, billing_month, billing_year, parcela_atual, total_parcelas,
         purchase_group_id, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(cartaoIdEdit, id, descricao, valorEditNum, dataCompra, f.vencimento,
             f.mes, f.ano, despesaAtual?.parcela_atual ?? null,
             despesaAtual?.numero_parcelas > 1 ? despesaAtual.numero_parcelas : null,
             despesaAtual?.purchase_group_id ?? null,
             status === 'pago' ? 'pago' : 'pendente').run()
    }
  } else if (chargeAtual || despesaAtual?.cartao_id) {
    // Saiu do cartão: limpar o vínculo, senão a compra continua na fatura.
    await c.env.DB.prepare(
      `UPDATE despesas SET cartao_id = NULL, billing_month = NULL, billing_year = NULL
       WHERE id = ? AND user_id = ?`
    ).bind(id, user.id).run()
    await c.env.DB.prepare('DELETE FROM card_charges WHERE expense_id = ?').bind(id).run()
  } else if (chargeAtual && valorEditNum !== Number(despesaAtual?.valor)) {
    await c.env.DB.prepare('UPDATE card_charges SET valor = ?, descricao = ? WHERE expense_id = ?')
      .bind(valorEditNum, descricao, id).run()
  }

  // ── Alcance da edição em compra parcelada ─────────────────────────────────
  // Editar a parcela 3 de 10 só mexia na 3. Quem corrigiu a categoria, o
  // cartão ou a descrição tinha que repetir o mesmo ajuste nas outras nove —
  // e na prática ninguém repete, então a compra ficava metade certa.
  //
  // 'uma' (padrão) preserva o comportamento antigo. 'futuras' pega desta
  // parcela em diante; 'todas', o grupo inteiro. Valor e data NÃO se
  // propagam: cada parcela tem o seu valor e a sua fatura, e sobrescrever
  // isso em bloco destruiria o parcelamento.
  const escopo = body.escopo
  if ((escopo === 'futuras' || escopo === 'todas') && despesaAtual?.purchase_group_id) {
    const filtro = escopo === 'futuras'
      ? 'AND COALESCE(parcela_atual, 1) >= ?'
      : ''
    // A descrição das parcelas carrega o sufixo "(3/10)"; trocar o texto sem
    // recompor o sufixo apagaria a numeração.
    const irmas = await c.env.DB.prepare(
      `SELECT id, parcela_atual, numero_parcelas FROM despesas
       WHERE user_id = ? AND purchase_group_id = ? AND id != ? ${filtro}`
    ).bind(...(escopo === 'futuras'
      ? [user.id, despesaAtual.purchase_group_id, id, Number(despesaAtual.parcela_atual) || 1]
      : [user.id, despesaAtual.purchase_group_id, id])).all()

    const baseDesc = descricao.replace(/\s*\(\d+\/\d+\)\s*$/, '')
    for (const irma of (irmas.results as any[]) || []) {
      const nova = Number(irma.numero_parcelas) > 1
        ? `${baseDesc} (${irma.parcela_atual}/${irma.numero_parcelas})`
        : baseDesc
      await c.env.DB.prepare(
        'UPDATE despesas SET descricao = ?, categoria = ?, subcategoria = ? WHERE id = ? AND user_id = ?'
      ).bind(nova, categoria, subcategoria || null, irma.id, user.id).run()
      await c.env.DB.prepare('UPDATE card_charges SET descricao = ? WHERE expense_id = ?')
        .bind(nova, irma.id).run()
    }

    // Trocar o cartão vale para o grupo todo: uma compra não fica metade num
    // cartão e metade noutro.
    //
    // ESTE LAÇO APAGOU AS PARCELAS DE OUTUBRO EM 18/09/2026. Ele recalculava a
    // fatura de cada irmã com `faturaDaCompra(data_compra_dela)` — e o
    // `data_compra` de uma parcela já é uma data deslocada e com clamp, então a
    // conta cruzava dois arredondamentos e empilhava duas parcelas numa fatura,
    // deixando o mês anterior sem nada. E ele roda em QUALQUER edição com
    // cartão, inclusive uma que só troca a categoria: o formulário reenvia o
    // `cartao_id`, e `usaCartao && cartaoIdEdit` é verdadeiro.
    //
    // Agora a série é contada a partir da primeira parcela, como nos geradores.
    if (usaCartao && cartaoIdEdit) {
      const cartaoG = await c.env.DB.prepare('SELECT * FROM cartoes WHERE id = ? AND user_id = ?')
        .bind(cartaoIdEdit, user.id).first() as any
      const ancG = await ancoraDoGrupo(c.env.DB, despesaAtual.purchase_group_id)
      for (const irma of (irmas.results as any[]) || []) {
        const ch = await c.env.DB.prepare(
          'SELECT data_compra, parcela_atual, total_parcelas FROM card_charges WHERE expense_id = ?'
        ).bind(irma.id).first() as any
        const dc = ch?.data_compra
        if (!dc) continue
        const ehParcela = Number(ch.total_parcelas) > 1 && !!ancG
        const fg = ehParcela
          ? faturaDaParcelaAncorada(ancG!.data_compra, ancG!.parcela_atual,
              ch.parcela_atual, cartaoG.dia_fechamento, cartaoG.dia_vencimento)
          : faturaDaCompra(String(dc).slice(0, 10), cartaoG.dia_fechamento, cartaoG.dia_vencimento)
        await c.env.DB.prepare(
          `UPDATE despesas SET cartao_id = ?, billing_month = ?, billing_year = ?,
           vencimento = ?, data = ? WHERE id = ? AND user_id = ?`
        ).bind(cartaoIdEdit, fg.mes, fg.ano, fg.vencimento, fg.vencimento, irma.id, user.id).run()
        await c.env.DB.prepare(
          `UPDATE card_charges SET card_id = ?, data_compra = ?, data_vencimento = ?,
           billing_month = ?, billing_year = ? WHERE expense_id = ?`
        ).bind(cartaoIdEdit, ehParcela ? (fg as any).data_parcela : String(dc).slice(0, 10),
               fg.vencimento, fg.mes, fg.ano, irma.id).run()
      }
    }

    return c.json({
      success: true,
      message: escopo === 'todas'
        ? `Compra atualizada — ${((irmas.results as any[]) || []).length + 1} parcelas.`
        : `Atualizado desta parcela em diante — ${((irmas.results as any[]) || []).length + 1} parcelas.`,
    })
  }

  return c.json({ success: true, message: 'Despesa atualizada!' })
})

// PATCH /api/despesas/:id/status
despesas.patch('/:id/status', requireAuth, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!/^\d+$/.test(id)) return c.json({ error: 'ID inválido' }, 400)
  const { status, data_pagamento } = await c.req.json()

  // B8/M-D2: validar enum de status antes de qualquer query
  if (!status || !STATUS_VALIDOS.includes(status)) return c.json({ error: `Status inválido. Use: ${STATUS_VALIDOS.join(', ')}` }, 400)
  const dataPagamentoISO = data_pagamento !== undefined ? normalizarData(data_pagamento) : hojeBR()
  if (status === 'pago') {
    if (!dataPagamentoISO) return c.json({ error: ERRO_DATA }, 400)
    const naoFutura = validarDataPagamentoNaoFutura(dataPagamentoISO)
    if (!naoFutura.ok) return c.json({ error: naoFutura.error }, 400)
  }

  const existing = await c.env.DB.prepare(
    'SELECT * FROM despesas WHERE id = ? AND user_id = ?'
  ).bind(id, user.id).first() as any
  if (!existing) return c.json({ error: 'Despesa não encontrada' }, 404)

  await c.env.DB.prepare(
    'UPDATE despesas SET status = ?, data_pagamento = ? WHERE id = ? AND user_id = ?'
  ).bind(status, status === 'pago' ? dataPagamentoISO : null, id, user.id).run()

  // Sincronizar card_charge vinculado (baixa bidirecional)
  if (existing.cartao_id) {
    const charge = await c.env.DB.prepare(
      'SELECT * FROM card_charges WHERE expense_id = ?'
    ).bind(id).first() as any
    if (charge && charge.status !== status) {
      await c.env.DB.prepare('UPDATE card_charges SET status = ? WHERE id = ?').bind(
        status === 'pago' ? 'pago' : 'pendente', charge.id
      ).run()
      // Restaurar limite ao pagar
      if (status === 'pago' && charge.status === 'pendente') {
      }
      // Decrementar limite ao despagar
      if (status !== 'pago' && charge.status === 'pago') {
      }
    }
  }

  // Conquistas: disciplinado (7 dias consecutivos com despesas pagas) e poupador
  if (status === 'pago') {
    try {
      const mes = mesBR() // YYYY-MM

      // BUG 1.5 FIX: disciplinado = 7 dias consecutivos com pelo menos 1 despesa paga
      // Usar JULIANDAY para verificar consecutividade
      const diasConsec = await c.env.DB.prepare(`
        WITH dias AS (
          SELECT DISTINCT date(data) as dia
          FROM despesas
          WHERE user_id = ? AND status = 'pago'
            AND strftime('%Y-%m', data) = ?
          ORDER BY dia DESC
        ),
        ranked AS (
          SELECT dia, julianday(dia) - ROW_NUMBER() OVER (ORDER BY dia DESC) as grp
          FROM dias
        )
        SELECT COUNT(*) as total FROM ranked
        GROUP BY grp
        ORDER BY total DESC LIMIT 1
      `).bind(user.id, mes).first() as any
      if ((diasConsec?.total || 0) >= 7) await verificarConquistaDespesa(c.env.DB, user.id, 'disciplinado')

      // Poupador: se receitas do mês > despesas pagas em 20% ou mais
      const [receitasMes, despesasMes] = await Promise.all([
        c.env.DB.prepare(`SELECT COALESCE(SUM(valor),0) as total FROM receitas WHERE user_id=? AND strftime('%Y-%m',data)=?`).bind(user.id, mes).first() as any,
        c.env.DB.prepare(`SELECT COALESCE(SUM(valor),0) as total FROM despesas WHERE user_id=? AND status IN ('pago','pendente') AND strftime('%Y-%m',data)=?`).bind(user.id, mes).first() as any
      ])
      const rec = receitasMes?.total || 0
      const desp = despesasMes?.total || 0
      if (rec > 0 && (rec - desp) / rec >= 0.2) await verificarConquistaDespesa(c.env.DB, user.id, 'poupador')
    } catch {}
  }

  return c.json({ success: true, message: `Status atualizado para ${status}!` })
})

// PATCH /api/despesas/:id — edição parcial ou baixa simples de status
despesas.patch('/:id', requireAuth, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!/^\d+$/.test(id)) return c.json({ error: 'ID inválido' }, 400)

  const body = await c.req.json()
  const { status, data: dataBody, data_pagamento, descricao, categoria,
    subcategoria, valor, fixa_ou_variavel, tipo, meio_pagamento, vencimento, observacoes } = body

  const existing = await c.env.DB.prepare(
    'SELECT * FROM despesas WHERE id = ? AND user_id = ?'
  ).bind(id, user.id).first() as any
  if (!existing) return c.json({ error: 'Despesa não encontrada' }, 404)

  const camposDeEdicao = [descricao, categoria, subcategoria, valor, fixa_ou_variavel, tipo, meio_pagamento, vencimento, observacoes]
    .some(v => v !== undefined)
  if (status !== undefined && !STATUS_VALIDOS.includes(status)) return c.json({ error: `Status inválido. Use: ${STATUS_VALIDOS.join(', ')}` }, 400)

  const sets: string[] = []
  const vals: any[] = []

  if (descricao !== undefined) {
    const descTrim = String(descricao).trim()
    if (!descTrim) return c.json({ error: 'Descrição obrigatória.' }, 400)
    if (descTrim.length > MAX_DESCRICAO) return c.json({ error: `Descrição deve ter até ${MAX_DESCRICAO} caracteres.` }, 400)
    sets.push('descricao=?'); vals.push(descTrim)
  }
  if (categoria !== undefined) {
    const categoriaNorm = normalizarCategoriaDesp(String(categoria).trim())
    if (!categoriaNorm) return c.json({ error: 'Categoria obrigatória.' }, 400)
    sets.push('categoria=?'); vals.push(categoriaNorm)
  }
  if (subcategoria !== undefined) { sets.push('subcategoria=?'); vals.push(subcategoria || null) }
  if (valor !== undefined) {
    const valorNum = parseValorPositivo(valor)
    if (valorNum === null) return c.json({ error: `Valor inválido — informe um número maior que zero e menor que R$ ${MAX_VALOR.toLocaleString('pt-BR')}.` }, 400)
    sets.push('valor=?'); vals.push(valorNum)
  }
  if (fixa_ou_variavel !== undefined) {
    if (!TIPOS_DESPESA_VALIDOS.includes(fixa_ou_variavel)) return c.json({ error: `Tipo inválido. Use: ${TIPOS_DESPESA_VALIDOS.join(', ')}` }, 400)
    sets.push('fixa_ou_variavel=?'); vals.push(fixa_ou_variavel)
  }
  if (tipo !== undefined) {
    if (!TIPOS_LANCAMENTO_VALIDOS.includes(tipo)) return c.json({ error: `Tipo de lançamento inválido. Use: ${TIPOS_LANCAMENTO_VALIDOS.join(', ')}` }, 400)
    sets.push('tipo=?', 'eh_aporte_patrimonial=?'); vals.push(tipo, tipo === 'aporte' ? 1 : 0)
  }
  if (meio_pagamento !== undefined) {
    if (!MEIOS_VALIDOS.includes(meio_pagamento)) return c.json({ error: `Meio de pagamento inválido. Use: ${MEIOS_VALIDOS.join(', ')}` }, 400)
    sets.push('meio_pagamento=?'); vals.push(meio_pagamento)
  }
  if (vencimento !== undefined) {
    const vencISO = vencimento ? normalizarData(vencimento) : null
    if (vencimento && !vencISO) return c.json({ error: ERRO_DATA }, 400)
    sets.push('vencimento=?'); vals.push(vencISO)
  }
  if (observacoes !== undefined) { sets.push('observacoes=?'); vals.push(observacoes || null) }
  if (camposDeEdicao && dataBody !== undefined) {
    const dataISO = normalizarData(dataBody)
    if (!dataISO) return c.json({ error: ERRO_DATA }, 400)
    sets.push('data=?'); vals.push(dataISO)
  }
  if (status !== undefined) {
    sets.push('status=?'); vals.push(status)
    const dataBaixaRaw = data_pagamento ?? (!camposDeEdicao ? dataBody : undefined)
    const dataBaixaISO = dataBaixaRaw !== undefined ? normalizarData(dataBaixaRaw) : hojeBR()
    if (status === 'pago') {
      if (!dataBaixaISO) return c.json({ error: ERRO_DATA }, 400)
      const naoFutura = validarDataPagamentoNaoFutura(dataBaixaISO)
      if (!naoFutura.ok) return c.json({ error: naoFutura.error }, 400)
    }
    sets.push('data_pagamento=?'); vals.push(status === 'pago' ? dataBaixaISO : null)
  }

  if (sets.length === 0) return c.json({ error: 'Nenhum campo para atualizar' }, 400)

  vals.push(id, user.id)
  await c.env.DB.prepare(
    `UPDATE despesas SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`
  ).bind(...vals).run()

  // Sincronizar card_charge vinculado
  if (existing.cartao_id) {
    const charge = await c.env.DB.prepare(
      'SELECT * FROM card_charges WHERE expense_id = ?'
    ).bind(id).first() as any
    if (charge && status !== undefined && charge.status !== status) {
      await c.env.DB.prepare('UPDATE card_charges SET status = ? WHERE id = ?').bind(
        status === 'pago' ? 'pago' : 'pendente', charge.id
      ).run()
      if (status === 'pago' && charge.status === 'pendente') {
      }
      if (status !== 'pago' && charge.status === 'pago') {
      }
    }
  }

  return c.json({ success: true, message: status !== undefined ? `Status atualizado para ${status}!` : 'Despesa atualizada!' })
})

// DELETE /api/despesas/bulk — excluir múltiplas despesas de uma vez
// ATENÇÃO: deve ficar ANTES de DELETE /:id
despesas.delete('/bulk', requireAuth, transacional, async (c) => {
  const user = c.get('user')
  const body = await c.req.json().catch(() => null)
  const ids = idsValidos(body?.ids)
  if (!ids) return c.json({ error: 'Informe de 1 a 200 IDs numéricos válidos.' }, 400)

  let excluidas = 0
  for (const id of ids) {
    const existing = await c.env.DB.prepare(
      'SELECT * FROM despesas WHERE id = ? AND user_id = ?'
    ).bind(id, user.id).first() as any
    if (!existing) continue

    // Devolver limite ao cartão se pendente
    if (existing.cartao_id && existing.status === 'pendente') {
      const meioPagCartao = ['cartao_credito', 'parcelado_cartao']
      if (meioPagCartao.includes(existing.meio_pagamento)) {
      }
    }
    // Remover card_charge vinculado
    if (existing.cartao_id) {
      await c.env.DB.prepare('DELETE FROM card_charges WHERE expense_id = ?').bind(id).run()
    }
    await c.env.DB.prepare('DELETE FROM despesas WHERE id = ? AND user_id = ?').bind(id, user.id).run()
    excluidas++
  }

  return c.json({ success: true, excluidas, message: `${excluidas} despesa(s) excluída(s).` })
})

// DELETE /api/despesas/:id
despesas.delete('/:id', requireAuth, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  if (!/^\d+$/.test(id)) return c.json({ error: 'ID inválido' }, 400)

  const existing = await c.env.DB.prepare(
    'SELECT * FROM despesas WHERE id = ? AND user_id = ?'
  ).bind(id, user.id).first() as any
  if (!existing) return c.json({ error: 'Despesa não encontrada' }, 404)

  // ── Devolver limite ao cartão quando a despesa está pendente ──
  // Só devolve o valor desta parcela individual (cada parcela ocupa seu próprio espaço no limite)
  if (existing.cartao_id && existing.status === 'pendente') {
    const meioPagCartao = ['cartao_credito', 'parcelado_cartao']
    if (meioPagCartao.includes(existing.meio_pagamento)) {
    }
  }

  // ── Remover card_charge vinculado ──
  if (existing.cartao_id) {
    await c.env.DB.prepare(
      'DELETE FROM card_charges WHERE expense_id = ?'
    ).bind(id).run()
  }

  await c.env.DB.prepare('DELETE FROM despesas WHERE id = ? AND user_id = ?').bind(id, user.id).run()
  return c.json({ success: true, message: 'Despesa excluída!' })
})

async function verificarConquistaDespesa(db: D1Database, userId: number, codigo: string) {
  try {
    await db.prepare('INSERT OR IGNORE INTO conquistas_usuario (user_id, conquista_codigo, visualizado) VALUES (?, ?, 0)').bind(userId, codigo).run()
  } catch {}
}

export default despesas
