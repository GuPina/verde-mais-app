(function () {
  const months = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
  /**
   * Paleta lida dos tokens, não copiada deles.
   *
   * Enquanto o gráfico carregava '#3DDC84' escrito à mão, trocar o verde do
   * sistema deixava o Chart.js para trás — a tela inteira mudava e a linha de
   * receitas continuava na cor velha. `getComputedStyle` no :root resolve a
   * variável de verdade, com fallback para quem chamar antes do CSS aplicar.
   */
  const tok = (nome, alt) => {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(nome).trim()
      return v || alt
    } catch { return alt }
  }
  const T = {
    get primary()  { return tok('--terminal-primary', '#3DDC84') },
    get accent()   { return tok('--terminal-accent', '#F2C94C') },
    get negative() { return tok('--terminal-negative', '#FF6B6B') },
    get soft()     { return tok('--terminal-ink-soft', '#7A8B80') },
    get info()     { return tok('--terminal-info', '#6EA8FE') },
    get line()     { return tok('--terminal-line', '#1E2A22') },
  }
  // Série categórica: as três do sistema primeiro, depois as de apoio.
  const colors = ['#3DDC84', '#F2C94C', '#8BA397', '#6EA8FE', '#B58AF4', '#FF8C69']

  const esc = (value) => String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#039;')

  const safeColor = (c, fallback) => (typeof c === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c.trim())) ? c.trim() : fallback

  const money = (value) => new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: 'BRL', maximumFractionDigits: 2
  }).format(Number(value) || 0)

  const shortMoney = (value) => new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1
  }).format(Number(value) || 0)

  const periodIndex = (month, year) => Number(year) * 12 + Number(month) - 1
  const routeFromLink = (link) => {
    const route = String(link || '').replace(/^#/, '').replace(/^\//, '')
    const allowed = new Set(['receitas', 'despesas', 'orcamentos', 'reserva', 'reservas-esp', 'amortizacao', 'cartoes', 'metas', 'investimentos', 'tags', 'assinaturas-fantasma'])
    return allowed.has(route) ? route : 'dashboard'
  }

  const periodLabel = (month, year) => `${months[Number(month) - 1]} de ${year}`

  const statusForPeriod = (month, year) => {
    const now = new Date()
    const selected = periodIndex(month, year)
    const current = periodIndex(now.getMonth() + 1, now.getFullYear())
    if (selected > current) return { key: 'future', label: 'Período futuro', help: 'Previsão aberta: lançamentos e valores ainda podem mudar.' }
    if (selected < current) return { key: 'past', label: 'Período fechado', help: 'Histórico consolidado do mês selecionado.' }
    return { key: 'current', label: 'Mês atual', help: 'Atualizado com seus lançamentos até hoje.' }
  }

  const delta = (value, invert) => {
    if (value === null || value === undefined) return '<span class="td-kpi__delta td-kpi__delta--muted">Sem base anterior</span>'
    const positive = invert ? Number(value) <= 0 : Number(value) >= 0
    return `<span class="td-kpi__delta ${positive ? 'td-kpi__delta--positive' : 'td-kpi__delta--negative'}"><i class="fas fa-${Number(value) >= 0 ? 'arrow-up' : 'arrow-down'}"></i> ${Math.abs(Number(value)).toFixed(1)}% vs. mês anterior</span>`
  }

  const emptyState = (vm, period) => `
    <section class="td-onboarding" aria-labelledby="td-empty-title">
      <div class="td-onboarding__copy">
        <span class="td-eyebrow">Sua primeira colheita</span>
        <h2 id="td-empty-title">Monte um painel que fale sobre a sua vida.</h2>
        <p>Com três registros o VerdeMais já começa a calcular saldo, ritmo de gastos e próximos passos — sem a parede de indicadores zerados.</p>
        <div class="td-onboarding__actions">
          <button class="ds-btn ds-btn--primary" onclick="VM.modalReceita()"><i class="fas fa-plus"></i> Adicionar renda</button>
          <button class="ds-btn" onclick="VM.modalDespesa()"><i class="fas fa-receipt"></i> Registrar despesa</button>
          <a class="ds-btn ds-btn--ghost" href="/onboarding"><i class="fas fa-sliders"></i> Personalizar perfil</a>
        </div>
      </div>
      <ol class="td-checklist">
        <li><span>01</span><div><strong>Informe sua renda</strong><small>Base para saldo, score e comprometimento.</small></div></li>
        <li><span>02</span><div><strong>Registre despesas fixas</strong><small>Contas recorrentes deixam a previsão confiável.</small></div></li>
        <li><span>03</span><div><strong>Crie seu primeiro objetivo</strong><small>Transforme o saldo em uma decisão concreta.</small></div></li>
      </ol>
      <div class="td-onboarding__period"><i class="far fa-calendar"></i> ${esc(period)}</div>
    </section>`

  const transactionRows = (transactions) => {
    if (!transactions.length) return '<div class="td-empty-row"><i class="fas fa-list"></i><span>Nenhum lançamento ocorrido neste período.</span></div>'
    return transactions.slice(0, 6).map(item => {
      const income = item.tipo === 'receita'
      const date = item.data ? new Date(`${String(item.data).slice(0, 10)}T12:00:00`) : null
      const dateLabel = date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace('.', '') : '—'
      return `<button class="td-transaction" onclick="VM.navigate('${income ? 'receitas' : 'despesas'}')">
        <span class="td-icon"><i class="fas fa-${income ? 'arrow-down' : 'arrow-up'}"></i></span>
        <span class="td-transaction__main"><strong>${esc(item.descricao)}</strong><small>${esc(item.categoria || 'Sem categoria')} · ${dateLabel}</small></span>
        <span class="td-transaction__value ${income ? 'is-positive' : ''}">${income ? '+' : '−'} ${money(item.valor)}</span>
      </button>`
    }).join('')
  }

  const actionRows = (actions) => {
    if (!actions.length) return '<div class="td-empty-row"><i class="fas fa-check"></i><span>Nenhuma ação urgente para este período.</span></div>'
    return actions.slice(0, 4).map((action) => {
      const route = routeFromLink(action.link || action.rota)
      const priority = action.prioridade === 'risco' ? 'risk' : 'opportunity'
      return `<button class="td-action" onclick="VM.navigate('${route}')">
        <span class="td-action__mark td-action__mark--${priority}"><i class="fas fa-${priority === 'risk' ? 'triangle-exclamation' : 'lightbulb'}"></i></span>
        <span><strong>${esc(action.titulo)}</strong><small>${esc(action.descricao || 'Abra para conferir os detalhes.')}</small></span>
        <i class="fas fa-arrow-right"></i>
      </button>`
    }).join('')
  }

  const dueRows = (items) => {
    if (!items.length) return '<div class="td-empty-row"><i class="far fa-calendar-check"></i><span>Nenhum vencimento nos próximos 7 dias.</span></div>'
    window.VMTerminalDashboard._dueDescriptions = Object.fromEntries(items.map(item => [Number(item.id), String(item.descricao || 'Despesa')]))
    return items.slice(0, 4).map(item => {
      const date = item.vencimento ? new Date(`${String(item.vencimento).slice(0, 10)}T12:00:00`) : null
      const dateLabel = date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }).replace('.', '') : '—'
      return `<div class="td-due">
        <span class="td-due__date">${dateLabel}</span>
        <span><strong>${esc(item.descricao)}</strong><small>${esc(item.categoria || 'Despesa')} · ${money(item.valor)}</small></span>
        <button title="Marcar como pago" aria-label="Marcar ${esc(item.descricao)} como pago" onclick="VMTerminalDashboard.pay(${Number(item.id)}, event)"><i class="fas fa-check"></i></button>
      </div>`
    }).join('')
  }

  const categories = (items, total) => {
    if (!items.length || !total) return '<div class="td-empty-row"><i class="fas fa-chart-pie"></i><span>Cadastre despesas para visualizar a distribuição.</span></div>'
    return `<div class="td-category-bar" aria-label="Distribuição de despesas">${items.slice(0, 6).map((item, index) => `<span style="width:${Math.max(2, (Number(item.total) / total) * 100)}%;background:${colors[index % colors.length]}" title="${esc(item.categoria)}: ${money(item.total)}"></span>`).join('')}</div>
      <div class="td-category-list">${items.slice(0, 5).map((item, index) => `<button onclick="VM.navigate('despesas')"><i style="background:${colors[index % colors.length]}"></i><span>${esc(item.categoria || 'Sem categoria')}</span><strong>${Math.round((Number(item.total) / total) * 100)}%</strong><small>${money(item.total)}</small></button>`).join('')}</div>`
  }

  const scorePanel = (data) => {
    const score = data.score_saude
    if (data.score_bloqueado || score === null || score === undefined) {
      return `<article class="td-panel td-score">
        <div class="td-panel__head"><div><span class="td-eyebrow">Saúde financeira</span><h2>Score de saúde</h2></div></div>
        <div class="td-score__locked"><i class="fas fa-lock"></i><p>O score de saúde e o detalhamento por fator fazem parte do plano Premium.</p><button class="ds-btn ds-btn--primary" data-action="vm-upsell" data-feature="score_saude"><i class="fas fa-arrow-up"></i> Ver planos</button></div>
      </article>`
    }
    const s = Number(score)
    const band = s >= 75 ? 'ok' : s >= 50 ? 'warn' : 'bad'
    const color = band === 'ok' ? 'var(--terminal-primary)' : band === 'warn' ? 'var(--terminal-accent)' : 'var(--terminal-negative)'
    const label = s >= 80 ? 'Muito bom' : s >= 60 ? 'Bom caminho' : s >= 40 ? 'Pede atenção' : 'Situação crítica'
    const R = 52, C = 2 * Math.PI * R, off = C * (1 - Math.max(0, Math.min(100, s)) / 100)
    const fatores = data.fatores_score || (data.score_saude_obj && data.score_saude_obj.fatores) || []
    const factorsHtml = fatores.length
      ? `<ul class="td-score__factors">${fatores.map(f => {
          const t = f.tipo
          const ico = t === 'positivo' ? '<i class="fas fa-circle-check"></i>' : t === 'negativo' ? '<i class="fas fa-circle-exclamation"></i>' : '<i class="fas fa-circle-info"></i>'
          const p = Number(f.pontos) || 0
          const chip = p > 0 ? `+${p}` : p < 0 ? `${p}` : '0'
          return `<li class="td-score__factor td-score__factor--${t}">${ico}<span>${esc(f.descricao)}</span><b>${chip}</b></li>`
        }).join('')}</ul>`
      : `<p class="td-score__hint">Cadastre receitas e despesas para o score detalhar seus fatores.</p>`
    return `<article class="td-panel td-score">
      <div class="td-panel__head"><div><span class="td-eyebrow">Saúde financeira</span><h2>Score de saúde</h2></div><a onclick="VM.navigate('ia')">Ver análise <i class="fas fa-arrow-right"></i></a></div>
      <div class="td-score__body">
        <div class="td-score__gauge">
          <svg viewBox="0 0 120 120" width="118" height="118" aria-hidden="true">
            <circle cx="60" cy="60" r="${R}" fill="none" stroke="var(--terminal-line)" stroke-width="11"/>
            <circle cx="60" cy="60" r="${R}" fill="none" stroke="${color}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 60 60)"/>
          </svg>
          <div class="td-score__center"><strong style="color:${color}">${s}</strong><small>/100</small></div>
        </div>
        <div class="td-score__meta"><span class="td-score__label" style="color:${color}">${label}</span><p>Vem da sua taxa de poupança, do peso das dívidas, dos investimentos e das metas deste mês.</p></div>
      </div>
      ${factorsHtml}
    </article>`
  }

  const cardsPanel = (cartoes) => {
    cartoes = cartoes || {}
    const lista = cartoes.lista || []
    if (!lista.length) {
      return `<article class="td-panel td-cards">
        <div class="td-panel__head"><div><span class="td-eyebrow">Cartões</span><h2>Seus cartões</h2></div></div>
        <div class="td-cards__empty"><i class="fas fa-credit-card"></i><p>Você ainda não cadastrou cartões. Cadastre para acompanhar fatura e limite por aqui.</p><button class="ds-btn ds-btn--primary" onclick="VM.navigate('cartoes')"><i class="fas fa-plus"></i> Adicionar cartão</button></div>
      </article>`
    }
    const usoTot = Number(cartoes.uso_pct) || 0
    const usoTone = usoTot >= 90 ? 'bad' : usoTot >= 70 ? 'warn' : 'ok'
    const rows = lista.slice(0, 4).map(k => {
      const cor = safeColor(k.cor, T.info)
      const uso = Number(k.uso_pct) || 0
      const tone = uso >= 90 ? 'bad' : uso >= 70 ? 'warn' : 'ok'
      return `<button class="td-card-row" onclick="VM.navigate('cartoes')">
        <span class="td-card-row__dot" style="background:${cor}"></span>
        <span class="td-card-row__main"><strong>${esc(k.nome)}</strong><small>Fatura ${money(k.fatura_mes)} · disponível ${money(k.disponivel)}</small>
          <span class="td-card-row__bar"><span style="width:${Math.min(100, uso)}%;background:${cor}"></span></span></span>
        <span class="td-card-row__pct td-card-row__pct--${tone}">${uso}%</span>
      </button>`
    }).join('')
    return `<article class="td-panel td-cards">
      <div class="td-panel__head"><div><span class="td-eyebrow">Cartões</span><h2>Seus cartões</h2></div><a onclick="VM.navigate('cartoes')">Ver todos <i class="fas fa-arrow-right"></i></a></div>
      <div class="td-cards__summary">
        <div class="td-cards__fatura"><span class="td-cards__lbl">Fatura do mês</span><strong>${money(cartoes.total_fatura_mes)}</strong></div>
        <div class="td-cards__uso"><span class="td-cards__lbl">Limite usado <b class="is-${usoTone}">${usoTot}%</b></span><small>${money(cartoes.total_utilizado)} de ${money(cartoes.total_limite)}</small><span class="td-cards__bar"><span class="is-${usoTone}" style="width:${Math.min(100, usoTot)}%"></span></span></div>
      </div>
      <div class="td-cards__list">${rows}</div>
      ${lista.length > 4 ? `<button class="td-link-button" onclick="VM.navigate('cartoes')">+${lista.length - 4} outro(s) cartão(ões)</button>` : ''}
    </article>`
  }

  const encerrandoPanel = (data) => {
    const pe = data.parcelas_encerrando || {}
    const itens = pe.itens || []
    const mesNome = months[(Number(pe.mes) || 1) - 1] || ''
    const head = `<div class="td-panel__head"><div><span class="td-eyebrow">Cartões · ${esc(mesNome)}</span><h2>Parcelas que encerram este mês</h2></div>${itens.length ? `<span class="td-chip">${money(pe.total)}</span>` : ''}</div>`
    if (!itens.length) {
      return `<article class="td-panel td-encerra">${head}<div class="td-empty-row"><i class="fas fa-flag-checkered"></i><span>Nenhuma parcela de cartão encerra em ${esc(mesNome)}.</span></div></article>`
    }
    const rows = itens.map(p => {
      const cor = safeColor(p.cartao_cor, T.info)
      return `<tr>
        <td class="td-enc-desc">${esc(p.descricao)}</td>
        <td class="td-enc-card"><span class="td-enc-dot" style="background:${cor}"></span>${esc(p.cartao_nome || '—')}</td>
        <td class="td-enc-parc"><span class="td-enc-badge">${p.parcela_atual}/${p.total_parcelas}</span> última</td>
        <td class="td-enc-val">${money(p.valor)}</td>
      </tr>`
    }).join('')
    return `<article class="td-panel td-encerra">${head}
      <div class="td-enc-wrap"><table class="td-enc-table">
        <thead><tr><th>Compra</th><th>Cartão</th><th>Parcela</th><th class="td-enc-val">Valor</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td colspan="3">${itens.length} parcela${itens.length === 1 ? '' : 's'} encerrando</td><td class="td-enc-val">${money(pe.total)}</td></tr></tfoot>
      </table></div>
      <p class="td-explainer"><i class="fas fa-circle-info"></i> São as compras parceladas no cartão cuja <b>última parcela</b> cai na fatura de ${esc(mesNome)} — depois delas, esse valor sai do seu compromisso mensal.</p>
    </article>`
  }

  /**
   * Ritmo do mês.
   *
   * Fechar o mês no vermelho quase nunca é uma compra grande: é o acumulado
   * de um ritmo que ninguém percebeu a tempo. O calendário mostra onde o
   * dinheiro sai (dias claros pesam mais), e a comparação com o mesmo dia do
   * mês passado é a única que dá tempo de corrigir — o total do dia 31 já é
   * história.
   */
  const ritmoPanel = (data) => {
    const r = data.ritmo_mes
    if (!r || !Array.isArray(r.dias)) return ''
    const dias = r.dias, corte = Number(r.dia_corte) || dias.length
    const gasto = Number(r.gasto_ate_hoje) || 0
    const antes = Number(r.gasto_anterior_mesmo_dia) || 0
    const varPct = r.variacao_pct
    const pior = Math.max(...dias, 0)

    // Escala do calor: a raiz suaviza o dia atípico que, em escala linear,
    // apagaria todos os outros dias.
    const calor = (v) => (pior <= 0 || v <= 0 ? 0 : Math.sqrt(v / pior))

    const DS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S']
    const vazios = Number(r.primeiro_dia_semana) || 0
    const celulas = []
    for (let i = 0; i < vazios; i++) celulas.push('<span class="td-cal__vaga"></span>')
    dias.forEach((v, i) => {
      const dia = i + 1
      const futuro = dia > corte
      const k = calor(v)
      const estilo = futuro
        ? ''
        : v > 0
          ? `background:color-mix(in srgb, var(--terminal-negative) ${Math.round(12 + k * 76)}%, var(--terminal-bg));`
          : 'background:color-mix(in srgb, var(--terminal-primary) 10%, var(--terminal-bg));'
      celulas.push(`<span class="td-cal__d ${futuro ? 'is-futuro' : ''} ${dia === corte ? 'is-hoje' : ''}" style="${estilo}"
        title="Dia ${dia}${futuro ? ' — ainda não chegou' : v > 0 ? `: ${money(v)}` : ': sem gasto'}"><em>${dia}</em></span>`)
    })

    const tom = varPct === null ? 'info' : varPct > 8 ? 'neg' : varPct < -8 ? 'ok' : 'info'
    const frase = varPct === null
      ? `Sem gasto no mesmo período do mês passado para comparar.`
      : varPct > 0
        ? `<strong>${Math.abs(varPct).toFixed(0)}% acima</strong> do mesmo dia do mês passado (${money(antes)}).`
        : varPct < 0
          ? `<strong>${Math.abs(varPct).toFixed(0)}% abaixo</strong> do mesmo dia do mês passado (${money(antes)}).`
          : `No mesmo ritmo do mês passado (${money(antes)}).`

    return `<article class="td-panel td-ritmo">
      <div class="td-panel__head">
        <div><span class="td-eyebrow">Ritmo do mês</span><h2>Onde seu dinheiro sai, dia a dia</h2></div>
        <span class="td-chip ${tom === 'neg' ? 'is-danger' : ''}">dia ${corte} de ${r.dias_no_mes}</span>
      </div>

      <div class="td-ritmo__topo">
        <div><small>Gasto até aqui</small><b>${money(gasto)}</b></div>
        <div><small>Média por dia</small><b>${money(r.media_diaria)}</b></div>
        <div><small>Projeção do mês</small><b>${money(r.projecao_fim_mes)}</b></div>
        <div><small>Dias sem gastar</small><b>${r.dias_sem_gasto}</b></div>
      </div>

      <div class="td-ritmo__corpo">
        <div class="td-cal">
          <div class="td-cal__cab">${DS.map(d => `<span>${d}</span>`).join('')}</div>
          <div class="td-cal__grade">${celulas.join('')}</div>
          <div class="td-cal__legenda">
            <span>menos</span>
            ${[.15, .35, .55, .75, .95].map(k => `<i style="background:color-mix(in srgb, var(--terminal-negative) ${Math.round(12 + k * 76)}%, var(--terminal-bg))"></i>`).join('')}
            <span>mais</span>
          </div>
        </div>

        <div class="td-ritmo__lado">
          <div class="ds-note ds-note--${tom}">
            <i class="fas ${tom === 'neg' ? 'fa-arrow-trend-up' : tom === 'ok' ? 'fa-arrow-trend-down' : 'fa-circle-info'} ds-note__ico"></i>
            <div>No dia ${corte} você já gastou ${money(gasto)} — ${frase}</div>
          </div>
          ${r.maior_dia ? `<div class="ds-note ds-note--info">
            <i class="fas fa-calendar-day ds-note__ico"></i>
            <div>O maior gasto do mês caiu no <strong>dia ${r.maior_dia.dia}</strong>: ${money(r.maior_dia.valor)}, ${(r.maior_dia.valor / Math.max(1, r.media_diaria)).toFixed(1).replace('.', ',')}× a sua média diária.</div>
          </div>` : ''}
          ${r.dias_sem_gasto > 0 ? `<div class="ds-note ds-note--ok">
            <i class="fas fa-leaf ds-note__ico"></i>
            <div><strong>${r.dias_sem_gasto} ${r.dias_sem_gasto === 1 ? 'dia sem gastar nada' : 'dias sem gastar nada'}</strong> até aqui. Dia sem gasto é o hábito mais fácil de repetir — e o que mais muda o total no fim do mês.</div>
          </div>` : ''}
        </div>
      </div>
    </article>`
  }

  const metricsStrip = (resumo, data) => {
    const r = resumo || {}
    const tiles = []
    tiles.push({ lbl: 'Investido', val: shortMoney(r.total_investimentos), sub: `${r.percentual_investido || 0}% da renda do mês`, tone: Number(r.total_investimentos) > 0 ? 'ok' : 'muted', ico: 'chart-line', route: 'investimentos' })
    tiles.push({ lbl: 'Dívidas ativas', val: shortMoney(r.total_devedor), sub: `${money(r.total_parcela_mensal_dividas)} por mês`, tone: Number(r.total_devedor) > 0 ? 'warn' : 'ok', ico: 'hand-holding-dollar', route: 'amortizacao' })
    tiles.push({ lbl: 'Reservas', val: shortMoney(r.total_reservas), sub: Number(r.meta_reservas_esp) > 0 ? `${r.progresso_reservas_pct || 0}% da meta` : 'sem meta definida', tone: 'ok', ico: 'piggy-bank', route: 'reserva' })
    tiles.push({ lbl: 'Metas ativas', val: String(data.metas?.ativas || 0), sub: Number(data.metas?.objetivo_total) > 0 ? `objetivo ${shortMoney(data.metas.objetivo_total)}` : 'nenhuma meta', tone: 'ok', ico: 'bullseye', route: 'metas' })
    if (data.alerta_assinaturas?.tem_alerta) {
      tiles.push({ lbl: 'Assinaturas p/ revisar', val: String(data.alerta_assinaturas.count_nao_avaliadas), sub: `~${money(data.alerta_assinaturas.custo_mensal_estimado)}/mês`, tone: 'warn', ico: 'ghost', route: 'assinaturas-fantasma' })
    }
    return `<section class="td-metrics">${tiles.map(t => `<button class="td-metric td-metric--${t.tone}" onclick="VM.navigate('${t.route}')"><span class="td-metric__ico"><i class="fas fa-${t.ico}"></i></span><span class="td-metric__body"><span class="td-metric__lbl">${t.lbl}</span><strong>${t.val}</strong><small>${esc(t.sub)}</small></span></button>`).join('')}</section>`
  }

  window.VMTerminalDashboard = {
    async render(vm, mesFiltro, anoFiltro) {
      this._vm = vm
      const content = document.getElementById('page-content')
      if (!content) return
      document.body.classList.add('terminal-dashboard-active')
      const now = new Date()
      vm._dashMes = String(mesFiltro || vm._dashMes || now.getMonth() + 1).padStart(2, '0')
      vm._dashAno = String(anoFiltro || vm._dashAno || now.getFullYear())
      const period = periodLabel(vm._dashMes, vm._dashAno)
      const status = statusForPeriod(vm._dashMes, vm._dashAno)

      content.innerHTML = '<div class="td-loading"><span></span><span></span><span></span></div>'
      try {
        const data = await vm.api('GET', `dashboard?mes=${vm._dashMes}&ano=${vm._dashAno}`)
        const resumo = data.resumo || {}
        const obligations = data.obrigacoes_temporais || {}
        const obligationSummary = obligations.resumo || {}
        const commitment = Number(obligations.comprometimento_ajustado_pct ?? obligationSummary.comprometimento_pct_atual ?? 0)
        const installment = Number(obligationSummary.total_parcelas_ativas ?? resumo.parcelas_emp_fin ?? 0)
        // ── A linha de baixo do termômetro ───────────────────────────────
        //
        // O Dashboard é onde a pessoa bate o olho e segue a vida, então aqui a
        // confiança não vira painel: vira uma linha. Quando ela não é
        // suficiente o número some — mostrar "62/100" com metade do gasto sem
        // categoria é exatamente o que fazia a nota parecer precisa sem ser.
        const scoreDelta = (data, score) => {
          const c = data.confianca
          if (score === null) return '<span class="td-kpi__delta">Disponível no Premium</span>'
          if (c && !c.suficiente) {
            return '<span class="td-kpi__delta td-kpi__delta--muted">Dado insuficiente — ver Diagnóstico</span>'
          }
          const qualidade = score >= 80 ? 'Muito bom' : score >= 60 ? 'Bom caminho' : 'Pede atenção'
          if (!c) return `<span class="td-kpi__delta">${qualidade}</span>`
          return `<span class="td-kpi__delta">${qualidade} · ${c.nota}% de confiança</span>`
        }

        const score = data.score_saude
        const savings = resumo.taxa_poupanca
        const newAccount = [resumo.total_receitas, resumo.total_despesas, resumo.total_investimentos, resumo.total_devedor, data.metas?.ativas]
          .every(value => Number(value || 0) === 0)

        if (data.limites) vm.limites = data.limites
        const titleName = esc(vm.user?.nome?.split(' ')[0] || 'você')
        const recommendationCount = (data.acoes_para_hoje || []).length
        const categoriesTotal = (data.categorias_despesas || []).reduce((sum, item) => sum + Number(item.total || 0), 0)
        const patrimoineTone = Number(resumo.patrimonio_liquido || 0) >= 0 ? 'positive' : 'negative'
        // Pendências de meses anteriores: guarda para o selo do menu e a faixa.
        const pendencias = window.VMPendencias
        pendencias?.set(data.pendencias_passadas)
        // Fila de próxima ação viável: se o backend ainda não mandou, cai no painel antigo.
        const proximaAcao = window.VMProximaAcao?.cardHtml(data.proxima_acao_viavel) || ''

        content.innerHTML = `<div class="td-dashboard">
          <header class="td-dashboard__header">
            <div>
              <span class="td-eyebrow">${esc(period)}</span>
              <h1>Olá, ${titleName}. <em>Bora colher?</em></h1>
              <p>${esc(status.help)}</p>
            </div>
            <div class="td-dashboard__header-actions">
              <button class="ds-btn" onclick="VM.navigate('alertas-cartao')"><i class="far fa-bell"></i> Alertas</button>
              <button class="ds-btn ds-btn--primary" onclick="VM.abrirLancamentoRapido()"><i class="fas fa-plus"></i> Novo lançamento</button>
            </div>
          </header>

          ${pendencias?.bannerHtml(data.pendencias_passadas) || ''}

          <section class="td-period" aria-label="Filtro de período">
            <button onclick="VMTerminalDashboard.shiftPeriod(-1)" aria-label="Mês anterior"><i class="fas fa-chevron-left"></i></button>
            <label><span>Mês</span><select id="td-month" onchange="VMTerminalDashboard.changePeriod()">${months.map((name, index) => `<option value="${String(index + 1).padStart(2, '0')}" ${Number(vm._dashMes) === index + 1 ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
            <label><span>Ano</span><select id="td-year" onchange="VMTerminalDashboard.changePeriod()">${vm._anosOpcoes(vm._dashAno)}</select></label>
            <button onclick="VMTerminalDashboard.shiftPeriod(1)" aria-label="Próximo mês"><i class="fas fa-chevron-right"></i></button>
            <button class="td-period__today" onclick="VMTerminalDashboard.today()">Hoje</button>
            <span class="td-period__status td-period__status--${status.key}"><i class="fas fa-circle"></i> ${status.label}</span>
          </section>

          ${status.key === 'future' ? `<div class="td-notice"><i class="fas fa-wand-magic-sparkles"></i><div><strong>Este mês ainda está em construção.</strong><span>Os valores refletem somente lançamentos já planejados e podem mudar até o fechamento.</span></div></div>` : ''}
          ${newAccount ? emptyState(vm, period) : `
            <section class="td-hero-grid">
              <article class="td-patrimony td-patrimony--${patrimoineTone}" onclick="VM.navigate('investimentos')">
                <div class="td-patrimony__top"><span class="td-eyebrow">Patrimônio líquido</span><span class="td-chip"><i class="fas fa-seedling"></i> posição atual</span></div>
                <strong>${money(resumo.patrimonio_liquido)}</strong>
                <p>O que você construiu menos o saldo de todas as dívidas ativas.</p>
                <div class="td-patrimony__breakdown">
                  <span><small>Investimentos</small><b>${shortMoney(resumo.total_investimentos)}</b></span>
                  <span><small>Reservas</small><b>${shortMoney(resumo.total_reservas)}</b></span>
                  <span><small>Dívidas</small><b class="is-negative">− ${shortMoney(resumo.total_devedor)}</b></span>
                </div>
              </article>
              <div class="td-kpis">
                <article class="td-kpi"><span>Saldo do mês</span><strong>${money(resumo.saldo_liquido)}</strong>${savings === null ? '<span class="td-kpi__delta td-kpi__delta--muted">Taxa de poupança —</span>' : `<span class="td-kpi__delta ${Number(savings) >= 0 ? 'td-kpi__delta--positive' : 'td-kpi__delta--negative'}">Taxa de poupança ${Number(savings).toFixed(1)}%</span>`}</article>
                <article class="td-kpi"><span>Receitas</span><strong>${money(resumo.total_receitas)}</strong>${delta(resumo.var_receitas_pct, false)}</article>
                <article class="td-kpi"><span>Despesas</span><strong>${money(resumo.total_despesas)}</strong>${delta(resumo.var_despesas_pct, true)}</article>
                <article class="td-kpi td-kpi--score" ${data.score_bloqueado ? 'data-action="vm-upsell" data-feature="score_saude"' : 'data-action="vm-navigate" data-page="ia"'}><span>Score de saúde</span><strong>${score === null ? '—' : (data.confianca && !data.confianca.suficiente) ? '—' : `${Number(score)}<small>/100</small>`}</strong>${scoreDelta(data, score)}</article>
              </div>
            </section>

            ${metricsStrip(resumo, data)}

            <section class="td-analysis-grid">
              ${scorePanel(data)}
              ${cardsPanel(data.cartoes)}
            </section>

            <section class="td-ritmo-section">
              ${ritmoPanel(data)}
            </section>

            <section class="td-encerra-section">
              ${encerrandoPanel(data)}
            </section>

            <section class="td-insights-grid">
              <article class="td-panel td-panel--wide">
                <div class="td-panel__head"><div><span class="td-eyebrow">Fluxo dos últimos 6 meses</span><h2>Evolução financeira</h2></div><a onclick="VM.navigate('comparativo')">Ver comparativo <i class="fas fa-arrow-right"></i></a></div>
                <div class="td-chart"><canvas id="td-evolution-chart"></canvas></div>
              </article>
              <article class="td-panel">
                <div class="td-panel__head"><div><span class="td-eyebrow">Comprometimento</span><h2>Obrigações ativas</h2></div><span class="td-chip ${commitment > 30 ? 'is-danger' : ''}">${commitment.toFixed(1)}%</span></div>
                <strong class="td-big-number">${money(installment)}<small>/mês</small></strong>
                <p class="td-explainer"><i class="fas fa-circle-info"></i> As parcelas acima já estão incluídas no total de despesas do mês — não são somadas duas vezes.</p>
                <div class="td-progress"><span style="width:${Math.min(100, commitment)}%"></span></div>
                <div class="td-progress__legend"><span>0%</span><span>limite saudável: 30%</span><span>100%</span></div>
                <button class="td-link-button" onclick="VM.navigate('amortizacao')">Simular amortização <i class="fas fa-arrow-right"></i></button>
              </article>
            </section>

            <section class="td-content-grid">
              <article class="td-panel td-panel--list">
                <div class="td-panel__head"><div><span class="td-eyebrow">${esc(period)}</span><h2>Últimos lançamentos</h2></div><button onclick="VM.navigate('despesas')">Ver todos</button></div>
                ${transactionRows(data.ultimas_transacoes || [])}
              </article>
              <article class="td-panel td-panel--list">
                <div class="td-panel__head"><div><span class="td-eyebrow">Próximos 7 dias</span><h2>Vencimentos</h2></div><button onclick="VM.navigate('lembretes')">Agenda</button></div>
                ${dueRows(data.proximos_vencimentos || [])}
              </article>
            </section>

            <section class="td-content-grid td-content-grid--bottom">
              ${proximaAcao || `<article class="td-panel td-panel--list">
                <div class="td-panel__head"><div><span class="td-eyebrow">Prioridades</span><h2>Ações para hoje</h2></div><span class="td-chip">${recommendationCount} recomendaç${recommendationCount === 1 ? 'ão' : 'ões'}</span></div>
                ${actionRows(data.acoes_para_hoje || [])}
              </article>`}
              <article class="td-panel">
                <div class="td-panel__head"><div><span class="td-eyebrow">Leitura do mês</span><h2>Despesas por categoria</h2></div><button onclick="VM.navigate('tags')">Tags & filtros</button></div>
                ${categories(data.categorias_despesas || [], categoriesTotal)}
              </article>
            </section>
          `}
        </div>`

        if (!newAccount) this.renderChart(vm, data.evolucao || [])
      } catch (error) {
        content.innerHTML = `<div class="td-error"><i class="fas fa-triangle-exclamation"></i><h2>Não foi possível carregar o Dashboard</h2><p>${esc(error.response?.data?.error || 'Tente novamente em instantes.')}</p><button class="ds-btn ds-btn--primary" onclick="VM.pageDashboard(VM._dashMes, VM._dashAno)">Tentar novamente</button></div>`
      }
    },

    renderChart(vm, evolution) {
      const canvas = document.getElementById('td-evolution-chart')
      if (!canvas || typeof Chart === 'undefined') return
      if (vm.charts.terminalDashboard) vm.charts.terminalDashboard.destroy()
      vm.charts.terminalDashboard = new Chart(canvas, {
        type: 'line',
        data: {
          labels: evolution.map(item => item.mes),
          datasets: [
            { label: 'Receitas', data: evolution.map(item => Number(item.receitas || 0)), borderColor: T.primary, backgroundColor: 'rgba(61,220,132,.08)', borderWidth: 2, pointRadius: 3, pointBackgroundColor: T.primary, tension: .35, fill: true },
            { label: 'Despesas', data: evolution.map(item => Number(item.despesas || 0)), borderColor: T.accent, backgroundColor: 'transparent', borderWidth: 2, pointRadius: 3, pointBackgroundColor: T.accent, tension: .35 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { labels: { color: T.soft, usePointStyle: true, boxWidth: 8, font: { family: 'Inter', size: 11 } } },
            tooltip: {
              // O tooltip padrão do Chart.js é cinza-azulado e destoa de tudo.
              backgroundColor: tok('--terminal-surface', '#111814'),
              borderColor: T.line, borderWidth: 1, cornerRadius: 8, padding: 10,
              titleColor: tok('--terminal-ink', '#E8F3EA'), bodyColor: T.soft,
              titleFont: { family: 'Inter', size: 12, weight: '600' },
              bodyFont: { family: 'JetBrains Mono', size: 11 },
              displayColors: true, usePointStyle: true,
              callbacks: { label: (context) => ` ${context.dataset.label}: ${money(context.parsed.y)}` },
            },
          },
          scales: {
            x: { ticks: { color: T.soft, font: { family: 'JetBrains Mono', size: 10 } }, grid: { display: false }, border: { color: T.line } },
            y: { ticks: { color: T.soft, font: { family: 'JetBrains Mono', size: 10 }, callback: value => shortMoney(value) }, grid: { color: 'rgba(122,139,128,.12)' }, border: { display: false }, beginAtZero: true },
          },
        }
      })
    },

    changePeriod() {
      const month = document.getElementById('td-month')?.value
      const year = document.getElementById('td-year')?.value
      if (month && year) this._vm?.pageDashboard(month, year)
    },

    shiftPeriod(delta) {
      const date = new Date(Number(this._vm?._dashAno), Number(this._vm?._dashMes) - 1 + delta, 1)
      this._vm?.pageDashboard(String(date.getMonth() + 1).padStart(2, '0'), String(date.getFullYear()))
    },

    today() {
      const now = new Date()
      this._vm?.pageDashboard(String(now.getMonth() + 1).padStart(2, '0'), String(now.getFullYear()))
    },

    async pay(id, event) {
      event?.stopPropagation()
      const description = this._dueDescriptions?.[Number(id)] || 'esta despesa'
      const ok = await this._vm.vmConfirm(`Marcar “${vmEsc(description)}” como pago?`, {
        titulo: 'Confirmar pagamento', textoBotao: 'Confirmar', corBotao: T.primary, icone: '✓'
      })
      if (!ok) return
      try {
        await this._vm.api('PATCH', `despesas/${id}`, { status: 'pago', data: new Date().toISOString().split('T')[0] })
        this._vm.toast('Pagamento registrado.', 'success')
        this._vm.pageDashboard(this._vm._dashMes, this._vm._dashAno)
      } catch (error) {
        this._vm.toast(error.response?.data?.error || 'Erro ao registrar pagamento.', 'error')
      }
    }
  }
})()
