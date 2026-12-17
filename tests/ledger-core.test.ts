import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

/**
 * Despesas e Receitas no Terminal (Frente 2, Rodada 4).
 * Os módulos de front rodam num contexto `node:vm` com DOM e API de mentira:
 * o que se confere aqui é a lógica (atrasada, CSV, filtros enviados ao backend,
 * lote em blocos de 200, data de pagamento) e que nenhum texto de usuário vira
 * HTML solto nem manipulador inline.
 */
const HOJE = '2026-05-15'
const limpo = (v: any) => JSON.parse(JSON.stringify(v))
const tick = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }

type Chamada = { method: string, url: string, data?: any }

function criar(responder: (c: Chamada) => any, arquivos = ['terminal-ledger-core.js', 'terminal-despesas.js', 'terminal-receitas.js']) {
  const acoes: Record<string, (el: any, ev?: any) => any> = {}
  const elementos = new Map<string, any>()
  const el = (id: string) => {
    if (!elementos.has(id)) {
      elementos.set(id, {
        id, innerHTML: '', value: '', hidden: false, disabled: false, dataset: {}, checked: false, indeterminate: false,
        classList: { add() {}, remove() {}, toggle() {} },
        insertAdjacentHTML(_p: string, html: string) { this.innerHTML += html },
        querySelectorAll: () => [], querySelector: () => null, focus() {},
      })
    }
    return elementos.get(id)
  }
  const chamadas: Chamada[] = []
  const toasts: Array<{ msg: string, tipo?: string }> = []
  const modais: string[] = []
  const modalDespesa: any[] = []
  const modalReceita: any[] = []
  const confirmacoes: string[] = []
  let respostaConfirm = true
  const baixados: Array<{ nome: string, conteudo: string }> = []

  const VM: any = {
    api: async (method: string, url: string, data?: any) => {
      const c = { method, url, data }
      chamadas.push(c)
      return responder(c)
    },
    toast: (msg: string, tipo?: string) => toasts.push({ msg, tipo }),
    showModal: (html: string) => modais.push(html),
    closeModal: () => { modais.push('<fechado>') },
    vmConfirm: async (msg: string) => { confirmacoes.push(msg); return respostaConfirm },
    modalDespesa: (d?: any) => modalDespesa.push(d),
    modalReceita: (r?: any) => modalReceita.push(r),
    modalHigienizarOutros: () => modais.push('<higienizar>'),
    _anosOpcoes: (a: string) => `<option value="${a}" selected>${a}</option>`,
    _CATS_DESPESA: ['Moradia', 'Outros'],
    _bannerJuros: () => {}, _avisoOrganizador: () => {},
    pageDespesas: () => {}, pageReceitas: () => {},
  }
  const ctx: any = {
    console, setTimeout, clearTimeout, Intl, URLSearchParams, Blob: class { constructor(public p: any[]) {} },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    localStorage: { _m: new Map<string, string>(), getItem(k: string) { return this._m.get(k) ?? null }, setItem(k: string, v: string) { this._m.set(k, v) }, removeItem(k: string) { this._m.delete(k) } },
    document: {
      body: { classList: { add() {} }, appendChild() {} },
      getElementById: (id: string) => el(id),
      querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ click() {}, remove() {}, set href(_v: string) {}, set download(v: string) { (ctx.__nome = v) } }),
    },
  }
  ctx.window = ctx
  ctx.VM = VM
  ctx.VMDS = { onAction: (m: any) => Object.assign(acoes, m) }
  ctx.VMPendencias = {
    hojeISO: () => HOJE, sugeridaParaDespesa: () => '', invalidar() {}, carregar: async () => {}, pintarDespesas() {},
  }
  vm.createContext(ctx)
  for (const f of arquivos) vm.runInContext(fs.readFileSync(path.join(process.cwd(), 'public/static', f), 'utf8'), ctx, { filename: f })
  // captura o CSV sem depender do navegador
  if (ctx.VMLedger) ctx.VMLedger.baixarCSV = (nome: string, conteudo: string) => { baixados.push({ nome, conteudo }) }
  return { ctx, VM, acoes, el, chamadas, toasts, modais, modalDespesa, modalReceita, confirmacoes, baixados, recusar: () => { respostaConfirm = false } }
}

const SEM_HANDLER = /\son(click|change|input|submit|error|load)\s*=/i

