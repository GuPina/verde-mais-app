import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizarTermoBusca,
  montarResultadoBusca,
  QUERIES_BUSCA,
  type GruposBusca,
} from '../src/routes/busca'
import { traduzir } from '../src/lib/d1-compat'

describe('GET /api/busca — normalização, segurança e relevância', () => {
  it('normaliza espaços, caracteres de controle e trunca em 80 caracteres', () => {
    assert.equal(normalizarTermoBusca('  mercado\t\nluz  '), 'mercado luz')
    assert.equal(normalizarTermoBusca('a'.repeat(120)).length, 80)
    assert.equal(normalizarTermoBusca(undefined), '')
  })

  it('todas as queries exigem user_id = ? e traduzem para Postgres válido', () => {
    for (const [nome, sql] of Object.entries(QUERIES_BUSCA)) {
      assert.match(sql, /WHERE user_id = \?/, `query ${nome} deve filtrar por user_id`)
      assert.match(sql, /LIMIT \d+/, `query ${nome} deve ter LIMIT explícito`)
      const pg = traduzir(sql)
      assert.match(pg, /\$1/, `query ${nome} deve usar parâmetros posicionais no Postgres`)
      assert.doesNotMatch(pg, /\?/, `query ${nome} não pode deixar ? solto após traduzir()`)
      assert.match(pg, /ILIKE/, `query ${nome} deve traduzir LIKE para ILIKE no Postgres`)
    }
  })

  it('ordena por relevância (match exato/prefixo antes de substring) e respeita o limite', () => {
    const grupos: GruposBusca = {
      despesas: [
        { id: 1, tipo: 'despesa', titulo: 'Compra supermercado', subtitulo: 'Alimentação · pago', valor: 250, data: '2026-12-10', status: 'pago', rota: '#despesas' },
        { id: 2, tipo: 'despesa', titulo: 'Mercado Livre', subtitulo: 'Compras · pendente', valor: 120, data: '2026-12-15', status: 'pendente', rota: '#despesas' },
      ],
      receitas: [],
      cartoes: [
        { id: 3, tipo: 'cartao', titulo: 'Mercado Pago', subtitulo: 'Visa', valor: 4000, data: null, status: 'ativo', rota: '#cartoes' },
      ],
      metas: [],
      recorrencias: [],
      financiamentos: [],
    }

    const r = montarResultadoBusca('mercado', grupos, 2)
    assert.equal(r.total, 3)
    assert.equal(r.itens.length, 2)
    assert.equal(r.itens[0].titulo, 'Mercado Pago')
    assert.equal(r.itens[1].titulo, 'Mercado Livre')
  })
})
