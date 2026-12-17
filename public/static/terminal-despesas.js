/**
 * VerdeMais — Despesas (Terminal) · Frente 2, Fase 2A
 * ============================================================================
 * Substitui o `pageDespesas`/`carregarDespesas` do app.js por uma tela que
 * responde, em ordem: quanto saiu, o que ainda falta pagar e o que está
 * atrasado. A tela antiga continua no app.js e volta com
 * `localStorage.vm_despesas_legado = '1'` (link discreto no rodapé).
 *
 * Como os dados fluem:
 *  - UMA chamada traz até LIMITE lançamentos do filtro; a página (25 linhas),
 *    o KPI "Atrasado" e a seleção em lote trabalham sobre essa lista em
 *    memória. Só IDs vão para `data-id`; o objeto fica em `this._itens`.
 *  - "Atrasadas" não existe no backend (só pago/pendente/cancelado): é
 *    pendente com vencimento (ou data) anterior a hoje, filtrado aqui.
 *  - Criar, editar e duplicar abrem `VM.modalDespesa(...)`, o mesmo modal que
 *    o resto do app usa. Quando o modal salva, ele chama `VM.carregarDespesas()`,
 *    que o app.js redireciona para `recarregar()` enquanto esta tela está aberta.
 */
(function () {
  const L = window.VMLedger
  if (!L) return
  const { esc, money, plural } = L

  const FLAG = 'vm_despesas_legado'
  const LIMITE = 2000
  const TAM = 25
  const V = () => window.VM

  const PARCELAS = [['', 'Todas'], ['avista', 'À vista (1x)'], ['multi', 'Parceladas (2x+)'], ['2', '2x'], ['3', '3x'], ['4', '4x'], ['5', '5x'], ['6', '6x'], ['10', '10x'], ['12', '12x'], ['18', '18x'], ['24', '24x'], ['36', '36x'], ['48', '48x'], ['60', '60x']]
  const CAMPOS = ['mes', 'ano', 'cat', 'cartao', 'tag', 'parcelas']
  const safeCor = (c) => (typeof c === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c.trim())) ? c.trim() : ''

  function filtroInicial() {
    const [ano, mes] = L.hojeISO().split('-')
    return { mes: String(Number(mes)), ano, status: '', cat: '', cartao: '', tag: '', parcelas: '', busca: '', pagina: 1, antes: null }
  }

  const btnIcone = (acao, icone, rotulo, id, perigo) =>
    `<button type="button" class="ds-icon-btn${perigo ? ' ld-perigo' : ''}" data-action="${acao}" data-id="${esc(id)}" title="${esc(rotulo)}" aria-label="${esc(rotulo)}"><i class="fas ${icone}"></i></button>`

  const M = {
    _f: null,
    _itens: [],
    _selecionados: new Set(),
    _cartoes: [],
    _tags: [],
    _cats: [],
    _meta: null,
    _atrasadasN: null,
    _seq: 0,
    _periodoAvisos: '',

    // ── Entrada ─────────────────────────────────────────────────────────────
    usar() { return !L.flag(FLAG) },
    ativa() { return !!document.getElementById('ld-despesas') },

    async render(vm) {
      this._vm = vm || V()
      const content = document.getElementById('page-content')
      if (!content) return
      document.body.classList.add('terminal-dashboard-active')
      this._f = this._f || filtroInicial()
      this._selecionados = new Set()
      this._atrasadasN = null
      this._periodoAvisos = ''
      content.innerHTML = this._shell()
      this._pintarFiltros()
      this._pintarChips()
      this._pintarEyebrow()
      window.VMPendencias?.pintarDespesas?.()
      this._carregarListas()
      await this.carregar()
    },

    /** O app.js chama isto no lugar de `carregarDespesas()` enquanto a tela nova está aberta. */
    recarregar() {
      if (!this.ativa()) return
      this._atrasadasN = null
      this._periodoAvisos = ''
      return this.carregar()
    },

    /** Rodapé da tela antiga: link para voltar à versão nova. */
    rodapeLegado() {
      document.getElementById('page-content')?.insertAdjacentHTML('beforeend', L.rodapeLegado('desp-toggle-legado', 'Voltar para a versão nova'))
    },

    _shell() {
      return `<div class="td-dashboard ld ld--despesa" id="ld-despesas">
        <header class="td-dashboard__header">
          <div>
            <span class="ds-eyebrow" id="desp-eyebrow"></span>
            <h1 class="ds-h1" style="margin:6px 0 0">Despesas</h1>
          </div>
          <div class="td-dashboard__header-actions">
            <button type="button" class="ds-btn ds-btn--sm" data-action="desp-exportar-csv"><i class="fas fa-download"></i> CSV</button>
            <button type="button" class="ds-btn ds-btn--sm" data-action="desp-higienizar-outros"><i class="fas fa-wand-magic-sparkles"></i> Reclassificar Outros</button>
            <button type="button" class="ds-btn ds-btn--primary" data-action="desp-nova"><i class="fas fa-plus"></i> Nova</button>
          </div>
        </header>
        <div id="despesas-aviso-org"></div>
        <div id="despesas-juros"></div>
        <div id="despesas-atrasadas"></div>
        <div class="ld-chips" id="desp-chips" role="group" aria-label="Filtrar por situação"></div>
        <div id="desp-kpis"></div>
        <section class="ds-card ds-filters" id="desp-filtros" aria-label="Filtros"></section>
        <section class="ld-graficos" id="desp-graficos" hidden></section>
        <section class="ds-card ld-lista" id="desp-lista">${L.carregando()}</section>
        <div id="desp-lote"></div>
        ${L.rodapeLegado('desp-toggle-legado', 'Usar versão anterior')}
      </div>`
    },

    // ── Dados ───────────────────────────────────────────────────────────────
    _params(limite, todasAtrasadas) {
      const f = this._f
      const atr = f.status === 'atrasado'
      const p = new URLSearchParams({ limit: String(limite), offset: '0' })
      if (!atr && !todasAtrasadas) {
        p.set('ano', f.ano)
        if (f.mes) p.set('mes', f.mes)
      }
      if (todasAtrasadas) { p.set('status', 'pendente'); return p }
      if (f.status) p.set('status', atr ? 'pendente' : f.status)
      if (f.cat) p.set('categoria', f.cat)
      if (f.busca) p.set('busca', f.busca)
      if (f.cartao === '__sem_cartao__') p.set('sem_cartao', '1')
      else if (f.cartao === '__com_cartao__') p.set('com_cartao', '1')
      else if (f.cartao) p.set('cartao_id', f.cartao)
      if (f.tag === '__sem_tag__') p.set('sem_tag', '1')
      else if (f.tag) p.set('tag_id', f.tag)
      if (f.parcelas) p.set('parcelas', f.parcelas)
      return p
    },

    async _buscar(limite) {
      const dados = await this._vm.api('GET', `despesas?${this._params(limite)}`)
      let lista = dados?.despesas || []
      if (this._f.status === 'atrasado') {
        const hoje = L.hojeISO()
        lista = lista.filter(d => L.ehAtrasada(d, hoje))
      }
      return { dados: dados || {}, lista }
    },

    /** Quantas pendentes já passaram do dia limite, em qualquer mês. Guardado até algo mudar. */
    async _contarAtrasadas() {
      if (this._atrasadasN !== null) return this._atrasadasN
      try {
        const r = await this._vm.api('GET', `despesas?${this._params(LIMITE, true)}`)
        const hoje = L.hojeISO()
        this._atrasadasN = (r?.despesas || []).filter(d => L.ehAtrasada(d, hoje)).length
      } catch (e) {
        this._atrasadasN = this._atrasadasN ?? 0
      }
      return this._atrasadasN
    },

    async _carregarListas() {
      const vm = this._vm
      const [c, t] = await Promise.all([
        vm.api('GET', 'cartoes').catch(() => ({})),
        vm.api('GET', 'tags').catch(() => []),
      ])
      this._cartoes = Array.isArray(c?.cartoes) ? c.cartoes : []
      this._tags = Array.isArray(t) ? t : (Array.isArray(t?.tags) ? t.tags : [])
      this._atualizarSelect('desp-f-cartao', this._opcoesCartao(), this._f.cartao)
      this._atualizarSelect('desp-f-tag', this._opcoesTag(), this._f.tag)
    },

    async carregar() {
      const seq = ++this._seq
      const f = this._f
      const lista = document.getElementById('desp-lista')
      if (!lista) return
      lista.innerHTML = L.carregando()
      this._pintarEyebrow()
      try {
        const [{ dados, lista: itens }, nAtr] = await Promise.all([this._buscar(LIMITE), this._contarAtrasadas()])
        if (seq !== this._seq || !this.ativa()) return
        const hoje = L.hojeISO()
        const atr = f.status === 'atrasado'
        this._itens = itens
        this._parcial = !atr && Number(dados.total_count) > itens.length
        for (const id of [...this._selecionados]) if (!itens.some(d => String(d.id) === id)) this._selecionados.delete(id)

        const atrasados = itens.filter(d => L.ehAtrasada(d, hoje))
        const totalOk = atr ? L.somar(itens) : Number(dados.total) || 0
        this._meta = {
          total: totalOk,
          count: atr ? itens.length : Number(dados.total_count) || itens.length,
          pago: atr ? 0 : Number(dados.total_pago) || 0,
          countPago: atr ? 0 : Number(dados.count_pago) || 0,
          pendente: atr ? totalOk : Number(dados.total_pendente) || 0,
          countPendente: atr ? itens.length : Number(dados.count_pendente) || 0,
          atrasado: L.somar(atrasados),
          countAtrasado: atrasados.length,
          breakdown: atr ? L.porCategoria(itens) : (dados.categorias_breakdown || []),
        }
        this._nAtrasadas = nAtr
        this._sincronizarCategorias()
        this._pintarChips()
        this._pintarKpis()
        this._pintarGraficos()
        this._pintarLista()
        this._pintarLote()
        this._avisos()
      } catch (e) {
        if (seq !== this._seq || !this.ativa()) return
        lista.innerHTML = L.erroHtml('desp-recarregar', L.erro(e, 'Não foi possível carregar as despesas.'))
      }
    },

    /** Faixa de juros e aviso da Central de Organização: só quando o período muda. */
    _avisos() {
      const f = this._f
      const vm = this._vm
      const chave = f.status === 'atrasado' ? 'atrasado' : `${f.mes}|${f.ano}`
      if (chave === this._periodoAvisos) return
      this._periodoAvisos = chave
      if (f.status === 'atrasado') {
        for (const id of ['despesas-juros', 'despesas-aviso-org']) { const el = document.getElementById(id); if (el) el.innerHTML = '' }
        return
      }
      vm._bannerJuros?.(f.mes, f.ano)
      vm._avisoOrganizador?.(f.mes, f.ano)
    },

    // ── Pintura ─────────────────────────────────────────────────────────────
    _pintarEyebrow() {
      const el = document.getElementById('desp-eyebrow')
      if (!el) return
      const f = this._f
      const periodo = f.status === 'atrasado' ? 'Atrasadas' : f.mes ? `${L.MESES[Number(f.mes) - 1] || ''} ${f.ano}` : `Todo o ano ${f.ano}`
      el.textContent = `Saídas · ${periodo}`
    },

    _opcoesAno(ano) {
      const vm = this._vm
      if (vm?._anosOpcoes) return vm._anosOpcoes(ano)
      const a = Number(ano) || new Date().getFullYear()
      return [a - 2, a - 1, a, a + 1].map(x => `<option value="${x}"${x === a ? ' selected' : ''}>${x}</option>`).join('')
    },
    _opcoesCartao() {
      return [['', 'Todos'], ['__com_cartao__', 'Com cartão'], ['__sem_cartao__', 'Sem cartão'],
        ...this._cartoes.map(c => [String(c.id), `${c.nome}${c.bandeira ? ` (${c.bandeira})` : ''}`])]
    },
    _opcoesTag() {
      const usos = (t) => Number(t.usos_despesas) || 0
      const ord = [...this._tags].sort((a, b) => usos(b) - usos(a) || String(a.nome).localeCompare(String(b.nome)))
      return [['', 'Todas'], ['__sem_tag__', 'Sem tag'], ...ord.map(t => [String(t.id), String(t.nome)])]
    },
    _opcoesCat() {
      const base = this._vm?._CATS_DESPESA || ['Outros']
      const todas = [...new Set([...(this._f.cat ? [this._f.cat] : []), ...base, ...this._cats])]
      return [['', 'Todas'], ...todas.map(c => [c, c])]
    },
    _atualizarSelect(id, opcoes, valor) {
      const el = document.getElementById(id)
      if (el) el.innerHTML = L.opcoesHtml(opcoes, valor)
    },
    _sincronizarCategorias() {
      const novas = (this._meta?.breakdown || []).map(b => b?.categoria).filter(Boolean)
      let mudou = false
      for (const c of novas) if (!this._cats.includes(c)) { this._cats.push(c); mudou = true }
      if (mudou) this._atualizarSelect('desp-f-cat', this._opcoesCat(), this._f.cat)
    },

    _pintarFiltros() {
      const el = document.getElementById('desp-filtros')
      if (!el) return
      const f = this._f
      const atr = f.status === 'atrasado'
      el.innerHTML = [
        L.campoSelect({ id: 'desp-f-mes', rotulo: 'Mês', campo: 'mes', acao: 'desp-filtro', valor: f.mes, desabilitado: atr,
          opcoes: [['', 'Todos'], ...L.MESES.map((m, i) => [String(i + 1), m])] }),
        L.campoSelect({ id: 'desp-f-ano', rotulo: 'Ano', campo: 'ano', acao: 'desp-filtro', desabilitado: atr,
          opcoesProntas: atr ? '<option value="">Todos</option>' : this._opcoesAno(f.ano) }),
        L.campoSelect({ id: 'desp-f-cat', rotulo: 'Categoria', campo: 'cat', acao: 'desp-filtro', opcoes: this._opcoesCat(), valor: f.cat }),
        L.campoSelect({ id: 'desp-f-cartao', rotulo: 'Cartão', campo: 'cartao', acao: 'desp-filtro', opcoes: this._opcoesCartao(), valor: f.cartao }),
        L.campoSelect({ id: 'desp-f-tag', rotulo: 'Tag', campo: 'tag', acao: 'desp-filtro', opcoes: this._opcoesTag(), valor: f.tag }),
        L.campoSelect({ id: 'desp-f-parcelas', rotulo: 'Parcelas', campo: 'parcelas', acao: 'desp-filtro', opcoes: PARCELAS, valor: f.parcelas }),
        L.campoBusca({ id: 'desp-f-busca', rotulo: 'Buscar', acao: 'desp-busca', valor: f.busca, placeholder: 'Descrição' }),
        '<button type="button" class="ds-btn ds-btn--sm ld-limpar" data-action="desp-limpar-filtros"><i class="fas fa-xmark"></i> Limpar filtros</button>',
      ].join('')
    },

    _pintarChips() {
      const el = document.getElementById('desp-chips')
      if (!el) return
      const f = this._f
      const n = this._nAtrasadas || 0
      const chip = (st, rotulo, extra) => L.chip({ acao: 'desp-chip-status', rotulo, ligado: f.status === st, extra: { status: st }, ...extra })
      el.innerHTML = [
        chip('', 'Todos ativos'),
        chip('pendente', 'Pendentes'),
        chip('pago', 'Pagos'),
        L.chip({ acao: 'desp-filtro-atrasadas', rotulo: `Atrasadas (${n})`, ligado: f.status === 'atrasado', neg: n > 0, extra: { status: 'atrasado' } }),
        chip('cancelado', 'Cancelados'),
      ].join('')
    },

    _pintarKpis() {
      const el = document.getElementById('desp-kpis')
      const m = this._meta
      if (!el || !m) return
      const atr = this._f.status === 'atrasado'
      const pct = m.total > 0 ? Math.round((m.pago / m.total) * 100) : 0
      el.innerHTML = L.kpis([
        { rotulo: atr ? 'Total em atraso' : 'Total do período', valor: money(m.total), dica: `${m.count} ${plural(m.count, 'despesa', 'despesas')}` },
        { rotulo: 'Pago', valor: money(m.pago), tom: 'ok', dica: `${pct}% do total · ${m.countPago} ${plural(m.countPago, 'item', 'itens')}` },
        { rotulo: 'Pendente', valor: money(m.pendente), tom: m.pendente > 0 ? 'warn' : '', dica: `${m.countPendente} a pagar` },
        { rotulo: 'Atrasado', valor: money(m.atrasado), tom: m.atrasado > 0 ? 'neg' : '', dica: m.countAtrasado ? `${m.countAtrasado} ${plural(m.countAtrasado, 'vencida', 'vencidas')}` : 'Nada vencido' },
      ])
    },

    _pintarGraficos() {
      const el = document.getElementById('desp-graficos')
      if (!el) return
      const fatias = L.topFatias(this._meta?.breakdown || [])
      if (!fatias.length) { el.hidden = true; el.innerHTML = ''; return }
      el.hidden = false
      el.innerHTML = `<article class="ds-card ld-graf ld-graf--donut"><h2 class="ds-eyebrow">Distribuição</h2>${L.donut(fatias, { rotulo: 'Despesas por categoria' })}</article>`
        + `<article class="ds-card ld-graf"><h2 class="ds-eyebrow">Por categoria</h2>${L.barras(fatias, { acao: 'desp-filtro-cat', ativa: this._f.cat })}</article>`
    },

    _statusPill(d, hoje) {
      if (d.status === 'cancelado') return '<span class="ds-pill">Cancelado</span>'
      if (d.status === 'pago') return '<span class="ds-pill ds-pill--ok">Pago</span>'
      if (L.ehAtrasada(d, hoje)) { const n = L.diasAtraso(d, hoje); return `<span class="ds-pill ds-pill--neg">Atrasado · ${n}d</span>` }
      return '<span class="ds-pill ds-pill--warn">Pendente</span>'
    },

    _celulaDescricao(d) {
      const parcelas = Number(d.numero_parcelas) > 1
        ? ` <button type="button" class="ds-pill ds-pill--info ld-parcela" data-action="desp-grupo-parcela" data-id="${esc(d.id)}" title="Ver todas as parcelas da compra">${esc(d.parcela_atual)}/${esc(d.numero_parcelas)}${Number(d.valor_juros) > 0 ? ` · juros ${esc(money(d.valor_juros))}` : ''}</button>`
        : ''
      const tags = (d.tags || []).map(t => {
        const cor = safeCor(t.cor)
        return `<span class="ds-pill ld-tag"${cor ? ` style="--tag:${cor}"` : ''}>${esc(t.nome)}</span>`
      }).join('')
      return `<div class="ld-desc"><strong>${esc(d.descricao)}</strong>${parcelas}`
        + (d.observacoes ? `<div class="ld-sub">${esc(d.observacoes)}</div>` : '')
        + (tags ? `<div class="ld-tags">${tags}</div>` : '') + '</div>'
    },

    _celulaData(d, hoje) {
      const dc = L.iso10(d.data_compra)
      const dd = L.iso10(d.data)
      const linhas = [`<span class="ld-mono">${esc(L.fmtData(d.data))}</span>`]
      if (dc && dc !== dd) linhas.push(`<div class="ld-sub" title="O dia acima é o vencimento da fatura do cartão">comprado em ${esc(L.fmtData(dc))}</div>`)
      if (d.status === 'pago' && d.data_pagamento) linhas.push(`<div class="ld-sub ld-sub--ok">pago em ${esc(L.fmtData(d.data_pagamento))}</div>`)
      else if (d.status === 'pendente' && L.iso10(d.vencimento) && !L.ehAtrasada(d, hoje)) linhas.push(`<div class="ld-sub">vence ${esc(L.fmtDataCurta(d.vencimento))}</div>`)
      return linhas.join('')
    },

    _pintarLista() {
      const el = document.getElementById('desp-lista')
      if (!el) return
      const f = this._f
      const itens = this._itens
      if (!itens.length) {
        const filtrando = f.status || f.cat || f.busca || f.cartao || f.tag || f.parcelas
        el.innerHTML = L.vazio({
          icone: 'fa-receipt',
          texto: filtrando ? 'Nenhuma despesa com esses filtros.' : 'Nenhuma despesa neste período.',
          botoes: filtrando
            ? '<button type="button" class="ds-btn ds-btn--sm" data-action="desp-limpar-filtros">Limpar filtros</button>'
            : '<button type="button" class="ds-btn ds-btn--primary ds-btn--sm" data-action="desp-nova"><i class="fas fa-plus"></i> Nova despesa</button>',
        })
        return
      }
      const hoje = L.hojeISO()
      const pg = L.paginar(itens, f.pagina, TAM)
      f.pagina = pg.pagina
      const linhas = pg.itens.map(d => ({
        id: d.id,
        tom: d.status === 'cancelado' ? 'mudo' : L.ehAtrasada(d, hoje) ? 'neg' : '',
        celulas: [
          this._celulaDescricao(d),
          `${esc(d.categoria || 'Outros')}<div class="ld-sub">${d.fixa_ou_variavel === 'fixa' ? 'Fixa' : 'Variável'}</div>`,
          this._celulaData(d, hoje),
          this._statusPill(d, hoje),
          `<span class="ld-mono ld-valor">${esc(money(d.valor))}</span>`,
          `<div class="ld-acoes">${d.status === 'pendente'
            ? btnIcone('desp-pagar', 'fa-check', 'Marcar como paga', d.id)
            : btnIcone('desp-reabrir', 'fa-rotate-left', 'Reabrir como pendente', d.id)}`
            + `${btnIcone('desp-editar', 'fa-pen', 'Editar', d.id)}${btnIcone('desp-duplicar', 'fa-copy', 'Duplicar', d.id)}${btnIcone('desp-excluir', 'fa-trash', 'Excluir', d.id, true)}</div>`,
        ],
      }))
      el.innerHTML = (this._parcial
        ? `<div class="ds-note ds-note--warn ld-aviso"><i class="fas fa-circle-info ds-note__ico"></i><div>Mostrando as ${itens.length} primeiras despesas deste filtro. Use mês, categoria ou busca para afinar.</div></div>` : '')
        + L.tabela({ prefixo: 'desp', rotuloTabela: 'Despesas', selecionados: this._selecionados, linhas,
          colunas: [{ rotulo: 'Descrição' }, { rotulo: 'Categoria' }, { rotulo: 'Data' }, { rotulo: 'Status' }, { rotulo: 'Valor', num: true }, { rotulo: 'Ações', sr: true }] })
        + L.paginacao({ prefixo: 'desp', pagina: pg.pagina, paginas: pg.paginas, total: pg.total })
      L.aplicarIndeterminado(el)
    },

    _pintarLote() {
      const el = document.getElementById('desp-lote')
      if (!el) return
      el.innerHTML = L.barraLote({
        prefixo: 'desp', n: this._selecionados.size,
        acoes: [
          { acao: 'desp-lote-pagar', rotulo: 'Pagar em lote', icone: 'fa-check', tom: 'primary' },
          { acao: 'desp-lote-pendente', rotulo: 'Pendente', icone: 'fa-rotate-left' },
          { acao: 'desp-lote-excluir', rotulo: 'Excluir', icone: 'fa-trash', tom: 'danger' },
        ],
      })
    },

    /** Atualiza só a seleção (linha, checkbox do cabeçalho e barra), sem redesenhar a tabela. */
    _atualizarSelecao(id) {
      const linha = document.getElementById(`desp-row-${id}`)
      if (linha) linha.classList.toggle('is-sel', this._selecionados.has(String(id)))
      const ids = L.paginar(this._itens, this._f.pagina, TAM).itens.map(d => d.id)
      const estado = L.estadoSel(this._selecionados, ids)
      const todos = document.getElementById('desp-chk-all')
      if (todos) { todos.checked = estado === 'todos'; todos.indeterminate = estado === 'alguns' }
      this._pintarLote()
    },

    // ── Ações ───────────────────────────────────────────────────────────────
    _item(el) { return this._itens.find(d => String(d.id) === String(el?.dataset?.id)) },

    _recomecar() {
      this._f.pagina = 1
      this._selecionados.clear()
      return this.carregar()
    },

    _definirStatus(st) {
      const f = this._f
      const novo = st === 'atrasado' && f.status === 'atrasado' ? '' : st
      if (novo === 'atrasado' && f.status !== 'atrasado') { f.antes = { mes: f.mes, ano: f.ano }; f.mes = '' }
      else if (novo !== 'atrasado' && f.status === 'atrasado' && f.antes) { f.mes = f.antes.mes; f.ano = f.antes.ano; f.antes = null }
      f.status = novo
      this._pintarFiltros()
      this._pintarChips()
      return this._recomecar()
    },

    /** Vencimento original quando a conta é de mês anterior; senão, hoje. */
    _sugerida(d, hoje) {
      const doBackend = window.VMPendencias?.sugeridaParaDespesa?.(d.id)
      if (doBackend) return doBackend
      const lim = L.dataLimite(d)
      return lim && lim < hoje && lim.slice(0, 7) < hoje.slice(0, 7) ? lim : hoje
    },

    /** Depois de qualquer mudança: refaz a lista e as pendências do passado. */
    _aposMudanca() {
      this._atrasadasN = null
      window.VMPendencias?.invalidar?.()
      window.VMPendencias?.carregar?.(true)?.then(() => window.VMPendencias?.pintarDespesas?.())
      return this.carregar()
    },

    _abrirPagar(d) {
      const vm = this._vm
      const hoje = L.hojeISO()
      const sug = this._sugerida(d, hoje)
      L.abrirModalData({
        titulo: 'Marcar como paga',
        detalhe: `${d.descricao} · ${money(d.valor)}`,
        sugerida: sug,
        dica: sug !== hoje
          ? `Usamos o vencimento original (${L.fmtData(sug)}) para não somar uma conta antiga nos gastos deste mês. Se você pagou em outro dia, ajuste a data.`
          : 'Informe a data real do pagamento para manter o mês correto.',
        rotuloOk: 'Confirmar pagamento',
        aoConfirmar: async (data) => {
          await vm.api('PATCH', `despesas/${d.id}/status`, { status: 'pago', data_pagamento: data })
          vm.toast('Despesa paga.')
          this._aposMudanca()
        },
      })
    },

    _idsSelecionados() { return [...this._selecionados].map(Number).filter(n => n > 0) },

    _abrirPagarLote() {
      const ids = this._idsSelecionados()
      if (!ids.length) return
      const vm = this._vm
      L.abrirModalData({
        titulo: `Pagar ${ids.length} ${plural(ids.length, 'despesa', 'despesas')}`,
        detalhe: 'Todas recebem a mesma data de pagamento. Só as pendentes são alteradas.',
        sugerida: L.hojeISO(),
        rotuloOk: `Pagar ${ids.length}`,
        aoConfirmar: async (data) => {
          let feitas = 0
          for (const bloco of L.blocos(ids, 200)) {
            const r = await vm.api('PATCH', 'despesas/bulk-pagar', { ids: bloco, data_pagamento: data })
            feitas += Number(r?.atualizadas) || 0
          }
          vm.toast(`${feitas} ${plural(feitas, 'despesa marcada', 'despesas marcadas')} como ${plural(feitas, 'paga', 'pagas')}.`)
          this._selecionados.clear()
          this._aposMudanca()
        },
      })
    },

    async _pendenteLote() {
      const ids = this._idsSelecionados()
      const vm = this._vm
      if (!ids.length) return
      const ok = await vm.vmConfirm(`Reverter ${ids.length} ${plural(ids.length, 'despesa', 'despesas')} para Pendente?`, { titulo: 'Reverter para pendente', corBotao: '#F2C94C', textoBotao: `Reverter ${ids.length}`, icone: '<i class="fas fa-rotate-left"></i>' })
      if (!ok) return
      try {
        let feitas = 0
        for (const bloco of L.blocos(ids, 200)) {
          const r = await vm.api('PATCH', 'despesas/bulk-pendente', { ids: bloco })
          feitas += Number(r?.atualizadas) || 0
        }
        vm.toast(`${feitas} ${plural(feitas, 'despesa revertida', 'despesas revertidas')} para pendente.`)
        this._selecionados.clear()
        this._aposMudanca()
      } catch (e) { vm.toast(L.erro(e, 'Erro ao reverter despesas.'), 'error') }
    },

    async _excluirLote() {
      const ids = this._idsSelecionados()
      const vm = this._vm
      if (!ids.length) return
      const ok = await vm.vmConfirm(`Excluir ${ids.length} ${plural(ids.length, 'despesa', 'despesas')} permanentemente?`, { titulo: 'Excluir despesas', corBotao: '#ef4444', textoBotao: `Excluir ${ids.length}`, icone: '<i class="fas fa-trash"></i>' })
      if (!ok) return
      try {
        let feitas = 0
        for (const bloco of L.blocos(ids, 200)) {
          const r = await vm.api('DELETE', 'despesas/bulk', { ids: bloco })
          feitas += Number(r?.excluidas) || 0
        }
        vm.toast(`${feitas} ${plural(feitas, 'despesa excluída', 'despesas excluídas')}.`)
        this._selecionados.clear()
        this._aposMudanca()
      } catch (e) { vm.toast(L.erro(e, 'Erro ao excluir.'), 'error') }
    },

    async exportarCSV() {
      const vm = this._vm
      try {
        const { lista } = await this._buscar(10000)
        if (!lista.length) { vm.toast('Nenhum dado para exportar.', 'warning'); return }
        const cab = ['ID', 'Descrição', 'Categoria', 'Data', 'Data da compra', 'Vencimento', 'Valor', 'Status', 'Tipo', 'Meio Pagamento', 'Parcela', 'Total Parcelas', 'Pago em', 'Tags']
        const linhas = lista.map(r => [
          String(r.id), r.descricao || '', r.categoria || '', L.iso10(r.data), L.iso10(r.data_compra) || L.iso10(r.data), L.iso10(r.vencimento),
          Number(r.valor) || 0, r.status || '', r.fixa_ou_variavel || '', r.meio_pagamento || '',
          r.parcela_atual ? String(r.parcela_atual) : '', r.numero_parcelas ? String(r.numero_parcelas) : '',
          L.iso10(r.data_pagamento), (r.tags || []).map(t => t.nome).join(', '),
        ])
        const f = this._f
        const nome = f.status === 'atrasado' ? 'despesas_atrasadas.csv' : `despesas_${f.mes || 'todos'}-${f.ano}.csv`
        L.baixarCSV(nome, L.montarCSV(cab, linhas))
        vm.toast('CSV exportado.')
      } catch (e) { vm.toast(L.erro(e, 'Erro ao exportar.'), 'error') }
    },
  }

  // ── Registro de ações ─────────────────────────────────────────────────────
  window.VMDS?.onAction({
    'desp-nova': () => V().modalDespesa(),
    'desp-editar': (el) => { const d = M._item(el); if (d) V().modalDespesa({ ...d }) },
    'desp-duplicar': (el) => {
      const d = M._item(el)
      if (!d) return
      V().modalDespesa({
        ...d, id: undefined, data: L.hojeISO(), vencimento: null, status: 'pendente', data_pagamento: null,
        parcelado: false, numero_parcelas: 1, parcela_atual: 1, purchase_group_id: null,
        descricao: `${d.descricao || ''} (cópia)`,
      })
    },
    'desp-pagar': (el) => { const d = M._item(el); if (d) M._abrirPagar(d) },
    'desp-reabrir': async (el) => {
      const d = M._item(el)
      if (!d) return
      try {
        await V().api('PATCH', `despesas/${d.id}/status`, { status: 'pendente' })
        V().toast('Despesa reaberta como pendente.')
        M._aposMudanca()
      } catch (e) { V().toast(L.erro(e, 'Erro ao atualizar.'), 'error') }
    },
    'desp-excluir': async (el) => {
      const d = M._item(el)
      if (!d) return
      const vm = V()
      const ok = await vm.vmConfirm('Deseja excluir esta despesa permanentemente?', { titulo: 'Excluir despesa', corBotao: '#ef4444', textoBotao: 'Excluir', icone: '<i class="fas fa-trash"></i>' })
      if (!ok) return
      try {
        await vm.api('DELETE', `despesas/${d.id}`)
        M._selecionados.delete(String(d.id))
        vm.toast('Despesa excluída.')
        M._aposMudanca()
      } catch (e) { vm.toast(L.erro(e, 'Erro ao excluir.'), 'error') }
    },
    'desp-grupo-parcela': (el) => {
      const d = M._item(el)
      if (!d) return
      V().filtrarGrupoParcela?.(d.purchase_group_id || '', d.numero_parcelas, String(d.descricao || '').replace(/\s*\(\d+\/\d+\)$/, ''))
    },

    'desp-chip-status': (el) => M._definirStatus(el.dataset.status || ''),
    'desp-filtro-atrasadas': () => M._definirStatus('atrasado'),
    'desp-filtro': (el) => {
      const campo = el.dataset.campo
      if (!CAMPOS.includes(campo)) return
      M._f[campo] = el.value
      M._recomecar()
      M._pintarEyebrow()
    },
    'desp-filtro-cat': (el) => {
      const cat = el.dataset.cat || ''
      M._f.cat = M._f.cat === cat ? '' : cat
      M._atualizarSelect('desp-f-cat', M._opcoesCat(), M._f.cat)
      M._recomecar()
    },
    'desp-busca': (el) => {
      M._f.busca = el.value
      if (!M._buscaDeb) M._buscaDeb = L.debounce(() => M._recomecar(), 350)
      M._buscaDeb()
    },
    'desp-limpar-filtros': () => {
      M._f = filtroInicial()
      M._pintarFiltros()
      M._pintarChips()
      return M._recomecar()
    },
    'desp-recarregar': () => M.carregar(),
    'desp-pag': (el) => {
      const n = Number(el.dataset.pag)
      if (!(n >= 1)) return
      M._f.pagina = n
      M._pintarLista()
    },

    'desp-higienizar-outros': () => V().modalHigienizarOutros?.(),
    'desp-exportar-csv': () => M.exportarCSV(),

    'desp-sel-item': (el) => {
      L.alternarSel(M._selecionados, el.dataset.id, !!el.checked)
      M._atualizarSelecao(el.dataset.id)
    },
    'desp-sel-todos': (el) => {
      const ids = L.paginar(M._itens, M._f.pagina, TAM).itens.map(d => d.id)
      L.selecionarTodos(M._selecionados, ids, !!el.checked)
      M._pintarLista()
      M._pintarLote()
    },
    'desp-lote-pagar': () => M._abrirPagarLote(),
    'desp-lote-pendente': () => M._pendenteLote(),
    'desp-lote-excluir': () => M._excluirLote(),
    'desp-lote-limpar': () => { M._selecionados.clear(); M._pintarLista(); M._pintarLote() },

    'desp-toggle-legado': () => {
      L.definirFlag(FLAG, !L.flag(FLAG))
      V().pageDespesas?.()
    },
  })

  window.VMTerminalDespesas = M
})()
