/**
 * VerdeMais — Busca Global (Ctrl+K / Cmd+K / "/") e Novidades
 * ============================================================================
 * Spec §4.2. Um campo de busca no topo abre uma paleta com 3 grupos fixos:
 *
 *   Ir para         telas do app (local, até 6; ignora acento; entende sinônimos)
 *   Ações rápidas   atalhos de tarefa (local, até 5)
 *   Seus dados      GET /api/busca?q=  (a partir de 2 letras, espera 250 ms, até 8)
 *
 * Também mora aqui o botão "Novidades" (presente) com a gaveta lateral que lista
 * as últimas entregas, escritas em linguagem comum.
 *
 * Zero handler inline: tudo por `data-action` (terminal-actions.js). Todo texto
 * dinâmico passa por esc(). Um único ouvinte de teclado cobre todos os atalhos.
 */
(function () {
  if (window.VMCmd) return

  const esc = (v) => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;')
  const money = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 2 }).format(Number(v) || 0)
  const V = () => window.VM
  const NAV = () => window.VMNav
  const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

  const MAX_IR = 6
  const MAX_ACOES = 5
  const MAX_DADOS = 8
  const ESPERA_MS = 250

  // ── Sinônimos (spec §4.2): termo da pessoa -> telas e/ou ações ────────────
  // `rotas` viram itens em "Ir para"; `acoes` dão destaque em "Ações rápidas".
  const SINONIMOS = [
    { termos: ['incc', 'reajuste', 'parcela a receber', 'venda parcelada'], rotas: ['recebimentos-parcelados'] },
    { termos: ['fgts', 'casa', 'imovel', 'sac', 'price', 'financiamento'], rotas: ['financiamentos'] },
    { termos: ['fatura', 'limite', 'fechamento', 'vencimento', 'cartao'], rotas: ['cartoes'] },
    { termos: ['fatura torta', 'duplicada', 'reparar', 'conferir'], rotas: ['cartoes'], acoes: ['conferir-faturas'] },
    { termos: ['parcela', 'parcelamento', 'comprometido', 'futuro cartao'], rotas: ['analise-cartoes'] },
    { termos: ['atraso', 'atrasada', 'vencida', 'devendo'], rotas: ['despesas'], acoes: ['ver-atrasadas'] },
    { termos: ['assinatura', 'netflix', 'spotify', 'esquecida', 'fantasma'], rotas: ['assinaturas-fantasma'] },
    { termos: ['impulso', 'arrependimento', 'custo oportunidade'], rotas: ['compras-fantasma'] },
    { termos: ['pdf', 'excel', 'planilha', 'exportar', 'imposto', 'ir'], rotas: ['relatorios'], acoes: ['exportar-relatorio'] },
    { termos: ['csv', 'extrato', 'ofx', 'banco', 'importar'], rotas: ['importacao'], acoes: ['importar-csv'] },
    { termos: ['dividir', 'rachar', 'casal', 'compartilhada'], rotas: ['despesas-compartilhadas'] },
    { termos: ['50/30/20', '50 30 20', 'regra', 'essenciais'], rotas: ['regra-503020'] },
    { termos: ['emergencia', 'colchao'], rotas: ['reserva'] },
    { termos: ['caixinha', 'viagem', 'objetivo', '52 semanas'], rotas: ['reservas-esp', 'desafio-52'] },
    { termos: ['quitar', 'amortizar', 'juros', 'desconto', 'antecipar'], rotas: ['amortizacao', 'antecipacao'] },
    { termos: ['score', 'saude', 'nota', 'diagnostico'], rotas: ['diagnostico'] },
    { termos: ['outros', 'bagunca', 'organizar', 'classificar'], rotas: ['organizador'] },
    { termos: ['plano', 'premium', 'assinatura verdemais', 'upgrade'], rotas: ['planos'] },
  ].map(s => ({ ...s, termos: s.termos.map(norm) }))

  /** Pontos do melhor termo que casa com a busca (0 = não casa). */
  function pontosSinonimo(q, termos) {
    let melhor = 0
    for (const t of termos) {
      let p = 0
      if (t === q) p = 90 + t.length
      else if (q.length >= 3 && t.startsWith(q)) p = 70 + q.length
      else if (t.length >= 3 && q.includes(t)) p = 60 + t.length
      if (p > melhor) melhor = p
    }
    return melhor
  }

  /** Pontos do texto contra a busca (0 = não casa). */
  function pontosTexto(q, texto) {
    const t = norm(texto)
    if (!t) return 0
    if (t === q) return 120
    if (t.startsWith(q)) return 100
    if (t.split(/[\s/&·-]+/).some(w => w.startsWith(q))) return 80
    if (q.length >= 3 && t.includes(q)) return 55
    return 0
  }

  // ── Telas pesquisáveis (montadas a partir do menu, fonte única) ───────────
  let _telas = null
  function telas() {
    if (_telas) return _telas
    const nav = NAV()
    if (!nav) return []
    const lista = []
    const vistas = new Set()
    const add = (rota, label, ctx, icone) => {
      if (vistas.has(rota)) return
      vistas.add(rota)
      lista.push({ rota, label, ctx, icone: icone || 'fa-arrow-right' })
    }
    for (const [chave, it] of Object.entries(nav.ITENS)) {
      const rota = nav.alias(it.rota)
      add(rota, it.label, '', it.icone)
      for (const aba of (nav.ABAS[chave] || [])) add(aba.rota, aba.label, it.label, aba.icone)
    }
    // Rotas que existem mas não têm aba própria no menu.
    for (const rota of Object.keys(nav.ROTAS)) {
      if (rota.includes('/')) continue
      const i = nav.info(rota)
      add(rota, i?.titulo || rota, '', 'fa-arrow-right')
    }
    _telas = lista
    return lista
  }
  const telaPorRota = (rota) => telas().find(t => t.rota === rota)

  const PRINCIPAIS = ['dashboard', 'despesas', 'cartoes', 'recorrencias', 'orcamentos', 'metas']

  // ── Ações rápidas ─────────────────────────────────────────────────────────
  const T = () => window.VMTerminalCartoes

  /** Espera a tela de Cartões estar pronta (módulo com a sessão) e roda `fn`. */
  function aoTerCartoes(fn, pronto, tentativas = 30) {
    const t = T()
    if (t && t._vm && (!pronto || pronto(t))) return fn(t)
    if (tentativas <= 0) return V()?.toast?.('Abra a tela de Cartões e tente de novo.', 'info')
    setTimeout(() => aoTerCartoes(fn, pronto, tentativas - 1), 150)
  }

  const ACOES = [
    { id: 'nova-despesa', label: 'Nova despesa', ctx: 'Lançamentos', icone: 'fa-arrow-down', chaves: ['despesa', 'gasto', 'saida', 'lancar', 'pagar', 'conta'],
      run: () => V()?.modalDespesa?.() },
    { id: 'nova-receita', label: 'Nova receita', ctx: 'Lançamentos', icone: 'fa-arrow-up', chaves: ['receita', 'entrada', 'salario', 'ganho', 'lancar'],
      run: () => V()?.modalReceita?.() },
    { id: 'nova-compra-cartao', label: 'Nova compra no cartão', ctx: 'Cartões', icone: 'fa-credit-card', chaves: ['compra', 'cartao', 'parcelada', 'comprei'],
      run: () => {
        V()?.navigate?.('cartoes')
        // Espera a lista de cartões carregar e usa o cartão que ficou selecionado.
        aoTerCartoes((t) => t.novaCompra(t._sel), (t) => !!t._sel)
      } },
    { id: 'importar-csv', label: 'Importar extrato CSV', ctx: 'Lançamentos', icone: 'fa-file-import', chaves: ['csv', 'extrato', 'ofx', 'banco', 'importar'],
      run: () => V()?.navigate?.('importacao') },
    { id: 'conferir-faturas', label: 'Conferir faturas', ctx: 'Cartões', icone: 'fa-clipboard-check', chaves: ['fatura', 'conferir', 'duplicada', 'reparar', 'torta'],
      run: () => {
        V()?.navigate?.('cartoes')
        aoTerCartoes((t) => t.diagnostico())
      } },
    { id: 'ver-atrasadas', label: 'Ver contas atrasadas', ctx: 'Lançamentos', icone: 'fa-triangle-exclamation', chaves: ['atraso', 'atrasada', 'vencida', 'devendo'],
      run: () => window.VMPendencias?.verAtrasadas?.() },
    { id: 'exportar-relatorio', label: 'Exportar relatório', ctx: 'Relatórios', icone: 'fa-file-export', chaves: ['exportar', 'pdf', 'excel', 'planilha', 'imposto', 'relatorio'],
      run: () => V()?.navigate?.('relatorios') },
  ]

  // ── Estado da paleta ──────────────────────────────────────────────────────
  const est = {
    aberta: false,
    q: '',
    ir: [],
    acoes: [],
    dados: { q: '', itens: [], carregando: false, erro: false },
    sel: 0,
    flat: [],
    foco: null,
    timer: null,
    seq: 0,
  }

  function filtrarLocal(qBruta) {
    const q = norm(qBruta)
    if (!q) {
      est.ir = PRINCIPAIS.map(telaPorRota).filter(Boolean).map(t => ({ ...t, tipo: 'rota' }))
      est.acoes = ACOES.slice(0, MAX_ACOES).map(a => ({ ...a, tipo: 'acao' }))
      return
    }

    // Ir para
    const pts = new Map() // rota -> pontos
    const soma = (rota, p) => { if (p > 0 && (pts.get(rota) || 0) < p) pts.set(rota, p) }
    for (const t of telas()) {
      soma(t.rota, Math.max(pontosTexto(q, t.label), t.ctx ? pontosTexto(q, t.ctx) - 40 : 0))
    }
    const boostAcoes = new Map()
    for (const s of SINONIMOS) {
      const p = pontosSinonimo(q, s.termos)
      if (!p) continue
      for (const r of s.rotas) soma(NAV()?.alias(r) || r, p)
      for (const a of (s.acoes || [])) if ((boostAcoes.get(a) || 0) < p) boostAcoes.set(a, p)
    }
    est.ir = [...pts.entries()]
      .map(([rota, p]) => ({ t: telaPorRota(rota), p }))
      .filter(x => x.t)
      .sort((a, b) => b.p - a.p)
      .slice(0, MAX_IR)
      .map(x => ({ ...x.t, tipo: 'rota' }))

    // Ações rápidas
    est.acoes = ACOES
      .map(a => {
        let p = Math.max(pontosTexto(q, a.label), boostAcoes.get(a.id) || 0)
        for (const c of a.chaves) p = Math.max(p, pontosSinonimo(q, [norm(c)]) - 10)
        return { a, p }
      })
      .filter(x => x.p > 0)
      .sort((x, y) => y.p - x.p)
      .slice(0, MAX_ACOES)
      .map(x => ({ ...x.a, tipo: 'acao' }))
  }

  // ── Seus dados (servidor) ─────────────────────────────────────────────────
  const ROTULO_TIPO = { despesa: 'Despesa', receita: 'Receita', cartao: 'Cartão', meta: 'Meta', recorrencia: 'Contrato', financiamento: 'Contrato' }
  const ICONE_TIPO = { despesa: 'fa-arrow-down', receita: 'fa-arrow-up', cartao: 'fa-credit-card', meta: 'fa-bullseye', recorrencia: 'fa-rotate', financiamento: 'fa-file-invoice-dollar' }
  const ORDEM_GRUPO = ['Despesa', 'Receita', 'Cartão', 'Meta', 'Contrato']

  /** Agrupa os itens por tipo na ordem fixa da tela. A mesma ordem vale para o DOM e para est.flat. */
  const agruparDados = (itens) => ORDEM_GRUPO.map(g => ({ g, itens: itens.filter(x => x.grupo === g) })).filter(x => x.itens.length)

  const rotaDoServidor = (r) => {
    const s = String(r ?? '').replace(/^#/, '').trim()
    return /^[a-z0-9\/-]+$/i.test(s) ? s : ''
  }

  function normalizarDado(it) {
    if (!it || typeof it !== 'object') return null
    const grupo = ROTULO_TIPO[it.tipo]
    const rota = rotaDoServidor(it.rota)
    if (!grupo || !rota) return null
    const d = String(it.data || '').slice(0, 10)
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d)
    return {
      tipo: 'dado',
      grupo,
      icone: ICONE_TIPO[it.tipo] || 'fa-circle',
      label: String(it.titulo || '').slice(0, 120) || grupo,
      sub: String(it.subtitulo || '').slice(0, 120),
      valor: it.valor == null || !Number.isFinite(Number(it.valor)) ? null : Number(it.valor),
      data: m ? `${m[3]}/${m[2]}/${m[1]}` : '',
      rota,
    }
  }

  async function buscarDados(qBruta, seq) {
    const vm = V()
    try {
      // Axios direto: o VM.api deixa a resposta pendente se a pessoa mudar de tela.
      const r = await window.axios({
        method: 'GET',
        url: '/api/busca',
        params: { q: qBruta, limit: MAX_DADOS },
        timeout: 10000,
        headers: vm?._tokenLegado ? { Authorization: `Bearer ${vm._tokenLegado}`, 'X-VM-Cliente': 'web' } : {},
      })
      if (seq !== est.seq) return
      const itens = (Array.isArray(r.data?.itens) ? r.data.itens : []).map(normalizarDado).filter(Boolean).slice(0, MAX_DADOS)
      est.dados = { q: qBruta, itens, carregando: false, erro: false }
    } catch {
      if (seq !== est.seq) return
      est.dados = { q: qBruta, itens: [], carregando: false, erro: true }
    }
    pintarLista()
  }

  function agendarDados() {
    clearTimeout(est.timer)
    const q = est.q.trim()
    est.seq += 1
    if (q.length < 2) {
      est.dados = { q: '', itens: [], carregando: false, erro: false }
      return
    }
    est.dados = { ...est.dados, q, carregando: true, erro: false }
    const seq = est.seq
    est.timer = setTimeout(() => buscarDados(q, seq), ESPERA_MS)
  }

  // ── Desenho ───────────────────────────────────────────────────────────────
  function linha(it, i) {
    const ativa = i === est.sel
    const id = `ds-cmd-op-${i}`
    const sub = it.tipo === 'dado'
      ? [it.sub, it.data].filter(Boolean).join(' · ')
      : (it.ctx || '')
    const valor = it.tipo === 'dado' && it.valor != null ? `<span class="ds-cmd__val ds-mono">${money(it.valor)}</span>` : ''
    return `<div class="ds-cmd__item${ativa ? ' is-active' : ''}" role="option" id="${id}" aria-selected="${ativa}" data-action="cmd-select" data-i="${i}">
      <i class="fas ${esc(it.icone)} ds-cmd__ico"></i>
      <span class="ds-cmd__txt"><strong>${esc(it.label)}</strong>${sub ? `<small>${esc(sub)}</small>` : ''}</span>
      ${valor}
    </div>`
  }

  function pintarLista() {
    const lista = document.getElementById('ds-cmd-list')
    if (!lista) return

    const dados = est.dados
    const mostraDados = est.q.trim().length >= 2
    const porGrupo = mostraDados ? agruparDados(dados.itens) : []
    // Índice do DOM (data-i) e est.flat precisam andar juntos: dados na ordem dos grupos, não da API.
    est.flat = [...est.ir, ...est.acoes, ...porGrupo.flatMap(x => x.itens)]
    if (est.sel >= est.flat.length) est.sel = Math.max(0, est.flat.length - 1)

    let i = 0
    const bloco = (titulo, itens, vazio) => {
      if (!itens.length && !vazio) return ''
      const corpo = itens.length ? itens.map(it => linha(it, i++)).join('') : vazio
      return `<div class="ds-cmd__grupo" role="group" aria-label="${esc(titulo)}"><span class="ds-cmd__titulo">${esc(titulo)}</span>${corpo}</div>`
    }

    let html = bloco('Ir para', est.ir, '') + bloco('Ações rápidas', est.acoes, '')

    // Seus dados
    if (!mostraDados) {
      html += `<div class="ds-cmd__grupo"><span class="ds-cmd__titulo">Seus dados</span>
        <p class="ds-cmd__dica">Digite ao menos 2 letras para procurar lançamentos, cartões e metas.</p></div>`
    } else {
      const spin = dados.carregando ? '<span class="ds-cmd__spin" role="status" aria-label="Buscando"></span>' : ''
      let corpo = ''
      if (dados.itens.length) {
        corpo = porGrupo.map(x => `<span class="ds-cmd__sub">${esc(x.g)}</span>${x.itens.map(it => linha(it, i++)).join('')}`).join('')
      } else if (dados.erro) {
        corpo = '<p class="ds-cmd__dica">Não consegui buscar agora. Tente de novo em instantes.</p>'
      } else if (!dados.carregando) {
        corpo = `<p class="ds-cmd__dica">Nenhum lançamento encontrado para "${esc(dados.q)}"</p>`
      }
      html += `<div class="ds-cmd__grupo" role="group" aria-label="Seus dados"><span class="ds-cmd__titulo">Seus dados ${spin}</span>${corpo}</div>`
    }

    if (!est.ir.length && !est.acoes.length && !mostraDados) {
      html = '<p class="ds-cmd__dica">Nada encontrado. Tente outra palavra, como "fatura", "meta" ou "extrato".</p>'
    }
    lista.innerHTML = html
    destacar()
  }

  function destacar() {
    const input = document.getElementById('ds-cmd-input')
    if (input) {
      if (est.flat.length) input.setAttribute('aria-activedescendant', `ds-cmd-op-${est.sel}`)
      else input.removeAttribute('aria-activedescendant')
    }
    const ativo = document.getElementById(`ds-cmd-op-${est.sel}`)
    if (ativo && ativo.scrollIntoView) ativo.scrollIntoView({ block: 'nearest' })
  }

  function mover(delta) {
    if (!est.flat.length) return
    est.sel = (est.sel + delta + est.flat.length) % est.flat.length
    document.querySelectorAll('#ds-cmd-list .ds-cmd__item').forEach((el, idx) => {
      const on = idx === est.sel
      el.classList.toggle('is-active', on)
      el.setAttribute('aria-selected', String(on))
    })
    destacar()
  }

  // ── Abrir / fechar / executar ─────────────────────────────────────────────
  function abrir() {
    if (est.aberta) return
    fecharNovidades()
    est.aberta = true
    est.foco = document.activeElement
    est.q = ''
    est.sel = 0
    est.dados = { q: '', itens: [], carregando: false, erro: false }
    filtrarLocal('')
    const raiz = document.createElement('div')
    raiz.className = 'ds-cmd'
    raiz.id = 'ds-cmd'
    raiz.setAttribute('data-action', 'cmd-fundo')
    raiz.innerHTML = `<div class="ds-cmd__panel" role="dialog" aria-modal="true" aria-label="Busca global">
        <div class="ds-cmd__entrada">
          <i class="fas fa-magnifying-glass" aria-hidden="true"></i>
          <input id="ds-cmd-input" class="ds-cmd__input" type="text" role="combobox" aria-expanded="true" aria-controls="ds-cmd-list"
            aria-autocomplete="list" autocomplete="off" spellcheck="false" maxlength="80"
            placeholder="Buscar telas, ações, lançamentos, cartões e metas" data-action-input="cmd-digitar">
          <kbd class="ds-cmd__kbd ds-mono">Esc</kbd>
        </div>
        <div class="ds-cmd__lista" id="ds-cmd-list" role="listbox" aria-label="Resultados"></div>
        <div class="ds-cmd__rodape ds-micro">Setas para escolher, Enter para abrir, Esc para fechar</div>
      </div>`
    document.body.appendChild(raiz)
    pintarLista()
    document.getElementById('ds-cmd-input')?.focus()
  }

  function fechar() {
    if (!est.aberta) return
    est.aberta = false
    clearTimeout(est.timer)
    est.seq += 1
    document.getElementById('ds-cmd')?.remove()
    const f = est.foco
    est.foco = null
    if (f && f.isConnected && typeof f.focus === 'function') { try { f.focus() } catch { /* sem foco */ } }
  }

  function executar(it) {
    if (!it) return
    fechar()
    const vm = V()
    if (it.tipo === 'acao') return it.run()
    if (it.tipo === 'rota' || it.tipo === 'dado') return vm?.navigate?.(it.rota)
  }

  // ── Novidades ─────────────────────────────────────────────────────────────
  // Do mais novo para o mais antigo. O primeiro `id` é o que marca "visto".
  const CHANGELOG = [
    { id: '2026-12-17-busca-global', data: '2026-12-17', tag: 'Navegação', rota: 'dashboard',
      titulo: 'Busca global com Ctrl+K',
      mudou: 'Um campo de busca no topo (ou as teclas Ctrl+K, Cmd+K e "/") acha telas, ações e seus lançamentos.',
      ajuda: 'Você chega em qualquer lugar do app digitando duas ou três letras, sem procurar no menu.' },
    { id: '2026-12-17-cartoes-acoes', data: '2026-12-17', tag: 'Cartões', rota: 'cartoes',
      titulo: 'Ações completas de Cartões',
      mudou: 'Pagar fatura, conferir faturas duplicadas, ajustar limite e lançar compra ficaram a um clique.',
      ajuda: 'Menos voltas para manter a fatura certa, e o aviso de fatura vencida abre direto no mês certo.' },
    { id: '2026-12-17-menu-enxuto', data: '2026-12-17', tag: 'Navegação', rota: 'dashboard',
      titulo: 'Menu enxuto com 12 itens',
      mudou: 'As 34 telas do menu viraram 12 itens, e o resto virou abas dentro de cada item.',
      ajuda: 'Fica mais fácil achar o que importa. Os links antigos continuam funcionando.' },
    { id: '2026-12-17-pendencias-passadas', data: '2026-12-17', tag: 'Dashboard', rota: 'dashboard',
      titulo: 'Pendências passadas no Início',
      mudou: 'Contas e faturas vencidas aparecem numa faixa no Início, com baixa em lote e escolha da data de pagamento.',
      ajuda: 'Uma conta antiga paga hoje não bagunça os gastos do mês atual.' },
  ]
  const CHAVE_VISTO = 'vm_changelog_visto'
  const lerVisto = () => { try { return localStorage.getItem(CHAVE_VISTO) } catch { return null } }
  const temNovidade = () => lerVisto() !== CHANGELOG[0].id

  const dataBR = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
    return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
  }

  /** HTML dos dois botões da topbar (busca + novidades). */
  function topbarHtml() {
    return `<button type="button" class="ds-cmd-gatilho" data-action="cmd-open" aria-label="Buscar (Ctrl K)" title="Buscar (Ctrl K)">
        <i class="fas fa-magnifying-glass" aria-hidden="true"></i>
        <span class="ds-cmd-gatilho__txt">Buscar telas, ações e lançamentos</span>
        <kbd class="ds-cmd-gatilho__kbd ds-mono">Ctrl K</kbd>
      </button>
      <button type="button" class="ds-icon-btn ds-novidades" id="btn-novidades" data-action="novidades-abrir" aria-label="Novidades do VerdeMais" title="Novidades">
        <i class="fas fa-gift" aria-hidden="true"></i><span class="ds-novidades__ponto" id="novidades-ponto"${temNovidade() ? '' : ' hidden'}></span>
      </button>`
  }

  function removerPonto() {
    document.getElementById('novidades-ponto')?.setAttribute('hidden', '')
  }

  let focoGaveta = null
  function abrirNovidades() {
    if (document.getElementById('ds-drawer')) return
    fechar()
    focoGaveta = document.activeElement
    const itens = CHANGELOG.slice(0, 5)
    const raiz = document.createElement('div')
    raiz.className = 'ds-drawer'
    raiz.id = 'ds-drawer'
    raiz.setAttribute('data-action', 'novidades-fundo')
    raiz.innerHTML = `<aside class="ds-drawer__panel" role="dialog" aria-modal="true" aria-labelledby="ds-drawer-titulo">
        <header class="ds-drawer__head">
          <h2 id="ds-drawer-titulo">Novidades do VerdeMais</h2>
          <button type="button" class="ds-icon-btn" data-action="novidades-fechar" aria-label="Fechar novidades"><i class="fas fa-xmark" aria-hidden="true"></i></button>
        </header>
        <div class="ds-drawer__corpo">
          ${itens.map(n => `<article class="ds-drawer__item">
            <div class="ds-drawer__meta"><time class="ds-mono" datetime="${esc(n.data)}">${esc(dataBR(n.data))}</time><span class="ds-chip">${esc(n.tag)}</span></div>
            <h3>${esc(n.titulo)}</h3>
            <p><b>O que mudou:</b> ${esc(n.mudou)}</p>
            <p><b>Por que ajuda:</b> ${esc(n.ajuda)}</p>
            <button type="button" class="ds-btn ds-btn--sm ds-btn--ghost" data-action="novidade-ir" data-route="${esc(n.rota)}">Testar agora →</button>
          </article>`).join('')}
        </div>
      </aside>`
    document.body.appendChild(raiz)
    try { localStorage.setItem(CHAVE_VISTO, CHANGELOG[0].id) } catch { /* sem armazenamento: o ponto volta no próximo login */ }
    removerPonto()
    raiz.querySelector('[data-action="novidades-fechar"]')?.focus()
  }

  function fecharNovidades() {
    const el = document.getElementById('ds-drawer')
    if (!el) return false
    el.remove()
    const f = focoGaveta
    focoGaveta = null
    if (f && f.isConnected && typeof f.focus === 'function') { try { f.focus() } catch { /* sem foco */ } }
    return true
  }

  // ── Teclado: um único ouvinte ─────────────────────────────────────────────
  const emCampo = (el) => {
    if (!el || !el.tagName) return false
    const tag = el.tagName
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true
  }

  function aoTeclar(ev) {
    const k = ev.key
    // Ctrl+K / Cmd+K alterna a paleta
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey && (k === 'k' || k === 'K')) {
      if (!document.querySelector('.topbar')) return // fora do app (login)
      ev.preventDefault()
      est.aberta ? fechar() : abrir()
      return
    }
    if (est.aberta) {
      if (k === 'ArrowDown') { ev.preventDefault(); mover(1) }
      else if (k === 'ArrowUp') { ev.preventDefault(); mover(-1) }
      else if (k === 'Enter') { ev.preventDefault(); executar(est.flat[est.sel]) }
      else if (k === 'Escape') { ev.preventDefault(); ev.stopPropagation(); fechar() }
      else if (k === 'Tab') { ev.preventDefault(); document.getElementById('ds-cmd-input')?.focus() }
      return
    }
    if (k === 'Escape' && document.getElementById('ds-drawer')) {
      ev.preventDefault()
      ev.stopPropagation()
      fecharNovidades()
      return
    }
    if (k === '/' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !emCampo(ev.target) && !ev.defaultPrevented) {
      if (!document.querySelector('.topbar')) return
      ev.preventDefault()
      abrir()
    }
  }
  if (!window.__vmCmdKeyBound) {
    window.__vmCmdKeyBound = true
    document.addEventListener('keydown', aoTeclar, true)
  }

  // ── Ações (delegação) ─────────────────────────────────────────────────────
  window.VMDS?.onAction({
    'cmd-open': () => abrir(),
    'cmd-fundo': (el, ev) => { if (ev && ev.target === el) fechar() },
    'cmd-digitar': (el) => {
      est.q = String(el.value || '')
      est.sel = 0
      filtrarLocal(est.q)
      agendarDados()
      pintarLista()
    },
    'cmd-select': (el) => {
      const i = Number(el.dataset.i)
      if (Number.isInteger(i)) executar(est.flat[i])
    },
    'novidades-abrir': () => abrirNovidades(),
    'novidades-fechar': () => fecharNovidades(),
    'novidades-fundo': (el, ev) => { if (ev && ev.target === el) fecharNovidades() },
    'novidade-ir': (el) => {
      const rota = String(el.dataset.route || '')
      fecharNovidades()
      if (/^[a-z0-9\/-]+$/i.test(rota)) V()?.navigate?.(rota)
    },
  })

  window.VMCmd = {
    abrir, fechar, abrirNovidades, fecharNovidades, topbarHtml,
    CHANGELOG, SINONIMOS, ACOES,
    // Para teste: o que a busca local devolve, sem desenhar nada.
    _agruparDados: agruparDados,
    _flat: () => est.flat,
    _local: (q) => { filtrarLocal(q); return { ir: est.ir.map(x => x.rota), acoes: est.acoes.map(x => x.id) } },
  }
})()