describe('Núcleo do ledger: funções puras', () => {
  const { ctx } = criar(() => ({}), ['terminal-ledger-core.js'])
  const L = ctx.VMLedger

  it('atrasada: só pendente com dia limite anterior a hoje; vencimento manda sobre a data', () => {
    assert.equal(L.ehAtrasada({ status: 'pendente', vencimento: '2026-05-14', data: '2026-06-01' }, HOJE), true)
    assert.equal(L.ehAtrasada({ status: 'pendente', vencimento: null, data: '2026-05-01' }, HOJE), true)
    assert.equal(L.ehAtrasada({ status: 'pendente', vencimento: '2026-05-15' }, HOJE), false, 'vence hoje ainda não está atrasada')
    assert.equal(L.ehAtrasada({ status: 'pago', vencimento: '2026-01-01' }, HOJE), false)
    assert.equal(L.ehAtrasada({ status: 'cancelado', data: '2026-01-01' }, HOJE), false)
    assert.equal(L.diasAtraso({ status: 'pendente', vencimento: '2026-05-10' }, HOJE), 5)
    assert.equal(L.diasAtraso({ status: 'pendente', vencimento: '2026-06-10' }, HOJE), 0)
  })

  it('CSV: BOM, separador ;, aspas dobradas, número em pt-BR e proteção contra fórmula', () => {
    assert.equal(L.csvCell(12.5), '12,50')
    assert.equal(L.csvCell('=1+1'), "'=1+1")
    assert.equal(L.csvCell('+55 11'), "'+55 11")
    assert.equal(L.csvCell('@soma'), "'@soma")
    assert.equal(L.csvCell('a;b'), '"a;b"')
    assert.equal(L.csvCell('diz "oi"'), '"diz ""oi"""')
    assert.equal(L.csvCell(null), '')
    const csv = L.montarCSV(['ID', 'Descrição'], [['1', 'Mercado; feira'], ['2', '=HYPERLINK("x")']])
    assert.ok(csv.startsWith('\uFEFFID;Descrição\n'))
    assert.ok(csv.includes('1;"Mercado; feira"'))
    assert.ok(csv.includes('2;"\'=HYPERLINK(""x"")"'))
  })

  it('agrupa por categoria, limita a 8 fatias e junta o resto em "Outras"', () => {
    const lista = [{ categoria: 'A', valor: 10 }, { categoria: 'B', valor: 30 }, { categoria: 'A', valor: 5.5 }, { valor: 1 }]
    assert.deepEqual(limpo(L.porCategoria(lista)), [
      { categoria: 'B', total: 30, qtd: 1 }, { categoria: 'A', total: 15.5, qtd: 2 }, { categoria: 'Outros', total: 1, qtd: 1 },
    ])
    const dez = Array.from({ length: 10 }, (_, i) => ({ categoria: `C${i}`, total: 100 - i, qtd: 1 }))
    const f = L.topFatias(dez, 8)
    assert.equal(f.length, 9)
    assert.equal(f[8].categoria, 'Outras')
    assert.equal(f[8].total, 92 + 91)
    assert.equal(f[8].agregada, true)
  })

  it('paginação, seleção e lotes de 200', () => {
    const itens = Array.from({ length: 60 }, (_, i) => i + 1)
    const p = L.paginar(itens, 3, 25)
    assert.equal(p.paginas, 3)
    assert.equal(p.itens.length, 10)
    assert.equal(L.paginar(itens, 99, 25).pagina, 3, 'página fora do limite volta para a última')
    const sel = new Set<string>()
    L.alternarSel(sel, 5, true)
    L.selecionarTodos(sel, [1, 2, 3], true)
    assert.equal(L.estadoSel(sel, [1, 2, 3]), 'todos')
    assert.equal(L.estadoSel(sel, [3, 4]), 'alguns')
    assert.equal(L.estadoSel(sel, [9]), 'nenhum')
    L.selecionarTodos(sel, [1, 2, 3], false)
    assert.deepEqual([...sel], ['5'])
    assert.deepEqual(limpo(L.blocos(Array.from({ length: 450 }, (_, i) => i), 200).map((b: any[]) => b.length)), [200, 200, 50])
  })

  it('HTML: texto do usuário é escapado e não há manipulador inline', () => {
    const mau = '<img src=x onerror=alert(1)>'
    const fatias = L.topFatias([{ categoria: mau, total: 50, qtd: 1 }, { categoria: 'Ok', total: 25, qtd: 1 }])
    const html = [
      L.donut(fatias, {}), L.barras(fatias, { acao: 'x-cat', ativa: '' }),
      L.tabela({ prefixo: 'x', selecionados: new Set(), colunas: [{ rotulo: mau }], linhas: [{ id: '7', celulas: [L.esc(mau)] }] }),
      L.kpis([{ rotulo: mau, valor: mau, dica: mau }]),
      L.chip({ acao: 'x-chip', rotulo: 'Todos', extra: { status: mau } }),
      L.campoSelect({ id: 'a', rotulo: mau, campo: 'c', acao: 'x', opcoes: [[mau, mau]], valor: '' }),
      L.campoBusca({ id: 'b', rotulo: 'Buscar', acao: 'x', valor: mau, placeholder: mau }),
      L.erroHtml('x-r', mau),
    ].join('')
    assert.ok(!html.includes('<img'), 'tag do usuário não pode sair crua')
    assert.ok(!SEM_HANDLER.test(html.replace(/&lt;img[^&]*?&gt;/g, '')), 'sem manipulador inline')
    assert.ok(!/onclick=|onchange=|oninput=|onsubmit=/.test(html))
    assert.ok(!html.includes('{"'), 'nada de JSON em atributo')
  })

  it('barra de lote só aparece com seleção e sempre oferece Limpar', () => {
    assert.equal(L.barraLote({ prefixo: 'x', n: 0, acoes: [] }), '')
    const h = L.barraLote({ prefixo: 'x', n: 2, acoes: [{ acao: 'x-lote-pagar', rotulo: 'Pagar', icone: 'fa-check' }] })
    assert.ok(h.includes('data-action="x-lote-pagar"') && h.includes('data-action="x-lote-limpar"') && h.includes('2 selecionadas'))
  })
})

