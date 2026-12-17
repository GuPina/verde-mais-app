import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

/**
 * Busca global (terminal-cmd.js): o índice `data-i` desenhado na tela precisa ser
 * o mesmo índice de `est.flat`. Antes, "Seus dados" vinha na ordem da API no flat
 * e na ordem dos grupos no DOM, e o clique abria o item errado.
 */
function carregar(itensApi: any[]) {
  const acoes: Record<string, (el: any, ev?: any) => void> = {}
  const lista = { innerHTML: '' }
  const ctx: any = {
    console, setTimeout, clearTimeout, Intl,
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      addEventListener() {},
      getElementById: (id: string) => (id === 'ds-cmd-list' ? lista : null),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    axios: async () => ({ data: { itens: itensApi } }),
  }
  ctx.window = ctx
  ctx.VMDS = { onAction: (m: any) => Object.assign(acoes, m) }
  vm.createContext(ctx)
  for (const f of ['terminal-nav.js', 'terminal-cmd.js']) {
    vm.runInContext(fs.readFileSync(path.join(process.cwd(), 'public/static', f), 'utf8'), ctx, { filename: f })
  }
  return { ctx, acoes, lista }
}

const item = (tipo: string, titulo: string, rota: string) => ({ id: 1, tipo, titulo, subtitulo: 's', valor: 10, data: '2026-01-02', status: 'x', rota })

describe('Busca global (front): alinhamento entre DOM e est.flat', () => {
  it('resultados mistos fora de ordem: cada data-i aponta para o mesmo item de est.flat', async () => {
    // A API devolve Cartão antes de Despesa; a tela agrupa Despesa primeiro.
    const { ctx, acoes, lista } = carregar([
      item('cartao', 'Nubank', '#cartoes'),
      item('meta', 'Viagem', '#metas'),
      item('despesa', 'Nubank fatura', '#despesas'),
      item('receita', 'Nubank cashback', '#receitas'),
    ])
    acoes['cmd-digitar']({ value: 'nubank' })
    await new Promise(r => setTimeout(r, 400))

    const flat = ctx.VMCmd._flat()
    const rotulos = [...lista.innerHTML.matchAll(/data-i="(\d+)">[\s\S]*?<strong>([^<]*)<\/strong>/g)]
      .map(m => ({ i: Number(m[1]), label: m[2] }))
    assert.ok(rotulos.length >= 4)
    for (const { i, label } of rotulos) assert.equal(flat[i].label, label, `data-i=${i} deveria ser "${label}"`)

    const dados = flat.filter((x: any) => x.tipo === 'dado')
    assert.deepEqual(JSON.parse(JSON.stringify(dados.map((x: any) => x.rota))), ['despesas', 'receitas', 'cartoes', 'metas'])
  })

  it('agruparDados segue a ordem fixa Despesa, Receita, Cartão, Meta, Contrato', () => {
    const { ctx } = carregar([])
    const g = ctx.VMCmd._agruparDados([
      { grupo: 'Contrato' }, { grupo: 'Cartão' }, { grupo: 'Despesa' }, { grupo: 'Meta' }, { grupo: 'Receita' },
    ])
    assert.deepEqual(JSON.parse(JSON.stringify(g.map((x: any) => x.g))), ['Despesa', 'Receita', 'Cartão', 'Meta', 'Contrato'])
  })
})
