/**
 * VerdeMais — Receitas (Terminal) · Frente 2, Fase 2C
 * ============================================================================
 * Espelha a tela de Despesas (mesmo núcleo `VMLedger`), com o verde #3DDC84
 * como destaque. A tela antiga continua no app.js e volta com
 * `localStorage.vm_receitas_legado = '1'`.
 *
 * Limites do backend (GET /api/receitas), que esta tela respeita em vez de
 * fingir:
 *  - Não existe "status" de receita (recebida/prevista). O recorte útil é o
 *    TIPO: fixas (recorrentes) x avulsas. "Previsto" no KPI = renda recorrente.
 *  - Não existe filtro por tag. A tag de cada linha aparece (carregada sob
 *    demanda só para a página visível), mas não dá para filtrar por ela.
 */
(function () {
  const L = window.VMLedger
  if (!L) return
  const { esc, money, plural } = L

  const FLAG = 'vm_receitas_legado'
  const LIMITE = 2000
  const TAM = 25
  const V = () => window.VM
  const CATEGORIAS = ['Salário', 'Freelance', 'Renda Extra', 'Investimentos', 'Aluguel', 'Dividendos', 'Vendas', 'Bônus', '13º Salário', 'Férias', 'Reembolso', 'Presente', 'Outros']
  const MEIOS = { pix: 'Pix', transferencia: 'Transferência', dinheiro: 'Dinheiro', deposito: 'Depósito', cheque: 'Cheque', outros: 'Outros' }
  const CAMPOS = ['mes', 'ano', 'cat']
  const safeCor = (c) => (typeof c === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c.trim())) ? c.trim() : ''
  const ehRecorrente = (r) => r?.recorrente === true || Number(r?.recorrente) === 1

  function filtroInicial() {
    const [ano, mes] = L.hojeISO().split('-')
    return { mes: String(Number(mes)), ano, tipo: '', cat: '', busca: '', pagina: 1 }
  }

  const btnIcone = (acao, icone, rotulo, id, perigo) =>
    `<button type="button" class="ds-icon-btn${perigo ? ' ld-perigo' : ''}" data-action="${acao}" data-id="${esc(id)}" title="${esc(rotulo)}" aria-label="${esc(rotulo)}"><i class="fas ${icone}"></i></button>`

  /** Meses já decorridos do ano: o mês atual se for o ano corrente, 12 nos anos passados, 1 no futuro. */
  function mesesDecorridos(ano, hoje) {
    const [aHoje, mHoje] = String(hoje || L.hojeISO()).split('-').map(Number)
    const a = Number(ano)
    if (a < aHoje) return 12
    if (a > aHoje) return 1
    return Math.max(1, mHoje)
  }

  const M = {
    _f: null,
    _itens: [],
    _selecionados: new Set(),
    _cats: [],
    _meta: null,
    _tagsCache: new Map(),
    _seq: 0,

    usar() { return !L.flag(FLAG) },
    ativa() { return !!document.getElementById('ld-receitas') },

    async render(vm) {
      this._vm = vm || V()
      const content = document.getElementById('page-content')
      if (!content) return
      document.body.classList.add('terminal-dashboard-active')
      this._f = this._f || filtroInicial()
      this._selecionados = new Set()
      this._tagsCache = new Map()
      content.innerHTML = this._shell()
      this._pintarFiltros()
      this._pintarChips()
      this._pintarEyebrow()
      await this.carregar()
    },

    /** O app.js chama isto no lugar de `carregarReceitas()` enquanto a tela nova está aberta. */
    recarregar() {
      if (!this.ativa()) return
      this._tagsCache = new Map()
      return this.carregar()
    },

    rodapeLegado() {
      document.getElementById('page-content')?.insertAdjacentHTML('beforeend', L.rodapeLegado('rec-toggle-legado', 'Voltar para a versão nova'))
    },

    _shell() {
      return `<div class="td-dashboard ld ld--receita" id="ld-receitas">
        <header class="td-dashboard__header">
          <div>
            <span class="ds-eyebrow" id="rec-eyebrow"></span>
            <h1 class="ds-h1" style="margin:6px 0 0">Receitas</h1>
          </div>
          <div class="td-dashboard__header-actions">
            <button type="button" class="ds-btn ds-btn--sm" data-action="rec-exportar-csv"><i class="fas fa-download"></i> CSV</button>
            <button type="button" class="ds-btn ds-btn--primary" data-action="rec-nova"><i class="fas fa-plus"></i> Nova</button>
          </div>
        </header>
        <div class="ld-chips" id="rec-chips" role="group" aria-label="Filtrar por tipo"></div>
        <div id="rec-kpis"></div>
        <section class="ds-card ds-filters" id="rec-filtros" aria-label="Filtros"></section>
        <section class="ld-graficos" id="rec-graficos" hidden></section>
        <section class="ds-card ld-lista" id="rec-lista">${L.carregando()}</section>
        <div id="rec-lote"></div>
        ${L.rodapeLegado('rec-toggle-legado', 'Usar versão anterior')}
      </div>`
    },

    // ── Dados ───────────────────────────────────────────────────────────────
    _params(limite) {
      const f = this._f
      const p = new URLSearchParams({ ano: f.ano, limit: String(limite), offset: '0' })
      if (f.mes) p.set('mes', f.mes)
      if (f.cat) p.set('categoria', f.cat)
      if (f.busca) p.set('busca', f.busca)
      if (f.tipo === 'fixas') p.set('recorrente', '1')
      else if (f.tipo === 'avulsas') p.set('recorrente', '0')
      return p
    },

    async carregar() {
      const seq = ++this._seq
      const lista = document.getElementById('rec-lista')
      if (!lista) return
      lista.innerHTML = L.carregando()
      this._pintarEyebrow()
      try {
        const dados = await this._vm.api('GET', `receitas?${this._params(LIMITE)}`)
        if (seq !== this._seq || !this.ativa()) return
        const itens = dados?.receitas || []
        const m = dados?.metrics || {}
        const f = this._f
        this._itens = itens
        this._parcial = Number(dados?.total_count) > itens.length
        for (const id of [...this._selecionados]) if (!itens.some(r => String(r.id) === id)) this._selecionados.delete(id)

        const total = Number(m.total) || 0
        const count = Number(dados?.total_count) || itens.length
        this._meta = {
          total, count,
          recorrente: Number(m.total_recorrente) || 0,
          avulso: Number(m.total_avulso) || 0,
          media: Number(m.media) || 0,
          mediaMensal: f.mes ? null : L.round2(total / mesesDecorridos(f.ano)),
          breakdown: dados?.categorias_breakdown || [],
        }
        this._sincronizarCategorias()
        this._pintarKpis()
        this._pintarGraficos()
        this._pintarLista()
        this._pintarLote()
      } catch (e) {
        if (seq !== this._seq || !this.ativa()) return
        lista.innerHTML = L.erroHtml('rec-recarregar', L.erro(e, 'Não foi possível carregar as receitas.'))
      }
    },

    /** Tags de cada receita da página visível, sem bloquear a tabela. */
    async _carregarTags(ids) {
      const faltam = ids.filter(id => !this._tagsCache.has(String(id)))
      await Promise.all(faltam.map(async (id) => {
        try {
          const t = await this._vm.api('GET', `tags/receita/${id}`)
          this._tagsCache.set(String(id), Array.isArray(t) ? t : (t?.tags || []))
        } catch (e) { this._tagsCache.set(String(id), []) }
      }))
      for (const id of ids) {
        const el = document.getElementById(`rec-tags-${id}`)
        if (el) el.innerHTML = this._tagsHtml(this._tagsCache.get(String(id)))
      }
    },

    _tagsHtml(tags) {
      return (tags || []).map(t => {
        const cor = safeCor(t.cor)
        return `<span class="ds-pill ld-tag"${cor ? ` style="--tag:${cor}"` : ''}>${esc(t.nome)}</span>`
      }).join('')
    },

    // ── Pintura ─────────────────────────────────────────────────────────────
    _pintarEyebrow() {
      const el = document.getElementById('rec-eyebrow')
      if (!el) return
      const f = this._f
      el.textContent = `Entradas · ${f.mes ? `${L.MESES[Number(f.mes) - 1] || ''} ${f.ano}` : `Todo o ano ${f.ano}`}`
    },

    _opcoesAno(ano) {
      const vm = this._vm
      if (vm?._anosOpcoes) return vm._anosOpcoes(ano)
      const a = Number(ano) || new Date().getFullYear()
      return [a - 2, a - 1, a, a + 1].map(x => `<option value="${x}"${x === a ? ' selected' : ''}>${x}</option>`).join('')
    },
    _opcoesCat() {
      const todas = [...new Set([...(this._f.cat ? [this._f.cat] : []), ...CATEGORIAS, ...this._cats])]
      return [['', 'Todas'], ...todas.map(c => [c, c])]
    },
    _sincronizarCategorias() {
      let mudou = false
      for (const b of this._meta?.breakdown || []) {
        if (b?.categoria && !CATEGORIAS.includes(b.categoria) && !this._cats.includes(b.categoria)) { this._cats.push(b.categoria); mudou = true }
      }
      const sel = document.getElementById('rec-f-cat')
      if (mudou && sel) sel.innerHTML = L.opcoesHtml(this._opcoesCat(), this._f.cat)
    },

    _pintarFiltros() {
      const el = document.getElementById('rec-filtros')
      if (!el) return
      const f = this._f
      el.innerHTML = [
        L.campoSelect({ id: 'rec-f-mes', rotulo: 'Mês', campo: 'mes', acao: 'rec-filtro', valor: f.mes,
          opcoes: [['', 'Todos'], ...L.MESES.map((m, i) => [String(i + 1), m])] }),
        L.campoSelect({ id: 'rec-f-ano', rotulo: 'Ano', campo: 'ano', acao: 'rec-filtro', opcoesProntas: this._opcoesAno(f.ano) }),
        L.campoSelect({ id: 'rec-f-cat', rotulo: 'Categoria', campo: 'cat', acao: 'rec-filtro', opcoes: this._opcoesCat(), valor: f.cat }),
        L.campoBusca({ id: 'rec-f-busca', rotulo: 'Buscar', acao: 'rec-busca', valor: f.busca, placeholder: 'Descrição' }),
        '<button type="button" class="ds-btn ds-btn--sm ld-limpar" data-action="rec-limpar-filtros"><i class="fas fa-xmark"></i> Limpar filtros</button>',
      ].join('')
    },

    _pintarChips() {
      const el = document.getElementById('rec-chips')
      if (!el) return
      const t = this._f.tipo
      const chip = (valor, rotulo) => L.chip({ acao: 'rec-chip-tipo', rotulo, ligado: t === valor, extra: { tipo: valor } })
      el.innerHTML = [chip('', 'Todas'), chip('fixas', 'Fixas (recorrentes)'), chip('avulsas', 'Avulsas')].join('')
    },

    _pintarKpis() {
      const el = document.getElementById('rec-kpis')
      const m = this._meta
      if (!el || !m) return
      const pctFixas = m.total > 0 ? Math.round((m.recorrente / m.total) * 100) : 0
      el.innerHTML = L.kpis([
        { rotulo: 'Total recebido', valor: money(m.total), tom: 'ok', dica: `${m.count} ${plural(m.count, 'receita', 'receitas')}` },
        { rotulo: 'Previsto / Pendente', valor: money(m.recorrente), tom: 'info', dica: m.total > 0 ? `${pctFixas}% é renda fixa (recorrente)` : 'Renda fixa do período' },
        m.mediaMensal === null
          ? { rotulo: 'Média por receita', valor: money(m.media), dica: 'Escolha "Todos" no mês para ver a média mensal' }
          : { rotulo: 'Média mensal', valor: money(m.mediaMensal), dica: `${mesesDecorridos(this._f.ano)} ${plural(mesesDecorridos(this._f.ano), 'mês', 'meses')} de ${this._f.ano}` },
      ])
    },

    _pintarGraficos() {
      const el = document.getElementById('rec-graficos')
      if (!el) return
      const fatias = L.topFatias(this._meta?.breakdown || [])
      if (!fatias.length) { el.hidden = true; el.innerHTML = ''; return }
      el.hidden = false
      el.innerHTML = `<article class="ds-card ld-graf ld-graf--donut"><h2 class="ds-eyebrow">Distribuição</h2>${L.donut(fatias, { rotulo: 'Receitas por categoria' })}</article>`
        + `<article class="ds-card ld-graf"><h2 class="ds-eyebrow">Por categoria</h2>${L.barras(fatias, { acao: 'rec-filtro-cat', ativa: this._f.cat })}</article>`
    },

    _celulaDescricao(r) {
      return `<div class="ld-desc"><strong>${esc(r.descricao)}</strong>`
        + (r.observacoes ? `<div class="ld-sub">${esc(r.observacoes)}</div>` : '')
        + `<div class="ld-tags" id="rec-tags-${esc(r.id)}">${this._tagsHtml(this._tagsCache.get(String(r.id)))}</div></div>`
    },

    _pintarLista() {
      const el = document.getElementById('rec-lista')
      if (!el) return
      const f = this._f
      const itens = this._itens
      if (!itens.length) {
        const filtrando = f.tipo || f.cat || f.busca
        el.innerHTML = L.vazio({
          icone: 'fa-seedling',
          texto: filtrando ? 'Nenhuma receita com esses filtros.' : 'Nenhuma receita neste período.',
          botoes: filtrando
            ? '<button type="button" class="ds-btn ds-btn--sm" data-action="rec-limpar-filtros">Limpar filtros</button>'
            : '<button type="button" class="ds-btn ds-btn--primary ds-btn--sm" data-action="rec-nova"><i class="fas fa-plus"></i> Nova receita</button>',
        })
        return
      }
      const pg = L.paginar(itens, f.pagina, TAM)
      f.pagina = pg.pagina
      const linhas = pg.itens.map(r => ({
        id: r.id,
        celulas: [
          this._celulaDescricao(r),
          esc(r.categoria || 'Outros'),
          `<span class="ld-mono">${esc(L.fmtData(r.data))}</span>`,
          esc(MEIOS[r.meio_pagamento] || (r.meio_pagamento ? String(r.meio_pagamento) : '—')),
          ehRecorrente(r) ? '<span class="ds-pill ds-pill--info">Recorrente</span>' : '<span class="ds-pill">Avulsa</span>',
          `<span class="ld-mono ld-valor ld-valor--ok">${esc(money(r.valor))}</span>`,
          `<div class="ld-acoes">${btnIcone('rec-editar', 'fa-pen', 'Editar', r.id)}${btnIcone('rec-duplicar', 'fa-copy', 'Duplicar', r.id)}${btnIcone('rec-excluir', 'fa-trash', 'Excluir', r.id, true)}</div>`,
        ],
      }))
      el.innerHTML = (this._parcial
        ? `<div class="ds-note ds-note--warn ld-aviso"><i class="fas fa-circle-info ds-note__ico"></i><div>Mostrando as ${itens.length} primeiras receitas deste filtro. Use mês, categoria ou busca para afinar.</div></div>` : '')
        + L.tabela({ prefixo: 'rec', rotuloTabela: 'Receitas', selecionados: this._selecionados, linhas,
          colunas: [{ rotulo: 'Descrição' }, { rotulo: 'Categoria' }, { rotulo: 'Data' }, { rotulo: 'Recebimento' }, { rotulo: 'Tipo' }, { rotulo: 'Valor', num: true }, { rotulo: 'Ações', sr: true }] })
        + L.paginacao({ prefixo: 'rec', pagina: pg.pagina, paginas: pg.paginas, total: pg.total })
      L.aplicarIndeterminado(el)
      this._carregarTags(pg.itens.map(r => r.id))
    },

    _pintarLote() {
      const el = document.getElementById('rec-lote')
      if (!el) return
      el.innerHTML = L.barraLote({ prefixo: 'rec', n: this._selecionados.size, acoes: [{ acao: 'rec-lote-excluir', rotulo: 'Excluir', icone: 'fa-trash', tom: 'danger' }] })
    },

    _atualizarSelecao(id) {
      document.getElementById(`rec-row-${id}`)?.classList.toggle('is-sel', this._selecionados.has(String(id)))
      const ids = L.paginar(this._itens, this._f.pagina, TAM).itens.map(r => r.id)
      const estado = L.estadoSel(this._selecionados, ids)
      const todos = document.getElementById('rec-chk-all')
      if (todos) { todos.checked = estado === 'todos'; todos.indeterminate = estado === 'alguns' }
      this._pintarLote()
    },

    // ── Ações ───────────────────────────────────────────────────────────────
    _item(el) { return this._itens.find(r => String(r.id) === String(el?.dataset?.id)) },

    _recomecar() {
      this._f.pagina = 1
      this._selecionados.clear()
      return this.carregar()
    },

    async _excluirLote() {
      const ids = [...this._selecionados].map(Number).filter(n => n > 0)
      const vm = this._vm
      if (!ids.length) return
      const ok = await vm.vmConfirm(`Excluir ${ids.length} ${plural(ids.length, 'receita', 'receitas')} permanentemente?`, { titulo: 'Excluir receitas', corBotao: '#ef4444', textoBotao: `Excluir ${ids.length}`, icone: '<i class="fas fa-trash"></i>' })
      if (!ok) return
      try {
        let feitas = 0
        for (const bloco of L.blocos(ids, 200)) {
          const r = await vm.api('DELETE', 'receitas/bulk', { ids: bloco })
          feitas += Number(r?.excluidas) || 0
        }
        vm.toast(`${feitas} ${plural(feitas, 'receita excluída', 'receitas excluídas')}.`)
        this._selecionados.clear()
        this.carregar()
      } catch (e) { vm.toast(L.erro(e, 'Erro ao excluir.'), 'error') }
    },

    async exportarCSV() {
      const vm = this._vm
      try {
        const dados = await vm.api('GET', `receitas?${this._params(10000)}`)
        const lista = dados?.receitas || []
        if (!lista.length) { vm.toast('Nenhum dado para exportar.', 'warning'); return }
        const cab = ['ID', 'Descrição', 'Categoria', 'Data', 'Valor', 'Recorrente', 'Meio', 'Observações']
        const linhas = lista.map(r => [String(r.id), r.descricao || '', r.categoria || '', L.iso10(r.data), Number(r.valor) || 0, ehRecorrente(r) ? 'Sim' : 'Não', r.meio_pagamento || '', r.observacoes || ''])
        L.baixarCSV(`receitas_${this._f.mes || 'todos'}-${this._f.ano}.csv`, L.montarCSV(cab, linhas))
        vm.toast('CSV exportado.')
      } catch (e) { vm.toast(L.erro(e, 'Erro ao exportar.'), 'error') }
    },
  }

  window.VMDS?.onAction({
    'rec-nova': () => V().modalReceita(),
    'rec-editar': (el) => { const r = M._item(el); if (r) V().modalReceita({ ...r }) },
    'rec-duplicar': (el) => {
      const r = M._item(el)
      if (r) V().modalReceita({ ...r, id: undefined, data: L.hojeISO(), descricao: `${r.descricao || ''} (cópia)` })
    },
    'rec-excluir': async (el) => {
      const r = M._item(el)
      if (!r) return
      const vm = V()
      const ok = await vm.vmConfirm('Deseja excluir esta receita permanentemente?', { titulo: 'Excluir receita', corBotao: '#ef4444', textoBotao: 'Excluir', icone: '<i class="fas fa-trash"></i>' })
      if (!ok) return
      try {
        await vm.api('DELETE', `receitas/${r.id}`)
        M._selecionados.delete(String(r.id))
        vm.toast('Receita excluída.')
        M.carregar()
      } catch (e) { vm.toast(L.erro(e, 'Erro ao excluir.'), 'error') }
    },

    'rec-chip-tipo': (el) => {
      M._f.tipo = el.dataset.tipo || ''
      M._pintarChips()
      M._recomecar()
    },
    'rec-filtro': (el) => {
      const campo = el.dataset.campo
      if (!CAMPOS.includes(campo)) return
      M._f[campo] = el.value
      M._recomecar()
      M._pintarEyebrow()
    },
    'rec-filtro-cat': (el) => {
      const cat = el.dataset.cat || ''
      M._f.cat = M._f.cat === cat ? '' : cat
      const sel = document.getElementById('rec-f-cat')
      if (sel) sel.innerHTML = L.opcoesHtml(M._opcoesCat(), M._f.cat)
      M._recomecar()
    },
    'rec-busca': (el) => {
      M._f.busca = el.value
      if (!M._buscaDeb) M._buscaDeb = L.debounce(() => M._recomecar(), 350)
      M._buscaDeb()
    },
    'rec-limpar-filtros': () => {
      M._f = filtroInicial()
      M._pintarFiltros()
      M._pintarChips()
      M._pintarEyebrow()
      return M._recomecar()
    },
    'rec-recarregar': () => M.carregar(),
    'rec-pag': (el) => {
      const n = Number(el.dataset.pag)
      if (!(n >= 1)) return
      M._f.pagina = n
      M._pintarLista()
    },
    'rec-exportar-csv': () => M.exportarCSV(),

    'rec-sel-item': (el) => {
      L.alternarSel(M._selecionados, el.dataset.id, !!el.checked)
      M._atualizarSelecao(el.dataset.id)
    },
    'rec-sel-todos': (el) => {
      const ids = L.paginar(M._itens, M._f.pagina, TAM).itens.map(r => r.id)
      L.selecionarTodos(M._selecionados, ids, !!el.checked)
      M._pintarLista()
      M._pintarLote()
    },
    'rec-lote-excluir': () => M._excluirLote(),
    'rec-lote-limpar': () => { M._selecionados.clear(); M._pintarLista(); M._pintarLote() },

    'rec-toggle-legado': () => {
      L.definirFlag(FLAG, !L.flag(FLAG))
      V().pageReceitas?.()
    },
  })

  window.VMTerminalReceitas = M
})()
