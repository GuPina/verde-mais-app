/**
 * VerdeMais — Núcleo compartilhado de Despesas e Receitas (Frente 2, Fase 2A/2C)
 * ============================================================================
 * Despesas e Receitas têm a mesma anatomia: faixa de KPIs, filtros, gráfico por
 * categoria, tabela com seleção, barra de lote e exportação CSV. Este arquivo
 * guarda o que é igual; `terminal-despesas.js` e `terminal-receitas.js` só
 * dizem o que muda (colunas, ações, cor de destaque).
 *
 * Duas famílias de função:
 *  - PURAS (sem DOM): datas, somas, agrupamento por categoria, paginação,
 *    seleção, montagem do CSV. São as que os testes exercitam.
 *  - HTML: devolvem string. Todo texto vindo de dado do usuário passa por
 *    `esc()`; dado vai em `data-*` escapado (nunca JSON em atributo) e a ação
 *    em `data-action` / `data-action-change` / `data-action-input`, tratados
 *    pela delegação de `terminal-actions.js`. Nenhum manipulador inline.
 */
(function () {
  if (window.VMLedger) return

  const esc = (v) => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;')
  const money = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 2 }).format(Number(v) || 0)
  const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
  const PALETA = ['#3DDC84', '#F2C94C', '#6EA8FE', '#8B5CF6', '#EC4899', '#F97316', '#06B6D4', '#84CC16']
  const COR_OUTRAS = '#7A8B80'
  const TONS = ['ok', 'warn', 'neg', 'info']
  const V = () => window.VM
  const erro = (e, padrao) => e?.response?.data?.error || e?.message || padrao

  // ── Datas ─────────────────────────────────────────────────────────────────
  /** Hoje (AAAA-MM-DD) no horário de Brasília, igual ao backend. */
  const hojeISO = () => window.VMPendencias?.hojeISO?.() || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
  const iso10 = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '')
  const fmtData = (v) => { const s = iso10(v); return s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '—' }
  const fmtDataCurta = (v) => { const s = iso10(v); return s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : '—' }
  const plural = (n, um, varios) => (Number(n) === 1 ? um : varios)

  /** Dia limite de uma despesa em aberto: o vencimento, ou a própria data quando não há. */
  const dataLimite = (item) => iso10(item?.vencimento) || iso10(item?.data)

  /** Pendente com dia limite anterior a hoje. Pago e cancelado nunca estão atrasados. */
  function ehAtrasada(item, hoje) {
    if (!item || item.status !== 'pendente') return false
    const lim = dataLimite(item)
    return !!lim && lim < (hoje || hojeISO())
  }

  function diasAtraso(item, hoje) {
    const lim = dataLimite(item)
    if (!lim) return 0
    const ms = Date.parse(`${hoje || hojeISO()}T00:00:00Z`) - Date.parse(`${lim}T00:00:00Z`)
    return Math.max(0, Math.round(ms / 86400000))
  }

  // ── Números ───────────────────────────────────────────────────────────────
  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100
  const somar = (lista, f) => round2((lista || []).reduce((s, x) => s + (Number(f ? f(x) : x?.valor) || 0), 0))

  /** [{categoria, total, qtd}] do maior para o menor. */
  function porCategoria(lista, padrao) {
    const mapa = new Map()
    for (const x of lista || []) {
      const nome = String(x?.categoria || padrao || 'Outros')
      const at = mapa.get(nome) || { categoria: nome, total: 0, qtd: 0 }
      at.total = round2(at.total + (Number(x?.valor) || 0))
      at.qtd += 1
      mapa.set(nome, at)
    }
    return [...mapa.values()].sort((a, b) => b.total - a.total)
  }

  /** Fica com as `n` maiores e junta o resto em "Outras"; já atribui a cor de cada fatia. */
  function topFatias(breakdown, n = 8) {
    const base = (breakdown || [])
      .map(c => ({ categoria: String(c?.categoria || 'Outros'), total: Number(c?.total) || 0, qtd: Number(c?.qtd) || 0 }))
      .filter(c => c.total > 0)
      .sort((a, b) => b.total - a.total)
    const topo = base.slice(0, n).map((c, i) => ({ ...c, cor: PALETA[i % PALETA.length] }))
    const resto = base.slice(n)
    if (resto.length) {
      topo.push({ categoria: 'Outras', total: round2(resto.reduce((s, c) => s + c.total, 0)), qtd: resto.reduce((s, c) => s + c.qtd, 0), cor: COR_OUTRAS, agregada: true })
    }
    return topo
  }

  // ── Paginação e seleção ───────────────────────────────────────────────────
  function paginar(lista, pagina, tam = 25) {
    const total = (lista || []).length
    const paginas = Math.max(1, Math.ceil(total / tam))
    const atual = Math.min(Math.max(1, Number(pagina) || 1), paginas)
    return { itens: (lista || []).slice((atual - 1) * tam, atual * tam), pagina: atual, paginas, total, tam }
  }

  /** `marcar` indefinido inverte o item. */
  function alternarSel(set, id, marcar) {
    const k = String(id)
    const ligar = marcar === undefined ? !set.has(k) : !!marcar
    if (ligar) set.add(k); else set.delete(k)
    return set
  }
  function selecionarTodos(set, ids, marcar) {
    for (const id of ids || []) { if (marcar) set.add(String(id)); else set.delete(String(id)) }
    return set
  }
  /** 'todos' | 'alguns' | 'nenhum' — só conta os ids que estão na página. */
  function estadoSel(set, ids) {
    const n = (ids || []).filter(id => set.has(String(id))).length
    return n === 0 ? 'nenhum' : n === (ids || []).length ? 'todos' : 'alguns'
  }

  /** Separa em blocos de `n` (o backend aceita no máximo 200 ids por lote). */
  function blocos(lista, n = 200) {
    const out = []
    for (let i = 0; i < (lista || []).length; i += n) out.push(lista.slice(i, i + n))
    return out
  }

  function debounce(fn, ms) {
    let t = null
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms) }
  }

  // ── CSV ───────────────────────────────────────────────────────────────────
  const numCsv = (v) => (Number(v) || 0).toFixed(2).replace('.', ',')

  /**
   * Uma célula de CSV. Texto que começa com = + - @ ou tab vira fórmula no
   * Excel/Sheets; o apóstrofo na frente neutraliza (injeção de fórmula). Número
   * JS sai no formato brasileiro, sem passar pelo filtro.
   */
  function csvCell(v) {
    if (v === null || v === undefined) return ''
    if (typeof v === 'number') return numCsv(v)
    let s = String(v).replace(/\r\n|\r/g, '\n')
    if (/^[=+\-@\t]/.test(s)) s = `'${s}`
    if (/[";\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`
    return s
  }

  /** UTF-8 com BOM, separador `;` (o que o Excel brasileiro abre sem assistente). */
  function montarCSV(cabecalho, linhas) {
    return '\uFEFF' + [cabecalho, ...(linhas || [])].map(l => l.map(csvCell).join(';')).join('\n')
  }

  function baixarCSV(nome, conteudo) {
    const blob = new Blob([conteudo], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = nome
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  // ── Flag de versão anterior ───────────────────────────────────────────────
  function flag(chave) {
    try { return window.localStorage?.getItem(chave) === '1' } catch (e) { return false }
  }
  function definirFlag(chave, ligada) {
    try {
      if (ligada) window.localStorage?.setItem(chave, '1')
      else window.localStorage?.removeItem(chave)
    } catch (e) { /* navegação privada: segue sem persistir */ }
  }
  function rodapeLegado(acao, rotulo) {
    return `<footer class="ld-rodape"><a href="#" class="ds-micro" data-action="${esc(acao)}">${esc(rotulo)}</a></footer>`
  }

  // ── HTML: peças ───────────────────────────────────────────────────────────
  function kpi({ rotulo, valor, tom, dica }) {
    const t = TONS.includes(tom) ? ` ds-kpi__val--${tom}` : ''
    return `<div class="ds-kpi"><span class="ds-kpi__lbl">${esc(rotulo)}</span>`
      + `<strong class="ds-kpi__val ld-mono${t}">${esc(valor)}</strong>`
      + (dica ? `<span class="ds-kpi__hint">${esc(dica)}</span>` : '') + '</div>'
  }
  const kpis = (lista) => `<div class="ds-kpi-grid ld-kpis">${lista.map(kpi).join('')}</div>`

  /** `opcoes`: [[valor, rótulo], ...]. */
  function opcoesHtml(opcoes, valor) {
    return (opcoes || []).map(([v, r]) => `<option value="${esc(v)}"${String(v) === String(valor ?? '') ? ' selected' : ''}>${esc(r)}</option>`).join('')
  }

  function campoSelect({ id, rotulo, campo, acao, opcoes, valor, opcoesProntas, desabilitado }) {
    return `<label class="ld-campo" for="${esc(id)}"><span class="ld-campo__rot">${esc(rotulo)}</span>`
      + `<select id="${esc(id)}" class="form-select" data-action-change="${esc(acao)}" data-campo="${esc(campo)}"${desabilitado ? ' disabled' : ''}>`
      + (opcoesProntas != null ? opcoesProntas : opcoesHtml(opcoes, valor)) + '</select></label>'
  }

  function campoBusca({ id, rotulo, acao, valor, placeholder }) {
    return `<label class="ld-campo ld-campo--busca" for="${esc(id)}"><span class="ld-campo__rot">${esc(rotulo)}</span>`
      + `<input type="search" id="${esc(id)}" class="form-input" value="${esc(valor)}" placeholder="${esc(placeholder)}" autocomplete="off" data-action-input="${esc(acao)}"></label>`
  }

  function chip({ acao, rotulo, ligado, neg, extra }) {
    const dataAttrs = Object.entries(extra || {}).map(([k, v]) => ` data-${esc(k)}="${esc(v)}"`).join('')
    return `<button type="button" class="ds-chip${neg ? ' ds-chip--neg' : ''}${ligado ? ' is-on' : ''}" data-action="${esc(acao)}"${dataAttrs} aria-pressed="${ligado ? 'true' : 'false'}">${rotulo}</button>`
  }

  /** Rosca SVG por categoria, com o total no centro (fonte mono). */
  function donut(fatias, { centro, rotulo } = {}) {
    const total = (fatias || []).reduce((s, f) => s + f.total, 0)
    if (!(total > 0)) return ''
    const R = 46
    const C = 2 * Math.PI * R
    let acumulado = 0
    const arcos = fatias.map(f => {
      const len = (f.total / total) * C
      const arco = `<circle cx="60" cy="60" r="${R}" fill="none" stroke="${esc(f.cor)}" stroke-width="16" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-acumulado).toFixed(2)}" transform="rotate(-90 60 60)"><title>${esc(f.categoria)}: ${esc(money(f.total))}</title></circle>`
      acumulado += len
      return arco
    }).join('')
    return `<svg class="ld-donut" viewBox="0 0 120 120" role="img" aria-label="${esc(rotulo || 'Distribuição por categoria')}">`
      + `<circle cx="60" cy="60" r="${R}" fill="none" stroke="var(--terminal-line)" stroke-width="16"/>${arcos}`
      + `<text x="60" y="56" text-anchor="middle" class="ld-donut__lbl">TOTAL</text>`
      + `<text x="60" y="72" text-anchor="middle" class="ld-donut__val">${esc(centro != null ? centro : money(total))}</text></svg>`
  }

  /** Barras por categoria; cada linha é um botão que filtra a lista. */
  function barras(fatias, { acao, ativa }) {
    const total = (fatias || []).reduce((s, f) => s + f.total, 0)
    const max = Math.max(...(fatias || []).map(f => f.total), 0) || 1
    return `<ul class="ld-cats">${(fatias || []).map(f => {
      const larg = Math.max(2, Math.round((f.total / max) * 100))
      const pct = total > 0 ? Math.round((f.total / total) * 100) : 0
      const miolo = `<span class="ld-cat__dot" style="background:${esc(f.cor)}"></span>`
        + `<span class="ld-cat__nome">${esc(f.categoria)}</span>`
        + `<span class="ds-bar ld-cat__bar"><span style="width:${larg}%;background:${esc(f.cor)}"></span></span>`
        + `<span class="ld-cat__val ld-mono">${esc(money(f.total))}</span>`
        + `<span class="ld-cat__pct ld-mono">${pct}%</span>`
      return f.agregada
        ? `<li><div class="ld-cat">${miolo}</div></li>`
        : `<li><button type="button" class="ld-cat${ativa && ativa === f.categoria ? ' is-on' : ''}" data-action="${esc(acao)}" data-cat="${esc(f.categoria)}" title="Filtrar por ${esc(f.categoria)}">${miolo}</button></li>`
    }).join('')}</ul>`
  }

  /**
   * Tabela com coluna de seleção.
   *  colunas: [{ rotulo, num?, sr? }]   linhas: [{ id, celulas: [html], tom? }]
   * As células são HTML já escapado por quem chama.
   */
  function tabela({ prefixo, colunas, linhas, selecionados, rotuloTabela }) {
    const ids = linhas.map(l => l.id)
    const estado = estadoSel(selecionados, ids)
    const cab = colunas.map(c => `<th${c.num ? ' class="ds-num"' : ''}>${c.sr ? `<span class="ds-sr">${esc(c.rotulo)}</span>` : esc(c.rotulo)}</th>`).join('')
    const corpo = linhas.map(l => {
      const marcada = selecionados.has(String(l.id))
      const tds = l.celulas.map((h, i) => `<td${colunas[i]?.num ? ' class="ds-num"' : ''} data-rot="${esc(colunas[i]?.rotulo || '')}">${h}</td>`).join('')
      return `<tr id="${esc(prefixo)}-row-${esc(l.id)}" class="${marcada ? 'is-sel' : ''}${l.tom ? ` ld-row--${esc(l.tom)}` : ''}">`
        + `<td class="ld-chk"><input type="checkbox" data-action-change="${esc(prefixo)}-sel-item" data-id="${esc(l.id)}"${marcada ? ' checked' : ''} aria-label="Selecionar lançamento"></td>${tds}</tr>`
    }).join('')
    return `<div class="ds-tablewrap"><table class="ds-table ld-table" aria-label="${esc(rotuloTabela || 'Lançamentos')}"><thead><tr>`
      + `<th class="ld-chk"><input type="checkbox" id="${esc(prefixo)}-chk-all" data-action-change="${esc(prefixo)}-sel-todos" data-estado="${estado}"${estado === 'todos' ? ' checked' : ''} aria-label="Selecionar todos desta página"></th>${cab}</tr></thead>`
      + `<tbody>${corpo}</tbody></table></div>`
  }

  /** Deixa o checkbox do cabeçalho "meio marcado" (só dá para fazer por JS). */
  function aplicarIndeterminado(raiz) {
    (raiz || document).querySelectorAll?.('input[data-estado="alguns"]').forEach(c => { c.indeterminate = true })
  }

  /** Barra flutuante de ações em lote. `acoes`: [{ acao, rotulo, icone, tom }]. */
  function barraLote({ prefixo, n, acoes }) {
    if (!n) return ''
    const botoes = acoes.map(a => `<button type="button" class="ds-btn ds-btn--sm${a.tom === 'primary' ? ' ds-btn--primary' : a.tom === 'danger' ? ' ds-btn--danger' : ''}" data-action="${esc(a.acao)}"><i class="fas ${esc(a.icone)}"></i> ${esc(a.rotulo)}</button>`).join('')
    return `<div class="ld-lote" role="region" aria-label="Ações em lote"><strong class="ld-lote__n ld-mono">${n} ${plural(n, 'selecionada', 'selecionadas')}</strong>`
      + `<div class="ld-lote__acoes">${botoes}<button type="button" class="ds-btn ds-btn--sm ds-btn--ghost" data-action="${esc(prefixo)}-lote-limpar">Limpar</button></div></div>`
  }

  function paginacao({ prefixo, pagina, paginas, total }) {
    if (paginas <= 1) return `<div class="ld-pag"><span class="ds-micro ld-mono">${total} ${plural(total, 'registro', 'registros')}</span></div>`
    return `<div class="ld-pag"><span class="ds-micro ld-mono">Página ${pagina} de ${paginas} · ${total} registros</span><div class="ld-pag__bt">`
      + `<button type="button" class="ds-btn ds-btn--sm" data-action="${esc(prefixo)}-pag" data-pag="${pagina - 1}"${pagina <= 1 ? ' disabled' : ''}><i class="fas fa-chevron-left"></i> Anterior</button>`
      + `<button type="button" class="ds-btn ds-btn--sm" data-action="${esc(prefixo)}-pag" data-pag="${pagina + 1}"${pagina >= paginas ? ' disabled' : ''}>Próxima <i class="fas fa-chevron-right"></i></button></div></div>`
  }

  function vazio({ icone, texto, botoes }) {
    return `<div class="ds-empty"><i class="fas ${esc(icone || 'fa-inbox')}"></i><p>${esc(texto)}</p>${botoes || ''}</div>`
  }

  const carregando = () => '<div class="ds-empty ld-carregando"><p>Carregando…</p></div>'

  function erroHtml(acao, texto) {
    return `<div class="ds-note ds-note--neg" role="alert"><i class="fas fa-triangle-exclamation ds-note__ico"></i><div>${esc(texto)} <button type="button" class="ds-btn ds-btn--sm" data-action="${esc(acao)}">Tentar novamente</button></div></div>`
  }

  // ── Modal de data (pagar um / pagar em lote) ──────────────────────────────
  let cbData = null

  /**
   * Pede a data real do pagamento. Nunca aceita data futura: pagamento é algo
   * que já aconteceu. `aoConfirmar(dataISO)` faz a chamada; se lançar erro o
   * modal continua aberto, com a mensagem do servidor.
   */
  function abrirModalData({ titulo, detalhe, dica, sugerida, rotuloOk, aoConfirmar }) {
    const vm = V()
    if (!vm?.showModal) return
    const hoje = hojeISO()
    const inicial = iso10(sugerida) && iso10(sugerida) <= hoje ? iso10(sugerida) : hoje
    cbData = aoConfirmar
    vm.showModal(`
      <div class="ct-diag pend-baixa">
        <div class="ct-diag__head">
          <span class="ct-diag__ico is-warn"><i class="fas fa-check-double"></i></span>
          <div><strong>${esc(titulo)}</strong>${detalhe ? `<small>${esc(detalhe)}</small>` : ''}</div>
        </div>
        <label class="ds-eyebrow" for="ld-data-input">Data do pagamento</label>
        <div class="pend-baixa__campo">
          <input type="date" id="ld-data-input" class="form-input" value="${esc(inicial)}" max="${esc(hoje)}">
          ${inicial !== hoje ? '<button type="button" class="ds-btn ds-btn--ghost ds-btn--sm" data-action="ld-data-hoje">Usar hoje</button>' : ''}
        </div>
        ${dica ? `<p class="ds-micro pend-baixa__dica">${esc(dica)}</p>` : ''}
        <div class="ct-diag__acoes">
          <button type="button" class="ds-btn" data-action="vm-fechar-modal">Cancelar</button>
          <button type="button" class="ds-btn ds-btn--primary" data-action="ld-data-confirmar"><i class="fas fa-check"></i> ${esc(rotuloOk || 'Confirmar')}</button>
        </div>
      </div>`, { largura: 460 })
  }

  async function confirmarData() {
    const vm = V()
    const campo = document.getElementById('ld-data-input')
    const data = iso10(campo?.value)
    if (!cbData) return
    if (!data) { vm.toast('Informe a data do pagamento.', 'error'); campo?.focus?.(); return }
    if (data > hojeISO()) { vm.toast('A data do pagamento não pode ser no futuro.', 'error'); return }
    const botao = document.querySelector('[data-action="ld-data-confirmar"]')
    if (botao) botao.disabled = true
    try {
      await cbData(data)
      cbData = null
      vm.closeModal()
    } catch (e) {
      if (botao) botao.disabled = false
      vm.toast(erro(e, 'Não foi possível registrar o pagamento.'), 'error')
    }
  }

  window.VMDS?.onAction({
    'ld-data-hoje': () => { const c = document.getElementById('ld-data-input'); if (c) c.value = hojeISO() },
    'ld-data-confirmar': () => confirmarData(),
  })

  window.VMLedger = {
    // puras
    esc, money, MESES, PALETA, hojeISO, iso10, fmtData, fmtDataCurta, plural, dataLimite, ehAtrasada, diasAtraso,
    round2, somar, porCategoria, topFatias, paginar, alternarSel, selecionarTodos, estadoSel, blocos, debounce,
    numCsv, csvCell, montarCSV, baixarCSV, flag, definirFlag, erro,
    // html
    kpi, kpis, opcoesHtml, campoSelect, campoBusca, chip, donut, barras, tabela, aplicarIndeterminado,
    barraLote, paginacao, vazio, carregando, erroHtml, rodapeLegado, abrirModalData,
  }
})()