const DESPESAS = [
  { id: 1, descricao: 'Aluguel <b>abril</b>', categoria: 'Moradia', data: '2026-04-10', vencimento: '2026-04-10', valor: 100, status: 'pendente', tags: [{ nome: '<i>fixo</i>', cor: 'red;x' }], numero_parcelas: 1, fixa_ou_variavel: 'fixa' },
  { id: 2, descricao: 'Mercado', categoria: 'Outros', data: '2026-05-03', valor: 50, status: 'pago', data_pagamento: '2026-05-03', tags: [], numero_parcelas: 1 },
  { id: 3, descricao: 'Internet', categoria: 'Moradia', data: '2026-05-28', vencimento: '2026-05-28', valor: 30, status: 'pendente', tags: [], numero_parcelas: 1 },
]

function apiDespesas(c: Chamada): any {
  const [rota, qs = ''] = c.url.split('?')
  const p = new URLSearchParams(qs)
  if (c.method === 'GET' && rota === 'despesas') {
    const todasPendentes = p.get('status') === 'pendente' && !p.get('ano')
    const itens = todasPendentes ? DESPESAS.filter(d => d.status === 'pendente') : DESPESAS
    return {
      despesas: itens, total: 180, total_count: itens.length, total_pago: 50, count_pago: 1, total_pendente: 130, count_pendente: 2,
      categorias_breakdown: [{ categoria: '<img src=x onerror=alert(1)>', total: 130, qtd: 2 }, { categoria: 'Outros', total: 50, qtd: 1 }],
    }
  }
  if (rota === 'cartoes') return { cartoes: [{ id: 9, nome: 'Nubank', bandeira: 'Visa' }] }
  if (rota === 'tags') return [{ id: 4, nome: 'fixo', cor: '#ff0000', usos_despesas: 3 }]
  if (c.method === 'PATCH' && rota === 'despesas/bulk-pagar') return { atualizadas: c.data.ids.length }
  if (c.method === 'PATCH' && rota === 'despesas/bulk-pendente') return { atualizadas: c.data.ids.length }
  if (c.method === 'DELETE' && rota === 'despesas/bulk') return { excluidas: c.data.ids.length }
  return { success: true }
}

