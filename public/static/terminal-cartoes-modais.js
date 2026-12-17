/**
 * VerdeMais — Modais de Cartões (Fase 1B — Padrão Terminal)
 * ============================================================================
 * Migra os 6 modais legados de Cartões (+ Ajustar Limite e Contestar) para o
 * Design System Terminal (.ds-*, .ct-form, .ct-diag, VM.showModal), com:
 *   - zero handlers inline (onclick, onchange, oninput, onsubmit)
 *   - zero serializacao JSON em atributos HTML
 *   - escape XSS obrigatório em todos os valores dinâmicos
 *   - wrappers finos compatíveis em VM.* e VMTerminalCartoes.ajustarLimite
 *
 * Spec: Shared/verdemais/spec-frente2-navegacao-cartoes-despesas.md §2.3.
 */
(function () {
  if (window.VMTerminalCartoesModais) return

  const V = () => window.VM
  const T = () => window.VMTerminalCartoes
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
  const agoraBR = () => {
    const iso = hojeBR()
    return { ano: Number(iso.slice(0, 4)), mes: Number(iso.slice(5, 7)), dia: Number(iso.slice(8, 10)) }
  }
  const fmtData = (v) => {
    const s = String(v || '').slice(0, 10)
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '—'
  }
  const cats = () => (Array.isArray(V()?._CATS_DESPESA) && V()._CATS_DESPESA.length
    ? V()._CATS_DESPESA
    : ['Alimentação', 'Moradia', 'Transporte', 'Saúde', 'Educação', 'Lazer', 'Compras', 'Assinaturas', 'Outros'])

  const MESES_CURTO = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
  const MESES_LONGO = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
  const BANDEIRAS = ['visa', 'mastercard', 'elo', 'amex', 'hipercard', 'outros']
  const CORES = ['#3DDC84', '#6EA8FE', '#B58AF4', '#F2C94C', '#FF8C69', '#EC4899', '#06B6D4', '#84CC16']
  const PARCELAS_NC = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15, 18, 24, 36, 48, 60]
  const PARCELAS_SP = [1, 2, 3, 4, 5, 6, 10, 12]

  const recarregarTelaCartoes = () => {
    const vm = V()
    if (vm?.currentPage === 'cartoes' && T()?.reload) return T().reload()
    if (typeof vm?.carregarCartoes === 'function') return vm.carregarCartoes()
  }

  // Estado temporário dos modais (evita passar JSON/strings em atributos HTML)
  const st = {
    ncCartaoId: null,
    cardEditId: null,
    gcCartaoId: null,
    gcCompras: [],
    gcEditGroupId: null,
    gcTagsGroupId: null,
    lcCartaoId: null,
    lcNome: '',
    lcLimites: [],
    alCartao: null,
    coCartaoId: null,
    coChargeId: null,
  }

  function labelHtml(texto, dica) {
    return `<label class="ds-eyebrow" style="display:block;margin:0 0 6px">${esc(texto)}${dica ? ` <span class="ds-micro">${esc(dica)}</span>` : ''}</label>`
  }

  // ── 1. Nova Compra no Cartão ────────────────────────────────────────────────
  async function novaCompra(cartaoId) {
    const vm = V()
    const cid = Number(cartaoId || T()?._sel)
    if (!cid || !vm) return
    st.ncCartaoId = cid
    const hoje = hojeBR()
    const listaCats = cats()

    vm.showModal(`<div class="ct-form">
      <div class="ct-form__head">
        <span class="ct-form__ico"><i class="fas fa-credit-card"></i></span>
        <div>
          <strong>Nova compra no cartão</strong>
          <small>Lançamento com cálculo automático da fatura de destino.</small>
        </div>
      </div>

      <form id="ctm-nc-form" data-ctm-form="nova-compra" style="display:flex;flex-direction:column;gap:12px">
        <div>
          ${labelHtml('Descrição *')}
          <input type="text" id="nc-desc" class="form-input" placeholder="Ex.: Supermercado, Netflix..." required>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div>
            ${labelHtml('Categoria *')}
            <select id="nc-cat" class="form-select">${listaCats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
          </div>
          <div>
            ${labelHtml('Data da compra *')}
            <input type="date" id="nc-data" class="form-input" value="${esc(hoje)}" required data-action-input="ctm-nc-preview" data-action-change="ctm-nc-preview">
          </div>
        </div>
        <div id="nc-fatura-preview" class="ds-note ds-note--info" style="display:none"></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div>
            ${labelHtml('Valor total (R$) *')}
            <input type="number" id="nc-valor" class="form-input" step="0.01" min="0.01" placeholder="0,00" required data-action-input="ctm-nc-juros">
          </div>
          <div>
            ${labelHtml('Parcelas')}
            <select id="nc-parcelas" class="form-select" data-action-change="ctm-nc-juros">
              ${PARCELAS_NC.map(n => `<option value="${n}">${n === 1 ? 'À vista' : `${n}x`}</option>`).join('')}
            </select>
          </div>
        </div>
        <div>
          ${labelHtml('Valor sem juros', '(opcional)')}
          <input type="number" id="nc-avista" class="form-input" step="0.01" min="0" placeholder="Quanto custaria à vista, sem juros" data-action-input="ctm-nc-juros">
          <div id="nc-juros-preview" class="ds-micro" style="margin-top:4px">Se a compra veio com juros ou taxa, informe o valor à vista para separar o custo.</div>
        </div>
        <div>
          ${labelHtml('Observações', '(opcional)')}
          <input type="text" id="nc-obs" class="form-input" placeholder="Opcional...">
        </div>
        <div class="ct-diag__acoes">
          <button type="button" class="ds-btn" data-action="ctm-nc-close">Cancelar</button>
          <button type="submit" class="ds-btn ds-btn--primary" id="nc-submit" data-action="ctm-nc-submit"><i class="fas fa-check"></i> Lançar compra</button>
        </div>
      </form>
    </div>`, { largura: 500 })

    atualizarPreviewFaturaNC()
  }

  async function atualizarPreviewFaturaNC() {
    const cid = st.ncCartaoId
    const data = document.getElementById('nc-data')?.value
    const el = document.getElementById('nc-fatura-preview')
    if (!cid || !el) return
    if (!data) { el.style.display = 'none'; return }
    try {
      const r = await V().api('GET', `cartoes/${cid}/info?data=${encodeURIComponent(data)}`)
      const m = MESES_CURTO[(Number(r.billing_month) || 1) - 1]
      const y = Number(r.billing_year) || agoraBR().ano
      const venc = r.data_vencimento ? fmtData(r.data_vencimento) : '—'
      el.style.display = 'flex'
      el.innerHTML = `<i class="fas fa-calendar-check ds-note__ico"></i><div>Entra na fatura de <strong>${esc(m)}/${esc(y)}</strong> · Vencimento: <strong>${esc(venc)}</strong></div>`
    } catch (_) {
      el.style.display = 'none'
    }
  }

  function atualizarPreviewJurosNC() {
    const total = parseFloat(document.getElementById('nc-valor')?.value || '0')
    const parcelas = parseInt(document.getElementById('nc-parcelas')?.value || '1', 10)
    const avista = parseFloat(document.getElementById('nc-avista')?.value || '0')
    const el = document.getElementById('nc-juros-preview')
    if (!el) return
    if (avista > 0 && total > avista) {
      const juros = total - avista
      const pct = ((juros / avista) * 100).toFixed(1)
      el.innerHTML = `Juros embutidos: <strong>${esc(money(juros))}</strong> (${esc(pct)}% sobre o valor à vista).`
    } else if (total > 0 && parcelas > 1) {
      el.innerHTML = `${parcelas}x de <strong>${esc(money(total / parcelas))}</strong>.`
    } else {
      el.textContent = 'Se a compra veio com juros ou taxa, informe o valor à vista para separar o custo.'
    }
  }

  async function submeterNovaCompra() {
    const vm = V()
    const cid = st.ncCartaoId
    if (!cid || !vm) return
    const desc = document.getElementById('nc-desc')?.value?.trim()
    const valor = parseFloat(document.getElementById('nc-valor')?.value || '0')
    const data = document.getElementById('nc-data')?.value
    if (!desc) { vm.toast('Informe a descrição da compra.', 'error'); return }
    if (!(valor > 0)) { vm.toast('Informe um valor maior que zero.', 'error'); return }
    if (!data) { vm.toast('Informe a data da compra.', 'error'); return }

    const btn = document.getElementById('nc-submit')
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...' }
    try {
      const avistaRaw = parseFloat(document.getElementById('nc-avista')?.value || '0')
      const r = await vm.api('POST', `cartoes/${cid}/compra`, {
        descricao: desc,
        categoria: document.getElementById('nc-cat')?.value || 'Outros',
        valor_total: valor,
        numero_parcelas: parseInt(document.getElementById('nc-parcelas')?.value || '1', 10),
        valor_a_vista: avistaRaw > 0 ? avistaRaw : null,
        data_compra: data,
        observacoes: document.getElementById('nc-obs')?.value?.trim() || null,
      })
      vm.toast(r?.message || 'Compra lançada!', 'success')
      vm.closeModal()
      recarregarTelaCartoes()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao lançar compra.'), 'error')
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-check"></i> Lançar compra' }
    }
  }

  // ── 2. Criar / Editar Cartão ────────────────────────────────────────────────
  async function cartao(cartaoOuId = null) {
    const vm = V()
    if (!vm) return
    let c = cartaoOuId
    if (typeof cartaoOuId === 'number' || (typeof cartaoOuId === 'string' && /^\d+$/.test(cartaoOuId))) {
      const id = Number(cartaoOuId)
      const doCache = (T()?._cartoes || []).find(item => Number(item.id) === id)
      c = doCache || await vm.api('GET', 'cartoes').then(
        r => (r.cartoes || r.resumo || r || []).find(item => Number(item.id) === id)
      ).catch(() => null)
      if (!c) { vm.toast('Cartão não encontrado.', 'error'); return }
    }

    const isEdit = !!(c && c.id)
    st.cardEditId = isEdit ? Number(c.id) : null
    const corAtual = CORES.includes(c?.cor) ? c.cor : CORES[0]
    const tipoAtual = c?.tipo_cartao === 'PJ' ? 'PJ' : 'PF'

    vm.showModal(`<div class="ct-form">
      <div class="ct-form__head">
        <span class="ct-form__ico"><i class="fas fa-credit-card"></i></span>
        <div>
          <strong>${isEdit ? 'Editar cartão' : 'Novo cartão'}</strong>
          <small>${isEdit ? 'Alterações de fechamento e vencimento valem para compras novas.' : 'Fechamento e vencimento definem em que fatura cada compra entra.'}</small>
        </div>
      </div>

      <form id="ctm-card-form" data-ctm-form="cartao" style="display:flex;flex-direction:column;gap:12px">
        <div style="display:grid;grid-template-columns:2fr 1fr;gap:10px">
          <div>
            ${labelHtml('Nome *')}
            <input id="ct-nome" class="form-input" value="${esc(c?.nome || '')}" placeholder="Ex.: Nubank Roxinho" required>
          </div>
          <div>
            ${labelHtml('Bandeira')}
            <select id="ct-bandeira" class="form-select">
              ${BANDEIRAS.map(b => `<option value="${b}"${c?.bandeira === b ? ' selected' : ''}>${b[0].toUpperCase() + b.slice(1)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div>
            ${labelHtml('Banco *')}
            <input id="ct-banco" class="form-input" value="${esc(c?.banco || '')}" placeholder="Ex.: Nubank" required>
          </div>
          <div>
            ${labelHtml('Limite total (R$) *')}
            <input id="ct-limite" class="form-input" type="number" min="0.01" step="0.01" value="${c?.limite_total ?? ''}" required>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
          <div>
            ${labelHtml('Fecha no dia *')}
            <input id="ct-fecha" class="form-input" type="number" min="1" max="31" value="${c?.dia_fechamento ?? ''}" required data-action-input="ctm-card-ciclo">
          </div>
          <div>
            ${labelHtml('Vence no dia *')}
            <input id="ct-vence" class="form-input" type="number" min="1" max="31" value="${c?.dia_vencimento ?? ''}" required data-action-input="ctm-card-ciclo">
          </div>
          <div>
            ${labelHtml('4 dígitos', '(opcional)')}
            <input id="ct-digitos" class="form-input" maxlength="4" inputmode="numeric" value="${esc(c?.ultimos_digitos || '')}" placeholder="0000">
          </div>
        </div>

        <div id="ct-previa" class="ds-note ds-note--info" style="display:none"></div>

        <div>
          ${labelHtml('Apelido', '(opcional)')}
          <input id="ct-apelido" class="form-input" value="${esc(c?.apelido || '')}" placeholder="Ex.: Dia a dia, Viagens">
        </div>

        <div>
          ${labelHtml('Tipo')}
          <div class="ct-form__tipo">
            <button type="button" class="ct-form__tipo-b${tipoAtual !== 'PJ' ? ' is-on' : ''}" data-action="ctm-card-tipo" data-tipo="PF">Pessoal</button>
            <button type="button" class="ct-form__tipo-b${tipoAtual === 'PJ' ? ' is-on' : ''}" data-action="ctm-card-tipo" data-tipo="PJ">Empresarial</button>
          </div>
          <input type="hidden" id="ct-tipo" value="${tipoAtual}">
        </div>

        <div>
          ${labelHtml('Cor')}
          <div class="ct-form__cores">
            ${CORES.map(cor => `<button type="button" class="ct-form__cor${cor === corAtual ? ' is-on' : ''}" style="--c:${cor}" data-action="ctm-card-cor" data-cor="${cor}" aria-label="Cor ${cor}"></button>`).join('')}
          </div>
          <input type="hidden" id="ct-cor" value="${corAtual}">
        </div>

        <div class="ct-diag__acoes">
          <button type="button" class="ds-btn" data-action="ctm-card-close">Cancelar</button>
          <button type="submit" class="ds-btn ds-btn--primary" id="ct-card-submit" data-action="ctm-card-submit"><i class="fas fa-check"></i> ${isEdit ? 'Salvar alterações' : 'Adicionar cartão'}</button>
        </div>
        ${isEdit ? `<button type="button" class="ds-btn ds-btn--danger ds-btn--block" data-action="ct-excluir-cartao" data-cartao-id="${Number(c.id)}" data-cartao-nome="${esc(c.nome || 'este cartão')}"><i class="fas fa-trash"></i> Excluir cartão</button>` : ''}
      </form>
    </div>`, { largura: 520 })

    atualizarPreviaCicloCard()
  }

  function atualizarPreviaCicloCard() {
    const el = document.getElementById('ct-previa')
    if (!el) return
    const fe = parseInt(document.getElementById('ct-fecha')?.value || '0', 10)
    const ve = parseInt(document.getElementById('ct-vence')?.value || '0', 10)
    if (!(fe >= 1 && fe <= 31) || !(ve >= 1 && ve <= 31)) { el.style.display = 'none'; return }
    const h = agoraBR()
    let m = h.mes, a = h.ano
    const ultimo = new Date(a, m, 0).getDate()
    if (h.dia >= Math.min(fe, ultimo)) { m++; if (m > 12) { m = 1; a++ } }
    let vm2 = m, va = a
    if (ve <= fe) { vm2++; if (vm2 > 12) { vm2 = 1; va++ } }
    const vd = Math.min(ve, new Date(va, vm2, 0).getDate())
    el.style.display = 'flex'
    el.innerHTML = `<i class="fas fa-calendar-check ds-note__ico"></i><div>Uma compra feita <strong>hoje</strong> entra na fatura de <strong>${esc(MESES_LONGO[m - 1])}</strong>, que vence em <strong>${String(vd).padStart(2, '0')}/${String(vm2).padStart(2, '0')}/${va}</strong>.</div>`
  }

  async function submeterCartao() {
    const vm = V()
    if (!vm) return
    const g = (id) => document.getElementById(id)
    const nome = g('ct-nome')?.value?.trim()
    const banco = g('ct-banco')?.value?.trim()
    const limite = parseFloat(g('ct-limite')?.value || '0')
    const fecha = parseInt(g('ct-fecha')?.value || '0', 10)
    const vence = parseInt(g('ct-vence')?.value || '0', 10)
    if (!nome) { vm.toast('Informe o nome do cartão.', 'error'); return }
    if (!banco) { vm.toast('Informe o banco.', 'error'); return }
    if (!(limite > 0)) { vm.toast('Informe o limite total.', 'error'); return }
    if (!(fecha >= 1 && fecha <= 31)) { vm.toast('Dia de fechamento deve ficar entre 1 e 31.', 'error'); return }
    if (!(vence >= 1 && vence <= 31)) { vm.toast('Dia de vencimento deve ficar entre 1 e 31.', 'error'); return }

    const id = st.cardEditId
    const btn = g('ct-card-submit')
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...' }
    const payload = {
      nome,
      banco,
      limite_total: limite,
      bandeira: g('ct-bandeira')?.value || 'outros',
      apelido: g('ct-apelido')?.value?.trim() || null,
      tipo_cartao: g('ct-tipo')?.value === 'PJ' ? 'PJ' : 'PF',
      dia_fechamento: fecha,
      dia_vencimento: vence,
      ultimos_digitos: g('ct-digitos')?.value?.trim() || null,
      cor: g('ct-cor')?.value || CORES[0],
    }
    if (!id) payload.limite_disponivel = limite

    try {
      await vm.api(id ? 'PUT' : 'POST', id ? `cartoes/${id}` : 'cartoes', payload)
      vm.closeModal()
      vm.toast(id ? 'Cartão atualizado.' : 'Cartão adicionado.', 'success')
      recarregarTelaCartoes()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao salvar cartão.'), 'error')
      if (btn) { btn.disabled = false; btn.innerHTML = `<i class="fas fa-check"></i> ${id ? 'Salvar alterações' : 'Adicionar cartão'}` }
    }
  }

  // ── 3. Gerenciar Compras Parceladas ─────────────────────────────────────────
  async function gerenciarCompras() {
    const vm = V()
    if (!vm) return
    st.gcCompras = []
    vm.showModal(`<div class="ct-diag">
      <div class="ct-diag__head">
        <span class="ct-diag__ico"><i class="fas fa-layer-group"></i></span>
        <div>
          <strong>Compras parceladas</strong>
          <small>Edite, aplique tags ou exclua compras e todas as suas parcelas.</small>
        </div>
      </div>

      <div>
        ${labelHtml('Cartão')}
        <select id="gc-cartao-select" class="form-select" data-action-change="ctm-gc-cartao">
          <option value="">-- Escolha um cartão --</option>
        </select>
      </div>

      <div id="gc-lista-compras" style="margin-top:12px">
        <p class="ds-micro" style="text-align:center;padding:24px 0">Selecione um cartão acima para listar as compras.</p>
      </div>

      <div class="ct-diag__acoes">
        <button type="button" class="ds-btn" data-action="vm-fechar-modal">Fechar</button>
      </div>
    </div>`, { largura: 600 })

    try {
      const data = await vm.api('GET', 'cartoes')
      const sel = document.getElementById('gc-cartao-select')
      if (!sel) return
      const lista = data.cartoes || []
      lista.forEach(c => {
        const opt = document.createElement('option')
        opt.value = String(c.id)
        opt.textContent = `${c.apelido || c.nome} (${c.bandeira || c.banco || 'Cartão'})`
        sel.appendChild(opt)
      })
      const inicial = T()?._sel || lista[0]?.id
      if (inicial) {
        sel.value = String(inicial)
        await carregarComprasGC(inicial)
      }
    } catch (e) {
      vm.toast(erro(e, 'Erro ao carregar cartões.'), 'error')
    }
  }

  async function carregarComprasGC(cartaoId) {
    const div = document.getElementById('gc-lista-compras')
    if (!div) return
    const cid = Number(cartaoId)
    st.gcCartaoId = cid || null
    if (!cid) {
      st.gcCompras = []
      div.innerHTML = '<p class="ds-micro" style="text-align:center;padding:24px 0">Selecione um cartão acima.</p>'
      return
    }
    div.innerHTML = '<p class="ds-micro" style="text-align:center;padding:24px 0"><i class="fas fa-spinner fa-spin"></i> Carregando compras...</p>'
    try {
      const data = await V().api('GET', `cartoes/${cid}/compras`)
      const compras = Array.isArray(data?.compras) ? data.compras : []
      st.gcCompras = compras
      if (!compras.length) {
        div.innerHTML = '<p class="ds-micro" style="text-align:center;padding:24px 0">Nenhuma compra registrada neste cartão.</p>'
        return
      }
      div.innerHTML = `<p class="ds-micro" style="margin:0 0 10px">${compras.length} compra(s) encontrada(s). Excluir remove todas as parcelas e despesas vinculadas.</p>
        <div class="ds-tablewrap" style="max-height:360px;overflow-y:auto"><table class="ds-table">
          <thead><tr><th>Compra</th><th>Status</th><th class="ds-num">Parcela</th><th><span class="ds-sr">Ações</span></th></tr></thead>
          <tbody>${compras.map((cp, idx) => {
            const isParc = Number(cp.total_parcelas) > 1
            const qtdParc = Array.isArray(cp.parcelas) ? cp.parcelas.length : Number(cp.total_parcelas || 1)
            const status = Number(cp.pendentes) > 0
              ? `<span class="ds-pill ds-pill--warn">${Number(cp.pendentes)} pend.</span>`
              : '<span class="ds-pill ds-pill--ok">Quitada</span>'
            return `<tr>
              <td>
                <strong>${esc(cp.descricao || 'Compra')}</strong>
                <div class="ds-micro">${isParc ? `${qtdParc}/${Number(cp.total_parcelas)}x` : 'À vista'} · ${esc(fmtData(cp.data_compra))}</div>
              </td>
              <td>${status}</td>
              <td class="ds-num">
                <strong>${esc(money(cp.valor_parcela))}</strong>
                ${isParc ? `<div class="ds-micro">Total ${esc(money(cp.valor_total_compra))}</div>` : ''}
              </td>
              <td style="white-space:nowrap;text-align:right">
                <button type="button" class="ds-btn ds-btn--sm" data-action="ctm-gc-editar" data-idx="${idx}" title="Editar compra" aria-label="Editar"><i class="fas fa-pen"></i></button>
                <button type="button" class="ds-btn ds-btn--sm" data-action="ctm-gc-tags" data-idx="${idx}" title="Tags" aria-label="Tags"><i class="fas fa-tags"></i></button>
                <button type="button" class="ds-btn ds-btn--sm ds-btn--danger" data-action="ctm-gc-excluir" data-idx="${idx}" title="Excluir grupo" aria-label="Excluir"><i class="fas fa-trash"></i></button>
              </td>
            </tr>`
          }).join('')}</tbody>
        </table></div>`
    } catch (e) {
      div.innerHTML = `<p class="ds-micro" style="text-align:center;padding:24px 0;color:var(--terminal-neg)">${esc(erro(e, 'Erro ao carregar compras.'))}</p>`
    }
  }

  function abrirSubmodalEditarGC(idx) {
    const cp = st.gcCompras[idx]
    const vm = V()
    if (!cp || !cp.purchase_group_id) { vm?.toast('Compra sem grupo identificado.', 'error'); return }
    st.gcEditGroupId = String(cp.purchase_group_id)
    document.getElementById('ctm-submodal')?.remove()
    const wrap = document.createElement('div')
    wrap.id = 'ctm-submodal'
    wrap.className = 'vm-dialog'
    wrap.innerHTML = `<div class="vm-dialog__box vm-dialog__box--form" role="dialog" aria-modal="true">
      <div class="vm-dialog__title">Editar compra parcelada</div>
      <div style="display:flex;flex-direction:column;gap:10px;text-align:left;width:100%">
        <div>
          ${labelHtml('Descrição')}
          <input id="ec-desc" type="text" class="form-input" value="${esc(cp.descricao || '')}">
        </div>
        <div>
          ${labelHtml('Valor da parcela (R$)', '(somente pendentes)')}
          <input id="ec-valor" type="number" min="0.01" step="0.01" class="form-input" value="${Number(cp.valor_parcela || 0).toFixed(2)}">
        </div>
      </div>
      <div class="vm-dialog__acoes">
        <button type="button" class="ds-btn" style="flex:1" data-action="ctm-submodal-close">Cancelar</button>
        <button type="button" class="ds-btn ds-btn--primary" style="flex:1" id="btn-salvar-ec" data-action="ctm-gc-salvar-edicao"><i class="fas fa-check"></i> Salvar</button>
      </div>
    </div>`
    document.body.appendChild(wrap)
  }

  async function salvarEdicaoGC() {
    const vm = V()
    const gid = st.gcEditGroupId
    if (!gid || !vm) return
    const desc = document.getElementById('ec-desc')?.value?.trim()
    const valor = parseFloat(document.getElementById('ec-valor')?.value || '0')
    if (!desc && !(valor > 0)) { vm.toast('Informe descrição ou valor válido.', 'error'); return }
    const btn = document.getElementById('btn-salvar-ec')
    if (btn) { btn.disabled = true; btn.textContent = 'Salvando...' }
    try {
      const body = {}
      if (desc) body.descricao = desc
      if (valor > 0) body.valor_parcela = valor
      await vm.api('PATCH', `cartoes/compras/${encodeURIComponent(gid)}`, body)
      document.getElementById('ctm-submodal')?.remove()
      vm.toast('Compra atualizada!', 'success')
      if (st.gcCartaoId) await carregarComprasGC(st.gcCartaoId)
      recarregarTelaCartoes()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao atualizar compra.'), 'error')
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-check"></i> Salvar' }
    }
  }

  async function abrirSubmodalTagsGC(idx) {
    const cp = st.gcCompras[idx]
    const vm = V()
    if (!cp || !cp.purchase_group_id) { vm?.toast('Compra sem grupo identificado.', 'error'); return }
    st.gcTagsGroupId = String(cp.purchase_group_id)
    let disponiveis = []
    let atuais = []
    try {
      const [tResp, dResp] = await Promise.all([
        vm.api('GET', 'tags').catch(() => []),
        vm.api('GET', `despesas?purchase_group_id=${encodeURIComponent(st.gcTagsGroupId)}`).catch(() => ({ despesas: [] })),
      ])
      disponiveis = Array.isArray(tResp) ? tResp : (tResp?.tags || [])
      const desp = dResp?.despesas || []
      if (desp.length > 0) {
        const aResp = await vm.api('GET', `tags/despesa/${Number(desp[0].id)}`).catch(() => [])
        atuais = Array.isArray(aResp) ? aResp : (aResp?.tags || [])
      }
    } catch (_) {}

    document.getElementById('ctm-submodal')?.remove()
    const wrap = document.createElement('div')
    wrap.id = 'ctm-submodal'
    wrap.className = 'vm-dialog'
    const chipsHtml = disponiveis.length
      ? disponiveis.map(t => {
          const sel = atuais.some(ta => Number(ta.id) === Number(t.id))
          return `<button type="button" class="ds-chip${sel ? ' is-on' : ''}" data-action="ctm-gc-toggle-tag" data-tag-id="${Number(t.id)}" aria-pressed="${sel}">${esc(t.nome)}</button>`
        }).join('')
      : '<span class="ds-micro">Nenhuma tag cadastrada. Crie tags em Lançamentos → Tags & Filtros.</span>'

    wrap.innerHTML = `<div class="vm-dialog__box vm-dialog__box--form" role="dialog" aria-modal="true">
      <div class="vm-dialog__title">Tags: ${esc(cp.descricao || 'Compra')}</div>
      <div id="tags-compra-chips" style="display:flex;flex-wrap:wrap;gap:6px;width:100%;padding:8px 0">${chipsHtml}</div>
      <div class="vm-dialog__acoes">
        <button type="button" class="ds-btn" style="flex:1" data-action="ctm-submodal-close">Cancelar</button>
        <button type="button" class="ds-btn ds-btn--primary" style="flex:1" id="btn-salvar-tags-compra" data-action="ctm-gc-salvar-tags"><i class="fas fa-check"></i> Salvar tags</button>
      </div>
    </div>`
    document.body.appendChild(wrap)
  }

  async function salvarTagsGC() {
    const vm = V()
    const gid = st.gcTagsGroupId
    if (!gid || !vm) return
    const tagIds = [...document.querySelectorAll('#tags-compra-chips [data-tag-id].is-on')].map(el => Number(el.dataset.tagId))
    const btn = document.getElementById('btn-salvar-tags-compra')
    if (btn) { btn.disabled = true; btn.textContent = 'Salvando...' }
    try {
      await vm.api('POST', `cartoes/compras/${encodeURIComponent(gid)}/tags`, { tag_ids: tagIds })
      vm.toast('Tags aplicadas em todas as parcelas!', 'success')
      document.getElementById('ctm-submodal')?.remove()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao salvar tags.'), 'error')
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-check"></i> Salvar tags' }
    }
  }

  async function excluirGrupoGC(idx) {
    const cp = st.gcCompras[idx]
    const vm = V()
    if (!cp || !cp.purchase_group_id) {
      vm?.toast('Esta compra não possui grupo — exclua direto na fatura.', 'error')
      return
    }
    const ok = await vm.vmConfirm(
      `Excluir <strong>${esc(cp.descricao || 'esta compra')}</strong> e <strong>todas</strong> as suas parcelas? Esta ação não pode ser desfeita.`,
      { titulo: 'Excluir compra parcelada', corBotao: '#FF6B6B', textoBotao: 'Excluir tudo', icone: '<i class="fas fa-ban"></i>' },
    )
    if (!ok) return
    try {
      await vm.api('DELETE', `cartoes/compras/${encodeURIComponent(String(cp.purchase_group_id))}`)
      vm.toast('Compra e parcelas excluídas!', 'success')
      if (st.gcCartaoId) await carregarComprasGC(st.gcCartaoId)
      recarregarTelaCartoes()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao excluir compra.'), 'error')
    }
  }

  // ── 4. Compra Anterior / Retroativa ─────────────────────────────────────────
  async function compraAnterior() {
    const vm = V()
    if (!vm) return
    let lista = []
    try { const r = await vm.api('GET', 'cartoes'); lista = r.cartoes || [] } catch (_) {}
    if (!lista.length) { vm.toast('Cadastre um cartão antes de lançar compras.', 'warning'); return }

    const selAtual = T()?._sel
    const listaCats = cats()

    vm.showModal(`<div class="ct-form">
      <div class="ct-form__head">
        <span class="ct-form__ico"><i class="fas fa-clock-rotate-left"></i></span>
        <div>
          <strong>Compra anterior parcelada</strong>
          <small>Registre apenas as parcelas restantes de compras já em andamento.</small>
        </div>
      </div>

      <form id="ctm-ca-form" data-ctm-form="compra-anterior" style="display:flex;flex-direction:column;gap:12px">
        <div>
          ${labelHtml('Cartão *')}
          <select id="ca-cartao" class="form-select">
            ${lista.map(c => `<option value="${Number(c.id)}"${Number(c.id) === Number(selAtual) ? ' selected' : ''}>${esc(c.apelido || c.nome)} (${esc(c.bandeira || c.banco || 'Cartão')})</option>`).join('')}
          </select>
        </div>
        <div>
          ${labelHtml('Descrição *')}
          <input type="text" id="ca-desc" class="form-input" placeholder="Ex.: Notebook, Geladeira..." required>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div>
            ${labelHtml('Categoria *')}
            <select id="ca-cat" class="form-select">${listaCats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
          </div>
          <div>
            ${labelHtml('Data original da compra *')}
            <input type="date" id="ca-data" class="form-input" required>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
          <div>
            ${labelHtml('Valor total (R$) *')}
            <input type="number" id="ca-valor" class="form-input" step="0.01" min="0.01" placeholder="0,00" required data-action-input="ctm-ca-preview">
          </div>
          <div>
            ${labelHtml('Total parcelas *')}
            <input type="number" id="ca-parcelas-total" class="form-input" min="2" max="60" placeholder="12" required data-action-input="ctm-ca-preview">
          </div>
          <div>
            ${labelHtml('Já pagas *')}
            <input type="number" id="ca-parcelas-pagas" class="form-input" min="0" max="59" placeholder="2" required data-action-input="ctm-ca-preview">
          </div>
        </div>

        <div id="ca-preview" class="ct-totais" style="display:none"></div>

        <div>
          ${labelHtml('Observações', '(opcional)')}
          <input type="text" id="ca-obs" class="form-input" placeholder="Opcional...">
        </div>
        <div class="ct-diag__acoes">
          <button type="button" class="ds-btn" data-action="ctm-ca-close">Cancelar</button>
          <button type="submit" class="ds-btn ds-btn--primary" id="ca-submit" data-action="ctm-ca-submit"><i class="fas fa-check"></i> Registrar parcelas restantes</button>
        </div>
      </form>
    </div>`, { largura: 540 })
  }

  function atualizarPreviewCA() {
    const valor = parseFloat(document.getElementById('ca-valor')?.value || '0')
    const total = parseInt(document.getElementById('ca-parcelas-total')?.value || '0', 10)
    const pagas = parseInt(document.getElementById('ca-parcelas-pagas')?.value || '0', 10)
    const el = document.getElementById('ca-preview')
    if (!el) return
    if (valor > 0 && total >= 2 && pagas >= 0 && pagas < total) {
      const restantes = total - pagas
      const parc = valor / total
      const totRest = parc * restantes
      el.style.display = 'grid'
      el.innerHTML = `
        <div><span class="ds-kpi__lbl">Parcela</span><strong class="ds-kpi__val ds-kpi__val--ok">${esc(money(parc))}</strong></div>
        <div><span class="ds-kpi__lbl">Restantes</span><strong class="ds-kpi__val ds-kpi__val--warn">${restantes} de ${total}</strong></div>
        <div><span class="ds-kpi__lbl">A registrar</span><strong class="ds-kpi__val">${esc(money(totRest))}</strong></div>`
    } else {
      el.style.display = 'none'
    }
  }

  async function submeterCompraAnterior() {
    const vm = V()
    if (!vm) return
    const cid = document.getElementById('ca-cartao')?.value
    const desc = document.getElementById('ca-desc')?.value?.trim()
    const data = document.getElementById('ca-data')?.value
    const valor = parseFloat(document.getElementById('ca-valor')?.value || '0')
    const total = parseInt(document.getElementById('ca-parcelas-total')?.value || '0', 10)
    const pagas = parseInt(document.getElementById('ca-parcelas-pagas')?.value || '0', 10)
    if (!cid || !desc || !data || !(valor > 0)) { vm.toast('Preencha todos os campos obrigatórios.', 'error'); return }
    if (!(total >= 2) || pagas < 0 || pagas >= total) {
      vm.toast('Parcelas já pagas deve ser menor que o total de parcelas.', 'error')
      return
    }
    const btn = document.getElementById('ca-submit')
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...' }
    try {
      const res = await vm.api('POST', `cartoes/${Number(cid)}/compra-retroativa`, {
        descricao: desc,
        categoria: document.getElementById('ca-cat')?.value || 'Outros',
        valor_total: valor,
        numero_parcelas: total,
        parcelas_pagas: pagas,
        data_compra: data,
        observacoes: document.getElementById('ca-obs')?.value?.trim() || null,
      })
      vm.toast(res?.message || 'Compra registrada!', 'success')
      vm.closeModal()
      recarregarTelaCartoes()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao registrar compra anterior.'), 'error')
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-check"></i> Registrar parcelas restantes' }
    }
  }

  // ── 5. Limites por Categoria ────────────────────────────────────────────────
  function renderListaLC() {
    if (!st.lcLimites.length) {
      return '<p class="ds-micro" style="text-align:center;padding:18px 0">Nenhum limite definido neste cartão. Adicione abaixo.</p>'
    }
    return `<div style="display:flex;flex-direction:column;gap:8px">${st.lcLimites.map((l, idx) => {
      const tom = l.status === 'estourado' ? 'neg' : l.status === 'atencao' ? 'warn' : 'ok'
      const pct = Math.min(Math.max(Number(l.percentual) || 0, 0), 100)
      return `<div class="ds-card" style="padding:10px 12px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px">
          <strong>${esc(l.categoria)}</strong>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="ds-pill ds-pill--${tom}">${esc(money(l.gasto_mes))} / ${esc(money(l.limite_mensal))}</span>
            <button type="button" class="ds-btn ds-btn--sm ds-btn--danger" data-action="ctm-lc-remover" data-idx="${idx}" aria-label="Remover limite de ${esc(l.categoria)}"><i class="fas fa-trash"></i></button>
          </div>
        </div>
        <div class="ds-bar"><span style="width:${pct}%"></span></div>
        <div class="ds-micro" style="margin-top:4px">${Number(l.percentual) || 0}% usado · Disponível: ${esc(money(l.disponivel))}</div>
      </div>`
    }).join('')}</div>`
  }

  async function limitesCategoria(cartaoId, nomeCartao) {
    const vm = V()
    const cid = Number(cartaoId || T()?._sel)
    if (!cid || !vm) return
    st.lcCartaoId = cid
    st.lcNome = nomeCartao || T()?._fatura?.cartao?.apelido || T()?._fatura?.cartao?.nome || 'Cartão'
    const h = agoraBR()
    st.lcLimites = []
    try {
      const r = await vm.api('GET', `cartoes/${cid}/limites-categoria?mes=${h.mes}&ano=${h.ano}`)
      st.lcLimites = Array.isArray(r?.limites) ? r.limites : []
    } catch (_) {}

    const listaCats = cats()
    vm.showModal(`<div class="ct-diag">
      <div class="ct-diag__head">
        <span class="ct-diag__ico"><i class="fas fa-tags"></i></span>
        <div>
          <strong>Limites por categoria</strong>
          <small>${esc(st.lcNome)}</small>
        </div>
      </div>

      <div id="lcl-lista">${renderListaLC()}</div>

      <div style="border-top:1px solid var(--terminal-line);padding-top:14px;margin-top:12px">
        <span class="ds-eyebrow" style="display:block;margin-bottom:8px">Adicionar ou atualizar limite</span>
        <div style="display:grid;grid-template-columns:1fr 1fr auto;gap:8px;align-items:end">
          <div>
            ${labelHtml('Categoria')}
            <select id="lcl-cat" class="form-select">${listaCats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
          </div>
          <div>
            ${labelHtml('Limite mensal (R$)')}
            <input type="number" id="lcl-valor" class="form-input" step="0.01" min="1" placeholder="500,00">
          </div>
          <button type="button" class="ds-btn ds-btn--primary" data-action="ctm-lc-salvar"><i class="fas fa-plus"></i> Salvar</button>
        </div>
      </div>

      <div class="ct-diag__acoes">
        <button type="button" class="ds-btn" data-action="ctm-lc-close">Fechar</button>
      </div>
    </div>`, { largura: 520 })
  }

  async function salvarLimiteCategoria() {
    const vm = V()
    const cid = st.lcCartaoId
    if (!cid || !vm) return
    const cat = document.getElementById('lcl-cat')?.value
    const val = parseFloat(document.getElementById('lcl-valor')?.value || '0')
    if (!cat || !(val > 0)) { vm.toast('Preencha categoria e valor válido.', 'error'); return }
    try {
      const r = await vm.api('POST', `cartoes/${cid}/limites-categoria`, { categoria: cat, limite_mensal: val })
      vm.toast(r?.message || 'Limite salvo!', 'success')
      await limitesCategoria(cid, st.lcNome)
    } catch (e) {
      vm.toast(erro(e, 'Erro ao salvar limite.'), 'error')
    }
  }

  async function removerLimiteCategoria(idx) {
    const vm = V()
    const cid = st.lcCartaoId
    const item = st.lcLimites[idx]
    if (!cid || !item || !vm) return
    try {
      await vm.api('DELETE', `cartoes/${cid}/limites-categoria/${encodeURIComponent(item.categoria)}`)
      vm.toast('Limite removido!', 'success')
      const h = agoraBR()
      const r = await vm.api('GET', `cartoes/${cid}/limites-categoria?mes=${h.mes}&ano=${h.ano}`)
      st.lcLimites = Array.isArray(r?.limites) ? r.limites : []
      const listaEl = document.getElementById('lcl-lista')
      if (listaEl) listaEl.innerHTML = renderListaLC()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao remover limite.'), 'error')
    }
  }

  // ── 6. Split de Compra ──────────────────────────────────────────────────────
  async function splitCompra(cartaoPreId) {
    const vm = V()
    if (!vm) return
    let lista = []
    try { const r = await vm.api('GET', 'cartoes'); lista = r.cartoes || [] } catch (_) {}
    if (lista.length < 2) {
      vm.toast('Você precisa ter pelo menos 2 cartões para dividir uma compra.', 'warning')
      return
    }
    const c1Padrao = Number(cartaoPreId || T()?._sel || lista[0].id)
    const c2Padrao = Number((lista.find(c => Number(c.id) !== c1Padrao) || lista[1]).id)
    const hoje = hojeBR()
    const listaCats = cats()

    vm.showModal(`<div class="ct-form">
      <div class="ct-form__head">
        <span class="ct-form__ico"><i class="fas fa-code-branch"></i></span>
        <div>
          <strong>Dividir compra (Split)</strong>
          <small>Reparta o valor de uma compra entre dois cartões diferentes.</small>
        </div>
      </div>

      <form id="ctm-sp-form" data-ctm-form="split" style="display:flex;flex-direction:column;gap:12px">
        <div>
          ${labelHtml('Descrição *')}
          <input type="text" id="sp-desc" class="form-input" placeholder="Ex.: Jantar, Viagem..." required>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
          <div>
            ${labelHtml('Categoria *')}
            <select id="sp-cat" class="form-select">${listaCats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
          </div>
          <div>
            ${labelHtml('Data *')}
            <input type="date" id="sp-data" class="form-input" value="${esc(hoje)}" required>
          </div>
          <div>
            ${labelHtml('Total (R$) *')}
            <input type="number" id="sp-total" class="form-input" step="0.01" min="0.01" placeholder="0,00" required data-action-input="ctm-sp-calc">
          </div>
        </div>

        <div class="ds-card" style="padding:12px">
          <span class="ds-eyebrow" style="display:block;margin-bottom:8px">Cartão 1</span>
          <div style="display:grid;grid-template-columns:1.3fr 1fr .8fr;gap:8px">
            <select id="sp-c1" class="form-select" data-action-change="ctm-sp-calc">
              ${lista.map(c => `<option value="${Number(c.id)}"${Number(c.id) === c1Padrao ? ' selected' : ''}>${esc(c.apelido || c.nome)}</option>`).join('')}
            </select>
            <input type="number" id="sp-v1" class="form-input" step="0.01" min="0.01" placeholder="Valor 1" required data-action-input="ctm-sp-calc">
            <select id="sp-p1" class="form-select">${PARCELAS_SP.map(n => `<option value="${n}">${n === 1 ? '1x' : `${n}x`}</option>`).join('')}</select>
          </div>
        </div>

        <div class="ds-card" style="padding:12px">
          <span class="ds-eyebrow" style="display:block;margin-bottom:8px">Cartão 2</span>
          <div style="display:grid;grid-template-columns:1.3fr 1fr .8fr;gap:8px">
            <select id="sp-c2" class="form-select" data-action-change="ctm-sp-calc">
              ${lista.map(c => `<option value="${Number(c.id)}"${Number(c.id) === c2Padrao ? ' selected' : ''}>${esc(c.apelido || c.nome)}</option>`).join('')}
            </select>
            <input type="number" id="sp-v2" class="form-input" step="0.01" min="0.01" placeholder="Valor 2" required data-action-input="ctm-sp-calc">
            <select id="sp-p2" class="form-select">${PARCELAS_SP.map(n => `<option value="${n}">${n === 1 ? '1x' : `${n}x`}</option>`).join('')}</select>
          </div>
        </div>

        <div id="sp-preview" class="ds-note" style="display:none"></div>

        <div>
          ${labelHtml('Observações', '(opcional)')}
          <input type="text" id="sp-obs" class="form-input" placeholder="Opcional...">
        </div>
        <div class="ct-diag__acoes">
          <button type="button" class="ds-btn" data-action="ctm-sp-close">Cancelar</button>
          <button type="submit" class="ds-btn ds-btn--primary" id="sp-btn" data-action="ctm-sp-submit"><i class="fas fa-code-branch"></i> Dividir compra</button>
        </div>
      </form>
    </div>`, { largura: 540 })
  }

  function calcularSplitPreview() {
    const total = parseFloat(document.getElementById('sp-total')?.value || '0')
    const v1 = parseFloat(document.getElementById('sp-v1')?.value || '0')
    const v2 = parseFloat(document.getElementById('sp-v2')?.value || '0')
    const c1 = document.getElementById('sp-c1')?.value
    const c2 = document.getElementById('sp-c2')?.value
    const el = document.getElementById('sp-preview')
    if (!el) return
    if (c1 && c2 && c1 === c2) {
      el.className = 'ds-note ds-note--neg'
      el.style.display = 'flex'
      el.innerHTML = '<i class="fas fa-triangle-exclamation ds-note__ico"></i><div>Selecione dois cartões diferentes.</div>'
      return
    }
    if (total > 0 && (v1 > 0 || v2 > 0)) {
      const soma = v1 + v2
      const diff = Math.abs(soma - total)
      el.style.display = 'flex'
      if (diff < 0.02) {
        el.className = 'ds-note ds-note--ok'
        el.innerHTML = `<i class="fas fa-check-circle ds-note__ico"></i><div>Divisão exata: <strong>${esc(money(v1))} + ${esc(money(v2))} = ${esc(money(total))}</strong></div>`
      } else {
        el.className = 'ds-note ds-note--warn'
        el.innerHTML = `<i class="fas fa-triangle-exclamation ds-note__ico"></i><div>Soma atual: <strong>${esc(money(soma))}</strong> (diferença de ${esc(money(Math.abs(total - soma)))}).</div>`
      }
    } else {
      el.style.display = 'none'
    }
  }

  async function submeterSplit() {
    const vm = V()
    if (!vm) return
    const c1 = parseInt(document.getElementById('sp-c1')?.value || '0', 10)
    const c2 = parseInt(document.getElementById('sp-c2')?.value || '0', 10)
    const total = parseFloat(document.getElementById('sp-total')?.value || '0')
    const v1 = parseFloat(document.getElementById('sp-v1')?.value || '0')
    const v2 = parseFloat(document.getElementById('sp-v2')?.value || '0')
    const desc = document.getElementById('sp-desc')?.value?.trim()
    const data = document.getElementById('sp-data')?.value
    if (!desc || !data || !(total > 0)) { vm.toast('Preencha descrição, data e valor total.', 'error'); return }
    if (!c1 || !c2 || c1 === c2) { vm.toast('Selecione dois cartões diferentes.', 'error'); return }
    if (!(v1 > 0) || !(v2 > 0) || Math.abs(v1 + v2 - total) >= 0.02) {
      vm.toast('A soma dos dois cartões precisa bater com o valor total.', 'error')
      return
    }
    const btn = document.getElementById('sp-btn')
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Processando...' }
    try {
      const r = await vm.api('POST', 'cartoes/split-compra', {
        descricao: desc,
        categoria: document.getElementById('sp-cat')?.value || 'Outros',
        valor_total: total,
        data_compra: data,
        observacoes: document.getElementById('sp-obs')?.value?.trim() || null,
        cartao1_id: c1,
        cartao1_valor: v1,
        cartao1_parcelas: parseInt(document.getElementById('sp-p1')?.value || '1', 10),
        cartao2_id: c2,
        cartao2_valor: v2,
        cartao2_parcelas: parseInt(document.getElementById('sp-p2')?.value || '1', 10),
      })
      vm.toast(r?.message || 'Compra dividida!', 'success')
      vm.closeModal()
      recarregarTelaCartoes()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao dividir compra.'), 'error')
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-code-branch"></i> Dividir compra' }
    }
  }

  // ── Auxiliar A: Ajustar Limite Total (PATCH /api/cartoes/:id/limite) ────────
  function ajustarLimite(cartaoObj) {
    const vm = V()
    const c = cartaoObj && typeof cartaoObj === 'object' ? cartaoObj : T()?._fatura?.cartao
    if (!c || !vm) return
    st.alCartao = c
    const total = Number(c.limite_total) || 0
    const uso = Number(c.limite_utilizado) || 0
    const disp = Number(c.limite_disponivel) || 0

    vm.showModal(`<div class="ct-diag">
      <div class="ct-diag__head">
        <span class="ct-diag__ico"><i class="fas fa-gauge-high"></i></span>
        <div>
          <strong>Ajustar limite · ${esc(c.apelido || c.nome || 'Cartão')}</strong>
          <small>O disponível é recalculado automaticamente com base nas faturas em aberto.</small>
        </div>
      </div>

      <div class="ct-totais">
        <div><span class="ds-kpi__lbl">Limite atual</span><strong class="ds-kpi__val">${esc(money(total))}</strong></div>
        <div><span class="ds-kpi__lbl">Em aberto</span><strong class="ds-kpi__val ds-kpi__val--warn">${esc(money(uso))}</strong></div>
        <div><span class="ds-kpi__lbl">Disponível</span><strong class="ds-kpi__val ${disp < 0 ? 'ds-kpi__val--neg' : 'ds-kpi__val--ok'}" id="ctm-al-disp">${esc(money(disp))}</strong></div>
      </div>

      <form id="ctm-al-form" data-ctm-form="ajustar-limite" style="display:flex;flex-direction:column;gap:12px;margin-top:12px">
        <div>
          ${labelHtml('Novo limite total (R$) *')}
          <input type="number" id="ctm-al-valor" class="form-input" step="0.01" min="0.01" value="${total.toFixed(2)}" required data-action-input="ctm-al-preview">
          <div id="ctm-al-previa" class="ds-micro" style="margin-top:4px">Novo disponível estimado: <strong>${esc(money(disp))}</strong></div>
        </div>
        <div class="ct-diag__acoes">
          <button type="button" class="ds-btn" data-action="vm-fechar-modal">Cancelar</button>
          <button type="submit" class="ds-btn ds-btn--primary" id="ctm-al-submit" data-action="ctm-al-submit"><i class="fas fa-check"></i> Salvar limite</button>
        </div>
      </form>
    </div>`, { largura: 480 })
  }

  function atualizarPreviaLimite() {
    const c = st.alCartao
    const el = document.getElementById('ctm-al-previa')
    if (!c || !el) return
    const novo = parseFloat(document.getElementById('ctm-al-valor')?.value || '0')
    const uso = Number(c.limite_utilizado) || 0
    if (novo > 0) {
      const novoDisp = novo - uso
      el.innerHTML = `Novo disponível estimado: <strong>${esc(money(novoDisp))}</strong>${novoDisp < 0 ? ' (abaixo do valor em aberto)' : ''}`
    } else {
      el.textContent = 'Informe um valor maior que zero.'
    }
  }

  async function submeterAjustarLimite() {
    const vm = V()
    const c = st.alCartao
    if (!c || !vm) return
    const novo = parseFloat(document.getElementById('ctm-al-valor')?.value || '0')
    if (!(novo >= 0.01)) { vm.toast('Informe um limite total de pelo menos R$ 0,01.', 'error'); return }
    const btn = document.getElementById('ctm-al-submit')
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...' }
    try {
      const r = await vm.api('PATCH', `cartoes/${Number(c.id)}/limite`, { limite_total: novo })
      vm.toast(r?.message || 'Limite atualizado!', 'success')
      vm.closeModal()
      recarregarTelaCartoes()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao atualizar limite.'), 'error')
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-check"></i> Salvar limite' }
    }
  }

  // ── Auxiliar B: Contestar Lançamento ────────────────────────────────────────
  function contestar(cartaoIdOuChargeId, itemOuDesc, valorOpcional) {
    const vm = V()
    if (!vm) return
    let cid, chargeId, desc, val
    if (itemOuDesc && typeof itemOuDesc === 'object') {
      cid = Number(cartaoIdOuChargeId || T()?._sel)
      chargeId = Number(itemOuDesc.id)
      desc = String(itemOuDesc.descricao || 'Lançamento')
      val = Number(itemOuDesc.valor || 0)
    } else {
      // Compatibilidade com assinatura legada VM._contestarCharge(chargeId, desc, valor)
      cid = Number(vm._faturaState?.cartaoId || T()?._sel)
      chargeId = Number(cartaoIdOuChargeId)
      desc = String(itemOuDesc || 'Lançamento')
      val = Number(valorOpcional || 0)
    }
    if (!cid || !chargeId) return
    st.coCartaoId = cid
    st.coChargeId = chargeId

    vm.showModal(`<div class="ct-form">
      <div class="ct-form__head">
        <span class="ct-form__ico"><i class="fas fa-flag"></i></span>
        <div>
          <strong>Contestar lançamento</strong>
          <small>Registre a contestação para acompanhar a disputa.</small>
        </div>
      </div>

      <div class="ds-card" style="padding:10px 12px;margin-bottom:12px">
        <strong>${esc(desc)}</strong>
        <div class="ds-micro" style="color:var(--terminal-neg);margin-top:2px">${esc(money(val))}</div>
      </div>

      <form id="ctm-co-form" data-ctm-form="contestar" style="display:flex;flex-direction:column;gap:12px">
        <div>
          ${labelHtml('Motivo da contestação *')}
          <select id="ct-motivo-sel" class="form-select" data-action-change="ctm-co-motivo">
            <option value="">Selecione...</option>
            <option value="Compra não reconhecida">Compra não reconhecida</option>
            <option value="Valor incorreto cobrado">Valor incorreto cobrado</option>
            <option value="Serviço não prestado">Serviço não prestado</option>
            <option value="Produto não recebido">Produto não recebido</option>
            <option value="Compra duplicada">Compra duplicada</option>
            <option value="Fraude ou golpe">Fraude ou golpe</option>
            <option value="outro">Outro motivo...</option>
          </select>
        </div>
        <div>
          ${labelHtml('Descreva o problema *')}
          <input type="text" id="ct-motivo-txt" class="form-input" placeholder="Detalhe o motivo (mín. 5 caracteres)..." required minlength="5">
        </div>
        <div>
          ${labelHtml('Observação adicional', '(opcional)')}
          <textarea id="ct-obs-txt" class="form-input" rows="3" placeholder="Protocolo do banco, data do contato..."></textarea>
        </div>
        <div class="ds-note ds-note--warn">
          <i class="fas fa-circle-info ds-note__ico"></i>
          <div>A contestação fica registrada aqui para acompanhamento. Lembre de abrir a disputa oficial no seu banco.</div>
        </div>
        <div class="ct-diag__acoes">
          <button type="button" class="ds-btn" data-action="vm-fechar-modal">Cancelar</button>
          <button type="submit" class="ds-btn ds-btn--primary" id="ct-btn-sub" data-action="ctm-co-submit"><i class="fas fa-flag"></i> Registrar contestação</button>
        </div>
      </form>
    </div>`, { largura: 480 })
  }

  async function submeterContestacao() {
    const vm = V()
    if (!st.coCartaoId || !st.coChargeId || !vm) return
    const motivo = document.getElementById('ct-motivo-txt')?.value?.trim() || ''
    const obs = document.getElementById('ct-obs-txt')?.value?.trim() || ''
    if (motivo.length < 5) { vm.toast('Descreva o motivo (mínimo 5 caracteres).', 'error'); return }
    const btn = document.getElementById('ct-btn-sub')
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Enviando...' }
    try {
      const r = await vm.api('POST', `cartoes/${st.coCartaoId}/contestar/${st.coChargeId}`, {
        motivo,
        observacao: obs || null,
      })
      vm.toast(r?.message || 'Contestação registrada!', 'success')
      vm.closeModal()
    } catch (e) {
      vm.toast(erro(e, 'Erro ao registrar contestação.'), 'error')
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-flag"></i> Registrar contestação' }
    }
  }

  // ── Delegação de eventos (0 handlers inline) ────────────────────────────────
  document.addEventListener('submit', (ev) => {
    const form = ev.target instanceof HTMLFormElement ? ev.target : null
    if (!form || !form.dataset.ctmForm) return
    ev.preventDefault()
    const tipo = form.dataset.ctmForm
    if (tipo === 'nova-compra') submeterNovaCompra()
    else if (tipo === 'cartao') submeterCartao()
    else if (tipo === 'compra-anterior') submeterCompraAnterior()
    else if (tipo === 'split') submeterSplit()
    else if (tipo === 'ajustar-limite') submeterAjustarLimite()
    else if (tipo === 'contestar') submeterContestacao()
  })

  window.VMDS?.onAction({
    // Nova compra
    'ctm-nc-preview': () => atualizarPreviewFaturaNC(),
    'ctm-nc-juros': () => atualizarPreviewJurosNC(),
    'ctm-nc-submit': (el, ev) => { ev?.preventDefault(); submeterNovaCompra() },
    'ctm-nc-close': () => V()?.closeModal?.(),

    // Cartão CRUD
    'ctm-card-ciclo': () => atualizarPreviaCicloCard(),
    'ctm-card-tipo': (el) => {
      const t = el.dataset.tipo === 'PJ' ? 'PJ' : 'PF'
      const inp = document.getElementById('ct-tipo')
      if (inp) inp.value = t
      document.querySelectorAll('.ct-form__tipo-b').forEach(b => b.classList.toggle('is-on', b.dataset.tipo === t))
    },
    'ctm-card-cor': (el) => {
      const c = el.dataset.cor
      if (!CORES.includes(c)) return
      const inp = document.getElementById('ct-cor')
      if (inp) inp.value = c
      document.querySelectorAll('.ct-form__cor').forEach(b => b.classList.toggle('is-on', b.dataset.cor === c))
    },
    'ctm-card-submit': (el, ev) => { ev?.preventDefault(); submeterCartao() },
    'ctm-card-close': () => V()?.closeModal?.(),

    // Gerenciar compras
    'ctm-gc-cartao': (el) => carregarComprasGC(el.value),
    'ctm-gc-editar': (el) => abrirSubmodalEditarGC(Number(el.dataset.idx)),
    'ctm-gc-salvar-edicao': () => salvarEdicaoGC(),
    'ctm-gc-tags': (el) => abrirSubmodalTagsGC(Number(el.dataset.idx)),
    'ctm-gc-toggle-tag': (el) => {
      const ativo = el.classList.toggle('is-on')
      el.setAttribute('aria-pressed', String(ativo))
    },
    'ctm-gc-salvar-tags': () => salvarTagsGC(),
    'ctm-gc-excluir': (el) => excluirGrupoGC(Number(el.dataset.idx)),
    'ctm-submodal-close': () => document.getElementById('ctm-submodal')?.remove(),

    // Compra anterior
    'ctm-ca-preview': () => atualizarPreviewCA(),
    'ctm-ca-submit': (el, ev) => { ev?.preventDefault(); submeterCompraAnterior() },
    'ctm-ca-close': () => V()?.closeModal?.(),

    // Limites por categoria
    'ctm-lc-salvar': () => salvarLimiteCategoria(),
    'ctm-lc-remover': (el) => removerLimiteCategoria(Number(el.dataset.idx)),
    'ctm-lc-close': () => V()?.closeModal?.(),

    // Split de compra
    'ctm-sp-calc': () => calcularSplitPreview(),
    'ctm-sp-submit': (el, ev) => { ev?.preventDefault(); submeterSplit() },
    'ctm-sp-close': () => V()?.closeModal?.(),

    // Ajustar limite
    'ctm-al-preview': () => atualizarPreviaLimite(),
    'ctm-al-submit': (el, ev) => { ev?.preventDefault(); submeterAjustarLimite() },

    // Contestar
    'ctm-co-motivo': (el) => {
      const txt = document.getElementById('ct-motivo-txt')
      if (txt) txt.value = el.value === 'outro' ? '' : el.value
    },
    'ctm-co-submit': (el, ev) => { ev?.preventDefault(); submeterContestacao() },
  })

  const api = {
    novaCompra,
    cartao,
    gerenciarCompras,
    compraAnterior,
    limitesCategoria,
    splitCompra,
    ajustarLimite,
    contestar,
  }
  window.VMTerminalCartoesModais = api

  // Wrappers finos compatíveis sem precisar editar app.js nem terminal-cartoes.js
  function vincularWrappers() {
    if (window.VM) {
      window.VM.modalNovaCompraCartao = (cartaoId) => api.novaCompra(cartaoId)
      window.VM.modalCartao = (cartaoOuId) => api.cartao(cartaoOuId)
      window.VM.modalGerenciarCompras = () => api.gerenciarCompras()
      window.VM.modalLancarCompraAnterior = () => api.compraAnterior()
      window.VM.modalLimitesCategoria = (cartaoId, nome) => api.limitesCategoria(cartaoId, nome)
      window.VM.modalSplitCompra = (cartaoPreId) => api.splitCompra(cartaoPreId)
      window.VM.modalAjustarLimite = (cartaoObj) => api.ajustarLimite(cartaoObj)
      window.VM._contestarCharge = (chargeId, desc, valor) => api.contestar(chargeId, desc, valor)
    }
    if (window.VMTerminalCartoes) {
      window.VMTerminalCartoes.ajustarLimite = function () {
        return api.ajustarLimite(this._fatura?.cartao)
      }
    }
  }

  vincularWrappers()
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', vincularWrappers)
  }
})()
