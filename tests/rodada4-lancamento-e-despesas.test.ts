import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import despesasRoutes from '../src/routes/despesas'
import { hojeBR } from '../src/lib/hoje'

function amanhaBR(): string {
  const hoje = hojeBR()
  const [y, m, d] = hoje.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + 1))
  return dt.toISOString().slice(0, 10)
}

function criarDbFakeDespesas() {
  const updates: Array<{ sql: string; args: any[] }> = []
  const db = {
    updates,
    prepare(sql: string) {
      return {
        bind(...args: any[]) {
          return {
            async first() {
              if (/FROM sessions/i.test(sql)) {
                return { uid: 7, nome: 'Teste', email: 'teste@verdemais.app', plano: 'pro', perfil_investidor: 'moderado' }
              }
              if (/SELECT\s+(?:\*|id)\s+FROM\s+despesas/i.test(sql)) {
                return { id: 101, user_id: 7, descricao: 'Conta de luz', valor: 180, status: 'pendente', cartao_id: null }
              }
              return null
            },
            async all() {
              return { results: [] }
            },
            async run() {
              if (/^\s*UPDATE\s+despesas/i.test(sql)) {
                updates.push({ sql, args })
              }
              return { success: true, meta: { changes: 1, last_row_id: 101 } }
            },
          }
        },
      }
    },
  }
  return db as any
}

const HEADERS_AUTH = {
  'Content-Type': 'application/json',
  Authorization: 'Bearer token-teste-rodada4',
}

describe('Trava data_pagamento não futura em PATCH /api/despesas/bulk-pagar e PATCH /api/despesas/:id', () => {
  it('PATCH /bulk-pagar rejeita data_pagamento futura com HTTP 400 sem atualizar o banco', async () => {
    const db = criarDbFakeDespesas()
    const res = await despesasRoutes.request('/bulk-pagar', {
      method: 'PATCH',
      headers: HEADERS_AUTH,
      body: JSON.stringify({ ids: [101], data_pagamento: amanhaBR() }),
    }, { DB: db })

    assert.equal(res.status, 400)
    const json = await res.json() as any
    assert.match(String(json.error || ''), /futuro/i)
    assert.equal(db.updates.length, 0)
  })

  it('PATCH /bulk-pagar aceita data_pagamento hoje (BRT) e passada com HTTP 200', async () => {
    for (const dataPag of [hojeBR(), '2025-01-10']) {
      const db = criarDbFakeDespesas()
      const res = await despesasRoutes.request('/bulk-pagar', {
        method: 'PATCH',
        headers: HEADERS_AUTH,
        body: JSON.stringify({ ids: [101], data_pagamento: dataPag }),
      }, { DB: db })

      assert.equal(res.status, 200)
      const json = await res.json() as any
      assert.equal(json.success, true)
      assert.equal(json.atualizadas, 1)
      assert.equal(db.updates.length, 1)
      assert.equal(db.updates[0].args[0], dataPag)
    }
  })

  it('PATCH /:id rejeita status=pago com data_pagamento futura (HTTP 400) sem atualizar o banco', async () => {
    const db = criarDbFakeDespesas()
    const res = await despesasRoutes.request('/101', {
      method: 'PATCH',
      headers: HEADERS_AUTH,
      body: JSON.stringify({ status: 'pago', data_pagamento: amanhaBR() }),
    }, { DB: db })

    assert.equal(res.status, 400)
    const json = await res.json() as any
    assert.match(String(json.error || ''), /futuro/i)
    assert.equal(db.updates.length, 0)
  })

  it('PATCH /:id aceita status=pago com data_pagamento hoje (BRT) e passada (HTTP 200)', async () => {
    for (const dataPag of [hojeBR(), '2025-01-10']) {
      const db = criarDbFakeDespesas()
      const res = await despesasRoutes.request('/101', {
        method: 'PATCH',
        headers: HEADERS_AUTH,
        body: JSON.stringify({ status: 'pago', data_pagamento: dataPag }),
      }, { DB: db })

      assert.equal(res.status, 200)
      const json = await res.json() as any
      assert.equal(json.success, true)
      assert.equal(db.updates.length, 1)
      assert.ok(db.updates[0].args.includes(dataPag))
    }
  })

  it('PUT /:id rejeita status=pago com data_pagamento futura (HTTP 400) sem atualizar o banco', async () => {
    const db = criarDbFakeDespesas()
    const res = await despesasRoutes.request('/101', {
      method: 'PUT',
      headers: HEADERS_AUTH,
      body: JSON.stringify({
        descricao: 'Conta de luz',
        categoria: 'Moradia',
        data: hojeBR(),
        valor: 180,
        status: 'pago',
        data_pagamento: amanhaBR(),
      }),
    }, { DB: db })

    assert.equal(res.status, 400)
    const json = await res.json() as any
    assert.match(String(json.error || ''), /futuro/i)
    assert.equal(db.updates.length, 0)
  })
})

