/**
 * VerdeMais — Pendências do Passado (Frente 3)
 * ============================================================================
 * Faixa no Dashboard, chip "Atrasadas (N)" em Despesas, selo no menu e o modal
 * de baixa com data de pagamento. Tudo parte de `pendencias_passadas`, que o
 * backend devolve em GET /api/dashboard:
 *
 *   { hoje, total_itens, valor_total,
 *     faturas:  [{ cartao_id, cartao_nome, mes, ano, valor, data_vencimento,
 *                  dias_em_atraso, data_pagamento_sugerida }],
 *     despesas: [{ id, descricao, valor, data_vencimento, dias_em_atraso,
 *                  parcela_atual, total_parcelas, data_pagamento_sugerida }] }
 *
 * O backend nunca repete despesa de cartão em `despesas`: ela já está dentro
 * da fatura. Por isso a baixa de fatura e a de despesa são caminhos separados.
 *
 * Política de data (spec 4.1C): ao dar baixa em algo que venceu em mês
 * anterior, a data de pagamento sugerida é o vencimento original. Assim uma
 * conta antiga paga hoje não entra nos gastos do mês atual. A pessoa pode
 * trocar a data, ou usar hoje com um clique.
 */
(function () {
  if (window.VMPendencias) return

  const esc = (v) => String(v ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;')
  const money = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 2 }).format(Number(v) || 0)
  const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
  const V = () => window.VM
  const erro = (e, padrao) => e?.response?.data?.error || e?.message || padrao

  /** Data de hoje (AAAA-MM-DD) no horário de Brasília, igual ao backend. */
  const hojeISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
  const iso10 = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '')
  const fmtData = (v) => { const s = iso10(v); return s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '—' }
  const plural = (n, um, varios) => (n === 1 ? um : varios)

  // ── Estado ────────────────────────────────────────────────────────────────
  const TTL = 60 * 1000
  let cache = { dados: null, ts: 0 }
  let emVoo = null
  let painelAberto = false
  let baixa = null // item em baixa no modal individual
  let lista = null // itens do modal em lote

  const vazio = () => ({ total_itens: 0, valor_total: 0, faturas: [], despesas: [] })
  const normalizar = (p) => {
    if (!p || typeof p !== 'object') return vazio()
    const faturas = Array.isArray(p.faturas) ? p.faturas : []
    const despesas = Array.isArray(p.despesas) ? p.despesas : []
    return {
      ...p,
      faturas,
      despesas,
      total_itens: Number(p.total_itens) || (faturas.length + despesas.length),
      valor_total: Number(p.valor_total) || 0,
    }
  }

  /** Guarda o resultado do backend e atualiza tudo que depende dele. */
  function set(p) {
    cache = { dados: normalizar(p), ts: Date.now() }
    atualizarBadges()
    pintarDespesas()
    return cache.dados
  }
  const get = () => (cache.dados && Date.now() - cache.ts < TTL ? cache.dados : null)
  const ultimo = () => cache.dados || vazio()
  /** Marca o cache como velho, mas guarda o último valor (selos e modais seguem lendo). */
  function invalidar() { cache = { dados: cache.dados, ts: 0 } }

  /**
   * Data de pagamento sugerida para uma despesa vinda das pendências do passado.
   * Lê o último valor conhecido (sem prazo de validade) e só devolve AAAA-MM-DD válido.
   */
  function sugeridaParaDespesa(id) {
    const d = ultimo().despesas.find(x => String(x.id) === String(id))
    return d ? iso10(d.data_pagamento_sugerida) || iso10(d.data_vencimento) : ''
  }

  /**
   * Busca as pendências em segundo plano. Usa axios direto, não VM.api: o
   * VM.api descarta (deixa pendente) a resposta de GET se a pessoa trocou de
   * tela no meio, e uma busca de selo não pode travar por isso.
   */
  async function carregar(forcar) {
    if (!forcar && get()) return get()
    if (emVoo) return emVoo
    const vm = V()
    emVoo = window.axios({
      method: 'GET',
      url: '/api/dashboard',
      timeout: 20000,
      headers: vm?._tokenLegado ? { Authorization: `Bearer ${vm._tokenLegado}`, 'X-VM-Cliente': 'web' } : {},
    }).then(r => {
      window.VMProximaAcao?.set(r.data?.proxima_acao_viavel)
      return set(r.data?.pendencias_passadas)
    })
      .catch(() => cache.dados)
      .finally(() => { emVoo = null })
    return emVoo
  }

  // ── Selos do menu ─────────────────────────────────────────────────────────
  function atualizarBadges() {
    const p = ultimo()
    const b = document.getElementById('badge-atrasadas')
    if (b) {
      b.textContent = p.total_itens > 99 ? '99+' : String(p.total_itens)
      b.style.display = p.total_itens > 0 ? 'inline-block' : 'none'
    }
    V()?._pintarBadgeCartoes?.()
  }

  // ── Faixa do Dashboard ────────────────────────────────────────────────────
  function bannerHtml(bruto) {
    const p = normalizar(bruto)
    if (p.total_itens <= 0) return ''
    const nf = p.faturas.length, nd = p.despesas.length
    const cartoes = [...new Set(p.faturas.map(f => f.cartao_nome).filter(Boolean))].map(esc).join(', ')
    const resumo = cartoes ? ` (${cartoes})` : ''
    const total = `<span class="ds-mono">${money(p.valor_total)}</span>`
    const fat = `<strong>${nf} ${plural(nf, 'fatura vencida', 'faturas vencidas')}</strong>${resumo}`
    let corpo
    if (nf && nd) {
      corpo = `Você tem ${fat} e <strong>${nd} ${plural(nd, 'conta pendente', 'contas pendentes')}</strong> de meses anteriores, somando ${total}. Faturas em aberto continuam ocupando seu limite até você dar baixa.`
    } else if (nf) {
      corpo = `Você tem ${fat}, somando ${total}. Enquanto estiverem em aberto, esse valor continua ocupando seu limite.`
    } else {
      corpo = `Você tem <strong>${nd} ${plural(nd, 'conta ou parcela vencida', 'contas ou parcelas vencidas')}</strong> de meses anteriores, somando ${total}.`
    }
    return `<aside class="ds-note ds-note--neg td-pendencias-banner" role="status" aria-label="Pendências de meses anteriores">
      <span class="ds-note__ico"><i class="fas fa-clock-rotate-left"></i></span>
      <div class="td-pendencias-banner__txt">
        <strong>Ficou algo em aberto do passado</strong>
        <p>${corpo}</p>
      </div>
      <div class="td-pendencias-banner__acoes">
        <button class="ds-btn ds-btn--primary ds-btn--sm" data-action="dash-dar-baixa-pendencias"><i class="fas fa-check"></i> Dar baixa agora</button>
        <button class="ds-btn ds-btn--sm" data-action="dash-revisar-pendencias">Revisar lista</button>
      </div>
    </aside>`
  }

  // ── Itens ─────────────────────────────────────────────────────────────────
  /** Transforma fatura/despesa do backend num item uniforme de baixa. */
  function itemFatura(f) {
    const venc = iso10(f.data_vencimento)
    return {
      tipo: 'fatura', cartaoId: Number(f.cartao_id), mes: Number(f.mes), ano: Number(f.ano),
      titulo: `Fatura ${f.cartao_nome || 'do cartão'} · ${MESES[(Number(f.mes) || 1) - 1]}/${f.ano}`,
      valor: Number(f.valor) || 0, vencimento: venc, atraso: Number(f.dias_em_atraso) || 0,
      sugerida: iso10(f.data_pagamento_sugerida) || venc || hojeISO(),
    }
  }
  function itemDespesa(d) {
    const venc = iso10(d.data_vencimento)
    const parc = Number(d.total_parcelas) > 1 ? ` (${d.parcela_atual}/${d.total_parcelas})` : ''
    return {
      tipo: 'despesa', id: Number(d.id), titulo: `${d.descricao || 'Despesa'}${parc}`,
      valor: Number(d.valor) || 0, vencimento: venc, atraso: Number(d.dias_em_atraso) || 0,
      sugerida: iso10(d.data_pagamento_sugerida) || venc || hojeISO(),
    }
  }
  const todosItens = () => {
    const p = ultimo()
    return [...p.faturas.map(itemFatura), ...p.despesas.map(itemDespesa)]
      .sort((a, b) => (a.vencimento || '').localeCompare(b.vencimento || ''))
  }

  /** Chama o endpoint certo para dar baixa. Lança em caso de erro. */
  async function enviarBaixa(item, data) {
    const vm = V()
    if (item.tipo === 'fatura') {
      return vm.api('PATCH', `cartoes/${item.cartaoId}/pagar-fatura`, { mes: item.mes, ano: item.ano, data_pagamento: data })
    }
    return vm.api('PATCH', `despesas/${item.id}/status`, { status: 'pago', data_pagamento: data })
  }

  /** Repinta a tela aberta depois de uma baixa, sem sair dela. */
  function atualizarTela() {
    const vm = V()
    invalidar()
    const pag = vm?.currentPage
    if (pag === 'cartoes' && window.VMTerminalCartoes?.reload) window.VMTerminalCartoes.reload()
    else if (pag) vm.navigate(pag)
    // Dashboard e Despesas já rebuscam ao repintar (o Dashboard chama set()); nas demais
    // telas o carregar() não forçado puxa o dado novo uma única vez.
    if (pag !== 'dashboard') setTimeout(() => carregar(), 400)
  }

  // ── Modal de baixa (um item) ──────────────────────────────────────────────
  function dicaData(item) {
    const hoje = hojeISO()
    if (!item.vencimento || item.sugerida === hoje) return ''
    return `<p class="ds-micro pend-baixa__dica">Usamos a data de vencimento original (${fmtData(item.sugerida)}) como padrão para não somar uma conta antiga nos seus gastos deste mês. Se você pagou hoje ou em outro dia, basta ajustar a data acima.</p>`
  }

  function abrirBaixa(item) {
    if (!item) return
    baixa = item
    const hoje = hojeISO()
    const detalhe = item.vencimento
      ? `Venceu em ${fmtData(item.vencimento)}${item.atraso > 0 ? ` · ${item.atraso} ${plural(item.atraso, 'dia', 'dias')} em atraso` : ''}`
      : ''
    V().showModal(`
      <div class="ct-diag pend-baixa">
        <div class="ct-diag__head">
          <span class="ct-diag__ico is-warn"><i class="fas fa-check-double"></i></span>
          <div>
            <strong>Dar baixa: ${esc(item.titulo)}</strong>
            <small>${esc(money(item.valor))}${detalhe ? ' · ' + esc(detalhe) : ''}</small>
          </div>
        </div>
        <label class="ds-eyebrow" for="pend-baixa-data">Data do pagamento</label>
        <div class="pend-baixa__campo">
          <input type="date" id="pend-baixa-data" class="form-input" value="${esc(item.sugerida)}" max="${hoje}">
          ${item.sugerida !== hoje ? '<button type="button" class="ds-btn ds-btn--ghost ds-btn--sm" data-action="baixa-usar-hoje">Usar hoje</button>' : ''}
        </div>
        ${dicaData(item)}
        <div class="ct-diag__acoes">
          <button type="button" class="ds-btn" data-action="vm-fechar-modal">Cancelar</button>
          <button type="button" class="ds-btn ds-btn--primary" data-action="baixa-confirmar"><i class="fas fa-check"></i> Confirmar baixa</button>
        </div>
      </div>`, { largura: 460 })
  }

  /** Abre o modal de baixa de uma fatura vinda do Cartões (fatura aberta). */
  function baixarFaturaAberta(cartao, fatura) {
    if (!cartao || !fatura) return
    const venc = iso10(fatura.data_vencimento)
    const hoje = hojeISO()
    const mesVenc = venc ? venc.slice(0, 7) : ''
    // Mês anterior ao atual → vencimento original; mês atual/futuro → hoje.
    const sugerida = iso10(fatura.data_pagamento_sugerida) || (mesVenc && mesVenc < hoje.slice(0, 7) ? venc : hoje)
    abrirBaixa({
      tipo: 'fatura', cartaoId: Number(cartao.id), mes: Number(fatura.mes), ano: Number(fatura.ano),
      titulo: `Fatura ${cartao.apelido || cartao.nome || 'do cartão'} · ${MESES[(Number(fatura.mes) || 1) - 1]}/${fatura.ano}`,
      valor: Number(fatura.total_pendente) || Number(fatura.total) || 0,
      vencimento: venc, atraso: 0, sugerida,
    })
  }

  async function confirmarBaixa() {
    const vm = V()
    const item = baixa
    const campo = document.getElementById('pend-baixa-data')
    const data = iso10(campo?.value)
    if (!item) return
    if (!data) { vm.toast('Informe a data do pagamento.', 'error'); campo?.focus(); return }
    if (data > hojeISO()) { vm.toast('A data do pagamento não pode ser no futuro.', 'error'); return }
    const botao = document.querySelector('[data-action="baixa-confirmar"]')
    if (botao) botao.disabled = true
    try {
      const r = await enviarBaixa(item, data)
      vm.closeModal()
      vm.toast(r?.message || 'Baixa registrada!', 'success')
      baixa = null
      atualizarTela()
    } catch (e) {
      if (botao) botao.disabled = false
      vm.toast(erro(e, 'Não foi possível dar baixa.'), 'error')
    }
  }

  // ── Modal em lote ─────────────────────────────────────────────────────────
  function abrirLista() {
    lista = todosItens()
    if (!lista.length) { V().toast('Nada em aberto de meses anteriores.', 'success'); return }
    const linhas = lista.map((it, i) => `<tr>
        <td class="pend-lista__chk"><input type="checkbox" id="pend-chk-${i}" data-idx="${i}" data-action-change="pend-lista-contar" aria-label="Selecionar ${esc(it.titulo)}"></td>
        <td><label for="pend-chk-${i}" class="pend-lista__nome">${esc(it.titulo)}</label>
            <span class="ds-micro">${it.tipo === 'fatura' ? 'Fatura de cartão' : 'Conta'} · vence ${fmtData(it.vencimento)}</span></td>
        <td><span class="ds-pill ds-pill--neg">${it.atraso} ${plural(it.atraso, 'dia', 'dias')}</span></td>
        <td class="ds-num">${money(it.valor)}</td>
      </tr>`).join('')
    V().showModal(`
      <div class="ct-diag pend-lista">
        <div class="ct-diag__head">
          <span class="ct-diag__ico is-warn"><i class="fas fa-clock-rotate-left"></i></span>
          <div>
            <strong>Ficou algo em aberto do passado</strong>
            <small>Marque o que já foi pago. Cada item usa a data de vencimento original, para não pesar nos gastos deste mês.</small>
          </div>
        </div>
        <label class="pend-lista__todas"><input type="checkbox" id="pend-todas" data-action-change="pend-lista-todas"> Selecionar todas</label>
        <div class="ct-diag__tabela"><table class="ds-table">
          <thead><tr><th><span class="ds-sr">Selecionar</span></th><th>Item</th><th>Atraso</th><th class="ds-num">Valor</th></tr></thead>
          <tbody>${linhas}</tbody>
        </table></div>
        <label class="pend-lista__hoje"><input type="checkbox" id="pend-lista-hoje"> Paguei tudo hoje: usar a data de hoje em todas</label>
        <div class="ct-diag__acoes">
          <button type="button" class="ds-btn" data-action="vm-fechar-modal">Cancelar</button>
          <button type="button" class="ds-btn ds-btn--primary" id="pend-lista-ok" data-action="pend-lista-confirmar" disabled><i class="fas fa-check-double"></i> Marcar selecionadas como pagas</button>
        </div>
      </div>`, { largura: 640 })
  }

  const marcados = () => [...document.querySelectorAll('.pend-lista input[data-idx]:checked')].map(c => Number(c.dataset.idx))

  function contarSelecao() {
    const n = marcados().length
    const ok = document.getElementById('pend-lista-ok')
    if (ok) {
      ok.disabled = n === 0
      ok.innerHTML = `<i class="fas fa-check-double"></i> Marcar ${n > 0 ? n + ' ' : ''}${plural(n, 'selecionada', 'selecionadas')} como ${plural(n, 'paga', 'pagas')}`
    }
    const todas = document.getElementById('pend-todas')
    const total = document.querySelectorAll('.pend-lista input[data-idx]').length
    if (todas) todas.checked = n > 0 && n === total
  }

  async function confirmarLista() {
    const vm = V()
    const idx = marcados()
    if (!idx.length || !lista) return
    const hoje = document.getElementById('pend-lista-hoje')?.checked
    const botao = document.getElementById('pend-lista-ok')
    if (botao) { botao.disabled = true; botao.textContent = 'Registrando…' }
    let ok = 0
    const falhas = []
    // Em sequência: cada baixa mexe em fatura/despesa e o servidor valida uma por vez.
    for (const i of idx) {
      const it = lista[i]
      try { await enviarBaixa(it, hoje ? hojeISO() : it.sugerida); ok++ } catch (e) { falhas.push(`${it.titulo}: ${erro(e, 'erro')}`) }
    }
    vm.closeModal()
    if (ok) vm.toast(`${ok} ${plural(ok, 'item baixado', 'itens baixados')}.`, 'success')
    if (falhas.length) vm.toast(`Não consegui dar baixa em ${falhas.length}: ${falhas[0]}`, 'error')
    lista = null
    atualizarTela()
  }

  // ── Fluxos a partir do Dashboard ──────────────────────────────────────────
  function darBaixaAgora() {
    const itens = todosItens()
    if (!itens.length) return
    if (itens.length === 1) abrirBaixa(itens[0])
    else abrirLista()
  }

  function abrirFaturaVencida(f) {
    const T = window.VMTerminalCartoes
    if (T) { T._sel = Number(f.cartao_id); T._mes = Number(f.mes); T._ano = Number(f.ano) }
    V().navigate('cartoes')
  }

  function revisar() {
    const p = ultimo()
    if (p.faturas.length) {
      const antiga = [...p.faturas].sort((a, b) => iso10(a.data_vencimento).localeCompare(iso10(b.data_vencimento)))[0]
      abrirFaturaVencida(antiga)
      return
    }
    painelAberto = true
    V().navigate('despesas')
  }

  /** Atalho da busca global: abre Lançamentos já com o painel "Atrasadas" aberto. */
  function verAtrasadas() {
    painelAberto = true
    V().navigate('despesas')
  }

  // ── Despesas: chip "Atrasadas (N)" + painel ───────────────────────────────
  function painelHtml(p) {
    const faturas = p.faturas.map((f, i) => `<tr>
        <td><strong>Fatura ${esc(f.cartao_nome || 'do cartão')}</strong> <span class="ds-micro">${esc(MESES[(Number(f.mes) || 1) - 1])}/${esc(f.ano)}</span></td>
        <td>${fmtData(f.data_vencimento)}</td>
        <td><span class="ds-pill ds-pill--neg">${Number(f.dias_em_atraso) || 0} ${plural(Number(f.dias_em_atraso) || 0, 'dia', 'dias')}</span></td>
        <td class="ds-num">${money(f.valor)}</td>
        <td class="pend-painel__acoes">
          <button class="ds-btn ds-btn--sm" data-action="pend-abrir-fatura" data-idx="${i}">Abrir fatura</button>
          <button class="ds-btn ds-btn--primary ds-btn--sm" data-action="pend-baixar-fatura" data-idx="${i}">Dar baixa</button>
        </td></tr>`).join('')
    const despesas = p.despesas.map((d, i) => {
      const parc = Number(d.total_parcelas) > 1 ? ` <span class="ds-micro">(${esc(d.parcela_atual)}/${esc(d.total_parcelas)})</span>` : ''
      return `<tr>
        <td>${esc(d.descricao || 'Despesa')}${parc}</td>
        <td>${fmtData(d.data_vencimento)}</td>
        <td><span class="ds-pill ds-pill--neg">${Number(d.dias_em_atraso) || 0} ${plural(Number(d.dias_em_atraso) || 0, 'dia', 'dias')}</span></td>
        <td class="ds-num">${money(d.valor)}</td>
        <td class="pend-painel__acoes"><button class="ds-btn ds-btn--primary ds-btn--sm" data-action="pend-baixar-despesa" data-idx="${i}">Dar baixa</button></td></tr>`
    }).join('')
    return `<div class="ds-card pend-painel">
      <div class="ds-card__head"><div>
        <span class="ds-eyebrow">De meses anteriores</span>
        <p class="ds-micro" style="margin:4px 0 0">Ao dar baixa, a data de pagamento sugerida é o vencimento original, para não pesar nos gastos deste mês. Você pode trocá-la.</p>
      </div></div>
      <div class="ds-tablewrap"><table class="ds-table">
        <thead><tr><th>Item</th><th>Vencimento</th><th>Atraso</th><th class="ds-num">Valor</th><th><span class="ds-sr">Ações</span></th></tr></thead>
        <tbody>${faturas}${despesas}</tbody>
      </table></div>
    </div>`
  }

  /** Preenche `#despesas-atrasadas` (criado por pageDespesas) com chip e painel. */
  async function pintarDespesas() {
    const alvo = document.getElementById('despesas-atrasadas')
    if (!alvo) return
    const p = get() || (await carregar())
    const el = document.getElementById('despesas-atrasadas')
    if (!el) return
    const dados = p || vazio()
    if (dados.total_itens <= 0) { el.innerHTML = ''; return }
    el.innerHTML = `<div class="pend-chips">
        <button type="button" class="ds-chip ds-chip--neg${painelAberto ? ' is-on' : ''}" data-action="pend-toggle-painel" aria-pressed="${painelAberto}" id="despesas-atrasadas-chip">
          <i class="fas fa-circle-exclamation"></i> Atrasadas (${dados.total_itens})
        </button>
      </div>
      <div id="despesas-atrasadas-painel"${painelAberto ? '' : ' hidden'}>${painelAberto ? painelHtml(dados) : ''}</div>`
  }

  function alternarPainel() {
    painelAberto = !painelAberto
    pintarDespesas()
  }

  // ── Ações ─────────────────────────────────────────────────────────────────
  window.VMPendencias = {
    set, get, invalidar, carregar, bannerHtml, atualizarBadges, pintarDespesas,
    baixarFaturaAberta, abrirBaixa, abrirLista, darBaixaAgora, revisar, verAtrasadas, hojeISO, fmtData,
    faturasVencidas: () => ultimo().faturas.length, sugeridaParaDespesa,
  }

  window.VMDS?.onAction({
    'dash-dar-baixa-pendencias': () => darBaixaAgora(),
    'dash-revisar-pendencias': () => revisar(),
    'baixa-usar-hoje': () => {
      // Vale para o modal de baixa e para o "Marcar como paga" da lista de Despesas.
      const c = document.getElementById('pend-baixa-data') || document.getElementById('pagar-despesa-data')
      if (c) c.value = hojeISO()
      document.querySelectorAll('.pend-baixa__dica, #pagar-despesa-form .ds-micro').forEach(e => e.setAttribute('hidden', ''))
    },
    'baixa-confirmar': () => confirmarBaixa(),
    'pend-lista-contar': () => contarSelecao(),
    'pend-lista-todas': (el) => {
      document.querySelectorAll('.pend-lista input[data-idx]').forEach(c => { c.checked = el.checked })
      contarSelecao()
    },
    'pend-lista-confirmar': () => confirmarLista(),
    'pend-toggle-painel': () => alternarPainel(),
    'pend-baixar-fatura': (el) => { const f = ultimo().faturas[Number(el.dataset.idx)]; if (f) abrirBaixa(itemFatura(f)) },
    'pend-baixar-despesa': (el) => { const d = ultimo().despesas[Number(el.dataset.idx)]; if (d) abrirBaixa(itemDespesa(d)) },
    'pend-abrir-fatura': (el) => { const f = ultimo().faturas[Number(el.dataset.idx)]; if (f) abrirFaturaVencida(f) },
  })
})()