describe('Despesas (Terminal)', () => {
  it('carrega o mês atual, mostra os 4 KPIs e escapa tudo que veio do usuário', async () => {
    const t = criar(apiDespesas)
    await t.ctx.VMTerminalDespesas.render(t.VM)
    await tick()
    const lista = t.chamadas.find(c => c.url.startsWith('despesas?') && !c.url.includes('status=pendente&'))!
    const p = new URLSearchParams(lista.url.split('?')[1])
    assert.equal(p.get('ano'), '2026')
    assert.equal(p.get('mes'), '5')
    assert.equal(p.get('limit'), '2000')
    const kpis = t.el('desp-kpis').innerHTML
    for (const rot of ['Total do período', 'Pago', 'Pendente', 'Atrasado']) assert.ok(kpis.includes(rot), rot)
    assert.ok(kpis.includes('ds-kpi__val--neg'), 'há uma despesa atrasada: o KPI fica vermelho')
    const html = [t.el('desp-lista').innerHTML, t.el('desp-graficos').innerHTML, t.el('desp-chips').innerHTML, t.el('desp-filtros').innerHTML].join('')
    assert.ok(!html.includes('<img') && !html.includes('<b>abril') && !html.includes('<i>fixo'), 'sem HTML cru do usuário')
    assert.ok(!/onclick=|onchange=|oninput=|onsubmit=/.test(html))
    assert.ok(html.includes('Atrasado · 35d'), 'dias de atraso (10/04 até 15/05)')
    assert.ok(t.el('desp-chips').innerHTML.includes('Atrasadas (1)'))
    assert.ok(t.el('desp-chips').innerHTML.includes('ds-chip--neg'))
    assert.ok(html.includes('data-action="desp-pagar"') && html.includes('data-action="desp-excluir"'))
  })

  it('chip Atrasadas: pede só pendentes, sem ano, e filtra no navegador', async () => {
    const t = criar(apiDespesas)
    await t.ctx.VMTerminalDespesas.render(t.VM)
    t.chamadas.length = 0
    await t.acoes['desp-filtro-atrasadas']({ dataset: {} })
    await tick()
    const c = t.chamadas.find(x => x.url.startsWith('despesas?'))!
    const p = new URLSearchParams(c.url.split('?')[1])
    assert.equal(p.get('status'), 'pendente')
    assert.equal(p.has('ano'), false)
    assert.equal(p.has('mes'), false)
    assert.deepEqual(limpo(t.ctx.VMTerminalDespesas._itens.map((d: any) => d.id)), [1])
    assert.ok(t.el('desp-filtros').innerHTML.includes('disabled'), 'mês e ano ficam travados')
    // clicar de novo volta ao mês anterior
    await t.acoes['desp-filtro-atrasadas']({ dataset: {} })
    await tick()
    assert.equal(t.ctx.VMTerminalDespesas._f.mes, '5')
    assert.equal(t.ctx.VMTerminalDespesas._f.status, '')
  })

  it('chips e filtros viram parâmetros do backend', async () => {
    const t = criar(apiDespesas)
    await t.ctx.VMTerminalDespesas.render(t.VM)
    t.chamadas.length = 0
    await t.acoes['desp-chip-status']({ dataset: { status: 'pago' } })
    t.acoes['desp-filtro']({ value: '__sem_cartao__', dataset: { campo: 'cartao' } })
    t.acoes['desp-filtro']({ value: '__sem_tag__', dataset: { campo: 'tag' } })
    t.acoes['desp-filtro']({ value: 'multi', dataset: { campo: 'parcelas' } })
    t.acoes['desp-filtro']({ value: 'Moradia', dataset: { campo: 'cat' } })
    t.acoes['desp-filtro']({ value: 'hack', dataset: { campo: '__proto__' } })
    await tick(6)
    const ultimo = t.chamadas.filter(x => x.url.startsWith('despesas?')).pop()!
    const p = new URLSearchParams(ultimo.url.split('?')[1])
    assert.equal(p.get('status'), 'pago')
    assert.equal(p.get('sem_cartao'), '1')
    assert.equal(p.get('sem_tag'), '1')
    assert.equal(p.get('parcelas'), 'multi')
    assert.equal(p.get('categoria'), 'Moradia')
    assert.equal(p.has('cartao_id'), false)
    // limpar restaura o mês atual
    await t.acoes['desp-limpar-filtros']({ dataset: {} })
    const f = t.ctx.VMTerminalDespesas._f
    assert.deepEqual(limpo({ mes: f.mes, ano: f.ano, status: f.status, cat: f.cat, cartao: f.cartao }), { mes: '5', ano: '2026', status: '', cat: '', cartao: '' })
  })

  it('busca por descrição espera 350 ms antes de chamar a API', async () => {
    const t = criar(apiDespesas)
    await t.ctx.VMTerminalDespesas.render(t.VM)
    t.chamadas.length = 0
    t.acoes['desp-busca']({ value: 'mer' })
    t.acoes['desp-busca']({ value: 'merc' })
    await new Promise(r => setTimeout(r, 120))
    assert.equal(t.chamadas.filter(x => x.url.startsWith('despesas?')).length, 0)
    await new Promise(r => setTimeout(r, 450))
    const reqs = t.chamadas.filter(x => x.url.startsWith('despesas?'))
    assert.equal(new URLSearchParams(reqs[0].url.split('?')[1]).get('busca'), 'merc')
  })

  it('criar, editar e duplicar abrem VM.modalDespesa; cópia usa descrição crua e data de hoje', async () => {
    const t = criar(apiDespesas)
    await t.ctx.VMTerminalDespesas.render(t.VM)
    t.acoes['desp-nova']({ dataset: {} })
    t.acoes['desp-editar']({ dataset: { id: '2' } })
    t.acoes['desp-duplicar']({ dataset: { id: '1' } })
    assert.equal(t.modalDespesa.length, 3)
    assert.equal(t.modalDespesa[0], undefined)
    assert.equal(t.modalDespesa[1].id, 2)
    const copia = t.modalDespesa[2]
    assert.equal(copia.id, undefined)
    assert.equal(copia.descricao, 'Aluguel <b>abril</b> (cópia)', 'sem escapar duas vezes')
    assert.equal(copia.data, HOJE)
    assert.equal(copia.status, 'pendente')
    assert.equal(copia.purchase_group_id, null)
  })

  it('excluir pede confirmação, usa DELETE por id e respeita o "não"', async () => {
    const t = criar(apiDespesas)
    await t.ctx.VMTerminalDespesas.render(t.VM)
    t.chamadas.length = 0
    t.recusar()
    await t.acoes['desp-excluir']({ dataset: { id: '2' } })
    assert.equal(t.chamadas.filter(c => c.method === 'DELETE').length, 0)
    const t2 = criar(apiDespesas)
    await t2.ctx.VMTerminalDespesas.render(t2.VM)
    t2.chamadas.length = 0
    await t2.acoes['desp-excluir']({ dataset: { id: '2' } })
    assert.deepEqual(limpo(t2.chamadas.filter(c => c.method === 'DELETE').map(c => c.url)), ['despesas/2'])
    assert.ok(!/<[a-z]/i.test(t2.confirmacoes[0].replace(/<i class="fas fa-trash"><\/i>/g, '')), 'mensagem sem dado do usuário')
  })

  it('pagar: abre modal com data limite hoje; recusa data futura; envia data_pagamento', async () => {
    const t = criar(apiDespesas)
    await t.ctx.VMTerminalDespesas.render(t.VM)
    t.chamadas.length = 0
    await t.acoes['desp-pagar']({ dataset: { id: '1' } })
    const modal = t.modais[0]
    assert.ok(modal.includes(`max="${HOJE}"`), 'o campo de data impede o futuro')
    assert.ok(modal.includes('data-action="ld-data-confirmar"'))
    assert.ok(modal.includes('value="2026-04-10"'), 'conta de mês anterior sugere o vencimento original')
    assert.ok(!SEM_HANDLER.test(modal))

    t.el('ld-data-input').value = '2026-05-20'
    await t.acoes['ld-data-confirmar']({ dataset: {} })
    assert.equal(t.chamadas.filter(c => c.method === 'PATCH').length, 0, 'futuro bloqueado antes de chamar a API')
    assert.ok(t.toasts.some(x => /futuro/.test(x.msg)))

    t.el('ld-data-input').value = '2026-04-12'
    await t.acoes['ld-data-confirmar']({ dataset: {} })
    const patch = t.chamadas.find(c => c.method === 'PATCH')!
    assert.equal(patch.url, 'despesas/1/status')
    assert.deepEqual(limpo(patch.data), { status: 'pago', data_pagamento: '2026-04-12' })
  })

  it('lote: seleção, pagar com data e exclusão em blocos de 200 ids', async () => {
    const muitas = Array.from({ length: 450 }, (_, i) => ({ id: i + 1, descricao: `D${i}`, categoria: 'Outros', data: '2026-05-10', valor: 1, status: 'pendente', tags: [], numero_parcelas: 1 }))
    const t = criar((c) => {
      if (c.method === 'GET' && c.url.startsWith('despesas?')) return { despesas: muitas, total: 450, total_count: 450, total_pago: 0, total_pendente: 450, categorias_breakdown: [] }
      return apiDespesas(c)
    })
    await t.ctx.VMTerminalDespesas.render(t.VM)
    const M = t.ctx.VMTerminalDespesas
    // seleciona a página inteira (25) e depois mais um a um
    t.acoes['desp-sel-todos']({ checked: true, dataset: {} })
    assert.equal(M._selecionados.size, 25)
    for (let i = 26; i <= 450; i++) M._selecionados.add(String(i))
    assert.ok(t.el('desp-lote').innerHTML.includes('data-action="desp-lote-excluir"'))

    t.chamadas.length = 0
    await t.acoes['desp-lote-excluir']({ dataset: {} })
    await tick()
    const dels = t.chamadas.filter(c => c.method === 'DELETE')
    assert.deepEqual(limpo(dels.map(d => d.data.ids.length)), [200, 200, 50])
    assert.equal(dels[0].url, 'despesas/bulk')

    M._selecionados = new Set(['1', '2'])
    t.chamadas.length = 0
    t.acoes['desp-lote-pagar']({ dataset: {} })
    t.el('ld-data-input').value = '2026-05-14'
    await t.acoes['ld-data-confirmar']({ dataset: {} })
    const pag = t.chamadas.find(c => c.url === 'despesas/bulk-pagar')!
    assert.deepEqual(limpo(pag.data), { ids: [1, 2], data_pagamento: '2026-05-14' })
  })

  it('CSV traz cabeçalho legado, Pago em e Tags, e neutraliza fórmulas', async () => {
    const t = criar((c) => {
      if (c.method === 'GET' && c.url.startsWith('despesas?')) {
        return { despesas: [{ id: 5, descricao: '=cmd()', categoria: 'Outros', data: '2026-05-03', valor: 12.5, status: 'pago', data_pagamento: '2026-05-04', tags: [{ nome: 'a' }, { nome: 'b' }], numero_parcelas: 1 }], total: 12.5, total_count: 1, total_pago: 12.5, total_pendente: 0, categorias_breakdown: [] }
      }
      return apiDespesas(c)
    })
    await t.ctx.VMTerminalDespesas.render(t.VM)
    await t.acoes['desp-exportar-csv']({ dataset: {} })
    const csv = t.baixados[0]
    assert.equal(csv.nome, 'despesas_5-2026.csv')
    const linhas = csv.conteudo.split('\n')
    assert.ok(linhas[0].startsWith('\uFEFFID;Descrição;Categoria;Data;Data da compra;Vencimento;Valor;Status;Tipo;Meio Pagamento;Parcela;Total Parcelas;Pago em;Tags'))
    assert.ok(linhas[1].includes("'=cmd()"))
    assert.ok(linhas[1].includes(';12,50;'))
    assert.ok(linhas[1].includes('2026-05-04;a, b'))
  })

  it('versão anterior: flag no localStorage liga e desliga', () => {
    const t = criar(apiDespesas)
    const M = t.ctx.VMTerminalDespesas
    assert.equal(M.usar(), true)
    t.acoes['desp-toggle-legado']({ dataset: {} })
    assert.equal(t.ctx.localStorage.getItem('vm_despesas_legado'), '1')
    assert.equal(M.usar(), false)
    t.acoes['desp-toggle-legado']({ dataset: {} })
    assert.equal(M.usar(), true)
  })

  it('falha de rede mostra erro com botão de tentar de novo, sem quebrar', async () => {
    const t = criar((c) => { if (c.url.startsWith('despesas?')) throw new Error('rede caiu'); return apiDespesas(c) })
    await t.ctx.VMTerminalDespesas.render(t.VM)
    const h = t.el('desp-lista').innerHTML
    assert.ok(h.includes('rede caiu') && h.includes('data-action="desp-recarregar"'))
  })
})