function criarAmbienteModal(apiMock: (method: string, path: string, body?: any) => Promise<any>) {
  const actions: Record<string, (el: any) => any> = {}
  const docListeners: Record<string, Array<(ev: any) => any>> = {}
  const els = new Map<string, any>()
  let modalHtml = ''

  const mkEl = (id: string, extra: Record<string, any> = {}) => {
    const el: any = {
      id,
      value: '',
      checked: false,
      disabled: false,
      className: '',
      innerHTML: '',
      textContent: '',
      style: {},
      dataset: {},
      attributes: {} as Record<string, string>,
      focus() {},
      setAttribute(k: string, v: string) { this.attributes[k] = v },
      ...extra,
    }
    els.set(id, el)
    return el
  }

  const pillPago = mkEl('pill-pago', { dataset: { status: 'pago' }, className: 'ds-pill ds-pill--pos' })
  const pillPendente = mkEl('pill-pendente', { dataset: { status: 'pendente' }, className: 'ds-pill' })

  const documentMock: any = {
    readyState: 'complete',
    addEventListener(type: string, fn: (ev: any) => any) {
      docListeners[type] = docListeners[type] || []
      docListeners[type].push(fn)
    },
    getElementById(id: string) {
      return els.get(id) || null
    },
    querySelectorAll(sel: string) {
      if (sel.includes('#tl-status-pills')) return [pillPago, pillPendente]
      return []
    },
  }

  const VM: any = {
    currentPage: 'dashboard',
    showModal(html: string) {
      modalHtml = html
      mkEl('tl-valor')
      mkEl('tl-desc')
      mkEl('tl-data', { value: hojeBR() })
      mkEl('tl-cartao-id')
      mkEl('tl-parcelas', { value: '1' })
      mkEl('tl-data-pagamento', { value: hojeBR() })
      mkEl('tl-vencimento')
      mkEl('tl-obs')
      mkEl('tl-aporte', { checked: false })
      mkEl('tl-recorrente', { checked: false })
      mkEl('tl-orcamento-alerta', { style: { display: 'none' } })
      mkEl('tl-meios-pills')
      mkEl('tl-cat-pills')
      mkEl('tl-submit')
    },
    closeModal() {},
    toast() {},
    api: apiMock,
    pageDashboard() {},
  }

  class FakeHTMLFormElement {
    dataset: Record<string, string>
    constructor(ds: Record<string, string>) { this.dataset = ds }
  }
  class FakeHTMLInputElement {}
  class FakeHTMLElement {}

  const sandbox: any = {
    window: {},
    document: documentMock,
    Intl,
    Date,
    Number,
    String,
    Array,
    Set,
    Math,
    parseFloat,
    parseInt,
    setTimeout: (fn: () => void) => { fn(); return 1 },
    clearTimeout: () => {},
    HTMLFormElement: FakeHTMLFormElement,
    HTMLInputElement: FakeHTMLInputElement,
    HTMLElement: FakeHTMLElement,
    encodeURIComponent,
  }
  sandbox.window = sandbox
  sandbox.window.VM = VM
  sandbox.window.VMActions = {
    register(map: Record<string, (el: any) => any>) {
      Object.assign(actions, map)
    },
  }

  const code = readFileSync(resolve(process.cwd(), 'public/static/terminal-lancamento-modal.js'), 'utf8')
  vm.runInNewContext(code, sandbox)

  return {
    VM,
    actions,
    els,
    pillPago,
    pillPendente,
    getModalHtml: () => modalHtml,
    submitForm: async () => {
      const ev = { target: new FakeHTMLFormElement({ tlForm: 'lancamento' }), preventDefault() {} }
      for (const fn of docListeners.submit || []) await fn(ev)
    },
  }
}

