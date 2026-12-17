/**
 * VerdeMais — pendências passadas (faturas vencidas e contas de meses fechados)
 * ============================================================================
 * Regra única de calendário: 100% horário de Brasília (`hojeBR` / `mesBR`).
 * Regra anti-duplicação: despesas vinculadas a cartão de crédito entram
 * exclusivamente como faturas em `faturas`, nunca em `despesas`.
 * Regra de baixa sem distorcer o mês atual: contas/faturas vencidas em mês
 * anterior sugerem `data_pagamento` = `data_vencimento` original.
 */

import { hojeBR, mesBR } from './hoje'
import { vencimentoFatura } from './fatura'
import { filtroSemAporte } from './competencia'

export type StatusFatura = 'futura' | 'aberta' | 'fechada' | 'vencida' | 'paga'

export interface FaturaVencida {
  cartao_id: number
  cartao_nome: string
  cartao_cor: string
  mes: number
  ano: number
  valor: number
  qtd_lancamentos: number
  data_vencimento: string
  dias_em_atraso: number
  data_pagamento_sugerida: string
}

export interface DespesaVencida {
  id: number
  descricao: string
  categoria: string | null
  valor: number
  data_vencimento: string
  dias_em_atraso: number
  parcelado: boolean
  parcela_atual: number | null
  total_parcelas: number | null
  data_pagamento_sugerida: string
}

export interface PendenciasPassadas {
  hoje: string
  total_itens: number
  valor_total: number
  faturas: FaturaVencida[]
  despesas: DespesaVencida[]
}

export interface FaturaBruta {
  cartao_id: number
  cartao_nome: string
  cartao_cor?: string | null
  dia_fechamento: number
  dia_vencimento: number
  mes: number
  ano: number
  valor: number
  qtd_lancamentos?: number
}

export interface DespesaBruta {
  id: number
  descricao: string
  categoria?: string | null
  valor: number
  data_vencimento: string | null
  meio_pagamento?: string | null
  cartao_id?: number | null
  tem_card_charge?: boolean
  parcelado?: number | boolean | null
  parcela_atual?: number | null
  total_parcelas?: number | null
}

function arredondar(v: number): number {
  return Math.round((Number(v) || 0) * 100) / 100
}

function ultimoDiaDoMes(ano: number, mes: number): number {
  return new Date(ano, mes, 0).getDate()
}

export function diasEntreIso(dataInicio: string, dataFim: string): number {
  const a = new Date(dataInicio.slice(0, 10) + 'T12:00:00Z').getTime()
  const b = new Date(dataFim.slice(0, 10) + 'T12:00:00Z').getTime()
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.round((b - a) / 86_400_000)
}

/**
 * Política de data padrão de pagamento ao dar baixa em fatura ou despesa:
 * - Venceu em mês anterior ao mês atual (Brasília) -> usa a data de vencimento original
 *   (evita somar uma conta antiga nos gastos do mês corrente pela regra `competenciaData`).
 * - Venceu no mês atual ou futuro -> usa `hojeIso` (`hojeBR()`).
 */
export function dataPagamentoPadrao(params: {
  dataVencimento?: string | null
  hojeIso?: string
}): string {
  const hoje = params.hojeIso || hojeBR()
  const mesAtual = hoje.slice(0, 7)
  const venc = String(params.dataVencimento || '').slice(0, 10)
  if (/^\d{4}-\d{2}-\d{2}$/.test(venc) && venc.slice(0, 7) < mesAtual) {
    return venc
  }
  return hoje
}

/**
 * Valida que uma data de pagamento (YYYY-MM-DD) não está no futuro
 * considerando o calendário de Brasília (`hojeBR()`).
 */
export function validarDataPagamentoNaoFutura(
  dataIso: string | null | undefined,
  hojeIso: string = hojeBR(),
): { ok: true; data: string } | { ok: false; error: string } {
  const data = String(dataIso || '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) {
    return { ok: false, error: 'Data de pagamento inválida. Use o formato AAAA-MM-DD.' }
  }
  if (data > hojeIso) {
    return { ok: false, error: 'A data de pagamento não pode ser no futuro.' }
  }
  return { ok: true, data }
}

/**
 * Status oficial de uma fatura de cartão (100% calendário de Brasília).
 * Retorna `'vencida'` quando há valor pendente e `dataVencimento < hojeIso`.
 */
export function statusDaFatura(params: {
  mes: number
  ano: number
  totalPendente: number
  qtdLancamentos: number
  dataVencimento: string
  diaFechamento: number
  hojeIso?: string
}): StatusFatura {
  const hoje = params.hojeIso || hojeBR()
  const anoHoje = Number(hoje.slice(0, 4))
  const mesHoje = Number(hoje.slice(5, 7))
  const pendente = arredondar(params.totalPendente)

  if (pendente <= 0 && params.qtdLancamentos > 0) return 'paga'
  if (pendente > 0 && params.dataVencimento < hoje) return 'vencida'
  if (params.ano > anoHoje || (params.ano === anoHoje && params.mes > mesHoje)) return 'futura'

  const diaFech = Math.min(Math.max(1, Number(params.diaFechamento) || 1), ultimoDiaDoMes(params.ano, params.mes))
  const dataFechIso = `${params.ano}-${String(params.mes).padStart(2, '0')}-${String(diaFech).padStart(2, '0')}`
  return hoje > dataFechIso ? 'fechada' : 'aberta'
}

/**
 * Função pura que classifica faturas e despesas pendentes vencidas sem duplicar
 * lançamentos de cartão de crédito.
 */