const RECEITAS = [
  { id: 11, descricao: 'Salário', categoria: 'Salário', data: '2026-05-05', valor: 5000, recorrente: 1, meio_pagamento: 'pix' },
  { id: 12, descricao: '<script>x</script> extra', categoria: 'Renda Extra', data: '2026-05-09', valor: 300, recorrente: 0, meio_pagamento: 'dinheiro', observacoes: '<b>obs</b>' },
]

function apiReceitas(c: Chamada): any {
  const [rota] = c.url.split('?')
  if (c.method === 'GET' && rota === 'receitas') {
    return { receitas: RECEITAS, total: 5300, total_count: 2, metrics: { total: 5300, media: 2650, maior: 5000, menor: 300, total_recorrente: 5000, total_avulso: 300 }, categorias_breakdown: [{ categoria: 'Salário', total: 5000, qtd: 1 }, { categoria: 'Renda Extra', total: 300, qtd: 1 }] }
  }
  if (rota.startsWith('tags/receita/')) return [{ nome: '<u>renda</u>', cor: '#3DDC84' }]
  if (c.method === 'DELETE' && rota === 'receitas/bulk') return { excluidas: c.data.ids.length }
  return { success: true }
}

describe('Receitas (Terminal)', () => {
  it('3 KPIs, filtros sem Cartão/Parcelas/Reclassificar e HTML escapado', async () => {
    const t = criar(apiReceitas)
    await t.ctx.VMTerminalReceitas.render(t.VM)
    await tick()
    const kpis = t.el('rec-kpis').innerHTML
    for (const rot of ['Total recebido', 'Previsto / Pendente']) assert.ok(kpis.includes(rot), rot)
    assert.ok(kpis.includes('Média por receita'), 'com mês escolhido a média é por receita')
    assert.equal((kpis.match(/class="ds-kpi"/g) || []).length, 3)
    const filtros = t.el('rec-filtros').innerHTML
    assert.ok(!/Cart[ãa]o|Parcelas|Reclassificar/.test(filtros + t.el('ld-receitas')?.innerHTML))
    const html = [t.el('rec-lista').innerHTML, t.el('rec-graficos').innerHTML, t.el('rec-tags-12').innerHTML].join('')
    assert.ok(!html.includes('<script') && !html.includes('<b>obs') && !html.includes('<u>renda'), 'sem HTML cru')
    assert.ok(t.el('rec-tags-12').innerHTML.includes('renda'), 'tags carregadas só para a página visível')
    assert.ok(!/onclick=|onchange=|oninput=|onsubmit=/.test(html))
  })

  it('média mensal no ano inteiro divide pelos meses já decorridos', async () => {
    const t = criar(apiReceitas)
    await t.ctx.VMTerminalReceitas.render(t.VM)
    t.acoes['rec-filtro']({ value: '', dataset: { campo: 'mes' } })
    await tick(6)
    const kpis = t.el('rec-kpis').innerHTML
    assert.ok(kpis.includes('Média mensal'))
    // 5300 / 5 meses (jan a mai) = 1060,00
    assert.ok(kpis.replace(/\s/g, ' ').includes('1.060,00'))
  })

  it('chip de tipo vira recorrente=1|0; categoria e busca seguem para a API', async () => {
    const t = criar(apiReceitas)
    await t.ctx.VMTerminalReceitas.render(t.VM)
    t.chamadas.length = 0
    await t.acoes['rec-chip-tipo']({ dataset: { tipo: 'fixas' } })
    await tick()
    assert.equal(new URLSearchParams(t.chamadas.find(c => c.url.startsWith('receitas?'))!.url.split('?')[1]).get('recorrente'), '1')
    t.chamadas.length = 0
    t.acoes['rec-chip-tipo']({ dataset: { tipo: 'avulsas' } })
    t.acoes['rec-filtro']({ value: 'Salário', dataset: { campo: 'cat' } })
    await tick(6)
    const p = new URLSearchParams(t.chamadas.filter(c => c.url.startsWith('receitas?')).pop()!.url.split('?')[1])
    assert.equal(p.get('recorrente'), '0')
    assert.equal(p.get('categoria'), 'Salário')
  })

  it('editar e duplicar abrem VM.modalReceita; excluir e lote usam os endpoints de receitas', async () => {
    const t = criar(apiReceitas)
    await t.ctx.VMTerminalReceitas.render(t.VM)
    t.acoes['rec-nova']({ dataset: {} })
    t.acoes['rec-editar']({ dataset: { id: '11' } })
    t.acoes['rec-duplicar']({ dataset: { id: '12' } })
    assert.equal(t.modalReceita[0], undefined)
    assert.equal(t.modalReceita[1].id, 11)
    assert.equal(t.modalReceita[2].id, undefined)
    assert.equal(t.modalReceita[2].descricao, '<script>x</script> extra (cópia)')
    assert.equal(t.modalReceita[2].data, HOJE)

    t.chamadas.length = 0
    await t.acoes['rec-excluir']({ dataset: { id: '11' } })
    assert.deepEqual(limpo(t.chamadas.filter(c => c.method === 'DELETE').map(c => c.url)), ['receitas/11'])

    t.acoes['rec-sel-item']({ checked: true, dataset: { id: '12' } })
    assert.ok(t.el('rec-lote').innerHTML.includes('data-action="rec-lote-excluir"'))
    t.chamadas.length = 0
    await t.acoes['rec-lote-excluir']({ dataset: {} })
    await tick()
    const bulk = t.chamadas.find(c => c.url === 'receitas/bulk')!
    assert.deepEqual(limpo(bulk.data), { ids: [12] })
  })

  it('CSV de receitas usa o cabeçalho legado', async () => {
    const t = criar(apiReceitas)
    await t.ctx.VMTerminalReceitas.render(t.VM)
    await t.acoes['rec-exportar-csv']({ dataset: {} })
    assert.equal(t.baixados[0].nome, 'receitas_5-2026.csv')
    assert.ok(t.baixados[0].conteudo.startsWith('\uFEFFID;Descrição;Categoria;Data;Valor;Recorrente;Meio;Observações'))
    assert.ok(t.baixados[0].conteudo.includes('11;Salário;Salário;2026-05-05;5000,00;Sim;pix;'))
    assert.ok(t.baixados[0].conteudo.includes(';Não;dinheiro;'))
  })

  it('versão anterior: flag vm_receitas_legado', () => {
    const t = criar(apiReceitas)
    assert.equal(t.ctx.VMTerminalReceitas.usar(), true)
    t.acoes['rec-toggle-legado']({ dataset: {} })
    assert.equal(t.ctx.localStorage.getItem('vm_receitas_legado'), '1')
    assert.equal(t.ctx.VMTerminalReceitas.usar(), false)
  })
})