describe('Comportamento do Modal Unificado (B1, B2 e B3 do laudo QA PR #10)', () => {
  it('B1: aviso de orçamento normaliza acentos e lê gasto + limite_efetivo de GET /api/orcamentos', async () => {
    const env = criarAmbienteModal(async (method, path) => {
      if (method === 'GET' && path.startsWith('orcamentos?')) {
        return {
          orcamentos: [
            { categoria: 'alimentacao', limite: 1000, limite_efetivo: 1000, gasto: 900 },
          ],
        }
      }
      if (method === 'GET' && path === 'cartoes') return { cartoes: [] }
      return []
    })

    env.VM.modalDespesa()
    env.els.get('tl-valor').value = '200'
    env.actions['tl-valor-change']({})
    await new Promise((r) => setTimeout(r, 10))

    const alerta = env.els.get('tl-orcamento-alerta')
    assert.equal(alerta.style.display, 'block')
    assert.match(alerta.className, /ds-note--neg/)
    assert.match(alerta.innerHTML, /110%/)
  })

  it('B2: compra 1x no Cartão de Crédito no Modo Rápido força status=pendente, sincroniza pills e envia pendente', async () => {
    const chamadas: Array<{ method: string; path: string; body: any }> = []
    const env = criarAmbienteModal(async (method, path, body) => {
      chamadas.push({ method, path, body })
      if (method === 'GET' && path === 'cartoes') {
        return { cartoes: [{ id: 10, nome: 'Nubank', bandeira: 'mastercard', dia_fechamento: 5, dia_vencimento: 12 }] }
      }
      if (method === 'POST' && path === 'despesas') return { success: true, ids: [500] }
      return []
    })

    env.VM.abrirLancamentoRapido()
    env.actions['tl-meio']({ dataset: { meio: 'cartao_credito' } })

    // Pills sincronizadas visualmente
    assert.match(env.pillPendente.className, /ds-pill--warn/)
    assert.doesNotMatch(env.pillPago.className, /ds-pill--pos/)

    env.els.get('tl-valor').value = '120'
    env.els.get('tl-desc').value = 'Farmácia'
    env.els.get('tl-cartao-id').value = '10'
    env.els.get('tl-parcelas').value = '1'
    await env.submitForm()

    const postDesp = chamadas.find((c) => c.method === 'POST' && c.path === 'despesas')
    assert.ok(postDesp, 'deve chamar POST despesas')
    assert.equal(postDesp.body.status, 'pendente')
    assert.equal(postDesp.body.data_pagamento, null)
    assert.equal(postDesp.body.meio_pagamento, 'cartao_credito')
  })

  it('B3: VM.abrirLancamentoRapido("receita") posicional abre em modo receita e envia POST receitas', async () => {
    const chamadas: Array<{ method: string; path: string; body: any }> = []
    const env = criarAmbienteModal(async (method, path, body) => {
      chamadas.push({ method, path, body })
      if (method === 'POST' && path === 'receitas') return { success: true, id: 700 }
      return []
    })

    env.VM.abrirLancamentoRapido('receita')
    assert.match(env.getModalHtml(), /data-tipo="receita" aria-selected="true"/)

    env.els.get('tl-valor').value = '3500'
    env.els.get('tl-desc').value = 'Freelance'
    await env.submitForm()

    const postRec = chamadas.find((c) => c.method === 'POST' && c.path === 'receitas')
    assert.ok(postRec, 'deve chamar POST receitas')
    assert.equal(postRec.body.valor, 3500)
  })
})

describe('Contratos de frontend — Modal Unificado de Lançamento e Cartões', () => {
  it('terminal-lancamento-modal.js cumpre zero inline handlers, zero JSON.stringify, zero emojis e wrappers VM.*', () => {
    const src = readFileSync(resolve(process.cwd(), 'public/static/terminal-lancamento-modal.js'), 'utf8')
    assert.doesNotMatch(src, /\bon(click|change|input|submit|keydown|keyup|blur|focus)\s*=/i)
    assert.doesNotMatch(src, /JSON\.stringify\s*\(/)
    assert.doesNotMatch(src, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, 'não deve conter emojis')
    assert.match(src, /window\.VMTerminalLancamento\s*=/)
    assert.match(src, /vm\.abrirLancamentoRapido\s*=/)
    assert.match(src, /vm\.modalDespesa\s*=/)
    assert.match(src, /vm\.modalReceita\s*=/)
  })

  it('terminal-cartoes-modais.js substituiu emoji ⛔ por ícone Font Awesome fa-ban', () => {
    const src = readFileSync(resolve(process.cwd(), 'public/static/terminal-cartoes-modais.js'), 'utf8')
    assert.doesNotMatch(src, /⛔/)
    assert.match(src, /fa-ban/)
  })

  it('src/index.tsx carrega terminal-lancamento-modal.js via ativo()', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/index.tsx'), 'utf8')
    assert.match(src, /ativo\('\/static\/terminal-lancamento-modal\.js'\)/)
  })
})
