/**
 * VerdeMais — Fila Única de Próxima Ação Viável (interface)
 * ============================================================================
 * Mostra o que a pessoa pode fazer AGORA, sem prometer o que o bolso não aguenta.
 * Os dados vêm de `proxima_acao_viavel` em GET /api/dashboard:
 *
 *   { sobra_mes_viavel, destaque, agora[], radar[], por_nivel{0,1,2,3},
 *     total_agora, total_radar }
 *
 * Cada ação: { id, nivel 0..3, rotulo_nivel, pill, titulo, descricao, custo,
 *              impacto_brl|null, prazo_meses|null, rota ('#cartoes'...), cta, fracionada? }
 *
 * Dois usos:
 *   - Dashboard: cartão "Sua Próxima Ação" (níveis 0 a 2, um destaque + lista).
 *   - Diagnóstico 360°: "O que fazer agora" (níveis 0 a 2) e "No seu radar" (nível 3).
 *
 * "Adiar 7 dias" fica só neste aparelho (localStorage `vm_acoes_adiadas`), como
 * { id: instante em que a ação volta a aparecer }.
 */
(function () {
  if (window.VMProximaAcao) return

  const CHAVE_ADIADAS = 'vm_acoes_adiadas'
  const SETE_DIAS = 7 * 24 * 60 * 60 * 1000
  const TTL = 60 * 1000
  const PILLS = ['neg', 'warn', 'ok', 'info']
  const ROTULOS = { 0: 'Urgente', 1: 'Confiança', 2: 'Viável neste mês', 3: 'No seu radar' }

  const esc = (v) => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;')
  const money = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 2 }).format(Number(v) || 0)
  const V = () => window.VM

  let fila = null
  let ts = 0

  // ── Normalização (nunca confia no formato do backend) ─────────────────────
  /** '#cartoes' -> 'cartoes'. Só letras, números, hífen e barra; senão vazio. */
  const rotaLimpa = (r) => {
    const s = String(r ?? '').replace(/^#/, '').trim()
    return /^[a-z0-9\/-]+$/i.test(s) ? s : ''
  }

  const acaoOk = (a) => a && typeof a === 'object' && a.id != null && a.titulo
  const normAcao = (a) => {
    const nivel = Number(a.nivel)
    return {
      id: String(a.id),
      nivel: nivel >= 0 && nivel <= 3 ? nivel : 2,
      rotulo: String(a.rotulo_nivel || ROTULOS[nivel] || ''),
      pill: PILLS.includes(a.pill) ? a.pill : 'info',
      titulo: String(a.titulo),
      descricao: String(a.descricao || ''),
      custo: Number(a.custo) || 0,
      impacto: a.impacto_brl == null || !Number.isFinite(Number(a.impacto_brl)) ? null : Number(a.impacto_brl),
      prazo: a.prazo_meses == null || !Number.isFinite(Number(a.prazo_meses)) ? null : Number(a.prazo_meses),
      rota: rotaLimpa(a.rota),
      cta: String(a.cta || 'Abrir'),
      fracionada: a.fracionada === true,
    }
  }
  const lista = (arr) => (Array.isArray(arr) ? arr.filter(acaoOk).map(normAcao) : [])

  // ── Adiadas (7 dias, neste aparelho) ──────────────────────────────────────
  function adiadas() {
    let obj = {}
    try { obj = JSON.parse(localStorage.getItem(CHAVE_ADIADAS) || '{}') || {} } catch { obj = {} }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) obj = {}
    const agora = Date.now()
    let mudou = false
    for (const k of Object.keys(obj)) {
      if (!(Number(obj[k]) > agora)) { delete obj[k]; mudou = true }
    }
    if (mudou) { try { localStorage.setItem(CHAVE_ADIADAS, JSON.stringify(obj)) } catch { /* sem armazenamento: segue */ } }
    return obj
  }

  function adiar(id) {
    const obj = adiadas()
    obj[String(id)] = Date.now() + SETE_DIAS
    try { localStorage.setItem(CHAVE_ADIADAS, JSON.stringify(obj)) } catch { /* sem armazenamento: some só nesta sessão */ }
    memoria[String(id)] = obj[String(id)]
    pintar()
  }
  // Se o navegador bloquear o localStorage, o adiamento ainda vale até recarregar.
  const memoria = {}
  const adiada = (id, obj) => Number(obj[id]) > Date.now() || Number(memoria[id]) > Date.now()

  // ── Dados ─────────────────────────────────────────────────────────────────
  function set(f) {
    fila = f && typeof f === 'object' ? f : null
    ts = Date.now()
    pintar()
    return fila
  }
  const get = () => fila

  /** Garante a fila: reaproveita a última, senão pede o dashboard uma única vez. */
  async function carregar() {
    if (fila && Date.now() - ts < TTL) return fila
    try { await window.VMPendencias?.carregar?.(true) } catch { /* segue com o que tem */ }
    return fila
  }

  /** Níveis 0 a 2 que ainda não foram adiados, em ordem de nível (estável). */
  function disponiveis() {
    if (!fila) return []
    const obj = adiadas()
    return lista(fila.agora)
      .filter(a => a.nivel <= 2 && !adiada(a.id, obj))
      .map((a, i) => ({ a, i }))
      .sort((x, y) => x.a.nivel - y.a.nivel || x.i - y.i)
      .map(x => x.a)
  }

  // ── Peças de HTML ─────────────────────────────────────────────────────────
  const pill = (a) => `<span class="ds-pill ds-pill--${a.pill}">${esc(a.rotulo)}</span>`

  const metaLinha = (a) => {
    const partes = []
    partes.push(a.custo > 0
      ? `<span>Custo <b class="ds-mono">${money(a.custo)}</b>${a.fracionada ? ' (um passo de cada vez)' : ''}</span>`
      : '<span>Custo <b class="ds-mono">R$ 0,00</b></span>')
    if (a.impacto != null && a.impacto > 0) partes.push(`<span>Impacto <b class="ds-mono">${money(a.impacto)}</b></span>`)
    if (a.prazo != null && a.prazo > 0) partes.push(`<span>Prazo <b class="ds-mono">${a.prazo} ${a.prazo === 1 ? 'mês' : 'meses'}</b></span>`)
    return `<div class="pa-meta">${partes.join('')}</div>`
  }

  const botaoFazer = (a, rotulo, extra) => a.rota
    ? `<button type="button" class="ds-btn ds-btn--primary${extra || ''}" data-action="acao-fazer" data-rota="${esc(a.rota)}">${esc(rotulo)}</button>`
    : ''

  const linhaCompacta = (a) => `<div class="pa-row">
      <div class="pa-row__txt">${pill(a)}<strong>${esc(a.titulo)}</strong>${a.descricao ? `<small>${esc(a.descricao)}</small>` : ''}</div>
      ${metaLinha(a)}
      <div class="pa-row__btns">
        ${botaoFazer(a, a.cta, ' ds-btn--sm')}
        <button type="button" class="ds-btn ds-btn--sm ds-btn--ghost" data-action="acao-adiar" data-acao-id="${esc(a.id)}">Adiar 7 dias</button>
      </div>
    </div>`

  const tudoEmDia = () => `<div class="ds-note ds-note--ok">
      <i class="fas fa-circle-check ds-note__ico"></i>
      <div><strong>Tudo em dia por aqui.</strong> Suas contas, faturas e metas deste mês estão encaminhadas.
        <div><button type="button" class="pa-link" data-action="acao-fazer" data-rota="ia">Ver o que está no radar, no Diagnóstico 360°</button></div>
      </div>
    </div>`

  /** Conteúdo interno do cartão do Dashboard. */
  function cartaoInterno() {
    const lst = disponiveis()
    const total = lst.length
    const cab = `<div class="td-panel__head"><div><span class="td-eyebrow">Prioridades</span><h2>Sua Próxima Ação</h2></div>
      <span class="td-chip">${total} ${total === 1 ? 'viável' : 'viáveis'}</span></div>`
    if (!total) return `${cab}${tudoEmDia()}`

    const [d, ...resto] = lst
    const mais = resto.length
      ? `<details class="pa-more"><summary>Ver mais ${resto.length} ${resto.length === 1 ? 'ação viável' : 'ações viáveis'}</summary>
          ${resto.map(linhaCompacta).join('')}</details>`
      : ''
    return `${cab}
      <div class="pa-main">
        ${pill(d)}
        <h3 class="pa-main__titulo">${esc(d.titulo)}</h3>
        ${d.descricao ? `<p class="pa-main__desc">${esc(d.descricao)}</p>` : ''}
        ${metaLinha(d)}
        <div class="pa-main__btns">
          ${botaoFazer(d, 'Fazer agora →')}
          <button type="button" class="ds-btn ds-btn--ghost" data-action="acao-adiar" data-acao-id="${esc(d.id)}">Adiar 7 dias</button>
        </div>
      </div>
      ${mais}`
  }

  /** Cartão do Dashboard; vazio se a API ainda não mandou a fila (aí vale o painel antigo). */
  function cardHtml(f) {
    if (f !== undefined) { fila = f && typeof f === 'object' ? f : null; ts = Date.now() }
    if (!fila || !Array.isArray(fila.agora)) return ''
    return `<article class="td-panel td-panel--list pa-card" id="pa-card">${cartaoInterno()}</article>`
  }

  /** Blocos do Diagnóstico 360°. */
  function diagnosticoInterno() {
    if (!fila || !Array.isArray(fila.agora)) return ''
    const obj = adiadas()
    const agora = lista(fila.agora).filter(a => a.nivel <= 2 && !adiada(a.id, obj))
    const grupos = [0, 1, 2].map(n => ({ n, itens: agora.filter(a => a.nivel === n) })).filter(g => g.itens.length)

    const bloco1 = grupos.length
      ? grupos.map(g => `<div class="pa-grupo">
            <span class="ds-eyebrow">${esc(ROTULOS[g.n])}</span>
            ${g.itens.map(linhaCompacta).join('')}
          </div>`).join('')
      : tudoEmDia()

    const radar = lista(fila.radar).filter(a => a.nivel === 3)
    const sobra = Number(fila.sobra_mes_viavel) || 0
    const bloco2 = radar.length
      ? `<div class="pa-radar">${radar.map(a => `<div class="ds-card ds-card--sunken pa-radar__item">
            <div class="pa-row__txt">${pill(a)}<strong>${esc(a.titulo)}</strong>${a.descricao ? `<small>${esc(a.descricao)}</small>` : ''}</div>
            <dl class="pa-radar__nums">
              <div><dt>Valor total do objetivo</dt><dd class="ds-mono">${a.custo > 0 ? money(a.custo) : (a.impacto != null ? money(a.impacto) : '—')}</dd></div>
              <div><dt>Sobra mensal hoje</dt><dd class="ds-mono">${money(sobra)}</dd></div>
              <div><dt>Prazo realista</dt><dd class="ds-mono">${a.prazo != null && a.prazo > 0 ? `${a.prazo} ${a.prazo === 1 ? 'mês' : 'meses'}` : 'Ainda sem prazo'}</dd></div>
            </dl>
            ${a.rota ? `<button type="button" class="ds-btn ds-btn--sm ds-btn--ghost" data-action="acao-fazer" data-rota="${esc(a.rota)}">${esc(a.cta)}</button>` : ''}
          </div>`).join('')}</div>`
      : '<p class="ds-micro">Nada no radar por enquanto. Objetivos grandes aparecem aqui, sem competir com o que cabe neste mês.</p>'

    return `<section class="pa-diag" aria-label="Próxima ação viável">
        <div class="td-panel pa-diag__bloco">
          <div class="td-panel__head"><div><span class="td-eyebrow">Níveis 0 a 2</span><h2>O que fazer agora</h2></div></div>
          ${bloco1}
        </div>
        <div class="td-panel pa-diag__bloco">
          <div class="td-panel__head"><div><span class="td-eyebrow">Nível 3</span><h2>No seu radar</h2></div></div>
          <p class="ds-micro pa-diag__nota">Metas maiores que a sua sobra do mês. Ficam aqui para você enxergar o caminho, sem atrapalhar o que cabe agora.</p>
          ${bloco2}
        </div>
      </section>`
  }

  /** Preenche o espaço reservado do Diagnóstico (busca a fila se precisar). */
  async function pintarDiagnostico() {
    const alvo = document.getElementById('pa-diag')
    if (!alvo) return
    if (!fila) await carregar()
    const el = document.getElementById('pa-diag')
    if (el) el.innerHTML = diagnosticoInterno()
  }

  /** Repinta o que estiver na tela, no lugar. */
  function pintar() {
    const c = document.getElementById('pa-card')
    if (c) c.innerHTML = cartaoInterno()
    const d = document.getElementById('pa-diag')
    if (d && fila) d.innerHTML = diagnosticoInterno()
  }

  function fazer(rota) {
    const r = rotaLimpa(rota)
    if (r) V()?.navigate?.(r)
  }

  window.VMDS?.onAction({
    'acao-fazer': (el) => fazer(el.dataset.rota),
    'acao-adiar': (el) => {
      adiar(el.dataset.acaoId)
      V()?.toast?.('Combinado. Essa ação volta a aparecer em 7 dias.', 'success')
    },
  })

  window.VMProximaAcao = { set, get, carregar, adiadas, adiar, cardHtml, diagnosticoInterno, pintarDiagnostico, pintar }
})()
