/**
 * VerdeMais — Modal Unificado de Lançamento (Fase 2B — Padrão Terminal)
 * ============================================================================
 * Unifica Lançamento Rápido, Modal de Despesa e Modal de Receita em um único
 * modal adaptável (`VMTerminalLancamento.abrir({ tipo, item, modoRapido })`):
 *   - zero handlers inline (onclick, onchange, oninput, onsubmit, onkeydown)
 *   - zero serialização JSON em atributos HTML
 *   - zero emojis (apenas ícones Font Awesome 6 Free)
 *   - escape XSS obrigatório em todos os valores dinâmicos
 *   - wrappers finos compatíveis em VM.abrirLancamentoRapido, VM.modalDespesa e VM.modalReceita
 *
 * Spec: Shared/verdemais/spec-frente2-navegacao-cartoes-despesas.md §3.3.
 */
(function () {
  if (window.VMTerminalLancamento) return

  const V = () => window.VM
  const esc = (v) => String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')

  const money = (v) => new Intl.NumberFormat('pt-BR', {
    style: 'currency', currency: 'BRL', maximumFractionDigits: 2,
  }).format(Number(v) || 0)

  const erro = (e, padrao) => e?.response?.data?.error || e?.message || padrao

  const hojeBR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())

  const fmtData = (v) => {
    const s = String(v || '').slice(0, 10)
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '—'
  }

  const normCat = (s) => String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()

  const MESES_LONGO = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

  const CATS_DESPESA = [
    'Alimentação', 'Transporte', 'Moradia', 'Saúde',
    'Educação', 'Lazer', 'Assinaturas', 'Roupas',
    'Tecnologia', 'Serviços', 'Pets', 'Beleza',
    'Academia', 'Viagem', 'Presentes', 'Outros',
  ]

  const CATS_RECEITA = [
    'Salário', 'Freelance', 'Renda Extra', 'Investimentos',
    'Aluguel', 'Dividendos', 'Vendas', 'Bônus',
    '13º Salário', 'Férias', 'Reembolso', 'Presente', 'Outros',
  ]

  const MEIOS_DESPESA = [
    { value: 'pix', label: 'PIX', icon: 'fa-bolt' },
    { value: 'cartao_debito', label: 'Débito', icon: 'fa-credit-card' },
    { value: 'dinheiro', label: 'Dinheiro', icon: 'fa-money-bill-wave' },
    { value: 'cartao_credito', label: 'Cartão de crédito', icon: 'fa-credit-card' },
    { value: 'boleto', label: 'Boleto', icon: 'fa-barcode' },
    { value: 'transferencia', label: 'Transferência', icon: 'fa-building-columns' },
  ]

  const MEIOS_RECEITA = [
    { value: 'pix', label: 'PIX', icon: 'fa-bolt' },
    { value: 'transferencia', label: 'Transferência', icon: 'fa-building-columns' },
    { value: 'dinheiro', label: 'Dinheiro', icon: 'fa-money-bill-wave' },
    { value: 'deposito', label: 'Depósito', icon: 'fa-piggy-bank' },
    { value: 'outros', label: 'Outros', icon: 'fa-wallet' },
  ]

  const PARCELAS_OPTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 18, 24, 36, 48, 60]

  // Estado da instância aberta do modal (nunca serializado em HTML)
  const st = {
    aberto: false,
    tipo: 'despesa', // 'despesa' | 'receita'
    isEdit: false,
    item: null,
    modoRapido: false,
    maisAberto: false,
    categoria: 'Alimentação',
    catAlteradaManualmente: false,
    catFiltro: '',
    meio: 'pix',
    status: 'pago', // 'pago' | 'pendente' | 'cancelado'
    fixaOuVariavel: 'variavel',
    escopo: 'pessoal', // 'pessoal' | 'profissional'
    escopoParcelas: 'uma', // 'uma' | 'futuras' | 'todas'
    cartoes: [],
    tagsDisponiveis: [],
    tagsSelecionadas: new Set(),
    orcamentosCache: null,
    orcamentosChave: '',
    timerAutoCat: null,
    timerOrc: null,
  }

  function labelHtml(texto, dica) {
    return `<label class="ds-eyebrow" style="display:block;margin:0 0 6px">${esc(texto)}${dica ? ` <span class="ds-micro" style="text-transform:none;letter-spacing:0">${esc(dica)}</span>` : ''}</label>`
  }

  function calcularFaturaLocal(dataIso, diaFechamento, diaVencimento) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dataIso || ''))) return null
    const ano = Number(dataIso.slice(0, 4))
    const mes = Number(dataIso.slice(5, 7))
    const dia = Number(dataIso.slice(8, 10))
    const fech = Math.max(1, Math.min(31, Number(diaFechamento) || 1))
    const venc = Math.max(1, Math.min(31, Number(diaVencimento) || 10))
    const fechEfetivo = Math.min(fech, new Date(ano, mes, 0).getDate())
    let fMes = mes
    let fAno = ano
    if (dia >= fechEfetivo) {
      fMes += 1
      if (fMes > 12) { fMes = 1; fAno += 1 }
    }
    if (venc <= fech) {
      fMes += 1
      if (fMes > 12) { fMes = 1; fAno += 1 }
    }
    const ultimoDia = new Date(fAno, fMes, 0).getDate()
    const dVenc = Math.min(venc, ultimoDia)
    const vencIso = `${fAno}-${String(fMes).padStart(2, '0')}-${String(dVenc).padStart(2, '0')}`
    return { mes: fMes, ano: fAno, vencimento: vencIso }
  }

  function catsAtuais() {
    return st.tipo === 'receita' ? CATS_RECEITA : CATS_DESPESA
  }

  function meiosAtuais() {
    return st.tipo === 'receita' ? MEIOS_RECEITA : MEIOS_DESPESA
  }

  function renderCategoriasPills() {
    const base = catsAtuais()
    const filtro = st.catFiltro.trim().toLowerCase()
    const lista = filtro
      ? base.filter((c) => c.toLowerCase().includes(filtro))
      : base
    const pills = lista.map((c) => {
      const ativo = st.categoria.toLowerCase() === c.toLowerCase()
      const cls = ativo
        ? (st.tipo === 'receita' ? 'ds-pill ds-pill--pos' : 'ds-pill ds-pill--neg')
        : 'ds-pill'
      return `<button type="button" class="${cls}" data-action="tl-cat" data-cat="${esc(c)}" aria-pressed="${ativo ? 'true' : 'false'}" style="cursor:pointer;border:1px solid ${ativo ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'}">${esc(c)}</button>`
    }).join('')

    const ehCustom = st.categoria && !base.some((c) => c.toLowerCase() === st.categoria.toLowerCase())
    const customPill = ehCustom
      ? `<button type="button" class="ds-pill ds-pill--warn" data-action="tl-cat" data-cat="${esc(st.categoria)}" aria-pressed="true" style="cursor:pointer;border:1px solid currentColor"><i class="fas fa-tag"></i> ${esc(st.categoria)}</button>`
      : ''

    return customPill + pills
  }

  function renderMeiosPills() {
    return meiosAtuais().map((m) => {
      const ativo = st.meio === m.value
      const cls = ativo ? 'ds-pill ds-pill--info' : 'ds-pill'
      return `<button type="button" class="${cls}" data-action="tl-meio" data-meio="${esc(m.value)}" aria-pressed="${ativo ? 'true' : 'false'}" style="cursor:pointer;border:1px solid ${ativo ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'}"><i class="fas ${esc(m.icon)}"></i> ${esc(m.label)}</button>`
    }).join('')
  }

  function renderTagsArea() {
    const selHtml = st.tagsSelecionadas.size === 0
      ? '<span class="ds-micro">Nenhuma tag selecionada.</span>'
      : Array.from(st.tagsSelecionadas).map((id) => {
        const tag = st.tagsDisponiveis.find((t) => Number(t.id) === Number(id))
        if (!tag) return ''
        return `<button type="button" class="ds-pill ds-pill--info" data-action="tl-tag-toggle" data-tag-id="${esc(tag.id)}" style="cursor:pointer;border:1px solid currentColor">${esc(tag.nome)} <i class="fas fa-xmark"></i></button>`
      }).join('')

    const dispHtml = st.tagsDisponiveis.length === 0
      ? '<span class="ds-micro">Crie uma tag abaixo para organizar este lançamento.</span>'
      : st.tagsDisponiveis.map((t) => {
        const ativo = st.tagsSelecionadas.has(Number(t.id))
        if (ativo) return ''
        return `<button type="button" class="ds-pill" data-action="tl-tag-toggle" data-tag-id="${esc(t.id)}" style="cursor:pointer;border:1px solid var(--terminal-border, rgba(255,255,255,0.12))"><i class="fas fa-plus"></i> ${esc(t.nome)}</button>`
      }).join('')

    return `
      <div id="tl-tags-selecionadas" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">${selHtml}</div>
      <div id="tl-tags-disponiveis" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">${dispHtml}</div>
      <div style="display:flex;gap:8px">
        <input type="text" id="tl-nova-tag-nome" class="form-input" maxlength="30" placeholder="Nova tag (ex.: Viagem, Projeto)..." style="flex:1">
        <button type="button" class="ds-btn ds-btn--sm" data-action="tl-tag-criar"><i class="fas fa-plus"></i> Criar tag</button>
      </div>`
  }

  function atualizarTagsDOM() {
    const wrap = document.getElementById('tl-tags-wrap')
    if (wrap) wrap.innerHTML = renderTagsArea()
  }

  function atualizarCartoesDOM() {
    const sel = document.getElementById('tl-cartao-id')
    if (!sel) return
    const atual = sel.value || (st.item?.cartao_id ? String(st.item.cartao_id) : '')
    if (!st.cartoes.length) {
      sel.innerHTML = '<option value="">Nenhum cartão cadastrado</option>'
    } else {
      sel.innerHTML = `<option value="">Selecione um cartão...</option>` + st.cartoes.map((c) => {
        const selected = String(c.id) === String(atual) ? ' selected' : ''
        return `<option value="${esc(c.id)}"${selected}>${esc(c.nome)} (${esc(c.bandeira || 'Cartão')})</option>`
      }).join('')
    }
    atualizarPreviewCartao()
  }

  function atualizarPreviewCartao() {
    const box = document.getElementById('tl-fatura-preview')
    const parcBox = document.getElementById('tl-parcela-preview')
    if (!box && !parcBox) return
    const isCartao = st.tipo === 'despesa' && st.meio === 'cartao_credito'
    if (!isCartao) {
      if (box) box.style.display = 'none'
      if (parcBox) parcBox.textContent = ''
      return
    }
    const cartaoId = Number(document.getElementById('tl-cartao-id')?.value || 0)
    const cartao = st.cartoes.find((c) => Number(c.id) === cartaoId)
    const dataRef = st.isEdit
      ? (document.getElementById('tl-data-compra')?.value || document.getElementById('tl-data')?.value || hojeBR())
      : (document.getElementById('tl-data')?.value || hojeBR())
    const valor = parseFloat(document.getElementById('tl-valor')?.value || '0') || 0
    const parcelas = st.isEdit ? 1 : (parseInt(document.getElementById('tl-parcelas')?.value || '1', 10) || 1)

    if (parcBox) {
      if (!st.isEdit && parcelas > 1) {
        parcBox.textContent = valor > 0
          ? `${parcelas}x de ${money(valor / parcelas)} (total ${money(valor)})`
          : 'Informe o valor total; o sistema divide pelas parcelas.'
      } else {
        parcBox.textContent = ''
      }
    }

    if (box) {
      if (cartao) {
        const fat = calcularFaturaLocal(dataRef, cartao.dia_fechamento, cartao.dia_vencimento)
        if (fat) {
          const mesNome = MESES_LONGO[fat.mes - 1] || String(fat.mes)
          box.innerHTML = `<i class="fas fa-calendar-check"></i> Entra na fatura de <strong>${esc(mesNome)}/${esc(fat.ano)}</strong> (vencimento previsto em <span class="ds-mono">${esc(fmtData(fat.vencimento))}</span>).`
          box.style.display = 'block'
        } else {
          box.style.display = 'none'
        }
      } else {
        box.style.display = 'none'
      }
    }
  }

  async function verificarOrcamento() {
    const alerta = document.getElementById('tl-orcamento-alerta')
    if (!alerta) return
    if (st.tipo !== 'despesa') { alerta.style.display = 'none'; return }
    const valor = parseFloat(document.getElementById('tl-valor')?.value || '0') || 0
    const cat = st.categoria
    if (!cat || valor <= 0) { alerta.style.display = 'none'; return }

    const dataRef = document.getElementById('tl-data')?.value || hojeBR()
    const ano = dataRef.slice(0, 4)
    const mes = dataRef.slice(5, 7)
    const chave = `${ano}-${mes}`
    const vm = V()
    if (!vm) return

    try {
      if (st.orcamentosChave !== chave || !st.orcamentosCache) {
        const res = await vm.api('GET', `orcamentos?mes=${encodeURIComponent(mes)}&ano=${encodeURIComponent(ano)}`).catch(() => null)
        st.orcamentosCache = Array.isArray(res?.orcamentos) ? res.orcamentos : []
        st.orcamentosChave = chave
      }
      const catNorm = normCat(cat)
      const orc = st.orcamentosCache.find((o) => normCat(o.categoria) === catNorm)
      const limiteRef = Number(orc?.limite_efetivo ?? orc?.limite ?? 0)
      if (!orc || !(limiteRef > 0)) { alerta.style.display = 'none'; return }
      const gastoAtual = Number(orc.gasto ?? orc.gasto_atual ?? 0)
      const descontoEdicao = (st.isEdit && st.item && normCat(st.item.categoria) === catNorm)
        ? Number(st.item.valor || 0)
        : 0
      const novoGasto = Math.max(0, gastoAtual - descontoEdicao) + valor
      const perc = Math.round((novoGasto / limiteRef) * 100)
      if (perc >= 100) {
        alerta.className = 'ds-note ds-note--neg'
        alerta.innerHTML = `<i class="fas fa-ban"></i> <strong>Orçamento excedido:</strong> <em>${esc(cat)}</em> chegará a <span class="ds-mono">${esc(money(novoGasto))}</span> (${esc(perc)}% do limite de <span class="ds-mono">${esc(money(limiteRef))}</span>).`
        alerta.style.display = 'block'
      } else if (perc >= 80) {
        alerta.className = 'ds-note ds-note--warn'
        alerta.innerHTML = `<i class="fas fa-triangle-exclamation"></i> <strong>Atenção no orçamento:</strong> <em>${esc(cat)}</em> usará <strong>${esc(perc)}%</strong> do limite (<span class="ds-mono">${esc(money(novoGasto))}</span> / <span class="ds-mono">${esc(money(limiteRef))}</span>).`
        alerta.style.display = 'block'
      } else {
        alerta.style.display = 'none'
      }
    } catch (_) {
      alerta.style.display = 'none'
    }
  }

  function agendarVerificacaoOrcamento() {
    clearTimeout(st.timerOrc)
    st.timerOrc = setTimeout(() => { verificarOrcamento() }, 250)
  }

  async function autoCategorizar(descricao) {
    if (st.tipo !== 'despesa' || st.catAlteradaManualmente) return
    const desc = String(descricao || '').trim()
    if (desc.length < 3) return
    if (st.isEdit && st.categoria && st.categoria !== 'Outros') return
    const statusEl = document.getElementById('tl-cat-status')
    const vm = V()
    if (!vm) return
    if (statusEl) statusEl.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Sugerindo...'
    try {
      const res = await vm.api('POST', 'categorizacao/sugerir', { descricao: desc })
      const sug = res?.categoria
      if (sug && sug !== 'Outros' && !st.catAlteradaManualmente) {
        st.categoria = String(sug)
        const pills = document.getElementById('tl-cat-pills')
        if (pills) pills.innerHTML = renderCategoriasPills()
        if (statusEl) {
          statusEl.innerHTML = `<i class="fas fa-wand-magic-sparkles"></i> Sugerido: <strong>${esc(st.categoria)}</strong>`
        }
        agendarVerificacaoOrcamento()
      } else if (statusEl) {
        statusEl.textContent = ''
      }
    } catch (_) {
      if (statusEl) statusEl.textContent = ''
    }
  }

  function atualizarVisibilidadeBlocos() {
    const isDesp = st.tipo === 'despesa'
    const isCartao = isDesp && st.meio === 'cartao_credito'
    const cartaoWrap = document.getElementById('tl-cartao-wrap')
    if (cartaoWrap) cartaoWrap.style.display = isCartao ? 'flex' : 'none'

    const statusWrap = document.getElementById('tl-status-wrap')
    if (statusWrap) statusWrap.style.display = isDesp ? 'block' : 'none'

    const dataPagWrap = document.getElementById('tl-data-pag-wrap')
    if (dataPagWrap) dataPagWrap.style.display = (isDesp && st.status === 'pago') ? 'block' : 'none'

    const tipoDespWrap = document.getElementById('tl-tipo-desp-wrap')
    if (tipoDespWrap) tipoDespWrap.style.display = isDesp ? 'block' : 'none'

    const recWrap = document.getElementById('tl-recorrente-wrap')
    if (recWrap) recWrap.style.display = !isDesp ? 'block' : 'none'

    const escopoWrap = document.getElementById('tl-escopo-wrap')
    if (escopoWrap) escopoWrap.style.display = isDesp ? 'block' : 'none'

    const aporteWrap = document.getElementById('tl-aporte-wrap')
    if (aporteWrap) aporteWrap.style.display = isDesp ? 'block' : 'none'

    const vencWrap = document.getElementById('tl-venc-wrap')
    if (vencWrap) vencWrap.style.display = isDesp ? 'block' : 'none'

    const submitBtn = document.getElementById('tl-submit')
    if (submitBtn && !submitBtn.disabled) {
      const txt = st.isEdit
        ? 'Salvar alterações'
        : (isDesp ? 'Salvar despesa' : 'Salvar receita')
      submitBtn.innerHTML = `<i class="fas fa-check"></i> ${esc(txt)}`
    }

    atualizarPreviewCartao()
    agendarVerificacaoOrcamento()
  }

  function renderModal() {
    const vm = V()
    if (!vm) return
    const hoje = hojeBR()
    const isDesp = st.tipo === 'despesa'
    const item = st.item || {}
    const dataInicial = String(item.data || hoje).slice(0, 10)
    const dataPagInicial = String(item.data_pagamento || hoje).slice(0, 10)
    const dataCompraInicial = String(item.data_compra || '').slice(0, 10)
    const vencInicial = String(item.vencimento || '').slice(0, 10)
    const valorInicial = item.valor !== undefined && item.valor !== null && item.valor !== '' ? Number(item.valor) : ''
    const ehParceladaEdicao = st.isEdit && isDesp && item.purchase_group_id && Number(item.numero_parcelas) > 1

    const titulo = st.isEdit
      ? (isDesp ? 'Editar despesa' : 'Editar receita')
      : (st.modoRapido ? 'Lançamento rápido' : (isDesp ? 'Nova despesa' : 'Nova receita'))

    const subtitulo = st.isEdit
      ? 'Atualize os dados do lançamento'
      : 'Enter salva · Esc fecha'

    vm.showModal(`<div class="ct-form" id="tl-modal-root">
      <div class="ct-form__head">
        <span class="ct-form__ico"><i class="fas ${isDesp ? 'fa-arrow-down' : 'fa-arrow-up'}"></i></span>
        <div>
          <strong>${esc(titulo)}</strong>
          <small>${esc(subtitulo)}</small>
        </div>
      </div>

      <div class="ds-tabs" role="tablist" aria-label="Tipo de lançamento" style="margin-bottom:14px">
        <button type="button" role="tab" class="ds-tab ${isDesp ? 'is-active' : ''}" data-action="tl-tipo" data-tipo="despesa" aria-selected="${isDesp ? 'true' : 'false'}" ${st.isEdit ? 'disabled aria-disabled="true"' : ''}>
          <i class="fas fa-arrow-down"></i> Despesa
        </button>
        <button type="button" role="tab" class="ds-tab ${!isDesp ? 'is-active' : ''}" data-action="tl-tipo" data-tipo="receita" aria-selected="${!isDesp ? 'true' : 'false'}" ${st.isEdit ? 'disabled aria-disabled="true"' : ''}>
          <i class="fas fa-arrow-up"></i> Receita
        </button>
      </div>

      <form id="tl-form" data-tl-form="lancamento" style="display:flex;flex-direction:column;gap:12px">
        <!-- 1. Valor (R$) em JetBrains Mono com foco automático -->
        <div>
          ${labelHtml('Valor (R$) *')}
          <div style="display:flex;align-items:center;gap:8px">
            <span class="ds-mono" style="font-size:1.1rem;font-weight:700;opacity:.75">R$</span>
            <input type="number" id="tl-valor" class="form-input ds-mono" step="0.01" min="0.01" max="1000000000"
                   inputmode="decimal" placeholder="0,00" value="${esc(valorInicial)}" required
                   data-action-input="tl-valor-change"
                   style="font-size:1.35rem;font-weight:700;letter-spacing:-0.02em">
          </div>
        </div>

        <!-- 2. Descrição com auto-categorização -->
        <div>
          ${labelHtml('Descrição *')}
          <input type="text" id="tl-desc" class="form-input" maxlength="500" autocomplete="off"
                 placeholder="${isDesp ? 'Ex.: Supermercado, Aluguel, Farmácia...' : 'Ex.: Salário, Freelance, Dividendos...'}"
                 value="${esc(item.descricao || '')}" required
                 data-action-input="tl-desc-input">
        </div>

        <!-- 3. Categoria em pills + busca/livre -->
        <div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
            <label class="ds-eyebrow" style="margin:0">Categoria *</label>
            <span id="tl-cat-status" class="ds-micro"></span>
          </div>
          <div id="tl-cat-pills" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">
            ${renderCategoriasPills()}
          </div>
          <input type="text" id="tl-cat-busca" list="tl-cat-datalist" class="form-input" autocomplete="off"
                 placeholder="Buscar ou digitar outra categoria..." value="${esc(st.catFiltro)}"
                 data-action-input="tl-cat-busca">
          <datalist id="tl-cat-datalist"></datalist>
        </div>

        <!-- Alerta inline de impacto no orçamento (visível quando >= 80%) -->
        <div id="tl-orcamento-alerta" class="ds-note ds-note--warn" style="display:none"></div>

        <!-- 4. Meio de pagamento + Cartão / Parcelas / Prévia fatura -->
        <div>
          ${labelHtml(isDesp ? 'Meio de pagamento' : 'Meio de recebimento')}
          <div id="tl-meios-pills" style="display:flex;flex-wrap:wrap;gap:6px">
            ${renderMeiosPills()}
          </div>
        </div>

        <div id="tl-cartao-wrap" style="display:${isDesp && st.meio === 'cartao_credito' ? 'flex' : 'none'};flex-direction:column;gap:10px;padding:12px;border-radius:10px;border:1px solid var(--terminal-border, rgba(255,255,255,0.1));background:rgba(255,255,255,0.02)">
          <div style="display:grid;grid-template-columns:${st.isEdit ? '1fr' : '1.4fr 0.8fr'};gap:10px">
            <div>
              ${labelHtml('Cartão de crédito *')}
              <select id="tl-cartao-id" class="form-select" data-action-change="tl-cartao-change">
                <option value="">Carregando cartões...</option>
              </select>
            </div>
            ${!st.isEdit ? `
            <div>
              ${labelHtml('Parcelas')}
              <select id="tl-parcelas" class="form-select" data-action-change="tl-cartao-change">
                ${PARCELAS_OPTS.map((n) => `<option value="${n}">${n === 1 ? 'À vista (1x)' : `${n}x`}</option>`).join('')}
              </select>
            </div>` : ''}
          </div>
          <div id="tl-parcela-preview" class="ds-micro"></div>
          <div id="tl-fatura-preview" class="ds-note ds-note--info" style="display:none"></div>
          ${st.isEdit ? `
          <div>
            ${labelHtml('Data da compra', 'Define em qual fatura entra')}
            <input type="date" id="tl-data-compra" class="form-input" value="${esc(dataCompraInicial)}" data-action-change="tl-cartao-change">
          </div>` : ''}
          ${ehParceladaEdicao ? `
          <div>
            ${labelHtml('Aplicar alteração nas parcelas', `Parcela ${Number(item.parcela_atual) || 1} de ${Number(item.numero_parcelas)}`)}
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              ${[
                { v: 'uma', l: 'Só esta parcela' },
                { v: 'futuras', l: 'Esta e próximas' },
                { v: 'todas', l: 'Todas as parcelas' },
              ].map((o) => {
                const on = st.escopoParcelas === o.v
                return `<button type="button" class="ds-pill ${on ? 'ds-pill--info' : ''}" data-action="tl-escopo-parc" data-escopo="${o.v}" style="cursor:pointer;border:1px solid ${on ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'}">${esc(o.l)}</button>`
              }).join('')}
            </div>
          </div>` : ''}
        </div>

        <!-- 5. Data + Status -->
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;align-items:end">
          <div>
            ${labelHtml('Data *')}
            <input type="date" id="tl-data" class="form-input" value="${esc(dataInicial)}" required data-action-change="tl-data-change">
          </div>
          <div id="tl-status-wrap" style="display:${isDesp ? 'block' : 'none'}">
            ${labelHtml('Status')}
            <div id="tl-status-pills" style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="ds-pill ${st.status === 'pago' ? 'ds-pill--pos' : ''}" data-action="tl-status" data-status="pago" style="cursor:pointer;flex:1;justify-content:center;border:1px solid ${st.status === 'pago' ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'}">
                <i class="fas fa-check"></i> Pago
              </button>
              <button type="button" class="ds-pill ${st.status === 'pendente' ? 'ds-pill--warn' : ''}" data-action="tl-status" data-status="pendente" style="cursor:pointer;flex:1;justify-content:center;border:1px solid ${st.status === 'pendente' ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'}">
                <i class="fas fa-clock"></i> Pendente
              </button>
              ${st.isEdit ? `
              <button type="button" class="ds-pill ${st.status === 'cancelado' ? 'ds-pill--neg' : ''}" data-action="tl-status" data-status="cancelado" style="cursor:pointer;justify-content:center;border:1px solid ${st.status === 'cancelado' ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'}">
                <i class="fas fa-ban"></i> Cancelado
              </button>` : ''}
            </div>
          </div>
        </div>

        <!-- Acordeão "Mais opções" -->
        <div style="border-top:1px solid var(--terminal-border, rgba(255,255,255,0.08));padding-top:10px">
          <button type="button" id="tl-toggle-mais" class="ds-btn ds-btn--ghost ds-btn--sm" data-action="tl-toggle-mais" aria-expanded="${st.maisAberto ? 'true' : 'false'}" style="width:100%;justify-content:space-between">
            <span><i class="fas fa-sliders"></i> Mais opções</span>
            <i id="tl-mais-chevron" class="fas ${st.maisAberto ? 'fa-chevron-up' : 'fa-chevron-down'}"></i>
          </button>

          <div id="tl-mais-opcoes" style="display:${st.maisAberto ? 'flex' : 'none'};flex-direction:column;gap:12px;margin-top:12px">
            <!-- Tipo (Variável / Fixa) + Escopo (Pessoal / Profissional) -->
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
              <div id="tl-tipo-desp-wrap" style="display:${isDesp ? 'block' : 'none'}">
                ${labelHtml('Tipo de despesa')}
                <div id="tl-fixa-pills" style="display:flex;gap:6px">
                  <button type="button" class="ds-pill ${st.fixaOuVariavel === 'variavel' ? 'ds-pill--warn' : ''}" data-action="tl-fixa" data-fixa="variavel" style="cursor:pointer;flex:1;justify-content:center;border:1px solid ${st.fixaOuVariavel === 'variavel' ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'}">Variável</button>
                  <button type="button" class="ds-pill ${st.fixaOuVariavel === 'fixa' ? 'ds-pill--info' : ''}" data-action="tl-fixa" data-fixa="fixa" style="cursor:pointer;flex:1;justify-content:center;border:1px solid ${st.fixaOuVariavel === 'fixa' ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'}">Fixa</button>
                </div>
              </div>
              <div id="tl-escopo-wrap" style="display:${isDesp ? 'block' : 'none'}">
                ${labelHtml('Escopo')}
                <div id="tl-escopo-pills" style="display:flex;gap:6px">
                  <button type="button" class="ds-pill ${st.escopo === 'pessoal' ? 'ds-pill--pos' : ''}" data-action="tl-escopo" data-escopo="pessoal" style="cursor:pointer;flex:1;justify-content:center;border:1px solid ${st.escopo === 'pessoal' ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'}">Pessoal</button>
                  <button type="button" class="ds-pill ${st.escopo === 'profissional' ? 'ds-pill--info' : ''}" data-action="tl-escopo" data-escopo="profissional" style="cursor:pointer;flex:1;justify-content:center;border:1px solid ${st.escopo === 'profissional' ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'}">Profissional</button>
                </div>
              </div>
            </div>

            <!-- Recorrente (Receita) -->
            <div id="tl-recorrente-wrap" style="display:${!isDesp ? 'block' : 'none'}">
              <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:.85rem">
                <input type="checkbox" id="tl-recorrente" ${item.recorrente ? 'checked' : ''}>
                <span>Receita recorrente (repete todo mês)</span>
              </label>
            </div>

            <!-- Data real de pagamento (quando Pago) + Vencimento -->
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
              <div id="tl-data-pag-wrap" style="display:${isDesp && st.status === 'pago' ? 'block' : 'none'}">
                ${labelHtml('Data de pagamento', 'Não aceita data futura')}
                <input type="date" id="tl-data-pagamento" class="form-input" value="${esc(dataPagInicial)}" max="${esc(hoje)}">
              </div>
              <div id="tl-venc-wrap" style="display:${isDesp ? 'block' : 'none'}">
                ${labelHtml('Vencimento', 'Opcional')}
                <input type="date" id="tl-vencimento" class="form-input" value="${esc(vencInicial)}">
              </div>
            </div>

            <!-- Tags + criar tag -->
            <div>
              ${labelHtml('Tags')}
              <div id="tl-tags-wrap">${renderTagsArea()}</div>
            </div>

            <!-- Observações -->
            <div>
              ${labelHtml('Observações', 'Opcional')}
              <textarea id="tl-obs" class="form-input" rows="2" maxlength="500" placeholder="Detalhes adicionais...">${esc(item.observacoes || '')}</textarea>
            </div>

            <!-- Aporte patrimonial (Despesa) -->
            <div id="tl-aporte-wrap" style="display:${isDesp ? 'block' : 'none'}">
              <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-size:.82rem;opacity:.9">
                <input type="checkbox" id="tl-aporte" ${item.tipo === 'aporte' ? 'checked' : ''}>
                <span>Aporte ou transferência patrimonial (não entra no total de gastos)</span>
              </label>
            </div>
          </div>
        </div>

        <div style="display:flex;gap:10px;margin-top:4px">
          <button type="button" class="ds-btn" style="flex:1;justify-content:center" data-action="tl-fechar">Cancelar</button>
          <button type="submit" id="tl-submit" class="ds-btn ds-btn--primary" style="flex:2;justify-content:center">
            <i class="fas fa-check"></i> ${esc(st.isEdit ? 'Salvar alterações' : (isDesp ? 'Salvar despesa' : 'Salvar receita'))}
          </button>
        </div>
      </form>
    </div>`)

    setTimeout(() => { document.getElementById('tl-valor')?.focus() }, 70)
    atualizarCartoesDOM()
    atualizarVisibilidadeBlocos()
  }

  async function carregarDadosAuxiliares() {
    const vm = V()
    if (!vm) return
    const tasks = [
      vm.api('GET', 'cartoes').then((r) => {
        st.cartoes = Array.isArray(r?.cartoes) ? r.cartoes : (Array.isArray(r) ? r : [])
        atualizarCartoesDOM()
      }).catch(() => {}),
      vm.api('GET', 'tags').then((r) => {
        st.tagsDisponiveis = Array.isArray(r) ? r : (Array.isArray(r?.tags) ? r.tags : [])
        atualizarTagsDOM()
      }).catch(() => {}),
      vm.api('GET', 'despesas/categorias-disponiveis').then((r) => {
        const dl = document.getElementById('tl-cat-datalist')
        if (!dl) return
        const todas = Array.isArray(r?.todas) ? r.todas : []
        dl.innerHTML = todas.map((nome) => `<option value="${esc(nome)}"></option>`).join('')
      }).catch(() => {}),
    ]

    if (st.isEdit && st.item?.id) {
      const rotaTags = st.tipo === 'receita' ? `tags/receita/${st.item.id}` : `tags/despesa/${st.item.id}`
      tasks.push(
        vm.api('GET', rotaTags).then((r) => {
          const arr = Array.isArray(r) ? r : (Array.isArray(r?.tags) ? r.tags : [])
          st.tagsSelecionadas = new Set(arr.map((t) => Number(t.id)).filter(Boolean))
          atualizarTagsDOM()
        }).catch(() => {}),
      )
    }

    await Promise.all(tasks)
  }

  function abrir({ tipo = 'despesa', item = null, modoRapido = false } = {}) {
    const vm = V()
    if (!vm) return
    const tipoNorm = tipo === 'receita' ? 'receita' : 'despesa'
    const isEdit = !!(item && item.id)

    st.aberto = true
    st.tipo = tipoNorm
    st.isEdit = isEdit
    st.item = item || null
    st.modoRapido = Boolean(modoRapido) && !isEdit
    st.maisAberto = isEdit || !st.modoRapido
    st.categoria = item?.categoria || (tipoNorm === 'receita' ? 'Salário' : 'Alimentação')
    st.catAlteradaManualmente = false
    st.catFiltro = ''
    st.meio = tipoNorm === 'receita'
      ? (item?.meio_pagamento || 'pix')
      : (item?.parcelado || item?.meio_pagamento === 'parcelado_cartao' ? 'cartao_credito' : (item?.meio_pagamento || 'pix'))
    st.status = item?.status || ((tipoNorm === 'despesa' && st.meio === 'cartao_credito') ? 'pendente' : (st.modoRapido ? 'pago' : 'pendente'))
    st.fixaOuVariavel = item?.fixa_ou_variavel === 'fixa' ? 'fixa' : 'variavel'
    st.escopo = item?.subcategoria === 'Profissional' ? 'profissional' : 'pessoal'
    st.escopoParcelas = 'uma'
    st.tagsSelecionadas = new Set()
    st.orcamentosCache = null
    st.orcamentosChave = ''

    renderModal()
    carregarDadosAuxiliares()
  }

  function recarregarTelaAtual() {
    const vm = V()
    if (!vm) return
    window.VMPendencias?.invalidar?.()
    const pg = vm.currentPage
    if (pg === 'dashboard') {
      vm.pageDashboard?.()
    } else if (pg === 'despesas') {
      if (window.VMTerminalDespesas?.reload) window.VMTerminalDespesas.reload()
      else vm.carregarDespesas?.()
    } else if (pg === 'receitas') {
      if (window.VMTerminalReceitas?.reload) window.VMTerminalReceitas.reload()
      else vm.carregarReceitas?.()
    } else if (pg === 'cartoes') {
      if (window.VMTerminalCartoes?.reload) window.VMTerminalCartoes.reload()
      else vm.pageCartoes?.()
    } else if (pg === 'orcamentos') {
      vm.pageOrcamentos?.()
    } else if (pg === 'relatorios') {
      vm.pageRelatorios?.()
    }
  }

  async function salvarFormulario(form) {
    const vm = V()
    if (!vm) return
    const btn = document.getElementById('tl-submit')
    const valor = parseFloat(document.getElementById('tl-valor')?.value || '0')
    const descricao = String(document.getElementById('tl-desc')?.value || '').trim()
    const data = document.getElementById('tl-data')?.value || hojeBR()
    const categoria = String(st.categoria || '').trim() || 'Outros'
    const observacoes = String(document.getElementById('tl-obs')?.value || '').trim()
    const tagIds = Array.from(st.tagsSelecionadas)

    if (!Number.isFinite(valor) || valor <= 0 || valor > 1000000000) {
      vm.toast('Informe um valor válido maior que zero.', 'error')
      document.getElementById('tl-valor')?.focus()
      return
    }
    if (!descricao) {
      vm.toast('Informe uma descrição.', 'error')
      document.getElementById('tl-desc')?.focus()
      return
    }

    if (st.tipo === 'despesa') {
      const isCartao = st.meio === 'cartao_credito'
      const cartaoId = isCartao ? (document.getElementById('tl-cartao-id')?.value || '') : ''
      if (isCartao && !cartaoId) {
        vm.toast('Selecione o cartão de crédito.', 'error')
        return
      }
      if (st.status === 'pago') {
        const dataPag = document.getElementById('tl-data-pagamento')?.value || hojeBR()
        if (dataPag > hojeBR()) {
          vm.toast('A data de pagamento não pode estar no futuro.', 'error')
          return
        }
      }
    }

    if (btn) {
      btn.disabled = true
      btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...'
    }

    try {
      let savedId = null
      if (st.tipo === 'despesa') {
        const isCartao = st.meio === 'cartao_credito'
        const cartaoId = isCartao ? Number(document.getElementById('tl-cartao-id')?.value || 0) : null
        const parcelas = (!st.isEdit && isCartao) ? (parseInt(document.getElementById('tl-parcelas')?.value || '1', 10) || 1) : 1
        const parcelado = !st.isEdit && isCartao && parcelas > 1
        const meioEnvio = parcelado ? 'parcelado_cartao' : st.meio
        const dataPag = st.status === 'pago' ? (document.getElementById('tl-data-pagamento')?.value || hojeBR()) : null
        const vencimento = document.getElementById('tl-vencimento')?.value || null
        const dataCompra = st.isEdit && isCartao ? (document.getElementById('tl-data-compra')?.value || undefined) : undefined
        const subcategoria = st.escopo === 'profissional'
          ? 'Profissional'
          : (st.item?.subcategoria && st.item.subcategoria !== 'Profissional' ? st.item.subcategoria : null)

        const payload = {
          descricao,
          categoria,
          subcategoria,
          data,
          valor,
          fixa_ou_variavel: st.fixaOuVariavel,
          status: parcelado ? 'pendente' : st.status,
          data_pagamento: parcelado ? null : dataPag,
          vencimento,
          observacoes: observacoes || null,
          meio_pagamento: meioEnvio,
          cartao_id: cartaoId || null,
          data_compra: dataCompra,
          escopo: st.isEdit && st.item?.purchase_group_id ? st.escopoParcelas : undefined,
          parcelado,
          numero_parcelas: parcelas,
          tipo: document.getElementById('tl-aporte')?.checked ? 'aporte' : 'normal',
        }

        if (st.isEdit) {
          await vm.api('PUT', `despesas/${st.item.id}`, payload)
          savedId = st.item.id
        } else {
          const res = await vm.api('POST', 'despesas', payload)
          savedId = Array.isArray(res?.ids) ? res.ids[0] : (res?.id || null)
        }
        if (savedId && (tagIds.length > 0 || st.isEdit)) {
          await vm.api('POST', `tags/despesa/${savedId}`, { tag_ids: tagIds }).catch(() => {})
        }
      } else {
        const payload = {
          descricao,
          categoria,
          data,
          valor,
          meio_pagamento: st.meio || 'pix',
          recorrente: Boolean(document.getElementById('tl-recorrente')?.checked),
          observacoes: observacoes || null,
          tag_ids: tagIds,
        }
        if (st.isEdit) {
          await vm.api('PUT', `receitas/${st.item.id}`, payload)
          savedId = st.item.id
          await vm.api('POST', `tags/receita/${savedId}`, { tag_ids: tagIds }).catch(() => {})
        } else {
          await vm.api('POST', 'receitas', payload)
        }
      }

      st.aberto = false
      vm.closeModal()
      vm.toast(
        st.isEdit
          ? (st.tipo === 'despesa' ? 'Despesa atualizada.' : 'Receita atualizada.')
          : (st.tipo === 'despesa' ? 'Despesa lançada.' : 'Receita lançada.'),
        'success',
      )
      vm.api('POST', 'conquistas/verificar').then(() => vm.checkNovasConquistas?.()).catch(() => {})
      recarregarTelaAtual()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao salvar lançamento.'), 'error')
      if (btn) {
        btn.disabled = false
        btn.innerHTML = `<i class="fas fa-check"></i> ${esc(st.isEdit ? 'Salvar alterações' : (st.tipo === 'despesa' ? 'Salvar despesa' : 'Salvar receita'))}`
      }
    }
  }

  async function criarNovaTag() {
    const vm = V()
    const input = document.getElementById('tl-nova-tag-nome')
    const nome = String(input?.value || '').trim()
    if (!nome) { vm?.toast('Digite o nome da tag.', 'warning'); return }
    try {
      const res = await vm.api('POST', 'tags', { nome, cor: '#3DDC84' })
      const nova = res?.tag || res
      if (nova?.id) {
        st.tagsDisponiveis.push({ id: Number(nova.id), nome: nova.nome || nome, cor: nova.cor || '#3DDC84' })
        st.tagsSelecionadas.add(Number(nova.id))
        atualizarTagsDOM()
      } else {
        const lista = await vm.api('GET', 'tags').catch(() => [])
        st.tagsDisponiveis = Array.isArray(lista) ? lista : []
        const achada = st.tagsDisponiveis.find((t) => String(t.nome).toLowerCase() === nome.toLowerCase())
        if (achada?.id) st.tagsSelecionadas.add(Number(achada.id))
        atualizarTagsDOM()
      }
      vm.toast('Tag criada e selecionada.', 'success')
    } catch (e) {
      vm?.toast(erro(e, 'Não foi possível criar a tag.'), 'error')
    }
  }

  function sincronizarStatusPills() {
    document.querySelectorAll('#tl-status-pills [data-action="tl-status"]').forEach((b) => {
      const s = b.dataset.status
      const ativo = s === st.status
      const mod = s === 'pago' ? 'ds-pill--pos' : (s === 'pendente' ? 'ds-pill--warn' : 'ds-pill--neg')
      b.className = `ds-pill ${ativo ? mod : ''}`
      b.style.borderColor = ativo ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'
    })
  }

  // ── Ações delegadas via VMActions (zero handlers inline) ───────────────────
  if (window.VMActions?.register) {
    window.VMActions.register({
      'tl-fechar': () => { st.aberto = false; V()?.closeModal?.() },

      'tl-tipo': (el) => {
        if (st.isEdit) return
        const novoTipo = el.dataset.tipo === 'receita' ? 'receita' : 'despesa'
        if (novoTipo === st.tipo) return
        st.tipo = novoTipo
        st.categoria = novoTipo === 'receita' ? 'Salário' : 'Alimentação'
        st.catAlteradaManualmente = false
        st.catFiltro = ''
        st.meio = 'pix'
        const valAtual = document.getElementById('tl-valor')?.value || ''
        const descAtual = document.getElementById('tl-desc')?.value || ''
        const dataAtual = document.getElementById('tl-data')?.value || hojeBR()
        st.item = { ...(st.item || {}), valor: valAtual, descricao: descAtual, data: dataAtual }
        renderModal()
        atualizarCartoesDOM()
      },

      'tl-cat': (el) => {
        const cat = el.dataset.cat
        if (!cat) return
        st.categoria = cat
        st.catAlteradaManualmente = true
        const pills = document.getElementById('tl-cat-pills')
        if (pills) pills.innerHTML = renderCategoriasPills()
        agendarVerificacaoOrcamento()
      },

      'tl-cat-busca': (el) => {
        const txt = String(el.value || '')
        st.catFiltro = txt
        if (txt.trim()) {
          st.categoria = txt.trim()
          st.catAlteradaManualmente = true
        }
        const pills = document.getElementById('tl-cat-pills')
        if (pills) pills.innerHTML = renderCategoriasPills()
        agendarVerificacaoOrcamento()
      },

      'tl-meio': (el) => {
        const meio = el.dataset.meio
        if (!meio) return
        st.meio = meio
        const pills = document.getElementById('tl-meios-pills')
        if (pills) pills.innerHTML = renderMeiosPills()
        if (st.tipo === 'despesa' && meio === 'cartao_credito' && !st.isEdit) {
          st.status = 'pendente'
          sincronizarStatusPills()
        }
        atualizarVisibilidadeBlocos()
      },

      'tl-cartao-change': () => {
        const parc = parseInt(document.getElementById('tl-parcelas')?.value || '1', 10)
        if (!st.isEdit && parc > 1 && st.status === 'pago') {
          st.status = 'pendente'
          sincronizarStatusPills()
          atualizarVisibilidadeBlocos()
        } else {
          atualizarPreviewCartao()
        }
      },

      'tl-valor-change': () => {
        atualizarPreviewCartao()
        agendarVerificacaoOrcamento()
      },

      'tl-data-change': () => {
        atualizarPreviewCartao()
        agendarVerificacaoOrcamento()
      },

      'tl-desc-input': (el) => {
        clearTimeout(st.timerAutoCat)
        const val = el.value
        st.timerAutoCat = setTimeout(() => { autoCategorizar(val) }, 600)
      },

      'tl-status': (el) => {
        const novo = el.dataset.status
        if (!['pago', 'pendente', 'cancelado'].includes(novo)) return
        st.status = novo
        sincronizarStatusPills()
        atualizarVisibilidadeBlocos()
      },

      'tl-toggle-mais': (el) => {
        st.maisAberto = !st.maisAberto
        const body = document.getElementById('tl-mais-opcoes')
        const chev = document.getElementById('tl-mais-chevron')
        if (body) body.style.display = st.maisAberto ? 'flex' : 'none'
        if (chev) chev.className = `fas ${st.maisAberto ? 'fa-chevron-up' : 'fa-chevron-down'}`
        el.setAttribute('aria-expanded', st.maisAberto ? 'true' : 'false')
      },

      'tl-fixa': (el) => {
        st.fixaOuVariavel = el.dataset.fixa === 'fixa' ? 'fixa' : 'variavel'
        document.querySelectorAll('#tl-fixa-pills [data-action="tl-fixa"]').forEach((b) => {
          const ativo = b.dataset.fixa === st.fixaOuVariavel
          b.className = `ds-pill ${ativo ? (st.fixaOuVariavel === 'fixa' ? 'ds-pill--info' : 'ds-pill--warn') : ''}`
          b.style.borderColor = ativo ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'
        })
      },

      'tl-escopo': (el) => {
        st.escopo = el.dataset.escopo === 'profissional' ? 'profissional' : 'pessoal'
        document.querySelectorAll('#tl-escopo-pills [data-action="tl-escopo"]').forEach((b) => {
          const ativo = b.dataset.escopo === st.escopo
          b.className = `ds-pill ${ativo ? (st.escopo === 'profissional' ? 'ds-pill--info' : 'ds-pill--pos') : ''}`
          b.style.borderColor = ativo ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'
        })
      },

      'tl-escopo-parc': (el) => {
        const v = el.dataset.escopo
        if (!['uma', 'futuras', 'todas'].includes(v)) return
        st.escopoParcelas = v
        document.querySelectorAll('[data-action="tl-escopo-parc"]').forEach((b) => {
          const ativo = b.dataset.escopo === st.escopoParcelas
          b.className = `ds-pill ${ativo ? 'ds-pill--info' : ''}`
          b.style.borderColor = ativo ? 'currentColor' : 'var(--terminal-border, rgba(255,255,255,0.12))'
        })
      },

      'tl-tag-toggle': (el) => {
        const id = Number(el.dataset.tagId)
        if (!id) return
        if (st.tagsSelecionadas.has(id)) st.tagsSelecionadas.delete(id)
        else st.tagsSelecionadas.add(id)
        atualizarTagsDOM()
      },

      'tl-tag-criar': () => criarNovaTag(),
    })
  }

  // Listener delegado de submit (sem onsubmit inline)
  document.addEventListener('submit', (ev) => {
    const form = ev.target instanceof HTMLFormElement ? ev.target : null
    if (!form || form.dataset.tlForm !== 'lancamento') return
    ev.preventDefault()
    salvarFormulario(form)
  })

  // Auto-categorização imediata ao sair do campo descrição
  document.addEventListener('blur', (ev) => {
    const el = ev.target instanceof HTMLInputElement ? ev.target : null
    if (!el || el.id !== 'tl-desc') return
    clearTimeout(st.timerAutoCat)
    autoCategorizar(el.value)
  }, true)

  // Enter no campo de nova tag cria a tag sem submeter o form principal
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return
    const el = ev.target instanceof HTMLElement ? ev.target : null
    if (el?.id === 'tl-nova-tag-nome') {
      ev.preventDefault()
      criarNovaTag()
    }
  })

  const api = { abrir }
  window.VMTerminalLancamento = api

  // Wrappers finos compatíveis em VM.* (dispensa editar app.js)
  function instalarWrappers() {
    const vm = V()
    if (!vm) return
    vm.abrirLancamentoRapido = (opts) => {
      const tipo = typeof opts === 'string' ? opts : opts?.tipo
      return api.abrir({
        tipo: tipo === 'receita' ? 'receita' : 'despesa',
        modoRapido: true,
      })
    }
    vm.modalDespesa = (despesa = null) => api.abrir({
      tipo: 'despesa',
      item: despesa,
      modoRapido: false,
    })
    vm.modalReceita = (receita = null) => api.abrir({
      tipo: 'receita',
      item: receita,
      modoRapido: false,
    })
  }

  instalarWrappers()
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', instalarWrappers)
  }
})()
