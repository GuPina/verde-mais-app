/**
 * VerdeMais — Fila Única de Próxima Ação Viável (4 Níveis)
 * ============================================================================
 * Unifica os critérios de urgência, confiança de dados, ações viáveis no mês
 * e objetivos de médio/longo prazo em uma única fila determinística e pura,
 * consumida tanto pelo Dashboard quanto pelo Diagnóstico 360°.
 *
 * Níveis fixos:
 *   0 — Urgente          (faturas/contas vencidas ou vencendo em <= 3 dias)
 *   1 — Confiança        (dados insuficientes, "Outros" > 15%, duplicatas)
 *   2 — Viável neste mês (custo <= sobra_mes_viavel; fraciona automaticamente)
 *   3 — No seu radar     (objetivos maiores que a sobra, com prazo em meses)
 */

export type NivelProximaAcao = 0 | 1 | 2 | 3

export type PillProximaAcao = 'neg' | 'warn' | 'ok' | 'info'

export interface AcaoProxima {
  id: string
  nivel: NivelProximaAcao
  rotulo_nivel: 'Urgente' | 'Confiança' | 'Viável neste mês' | 'No seu radar'
  pill: PillProximaAcao
  titulo: string
  descricao: string
  custo: number
  impacto_brl: number | null
  prazo_meses: number | null
  rota: string
  cta: string
  fracionada?: boolean
}

export interface EntradaProximaAcao {
  sobra_estimada: number
  pendencias_faturas_qtd: number
  pendencias_faturas_total: number
  pendencias_despesas_qtd: number
  pendencias_despesas_total: number
  vencendo_em_3_dias: Array<{
    id?: number | string
    descricao: string
    valor: number
    vencimento: string
  }>
  confianca_suficiente: boolean
  confianca_motivo?: string | null
  alerta_outros_ativo: boolean
  alerta_outros_pct: number
  alerta_outros_valor: number
  duplicatas_cartao?: number
  orcamentos_risco?: Array<{
    categoria: string
    limite: number
    gasto: number
    pct_usado: number
  }>
  assinaturas_fantasma_qtd?: number
  assinaturas_fantasma_mensal?: number
  reserva_atual: number
  despesa_mensal_media: number
  divida_mais_cara?: {
    id?: number | string
    descricao: string
    saldo_devedor: number
    taxa_juros_anual: number
    economia_juros_passo?: number | null
  } | null
  metas_ativas?: {
    count: number
    objetivo_total: number
    atual_total: number
  } | null
}

export interface FilaProximaAcao {
  sobra_mes_viavel: number
  destaque: AcaoProxima | null
  agora: AcaoProxima[]
  radar: AcaoProxima[]
  por_nivel: {
    0: AcaoProxima[]
    1: AcaoProxima[]
    2: AcaoProxima[]
    3: AcaoProxima[]
  }
  total_agora: number
  total_radar: number
}

const arred = (v: number) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