describe('Integração dos módulos', () => {
  const raiz = process.cwd()
  const ler = (p: string) => fs.readFileSync(path.join(raiz, p), 'utf8')

  it('src/index.tsx carrega o núcleo antes de despesas e receitas, depois de terminal-actions', () => {
    const src = ler('src/index.tsx')
    const pos = (n: string) => src.indexOf(`/static/${n}`)
    assert.ok(pos('terminal-actions.js') > 0)
    assert.ok(pos('terminal-actions.js') < pos('terminal-ledger-core.js'))
    assert.ok(pos('terminal-ledger-core.js') < pos('terminal-despesas.js'))
    assert.ok(pos('terminal-despesas.js') < pos('terminal-receitas.js'))
    assert.ok(pos('terminal-receitas.js') < pos('app.js'))
  })

  it('app.js despacha para a tela nova e mantém a antiga como fallback', () => {
    const app = ler('public/static/app.js')
    for (const [mod, pagina, carregar] of [['VMTerminalDespesas', 'pageDespesas', 'carregarDespesas'], ['VMTerminalReceitas', 'pageReceitas', 'carregarReceitas']]) {
      assert.ok(new RegExp(`async ${pagina}\\(\\) \\{\\s+if \\(window\\.${mod}\\?\\.render && window\\.${mod}\\.usar\\?\\.\\(\\)\\) return window\\.${mod}\\.render\\(this\\)`).test(app), pagina)
      assert.ok(new RegExp(`async ${carregar}\\(pagina = 1\\) \\{[^\\n]*\\n[^\\n]*\\n\\s+if \\(window\\.${mod}\\?\\.ativa\\?\\.\\(\\)\\) return window\\.${mod}\\.recarregar\\(\\)`).test(app), carregar)
      assert.ok(app.includes(`window.${mod}?.rodapeLegado?.()`), `rodapé legado ${mod}`)
    }
  })

  it('arquivos novos: sem manipulador inline, JSON em atributo ou emoji', () => {
    for (const f of ['terminal-ledger-core.js', 'terminal-despesas.js', 'terminal-receitas.js']) {
      const s = ler(`public/static/${f}`)
      assert.ok(!/\bon(click|change|input|submit)\s*=/.test(s), `${f}: manipulador inline`)
      assert.ok(!/JSON\.stringify/.test(s), `${f}: JSON.stringify`)
      assert.ok(!/\p{Extended_Pictographic}/u.test(s), `${f}: emoji`)
    }
  })
})