export function classificarPendenciasPassadas(params: {
  faturasRaw: FaturaBruta[]
  despesasRaw: DespesaBruta[]
  hojeIso?: string
}): PendenciasPassadas {
  const hoje = params.hojeIso || hojeBR()

  const faturas: FaturaVencida[] = []
  for (const r of params.faturasRaw || []) {
    const valor = arredondar(r.valor)
    if (valor <= 0) continue
    const dataVenc = vencimentoFatura(
      Number(r.mes),
      Number(r.ano),
      Number(r.dia_vencimento),
      Number(r.dia_fechamento),
    )
    if (dataVenc >= hoje) continue
    faturas.push({
      cartao_id: Number(r.cartao_id),
      cartao_nome: String(r.cartao_nome || 'Cartão'),
      cartao_cor: String(r.cartao_cor || '#6EA8FE'),
      mes: Number(r.mes),
      ano: Number(r.ano),
      valor,
      qtd_lancamentos: Number(r.qtd_lancamentos || 0),
      data_vencimento: dataVenc,
      dias_em_atraso: Math.max(1, diasEntreIso(dataVenc, hoje)),
      data_pagamento_sugerida: dataPagamentoPadrao({ dataVencimento: dataVenc, hojeIso: hoje }),
    })
  }
  faturas.sort((a, b) => a.data_vencimento.localeCompare(b.data_vencimento) || a.cartao_id - b.cartao_id)

  const despesas: DespesaVencida[] = []
  for (const d of params.despesasRaw || []) {
    if (d.meio_pagamento === 'cartao_credito' || d.cartao_id != null || d.tem_card_charge) continue
    const valor = arredondar(d.valor)
    const dataVenc = String(d.data_vencimento || '').slice(0, 10)
    if (valor <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(dataVenc) || dataVenc >= hoje) continue
    despesas.push({
      id: Number(d.id),
      descricao: String(d.descricao || 'Despesa'),
      categoria: d.categoria ? String(d.categoria) : null,
      valor,
      data_vencimento: dataVenc,
      dias_em_atraso: Math.max(1, diasEntreIso(dataVenc, hoje)),
      parcelado: Boolean(d.parcelado) || Number(d.total_parcelas || 0) > 1,
      parcela_atual: d.parcela_atual != null ? Number(d.parcela_atual) : null,
      total_parcelas: d.total_parcelas != null ? Number(d.total_parcelas) : null,
      data_pagamento_sugerida: dataPagamentoPadrao({ dataVencimento: dataVenc, hojeIso: hoje }),
    })
  }
  despesas.sort((a, b) => a.data_vencimento.localeCompare(b.data_vencimento) || a.id - b.id)

  const valorTotal = arredondar(
    faturas.reduce((s, f) => s + f.valor, 0) +
    despesas.reduce((s, d) => s + d.valor, 0),
  )

  return {
    hoje,
    total_itens: faturas.length + despesas.length,
    valor_total: valorTotal,
    faturas,
    despesas,
  }
}

/**
 * Consulta o banco para montar as pendências passadas do usuário (faturas
 * vencidas em `card_charges` + despesas/parcelas fora de cartão em `despesas`).
 */
export async function buscarPendenciasPassadas(
  db: D1Database,
  userId: number,
  agora: Date = new Date(),
): Promise<PendenciasPassadas> {
  const hoje = hojeBR(agora)
  // mesBR mantido explícito para deixar claro que toda a referência é Brasília.
  void mesBR(agora)

  const [faturasRes, despesasRes] = await db.batch([
    db.prepare(
      `SELECT cc.card_id AS cartao_id,
              COALESCE(NULLIF(ct.apelido, ''), ct.nome) AS cartao_nome,
              COALESCE(ct.cor, '#6EA8FE') AS cartao_cor,
              ct.dia_fechamento,
              ct.dia_vencimento,
              cc.billing_month AS mes,
              cc.billing_year AS ano,
              COALESCE(SUM(cc.valor), 0) AS valor,
              COUNT(*) AS qtd_lancamentos
       FROM card_charges cc
       JOIN cartoes ct ON ct.id = cc.card_id
       WHERE ct.user_id = ?
         AND ct.ativo = 1
         AND cc.status = 'pendente'
       GROUP BY cc.card_id, ct.apelido, ct.nome, ct.cor, ct.dia_fechamento, ct.dia_vencimento, cc.billing_month, cc.billing_year`
    ).bind(userId),
    db.prepare(
      `SELECT d.id, d.descricao, d.categoria, d.valor,
              COALESCE(d.vencimento, d.data) AS data_vencimento,
              d.parcelado, d.parcela_atual, d.numero_parcelas AS total_parcelas
       FROM despesas d
       WHERE d.user_id = ?
         AND d.status = 'pendente'
         AND ${filtroSemAporte('d')}
         AND COALESCE(d.meio_pagamento, '') != 'cartao_credito'
         AND d.cartao_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM card_charges cc WHERE cc.expense_id = d.id)
         AND COALESCE(d.vencimento, d.data) IS NOT NULL
         AND COALESCE(d.vencimento, d.data) < ?
       ORDER BY COALESCE(d.vencimento, d.data) ASC, d.id ASC
       LIMIT 50`
    ).bind(userId, hoje),
  ])

  return classificarPendenciasPassadas({
    faturasRaw: (faturasRes.results || []) as FaturaBruta[],
    despesasRaw: (despesasRes.results || []) as DespesaBruta[],
    hojeIso: hoje,
  })
}