const brl = (v: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(arred(v))

/**
 * Fraciona um objetivo grande em um passo mensal executável dentro da sobra:
 * 30%–50% da sobra, arredondado para baixo em múltiplos de R$ 10, mínimo R$ 50
 * e nunca maior que `teto` nem maior que `sobra`.
 */
export function calcularPassoViavel(
  sobra: number,
  tetoObjetivo: number,
  fracao = 0.4,
): number {
  const s = arred(Math.max(0, sobra))
  const teto = arred(Math.max(0, tetoObjetivo))
  if (s < 50 || teto <= 0) return 0
  if (teto <= s) return teto
  const bruto = s * Math.min(Math.max(fracao, 0.3), 0.5)
  const arred10 = Math.floor(bruto / 10) * 10
  const passo = Math.max(50, arred10)
  return arred(Math.min(passo, s, teto))
}

export function montarFilaProximaAcao(entrada: EntradaProximaAcao): FilaProximaAcao {
  const sobraMesViavel = arred(Math.max(0, Number(entrada.sobra_estimada) || 0))
  const n0: AcaoProxima[] = []
  const n1: AcaoProxima[] = []
  const n2: AcaoProxima[] = []
  const n3: AcaoProxima[] = []

  // ── NÍVEL 0: Urgente (sempre entra — obrigação real de caixa/limite) ──────
  if (entrada.pendencias_faturas_qtd > 0 && entrada.pendencias_faturas_total > 0) {
    n0.push({
      id: 'urgente-faturas-vencidas',
      nivel: 0,
      rotulo_nivel: 'Urgente',
      pill: 'neg',
      titulo:
        entrada.pendencias_faturas_qtd === 1
          ? `Regularizar 1 fatura vencida (${brl(entrada.pendencias_faturas_total)})`
          : `Regularizar ${entrada.pendencias_faturas_qtd} faturas vencidas (${brl(entrada.pendencias_faturas_total)})`,
      descricao: 'Fatura em aberto de mês anterior trava seu limite disponível e distorce o saldo do mês.',
      custo: arred(entrada.pendencias_faturas_total),
      impacto_brl: arred(entrada.pendencias_faturas_total),
      prazo_meses: 0,
      rota: '#cartoes',
      cta: 'Ver faturas',
    })
  }

  if (entrada.pendencias_despesas_qtd > 0 && entrada.pendencias_despesas_total > 0) {
    n0.push({
      id: 'urgente-despesas-atrasadas',
      nivel: 0,
      rotulo_nivel: 'Urgente',
      pill: 'neg',
      titulo:
        entrada.pendencias_despesas_qtd === 1
          ? `Quitar 1 conta atrasada (${brl(entrada.pendencias_despesas_total)})`
          : `Quitar ${entrada.pendencias_despesas_qtd} contas atrasadas (${brl(entrada.pendencias_despesas_total)})`,
      descricao: 'Dê baixa ou ajuste o vencimento das despesas pendentes de datas anteriores.',
      custo: arred(entrada.pendencias_despesas_total),
      impacto_brl: arred(entrada.pendencias_despesas_total),
      prazo_meses: 0,
      rota: '#despesas',
      cta: 'Ver atrasadas',
    })
  }

  for (const v of (entrada.vencendo_em_3_dias || []).slice(0, 2)) {
    const val = arred(v.valor)
    if (val <= 0) continue
    n0.push({
      id: `urgente-vence-${v.id ?? v.vencimento}-${v.descricao.slice(0, 16)}`,
      nivel: 0,
      rotulo_nivel: 'Urgente',
      pill: 'neg',
      titulo: `Pagar ${v.descricao} (${brl(val)})`,
      descricao: `Vence em ${v.vencimento.split('-').reverse().join('/')}. Evite juros por atraso.`,
      custo: val,
      impacto_brl: val,
      prazo_meses: 0,
      rota: '#despesas',
      cta: 'Abrir despesas',
    })
  }

  // ── NÍVEL 1: Confiança (sempre entra — custo R$ 0; arruma a base) ─────────
  if (entrada.confianca_suficiente === false) {
    n1.push({
      id: 'confianca-base-dados',
      nivel: 1,
      rotulo_nivel: 'Confiança',
      pill: 'warn',
      titulo: 'Completar seus dados para destravar o Diagnóstico 360°',
      descricao:
        entrada.confianca_motivo ||
        'Algumas informações ainda estão incompletas. Completar a base evita recomendações distorcidas.',
      custo: 0,
      impacto_brl: null,
      prazo_meses: 0,
      rota: '#diagnostico',
      cta: 'Ver o que falta',
    })
  }

  if (entrada.alerta_outros_ativo && entrada.alerta_outros_pct > 15) {
    n1.push({
      id: 'confianca-outros',
      nivel: 1,
      rotulo_nivel: 'Confiança',
      pill: 'warn',
      titulo: `Classificar ${Math.round(entrada.alerta_outros_pct)}% dos gastos em "Outros" (${brl(entrada.alerta_outros_valor)})`,
      descricao: 'Custo zero: tirar lançamentos de "Outros" deixa seu orçamento e projeção precisos.',
      custo: 0,
      impacto_brl: arred(entrada.alerta_outros_valor),
      prazo_meses: 0,
      rota: '#organizador',
      cta: 'Organizar agora',
    })
  }

  if ((entrada.duplicatas_cartao || 0) > 0) {
    n1.push({
      id: 'confianca-duplicatas-cartao',
      nivel: 1,
      rotulo_nivel: 'Confiança',
      pill: 'warn',
      titulo: `Conferir ${entrada.duplicatas_cartao} possível(is) duplicata(s) no cartão`,
      descricao: 'Custo zero: reparar faturas evita contagem em dobro no limite e nas projeções.',
      custo: 0,
      impacto_brl: null,
      prazo_meses: 0,
      rota: '#cartoes',
      cta: 'Conferir faturas',
    })
  }

  // ── NÍVEL 2: Viável neste mês (SEMPRE custo <= sobra_mes_viavel) ──────────
  for (const orc of (entrada.orcamentos_risco || []).slice(0, 2)) {
    n2.push({
      id: `viavel-orcamento-${orc.categoria.toLowerCase()}`,
      nivel: 2,
      rotulo_nivel: 'Viável neste mês',
      pill: 'ok',
      titulo: `Frear gastos em ${orc.categoria} (${Math.round(orc.pct_usado)}% do limite usado)`,
      descricao: `Custo R$ 0: você já usou ${brl(orc.gasto)} de ${brl(orc.limite)} antes do fim do mês.`,
      custo: 0,
      impacto_brl: arred(Math.max(0, orc.limite - orc.gasto)),
      prazo_meses: 0,
      rota: '#orcamentos',
      cta: 'Revisar orçamento',
    })
  }

  if ((entrada.assinaturas_fantasma_qtd || 0) > 0) {
    const mensal = arred(entrada.assinaturas_fantasma_mensal || 0)
    n2.push({
      id: 'viavel-assinaturas-fantasma',
      nivel: 2,
      rotulo_nivel: 'Viável neste mês',
      pill: 'ok',
      titulo: `Revisar ${entrada.assinaturas_fantasma_qtd} assinatura(s) pouco usada(s)`,
      descricao:
        mensal > 0
          ? `Custo R$ 0: pode liberar até ${brl(mensal)}/mês para suas metas.`
          : 'Custo R$ 0: cancelar serviços esquecidos aumenta sua sobra mensal.',
      custo: 0,
      impacto_brl: mensal > 0 ? mensal : null,
      prazo_meses: 0,
      rota: '#assinaturas-fantasma',
      cta: 'Revisar assinaturas',
    })
  }

  // Ações com desembolso no Nível 2 (só entram se sobra >= 50 e custo <= sobra)
  const divida = entrada.divida_mais_cara
  if (divida && divida.saldo_devedor > 0 && divida.taxa_juros_anual > 12 && sobraMesViavel >= 50) {
    const passo = calcularPassoViavel(sobraMesViavel, divida.saldo_devedor, 0.4)
    if (passo > 0 && passo <= sobraMesViavel) {
      const fracionada = passo < divida.saldo_devedor
      const eco = divida.economia_juros_passo && divida.economia_juros_passo > 0 ? arred(divida.economia_juros_passo) : null
      n2.push({
        id: `viavel-amortizar-${divida.id ?? 'divida'}`,
        nivel: 2,
        rotulo_nivel: 'Viável neste mês',
        pill: 'ok',
        titulo: `Amortizar ${brl(passo)} em ${divida.descricao} este mês`,
        descricao: eco
          ? `Cabe na sua sobra de ${brl(sobraMesViavel)} e economiza cerca de ${brl(eco)} em juros futuros.`
          : `Cabe na sua sobra de ${brl(sobraMesViavel)} e abate juros de ${divida.taxa_juros_anual.toFixed(1)}% a.a.`,
        custo: passo,
        impacto_brl: eco ?? passo,
        prazo_meses: 1,
        rota: '#amortizacao',
        cta: 'Simular amortização',
        fracionada,
      })
    }
  }

  const metaReserva3m = arred(Math.max(0, entrada.despesa_mensal_media) * 3)
  const faltaReserva3m = arred(Math.max(0, metaReserva3m - Math.max(0, entrada.reserva_atual)))
  if (faltaReserva3m > 0 && sobraMesViavel >= 50) {
    const passo = calcularPassoViavel(sobraMesViavel, faltaReserva3m, 0.4)
    if (passo > 0 && passo <= sobraMesViavel) {
      const fracionada = passo < faltaReserva3m
      n2.push({
        id: 'viavel-reserva-emergencia',
        nivel: 2,
        rotulo_nivel: 'Viável neste mês',
        pill: 'ok',
        titulo: `Separar ${brl(passo)} para a reserva de emergência`,
        descricao: `Cabe na sua sobra de ${brl(sobraMesViavel)} e aproxima sua reserva do mínimo de 3 meses (${brl(metaReserva3m)}).`,
        custo: passo,
        impacto_brl: passo,
        prazo_meses: 1,
        rota: '#reserva',
        cta: 'Aportar na reserva',
        fracionada,
      })
    }
  }

  const metas = entrada.metas_ativas
  const faltaMetas = metas ? arred(Math.max(0, metas.objetivo_total - metas.atual_total)) : 0
  if (metas && metas.count > 0 && faltaMetas > 0 && sobraMesViavel >= 50) {
    const passo = calcularPassoViavel(sobraMesViavel, faltaMetas, 0.35)
    if (passo > 0 && passo <= sobraMesViavel) {
      const fracionada = passo < faltaMetas
      n2.push({
        id: 'viavel-meta-ativa',
        nivel: 2,
        rotulo_nivel: 'Viável neste mês',
        pill: 'ok',
        titulo: `Aportar ${brl(passo)} nas suas metas ativas`,
        descricao: `Cabe na sua sobra de ${brl(sobraMesViavel)} sem comprometer as contas do mês.`,
        custo: passo,
        impacto_brl: passo,
        prazo_meses: 1,
        rota: '#metas',
        cta: 'Ver metas',
        fracionada,
      })
    }
  }

  // ── NÍVEL 3: No seu radar (médio/longo prazo — NUNCA compete com Nível 2) ──
  if (divida && divida.saldo_devedor > sobraMesViavel && divida.saldo_devedor > 0) {
    const saldo = arred(divida.saldo_devedor)
    const prazo = sobraMesViavel > 0 ? Math.ceil(saldo / sobraMesViavel) : null
    const temPassoDivida = n2.some((a) => a.id.startsWith('viavel-amortizar-'))
    n3.push({
      id: `radar-quitar-${divida.id ?? 'divida'}`,
      nivel: 3,
      rotulo_nivel: 'No seu radar',
      pill: 'info',
      titulo: `Quitar saldo total de ${divida.descricao} (${brl(saldo)})`,
      descricao: prazo
        ? temPassoDivida
          ? `No ritmo atual de ${brl(sobraMesViavel)}/mês, alvo estimado em ${prazo} meses — avance pelos passos mensais acima.`
          : `No ritmo atual de ${brl(sobraMesViavel)}/mês, alvo estimado em ${prazo} meses.`
        : 'Objetivo de longo prazo. Primeiro libere sobra mensal para criar ritmo de amortização.',
      custo: saldo,
      impacto_brl: saldo,
      prazo_meses: prazo,
      rota: '#amortizacao',
      cta: 'Planejar quitação',
    })
  }

  const metaReserva6m = arred(Math.max(0, entrada.despesa_mensal_media) * 6)
  const faltaReserva6m = arred(Math.max(0, metaReserva6m - Math.max(0, entrada.reserva_atual)))
  if (faltaReserva6m > sobraMesViavel && faltaReserva6m > 0) {
    const prazo = sobraMesViavel > 0 ? Math.ceil(faltaReserva6m / sobraMesViavel) : null
    n3.push({
      id: 'radar-reserva-6m',
      nivel: 3,
      rotulo_nivel: 'No seu radar',
      pill: 'info',
      titulo: `Completar reserva de 6 meses (faltam ${brl(faltaReserva6m)})`,
      descricao: prazo
        ? `No ritmo atual de ${brl(sobraMesViavel)}/mês, alvo estimado em ${prazo} meses.`
        : 'Objetivo de médio/longo prazo: 6 meses de gastos guardados em liquidez diária.',
      custo: faltaReserva6m,
      impacto_brl: faltaReserva6m,
      prazo_meses: prazo,
      rota: '#reserva',
      cta: 'Ver reserva',
    })
  }

  if (metas && metas.count > 0 && faltaMetas > sobraMesViavel && faltaMetas > 0) {
    const prazo = sobraMesViavel > 0 ? Math.ceil(faltaMetas / sobraMesViavel) : null
    n3.push({
      id: 'radar-metas-longo-prazo',
      nivel: 3,
      rotulo_nivel: 'No seu radar',
      pill: 'info',
      titulo: `Concluir metas cadastradas (faltam ${brl(faltaMetas)})`,
      descricao: prazo
        ? `No ritmo atual de ${brl(sobraMesViavel)}/mês, alvo estimado em ${prazo} meses.`
        : 'Acompanhe o progresso e direcione sobras mensais conforme forem surgindo.',
      custo: faltaMetas,
      impacto_brl: faltaMetas,
      prazo_meses: prazo,
      rota: '#metas',
      cta: 'Abrir metas',
    })
  }

  const agora = [...n0, ...n1, ...n2]

  return {
    sobra_mes_viavel: sobraMesViavel,
    destaque: agora[0] ?? null,
    agora,
    radar: n3,
    por_nivel: { 0: n0, 1: n1, 2: n2, 3: n3 },
    total_agora: agora.length,
    total_radar: n3.length,
  }
}
