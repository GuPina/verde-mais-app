/**
 * VerdeMais — Delegação de eventos (data-action)
 * ============================================================================
 * Substitui o `onclick="..."` inline. O HTML só declara a intenção:
 *
 *     <button data-action="ct-pagar-fatura" data-cartao-id="7">Pagar</button>
 *
 * e UM listener no documento procura o `[data-action]` mais próximo do clique
 * e chama o handler registrado com esse nome. Vale também para modais, porque
 * eles vivem dentro do `document`.
 *
 * Regras:
 *  - Nome de ação com prefixo do módulo (`ct-` cartões, `emp-` empréstimos,
 *    `vm-` globais, `fab-` botão flutuante), como na spec da Frente 2. Ação
 *    sem handler registrado é ignorada: os `data-action` antigos do app.js
 *    (`lancar`, `editar`...) continuam tratados pelos listeners locais deles.
 *  - Dados vão em atributos `data-*` escapados (`data-id`, `data-nome`...),
 *    NUNCA como JSON dentro de atributo. O handler lê em `el.dataset`.
 *  - `data-action` dispara no clique; `data-action-change` e `data-action-input`
 *    disparam em `change` e `input` (selects, campos de busca).
 *  - Handler recebe `(el, evento)`; pode ser async. Erro não derruba a tela.
 *
 * Por que importa: com zero `onclick=` o CSP pode, no fim, tirar o
 * `unsafe-inline` de `script-src`.
 */
(function () {
  if (window.VMActions) return

  const handlers = Object.create(null)

  /** Escapa texto para dentro de atributo/HTML. Mesma regra do vmEsc. */
  function esc(v) {
    return String(v ?? '')
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;').replaceAll("'", '&#039;')
  }

  /**
   * Registra handlers pelo nome completo da ação.
   *   VMDS.onAction({ 'ct-pagar-fatura': (el, ev) => ... })
   * responde a `data-action="ct-pagar-fatura"`.
   */
  function register(mapa) {
    for (const [nome, fn] of Object.entries(mapa || {})) {
      if (typeof fn === 'function') handlers[nome] = fn
    }
  }

  function run(attr, ev) {
    const alvo = ev.target instanceof Element ? ev.target : null
    if (!alvo) return
    const sel = `[${attr}]`
    // Sobe a partir do alvo até achar um elemento cuja ação tem handler.
    // Assim um `data-action` antigo (sem handler) no meio do caminho não
    // esconde o nosso mais acima.
    for (let el = alvo.closest(sel); el; el = el.parentElement && el.parentElement.closest(sel)) {
      if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return
      const fn = handlers[el.getAttribute(attr)]
      if (!fn) continue
      // Link com Ctrl/Cmd/Shift: deixa o navegador abrir em outra aba.
      const modificado = ev.ctrlKey || ev.metaKey || ev.shiftKey
      if ((el.tagName === 'A' && !modificado) || el.hasAttribute('data-prevent')) ev.preventDefault()
      try {
        const r = fn(el, ev)
        if (r && typeof r.catch === 'function') r.catch(e => console.error(`[VMActions] ${el.getAttribute(attr)}`, e))
      } catch (e) {
        console.error(`[VMActions] ${el.getAttribute(attr)}`, e)
      }
      return
    }
  }

  document.addEventListener('click', ev => run('data-action', ev))
  document.addEventListener('change', ev => run('data-action-change', ev))
  document.addEventListener('input', ev => run('data-action-input', ev))

  window.VMActions = { register, esc, _handlers: handlers }
  // Nome usado na spec de Produto & UX/UI (spec-frente2-navegacao-cartoes-despesas.md).
  window.VMDS = window.VMDS || {}
  window.VMDS.onAction = register

  // ── Ações globais (prefixo `vm-`) ─────────────────────────────────────────
  // Cobrem o que as telas faziam com `onclick="VM.navigate(..)"` & cia.
  register({
    /** `data-page="ia"` → VM.navigate('ia'). */
    'vm-navigate': (el) => { if (el.dataset.page) window.VM?.navigate(el.dataset.page) },
    /** Abre o modal de planos/upgrade (não existe rota 'planos'). */
    'vm-upgrade': () => window.VM?.openPricingModal?.(),
    /** `data-feature="score_saude"` → VM.upsellModal('score_saude'). */
    'vm-upsell': (el) => window.VM?.upsellModal?.(el.dataset.feature),
    'vm-fechar-modal': () => window.VM?.closeModal?.(),
  })
})()
