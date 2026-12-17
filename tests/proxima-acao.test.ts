import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  calcularPassoViavel,
  montarFilaProximaAcao,
  type EntradaProximaAcao,
} from '../src/lib/proxima-acao'

function entradaBase(over: Partial<EntradaProximaAcao> = {}): EntradaProximaAcao {
  return {
    sobra_estimada: 0,
    pendencias_faturas_qtd: 0,
    pendencias_faturas_total: 0,
    pendencias_despesas_qtd: 0,
    pendencias_despesas_total: 0,
    vencendo_em_3_dias: [],
    confianca_suficiente: true,
    alerta_outros_ativo: false,
    alerta_outros_pct: 0,
    alerta_outros_valor: 0,
    duplicatas_cartao: 0,
    orcamentos_risco: [],
    assinaturas_fantasma_qtd: 0,
    assinaturas_fantasma_mensal: 0,
    reserva_atual: 30000,
    despesa_mensal_media: 3000,
    divida_mais_cara: null,
    metas_ativas: null,
    ...over,
  }
}

describe('Fila Única de Próxima Ação Viável (4 níveis)', () => {
  it('Nível 0 (Urgente): prioriza faturas vencidas, contas atrasadas e vencimentos <= 3 dias sobre os demais níveis', () => {
    const fila = montarFilaProximaAcao(
      entradaBase({
        sobra_estimada: 1000,
        pendencias_faturas_qtd: 1,
        pendencias_faturas_total: 1200,
        pendencias_despesas_qtd: 2,
        pendencias_despesas_total: 450,
        vencendo_em_3_dias: [{ id: 10, descricao: 'Energia', valor: 180, vencimento: '2026-12-19' }],
        confianca_suficiente: false,
        reserva_atual: 0,
      }),
    )

    assert.equal(fila.por_nivel[0].length, 3)
    assert.equal(fila.destaque?.nivel, 0)
    assert.equal(fila.destaque?.id, 'urgente-faturas-vencidas')
    assert.equal(fila.destaque?.pill, 'neg')
  })

  it('Nível 1 (Confiança): assume destaque com custo R$ 0 quando não há urgências', () => {
    const fila = montarFilaProximaAcao(
      entradaBase({
        sobra_estimada: 800,
        confianca_suficiente: false,
        confianca_motivo: 'Faltam receitas cadastradas.',
        alerta_outros_ativo: true,
        alerta_outros_pct: 22,
        alerta_outros_valor: 900,
        duplicatas_cartao: 2,
        reserva_atual: 0,
      }),
    )

    assert.equal(fila.por_nivel[0].length, 0)
    assert.equal(fila.por_nivel[1].length, 3)
    assert.equal(fila.destaque?.nivel, 1)
    assert.equal(fila.destaque?.custo, 0)
    assert.equal(fila.destaque?.pill, 'warn')
  })

  it('Nível 2 (Viável neste mês): respeita estritamente custo <= sobra_mes_viavel e fraciona objetivo grande', () => {
    const fila = montarFilaProximaAcao(
      entradaBase({
        sobra_estimada: 200,
        reserva_atual: 0,
        despesa_mensal_media: 3000,
        divida_mais_cara: {
          id: 7,
          descricao: 'Empréstimo Banco X',
          saldo_devedor: 18000,
          taxa_juros_anual: 28,
          economia_juros_passo: 410,
        },
      }),
    )

    assert.equal(fila.sobra_mes_viavel, 200)
    assert.equal(fila.destaque?.nivel, 2)
    assert.equal(fila.destaque?.pill, 'ok')
    assert.ok(fila.por_nivel[2].length >= 2)
    for (const acao of fila.por_nivel[2]) {
      assert.ok(
        acao.custo <= fila.sobra_mes_viavel,
        `ação "${acao.titulo}" tem custo ${acao.custo} maior que sobra ${fila.sobra_mes_viavel}`,
      )
    }
    assert.equal(fila.destaque?.custo, 80)
    assert.equal(fila.destaque?.fracionada, true)
  })

  it('Nível 2 com sobra zerada ou negativa: não sugere desembolso, apenas ações de custo R$ 0', () => {
    const fila = montarFilaProximaAcao(
      entradaBase({
        sobra_estimada: -150,
        reserva_atual: 0,
        assinaturas_fantasma_qtd: 2,
        assinaturas_fantasma_mensal: 89.9,
        orcamentos_risco: [{ categoria: 'Lazer', limite: 500, gasto: 460, pct_usado: 92 }],
      }),
    )

    assert.equal(fila.sobra_mes_viavel, 0)
    assert.equal(fila.por_nivel[2].length, 2)
    for (const acao of fila.por_nivel[2]) {
      assert.equal(acao.custo, 0)
    }
  })

  it('Nível 3 (No seu radar): nunca compete com o Nível 2 e calcula prazo honesto em meses', () => {
    const fila = montarFilaProximaAcao(
      entradaBase({
        sobra_estimada: 200,
        reserva_atual: 0,
        despesa_mensal_media: 3000, // 6m = 18.000 -> 90 meses
        divida_mais_cara: {
          id: 9,
          descricao: 'Financiamento Auto',
          saldo_devedor: 18000,
          taxa_juros_anual: 18,
        },
        metas_ativas: { count: 1, objetivo_total: 10000, atual_total: 1000 }, // falta 9.000 -> 45 meses
      }),
    )

    assert.equal(fila.radar.length, 3)
    assert.ok(fila.agora.every((a) => a.nivel !== 3), 'Nível 3 não deve entrar na lista agora')
    const quitar = fila.radar.find((a) => a.id === 'radar-quitar-9')
    const reserva6m = fila.radar.find((a) => a.id === 'radar-reserva-6m')
    const metas = fila.radar.find((a) => a.id === 'radar-metas-longo-prazo')
    assert.equal(quitar?.prazo_meses, 90)
    assert.equal(reserva6m?.prazo_meses, 90)
    assert.equal(metas?.prazo_meses, 45)
  })

  it('Estado tudo em dia: destaque null quando não há itens nos Níveis 0–2', () => {
    const fila = montarFilaProximaAcao(entradaBase({ sobra_estimada: 500 }))
    assert.equal(fila.destaque, null)
    assert.equal(fila.total_agora, 0)
    assert.equal(fila.total_radar, 0)
  })

  it('calcularPassoViavel respeita mínimo R$ 50, teto do objetivo e sobra disponível', () => {
    assert.equal(calcularPassoViavel(40, 1000), 0)
    assert.equal(calcularPassoViavel(100, 1000, 0.4), 50)
    assert.equal(calcularPassoViavel(500, 120, 0.4), 120)
    assert.equal(calcularPassoViavel(500, 5000, 0.4), 200)
  })

  it('blinda valores NaN/Infinity sem produzir NaN nem Infinity na saída', () => {
    const fila = montarFilaProximaAcao(
      entradaBase({
        sobra_estimada: Infinity,
        reserva_atual: NaN,
        despesa_mensal_media: Infinity,
        divida_mais_cara: {
          id: 5,
          descricao: 'Financiamento Caixa',
          saldo_devedor: 50000,
          taxa_juros_anual: 9,
        },
      }),
    )
    assert.equal(fila.sobra_mes_viavel, 0)
    assert.ok(Number.isFinite(fila.sobra_mes_viavel))
    const radar = fila.radar.find((a) => a.id === 'radar-quitar-5')
    assert.ok(radar)
    assert.doesNotMatch(radar!.descricao, /passos mensais acima/)
  })
})
