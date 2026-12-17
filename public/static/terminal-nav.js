/* ============================================================================
 * VerdeMais — Navegação enxuta (34 → 12 itens em 4 grupos + rodapé)
 * ----------------------------------------------------------------------------
 * Fonte única de verdade do menu. Cada rota antiga continua existindo (mesma
 * URL, mesmo handler em `VM.navigate`): ela só passa a ser uma SUB-ABA do item
 * pai, que fica destacado na sidebar. Nenhum link, bookmark ou notificação
 * antiga quebra.
 *
 * Zero handler inline: cliques usam `data-action="nav-go" data-route="…"`
 * (delegação em terminal-actions.js).
 * Spec: Shared/verdemais/spec-frente2-navegacao-cartoes-despesas.md §1.
 * ========================================================================== */
(() => {
  const esc = (v) => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;')

  // Rotas que viraram apelido de outra (a URL antiga segue funcionando).
  const ALIASES = {
    diagnostico: 'ia',    // link quebrado em terminal-dashboard.js: a tela real é `ia`
    planos: 'perfil',     // 4 CTAs apontavam para uma rota que nunca existiu
  }

  // ── Os 4 grupos e os 12 itens ───────────────────────────────────────────
  // `rota` = para onde o clique no item leva; `badge` = selo dinâmico.
  const GRUPOS = [
    { id: 'grp-dia-a-dia', rotulo: 'Dia a Dia', itens: ['dashboard', 'despesas', 'cartoes', 'recorrencias'] },
    { id: 'grp-planejamento', rotulo: 'Planejamento', itens: ['orcamentos', 'metas', 'investimentos'] },
    { id: 'grp-dividas', rotulo: 'Dívidas', itens: ['financiamentos'] },
    { id: 'grp-analises', rotulo: 'Análises & IA', itens: ['diagnostico', 'relatorios', 'organizador', 'assistente'] },
  ]

  const ITENS = {
    dashboard:      { label: 'Início', icone: 'fa-house', rota: 'dashboard' },
    despesas:       { label: 'Lançamentos', icone: 'fa-arrow-right-arrow-left', rota: 'despesas', badge: { id: 'badge-atrasadas', tom: 'neg' } },
    cartoes:        { label: 'Cartões', icone: 'fa-credit-card', rota: 'cartoes', badge: { id: 'badge-cartoes-alerta', tom: 'neg' } },
    recorrencias:   { label: 'Contas Fixas & Agenda', icone: 'fa-calendar-check', rota: 'recorrencias', badge: { id: 'badge-lembretes', tom: 'warn' } },
    orcamentos:     { label: 'Orçamentos', icone: 'fa-sliders', rota: 'orcamentos' },
    metas:          { label: 'Metas & Reservas', icone: 'fa-bullseye', rota: 'metas' },
    investimentos:  { label: 'Patrimônio & Invest.', icone: 'fa-chart-line', rota: 'investimentos' },
    financiamentos: { label: 'Dívidas & Contratos', icone: 'fa-file-invoice-dollar', rota: 'financiamentos' },
    diagnostico:    { label: 'Diagnóstico & Projeção', icone: 'fa-stethoscope', rota: 'diagnostico' },
    relatorios:     { label: 'Relatórios', icone: 'fa-chart-column', rota: 'relatorios' },
    organizador:    { label: 'Organização', icone: 'fa-inbox', rota: 'organizador', badge: { id: 'badge-organizador', tom: 'warn' } },
    // `fa-sparkles` é Pro no Font Awesome 6: usamos o equivalente Free.
    assistente:     { label: 'Assistente IA', icone: 'fa-wand-magic-sparkles', rota: 'assistente' },
    perfil:         { label: 'Perfil & Conquistas', icone: 'fa-user-gear', rota: 'perfil', badge: { id: 'badge-conquistas', tom: 'ok' } },
  }

  // ── Sub-abas de cada item (ordem exata da spec §1.3) ─────────────────────
  const T = (rota, label, icone, badge) => ({ rota, label, icone, badge })
  const ABAS = {
    despesas: [
      T('despesas', 'Despesas', 'fa-arrow-down'),
      T('receitas', 'Receitas', 'fa-arrow-up'),
      T('despesas-compartilhadas', 'Compartilhadas', 'fa-users', { id: 'badge-desp-comp', tom: 'info' }),
      T('importacao', 'Importar CSV', 'fa-file-import'),
      T('tags', 'Tags & Filtros', 'fa-tags'),
    ],
    cartoes: [
      T('cartoes', 'Faturas', 'fa-file-invoice'),
      T('analise-cartoes', 'Análise & Parcelas', 'fa-chart-pie'),
      T('alertas-cartao', 'Alertas', 'fa-triangle-exclamation'),
    ],
    recorrencias: [
      T('recorrencias', 'Recorrências', 'fa-rotate'),
      T('lembretes', 'Lembretes', 'fa-bell'),
      T('recebimentos-parcelados', 'Recebimentos', 'fa-hand-holding-dollar'),
      T('assinaturas-fantasma', 'Assinaturas Fantasma', 'fa-ghost'),
    ],
    orcamentos: [
      T('orcamentos', 'Por Categoria', 'fa-layer-group'),
      T('regra-503020', 'Regra 50/30/20', 'fa-scale-balanced'),
    ],
    metas: [
      T('metas', 'Metas', 'fa-bullseye'),
      T('reserva', 'Emergência', 'fa-shield-halved'),
      T('reservas-esp', 'Caixinhas', 'fa-piggy-bank'),
      T('desafio-52', 'Desafio 52', 'fa-calendar-week'),
    ],
    investimentos: [
      T('investimentos', 'Visão Geral & Carteira', 'fa-briefcase'),
      T('aportes', 'Aportes', 'fa-arrow-trend-up'),
      T('simulacao', 'Simulador', 'fa-calculator'),
    ],
    financiamentos: [
      T('financiamentos', 'Financiamentos', 'fa-house-chimney'),
      T('emprestimos', 'Empréstimos', 'fa-handshake'),
      T('amortizacao', 'Amortização', 'fa-compress'),
      T('antecipacao', 'Antecipação', 'fa-forward'),
    ],
    diagnostico: [
      T('ia', 'Diagnóstico 360°', 'fa-stethoscope'),
      T('projecao', 'Projeção 12m', 'fa-chart-line'),
      T('compras-fantasma', 'Compras por Impulso', 'fa-bag-shopping'),
    ],
    relatorios: [
      T('comparativo', 'Comparativo Mensal', 'fa-code-compare'),
      T('relatorios', 'Anual & Exportar', 'fa-file-export'),
    ],
    perfil: [
      T('perfil', 'Meu Perfil', 'fa-user'),
      T('conquistas', 'Conquistas', 'fa-trophy'),
    ],
  }

  // ── Todas as rotas: item pai, aba ativa, título e subtítulo da topbar ────
  // (spec §1.4 — 36 rotas atuais + os apelidos `diagnostico` e `planos`).
  const R = (item, aba, titulo, sub) => ({ item, aba: aba ?? null, titulo, sub })
  const ROTAS = {
    dashboard: R('dashboard', null, 'Início', 'Visão geral das suas finanças'),
    despesas: R('despesas', 'despesas', 'Lançamentos', 'Controle de saídas e gastos'),
    receitas: R('despesas', 'receitas', 'Lançamentos', 'Controle de entradas'),
    'despesas-compartilhadas': R('despesas', 'despesas-compartilhadas', 'Lançamentos', 'Divida despesas com amigos e família'),
    importacao: R('despesas', 'importacao', 'Lançamentos', 'Importe extratos de receitas e despesas'),
    tags: R('despesas', 'tags', 'Lançamentos', 'Organize lançamentos com etiquetas'),
    cartoes: R('cartoes', 'cartoes', 'Cartões', 'Controle de faturas, parcelas e limites'),
    'analise-cartoes': R('cartoes', 'analise-cartoes', 'Cartões', 'Comprometimento futuro e análise de gastos'),
    'alertas-cartao': R('cartoes', 'alertas-cartao', 'Cartões', 'Faturas vencidas, limite alto e duplicatas'),
    recorrencias: R('recorrencias', 'recorrencias', 'Contas Fixas & Agenda', 'Despesas e receitas fixas do mês'),
    lembretes: R('recorrencias', 'lembretes', 'Contas Fixas & Agenda', 'Contas e vencimentos agendados'),
    'recebimentos-parcelados': R('recorrencias', 'recebimentos-parcelados', 'Contas Fixas & Agenda', 'Parcelas a receber e reajuste INCC'),
    'assinaturas-fantasma': R('recorrencias', 'assinaturas-fantasma', 'Contas Fixas & Agenda', 'Gastos recorrentes esquecidos'),
    orcamentos: R('orcamentos', 'orcamentos', 'Orçamentos', 'Limites mensais por categoria'),
    'regra-503020': R('orcamentos', 'regra-503020', 'Orçamentos', 'Equilíbrio entre essenciais, desejos e futuro'),
    metas: R('metas', 'metas', 'Metas & Reservas', 'Seus objetivos financeiros'),
    reserva: R('metas', 'reserva', 'Metas & Reservas', 'Proteção para imprevistos'),
    'reservas-esp': R('metas', 'reservas-esp', 'Metas & Reservas', 'Reservas por objetivos específicos'),
    'desafio-52': R('metas', 'desafio-52', 'Metas & Reservas', 'Poupe passo a passo ao longo do ano'),
    investimentos: R('investimentos', 'investimentos', 'Patrimônio & Investimentos', 'Carteira, bens materiais e evolução'),
    aportes: R('investimentos', 'aportes', 'Patrimônio & Investimentos', 'Histórico e ritmo de aportes mensais'),
    simulacao: R('investimentos', 'simulacao', 'Patrimônio & Investimentos', 'Projeções de rendimento composto'),
    financiamentos: R('financiamentos', 'financiamentos', 'Dívidas & Contratos', 'Imóveis, veículos e contratos longos'),
    emprestimos: R('financiamentos', 'emprestimos', 'Dívidas & Contratos', 'Controle de parcelas e quitação'),
    amortizacao: R('financiamentos', 'amortizacao', 'Dívidas & Contratos', 'Compare cenários e economize em juros'),
    antecipacao: R('financiamentos', 'antecipacao', 'Dívidas & Contratos', 'Desconto ao antecipar parcelas ou contas'),
    ia: R('diagnostico', 'ia', 'Diagnóstico & Projeção', 'Saúde financeira em 5 módulos'),
    projecao: R('diagnostico', 'projecao', 'Diagnóstico & Projeção', 'Visão do seu fluxo nos próximos meses'),
    'compras-fantasma': R('diagnostico', 'compras-fantasma', 'Diagnóstico & Projeção', 'Gastos impulsivos e arrependimento'),
    'compras-fantasma/custo': R('diagnostico', 'compras-fantasma', 'Diagnóstico & Projeção', 'Custo de oportunidade dos gastos impulsivos'),
    comparativo: R('relatorios', 'comparativo', 'Relatórios', 'Evolução mês a mês por categoria'),
    relatorios: R('relatorios', 'relatorios', 'Relatórios', 'Consolidado anual e exportação PDF/Excel'),
    organizador: R('organizador', null, 'Organização', 'Resolva pendências de categoria e duplicatas'),
    assistente: R('assistente', null, 'Assistente IA', 'Tire dúvidas sobre suas finanças'),
    perfil: R('perfil', 'perfil', 'Perfil & Conquistas', 'Conta, plano e preferências'),
    conquistas: R('perfil', 'conquistas', 'Perfil & Conquistas', 'Sua evolução e marcos no VerdeMais'),
  }

  const alias = (rota) => ALIASES[rota] || rota
  const info = (rota) => ROTAS[alias(rota)] || null

  // ── HTML ─────────────────────────────────────────────────────────────────
  const badgeHtml = (b) => b
    ? `<span id="${b.id}" class="nav-badge nav-badge--${b.tom}" style="display:none"></span>` : ''

  const itemHtml = (chave) => {
    const it = ITENS[chave]
    return `<a class="nav-item" id="nav-${chave}" href="/app/${esc(it.rota)}" data-action="nav-go" data-route="${esc(it.rota)}">
        <span class="nav-icon"><i class="fas ${it.icone}"></i></span> <span class="nav-label">${esc(it.label)}</span>${badgeHtml(it.badge)}
      </a>`
  }

  /** Conteúdo do <nav id="sidebar-nav">: 4 grupos de links. */
  function menuHtml() {
    return GRUPOS.map(g => `
      <div class="nav-group-header" id="${g.id}-rotulo">${esc(g.rotulo)}</div>
      <div id="${g.id}" class="nav-group-items">${g.itens.map(itemHtml).join('')}</div>`).join('')
  }

  /** Cartão fixo do rodapé: nome, plano e acesso a Perfil & Conquistas. */
  function rodapeHtml(usuario, cor, iniciais) {
    const it = ITENS.perfil
    const nome = (usuario?.nome || 'Usuário').split(' ')[0]
    // Cor só aceita hex (#abc ou #aabbcc); qualquer outra coisa cai no verde padrão.
    const corSegura = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(cor || '').trim()) ? String(cor).trim() : '#3DDC84'
    return `<a class="sidebar-user nav-item" id="nav-perfil" href="/app/perfil" data-action="nav-go" data-route="perfil">
      <div style="display:flex;align-items:center;gap:10px;width:100%;">
        <div style="width:36px;height:36px;background:${corSegura};border-radius:10px;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:0.9rem;flex-shrink:0;">${esc(iniciais)}</div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:0.85rem;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(nome)}</div>
          <div style="font-size:0.72rem;color:var(--terminal-ink-soft);">${esc(usuario?.plano || 'Free')} · ${esc(it.label)}</div>
        </div>
        ${badgeHtml(it.badge)}
        <i class="fas ${it.icone}" style="color:var(--terminal-ink-soft);font-size:0.8rem;"></i>
      </div>
    </a>`
  }

  /** Barra inferior do celular: 5 posições (Início, Lançamentos, +, Cartões, Menu). */
  function barraInferiorHtml() {
    return `<nav class="bottom-nav" id="bottom-nav" aria-label="Navegação principal">
        <button class="bottom-nav-item" id="bnav-dashboard" data-action="nav-go" data-route="dashboard">
          <i class="fas fa-house"></i><span>Início</span>
        </button>
        <button class="bottom-nav-item" id="bnav-despesas" data-action="nav-go" data-route="despesas">
          <i class="fas fa-arrow-right-arrow-left"></i><span>Lançamentos</span>
        </button>
        <button class="bottom-nav-item bottom-nav-fab" data-action="abrir-lancamento-rapido" title="Lançamento rápido" aria-label="Lançamento rápido" style="position:relative;top:-16px;">
          <div class="bottom-nav-fab__btn"><i class="fas fa-plus"></i></div>
          <span style="margin-top:2px;">Lançar</span>
        </button>
        <button class="bottom-nav-item" id="bnav-cartoes" data-action="nav-go" data-route="cartoes">
          <i class="fas fa-credit-card"></i><span>Cartões</span>
        </button>
        <button class="bottom-nav-item" id="bnav-menu" data-action="toggle-sidebar">
          <i class="fas fa-bars"></i><span>Menu</span>
        </button>
      </nav>`
  }

  /** Sub-abas do item pai (só para destinos com 2+ abas). */
  function abasHtml(rota) {
    const i = info(rota)
    const abas = i && ABAS[i.item]
    if (!abas || abas.length < 2) return ''
    const rotuloItem = ITENS[i.item]?.label || ''
    return `<nav class="ds-tabs" role="tablist" aria-label="Seções de ${esc(rotuloItem)}">${abas.map(a => {
      const ativa = a.rota === i.aba
      return `<button class="ds-tabs__item${ativa ? ' is-active' : ''}" role="tab" aria-selected="${ativa}"
          data-action="nav-go" data-route="${esc(a.rota)}"><i class="fas ${a.icone}"></i> ${esc(a.label)}${badgeHtml(a.badge)}</button>`
    }).join('')}</nav>`
  }

  /**
   * Aplica o estado de navegação da rota atual: item pai destacado na sidebar,
   * item da barra inferior, sub-abas e título/subtítulo da topbar.
   * Devolve a rota canônica (resolve apelidos).
   */
  function aplicar(rota) {
    const canon = alias(rota)
    const i = ROTAS[canon]
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'))
    if (i) {
      document.getElementById(`nav-${i.item}`)?.classList.add('active')
      const t = document.getElementById('page-title'); if (t) t.textContent = i.titulo
      const s = document.getElementById('page-sub'); if (s) s.textContent = i.sub
    }
    document.querySelectorAll('.bottom-nav-item').forEach(el => el.classList.remove('active'))
    if (i) document.getElementById(`bnav-${i.item}`)?.classList.add('active')
    const host = document.getElementById('ds-subtabs')
    if (host) {
      host.innerHTML = abasHtml(canon)
      host.hidden = !host.innerHTML
    }
    return canon
  }

  window.VMNav = { GRUPOS, ITENS, ABAS, ROTAS, ALIASES, alias, info, menuHtml, rodapeHtml, barraInferiorHtml, abasHtml, aplicar }

  window.VMDS?.onAction({
    /** Qualquer link/aba do menu: `data-route="cartoes"`. */
    'nav-go': (el, ev) => {
      const rota = el.dataset.route
      if (!rota || !window.VM) return
      // Ctrl/Cmd/Shift+clique mantém o comportamento nativo (abrir em nova aba).
      if (ev && (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button === 1)) return
      if (el.tagName === 'A') ev?.preventDefault()
      window.VM.navigate(rota)
      // No celular o drawer fecha ao escolher um destino.
      window.VM.closeSidebar?.()
    },
    'abrir-lancamento-rapido': () => window.VM?.abrirLancamentoRapido?.(),
    'toggle-sidebar': () => window.VM?.toggleSidebarMobile?.(),
  })
})()
