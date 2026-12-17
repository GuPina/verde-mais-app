import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { hojeBR } from '../src/lib/hoje'
import {
  classificarPendenciasPassadas,
  dataPagamentoPadrao,
  statusDaFatura,
  validarDataPagamentoNaoFutura,
} from '../src/lib/pendencias-passadas'
import pendenciasPassadasRoutes from '../src/routes/pendencias-passadas'

describe('statusDaFatura (100% Brasília)', () => {
  it('retorna "vencida" quando há saldo pendente e vencimento < hoje', () => {
    const status = statusDaFatura({
      mes: 11,
      ano: 2026,
      totalPendente: 1840,
      qtdLancamentos: 5,
      dataVencimento: '2026-11-12',
      diaFechamento: 5,
      hojeIso: '2026-12-16',
    })
    assert.equal(status, 'vencida')
  })

  it('não marca como vencida no próprio dia do vencimento (ainda está fechada)', () => {
    const status = statusDaFatura({
      mes: 12,
      ano: 2026,
      totalPendente: 500,
      qtdLancamentos: 2,
      dataVencimento: '2026-12-16',
      diaFechamento: 10,
      hojeIso: '2026-12-16',
    })
    assert.equal(status, 'fechada')
  })

  it('retorna "paga" quando pendente é zero e existem lançamentos', () => {
    const status = statusDaFatura({
      mes: 11,
      ano: 2026,
      totalPendente: 0,
      qtdLancamentos: 4,
      dataVencimento: '2026-11-12',
      diaFechamento: 5,
      hojeIso: '2026-12-16',
    })
    assert.equal(status, 'paga')
  })

  it('retorna "aberta" antes do fechamento e "futura" para meses seguintes', () => {
    assert.equal(
      statusDaFatura({
        mes: 12,
        ano: 2026,
        totalPendente: 200,
        qtdLancamentos: 1,
        dataVencimento: '2027-01-05',
        diaFechamento: 25,
        hojeIso: '2026-12-16',
      }),
      'aberta',
    )
    assert.equal(
      statusDaFatura({
        mes: 1,
        ano: 2027,
        totalPendente: 200,
        qtdLancamentos: 1,
        dataVencimento: '2027-02-05',
        diaFechamento: 25,
        hojeIso: '2026-12-16',
      }),
      'futura',
    )
  })

  it('faz clamp de dia de fechamento 31 em fevereiro', () => {
    assert.equal(
      statusDaFatura({
        mes: 2,
        ano: 2026,
        totalPendente: 100,
        qtdLancamentos: 1,
        dataVencimento: '2026-03-10',
        diaFechamento: 31,
        hojeIso: '2026-02-28',
      }),
      'aberta',
    )
  })
})

describe('dataPagamentoPadrao (política anti-distorção de competência)', () => {
  it('usa o vencimento original quando venceu em mês anterior', () => {
    assert.equal(
      dataPagamentoPadrao({ dataVencimento: '2026-11-12', hojeIso: '2026-12-16' }),
      '2026-11-12',
    )
  })

  it('usa hojeBR quando venceu no mês atual ou futuro', () => {
    assert.equal(
      dataPagamentoPadrao({ dataVencimento: '2026-12-05', hojeIso: '2026-12-16' }),
      '2026-12-16',
    )
    assert.equal(
      dataPagamentoPadrao({ dataVencimento: '2027-01-10', hojeIso: '2026-12-16' }),
      '2026-12-16',
    )
  })
})

describe('classificarPendenciasPassadas', () => {
  it('respeita fuso de Brasília (22h30 BRT = dia seguinte em UTC) sem acusar vencido antes da hora', () => {
    // 2026-12-16 22:30 BRT = 2026-12-17 01:30 UTC
    const agora = new Date('2026-12-17T01:30:00Z')
    const hoje = hojeBR(agora)
    assert.equal(hoje, '2026-12-16')

    const res = classificarPendenciasPassadas({
      hojeIso: hoje,
      faturasRaw: [
        {
          cartao_id: 1,
          cartao_nome: 'Nubank',
          dia_fechamento: 9,
          dia_vencimento: 16,
          mes: 12,
          ano: 2026,
          valor: 900,
          qtd_lancamentos: 3,
        },
      ],
      despesasRaw: [
        {
          id: 10,
          descricao: 'Aluguel',
          valor: 1500,
          data_vencimento: '2026-12-16',
        },
      ],
    })
    assert.equal(res.total_itens, 0)
    assert.equal(res.valor_total, 0)
  })

  it('não duplica despesas de cartão de crédito e ordena da mais antiga para a mais recente', () => {
    const res = classificarPendenciasPassadas({
      hojeIso: '2026-12-16',
      faturasRaw: [
        {
          cartao_id: 4,
          cartao_nome: 'Santander',
          dia_fechamento: 5,
          dia_vencimento: 12,
          mes: 11,
          ano: 2026,
          valor: 1840,
          qtd_lancamentos: 8,
        },
        {
          cartao_id: 4,
          cartao_nome: 'Santander',
          dia_fechamento: 5,
          dia_vencimento: 12,
          mes: 10,
          ano: 2026,
          valor: 500,
          qtd_lancamentos: 2,
        },
      ],
      despesasRaw: [
        {
          id: 812,
          descricao: 'Internet Fibra',
          valor: 175,
          data_vencimento: '2026-11-20',
        },
        {
          id: 813,
          descricao: 'Compra no Santander (espelho de cartão)',
          valor: 1840,
          data_vencimento: '2026-11-12',
          meio_pagamento: 'cartao_credito',
        },
        {
          id: 814,
          descricao: 'Parcela vinculada a card_charges',
          valor: 250,
          data_vencimento: '2026-11-10',
          tem_card_charge: true,
        },
        {
          id: 819,
          descricao: 'Condomínio',
          valor: 175,
          data_vencimento: '2026-11-25',
        },
      ],
    })

    assert.equal(res.faturas.length, 2)
    assert.equal(res.despesas.length, 2)
    assert.equal(res.total_itens, 4)
    assert.equal(res.valor_total, 2690)
    assert.equal(res.faturas[0].data_vencimento, '2026-10-12')
    assert.equal(res.faturas[1].data_vencimento, '2026-11-12')
    assert.equal(res.faturas[1].data_pagamento_sugerida, '2026-11-12')
    assert.equal(res.despesas[0].id, 812)
    assert.equal(res.despesas[0].data_pagamento_sugerida, '2026-11-20')
  })
})

describe('validarDataPagamentoNaoFutura (trava server-side Brasília)', () => {
  it('rejeita data futura e aceita hoje ou passado no calendário de Brasília', () => {
    const hoje = '2026-12-17'
    const futura = validarDataPagamentoNaoFutura('2026-12-18', hoje)
    assert.equal(futura.ok, false)
    if (!futura.ok) assert.match(futura.error, /futuro/i)

    assert.deepEqual(validarDataPagamentoNaoFutura('2026-12-17', hoje), { ok: true, data: '2026-12-17' })
    assert.deepEqual(validarDataPagamentoNaoFutura('2026-11-10', hoje), { ok: true, data: '2026-11-10' })

    const invalida = validarDataPagamentoNaoFutura('17/12/2026', hoje)
    assert.equal(invalida.ok, false)
  })

  it('usa hojeBR() por padrão quando hojeIso não é informado', () => {
    const hoje = hojeBR()
    assert.deepEqual(validarDataPagamentoNaoFutura(hoje), { ok: true, data: hoje })
    assert.equal(validarDataPagamentoNaoFutura('2999-12-31').ok, false)
  })
})

describe('GET /api/pendencias-passadas e modais Terminal de Cartões', () => {
  it('GET /api/pendencias-passadas bloqueia acesso sem autenticação (HTTP 401)', async () => {
    const res = await pendenciasPassadasRoutes.request('/', { method: 'GET' }, { DB: {} as any })
    assert.equal(res.status, 401)
  })

  it('terminal-cartoes-modais.js não usa handlers inline nem JSON.stringify em HTML', () => {
    const src = readFileSync(resolve(process.cwd(), 'public/static/terminal-cartoes-modais.js'), 'utf8')
    assert.doesNotMatch(src, /\bon(click|change|input|submit)\s*=/i)
    assert.doesNotMatch(src, /JSON\.stringify\s*\(/)
    assert.match(src, /window\.VMTerminalCartoesModais\s*=/)
    assert.match(src, /PATCH.*\/limite/)
  })
})
