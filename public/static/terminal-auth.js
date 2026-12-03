(function () {
  const esc = (value) => String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#039;')

  const logo = (dark) => `
    <a class="terminal-logo" href="/" aria-label="VerdeMais — início">
      <img src="/static/verdemais-terminal-mark-${dark ? 'dark' : 'green'}.svg" alt="">
      <span>verde<span>mais</span></span>
    </a>`

  const togglePassword = (input, button) => {
    const visible = input.type === 'text'
    input.type = visible ? 'password' : 'text'
    button.innerHTML = `<i class="fas ${visible ? 'fa-eye' : 'fa-eye-slash'}" aria-hidden="true"></i>`
    button.setAttribute('aria-label', visible ? 'Mostrar senha' : 'Ocultar senha')
  }

  const authShell = ({ eyebrow, title, titleEmphasis, story, form }) => `
    <div class="terminal-auth">
      <aside class="terminal-auth__story">
        ${logo(true)}
        <img class="terminal-auth__watermark" src="/static/verdemais-terminal-mark-dark.svg" alt="">
        <div class="terminal-auth__story-copy">
          <div class="terminal-auth__eyebrow">${eyebrow}</div>
          <h1>${title}<br><em>${titleEmphasis}</em></h1>
          <p>${story}</p>
        </div>
        <div class="terminal-auth__trust">
          <span><i class="fas fa-shield-halved" aria-hidden="true"></i> Senha protegida</span>
          <span>·</span>
          <span>Verificação por OTP</span>
        </div>
      </aside>
      <main class="terminal-auth__form-side">
        <div class="terminal-auth__form">
          <div class="terminal-auth__mobile-logo">${logo(false)}</div>
          ${form}
        </div>
      </main>
    </div>`

  window.VMTerminalAuth = {
    // ─── Esqueci minha senha ──────────────────────────────────────────────
    renderEsqueci(vm) {
      document.getElementById('app').innerHTML = authShell({
        eyebrow: 'Recuperar acesso',
        title: 'Acontece com',
        titleEmphasis: 'todo mundo.',
        story: 'Mandamos um link para o seu e-mail. Ele vale por 30 minutos e cria uma senha nova — seus dados continuam todos aqui.',
        form: `
          <div class="terminal-auth__eyebrow">Esqueci minha senha</div>
          <h2>Vamos criar uma nova.</h2>
          <p class="terminal-auth__sub">Informe o e-mail da sua conta.</p>
          <div id="auth-error" class="terminal-alert" role="alert" aria-live="polite"></div>
          <div id="auth-ok" class="terminal-alert terminal-alert--ok" role="status" aria-live="polite" style="display:none"></div>
          <form id="esqueci-form">
            <div class="terminal-field">
              <label class="terminal-field__label" for="esqueci-email">E-mail</label>
              <div class="terminal-field__input">
                <i class="fas fa-envelope" aria-hidden="true"></i>
                <input type="email" id="esqueci-email" autocomplete="email" placeholder="seu@email.com" required>
              </div>
            </div>
            <button class="terminal-btn terminal-btn--primary terminal-btn--large terminal-auth__submit" type="submit" id="esqueci-btn">Enviar link <i class="fas fa-arrow-right" aria-hidden="true"></i></button>
          </form>
          <div class="terminal-auth__switch">Lembrou? <a href="/login">Entrar</a></div>`
      })
      const form = document.getElementById('esqueci-form')
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault()
        const btn = document.getElementById('esqueci-btn'), err = document.getElementById('auth-error'), ok = document.getElementById('auth-ok')
        btn.disabled = true; err.style.display = 'none'
        try {
          const r = await axios.post('/api/auth/esqueci-senha', { email: document.getElementById('esqueci-email').value.trim() })
          ok.textContent = r.data.message; ok.style.display = 'block'; form.style.display = 'none'
        } catch (e) {
          err.textContent = e.response?.data?.error || 'Não foi possível enviar agora. Tente de novo.'
          err.style.display = 'block'; btn.disabled = false
        }
      })
    },

    renderRedefinir(vm) {
      const token = new URLSearchParams(location.search).get('token') || ''
      document.getElementById('app').innerHTML = authShell({
        eyebrow: 'Nova senha',
        title: 'Quase lá,',
        titleEmphasis: 'plantador.',
        story: 'Escolha uma senha nova com pelo menos 8 caracteres. Por segurança, todos os aparelhos conectados saem da conta.',
        form: `
          <div class="terminal-auth__eyebrow">Criar nova senha</div>
          <h2>Defina sua nova senha.</h2>
          <div id="auth-error" class="terminal-alert" role="alert" aria-live="polite"></div>
          <form id="redef-form">
            <div class="terminal-field">
              <label class="terminal-field__label" for="redef-senha">Nova senha</label>
              <div class="terminal-field__input">
                <i class="fas fa-lock" aria-hidden="true"></i>
                <input type="password" id="redef-senha" autocomplete="new-password" minlength="8" placeholder="Mínimo de 8 caracteres" required>
              </div>
            </div>
            <div class="terminal-field">
              <label class="terminal-field__label" for="redef-senha2">Repita a senha</label>
              <div class="terminal-field__input">
                <i class="fas fa-lock" aria-hidden="true"></i>
                <input type="password" id="redef-senha2" autocomplete="new-password" minlength="8" required>
              </div>
            </div>
            <button class="terminal-btn terminal-btn--primary terminal-btn--large terminal-auth__submit" type="submit" id="redef-btn">Salvar nova senha <i class="fas fa-arrow-right" aria-hidden="true"></i></button>
          </form>
          <div class="terminal-auth__switch"><a href="/esqueci-senha">Pedir outro link</a></div>`
      })
      const err = document.getElementById('auth-error')
      if (!token) { err.textContent = 'Link incompleto. Abra o link do e-mail de novo ou peça outro.'; err.style.display = 'block' }
      document.getElementById('redef-form').addEventListener('submit', async (ev) => {
        ev.preventDefault()
        const a = document.getElementById('redef-senha').value, b = document.getElementById('redef-senha2').value
        err.style.display = 'none'
        if (a !== b) { err.textContent = 'As duas senhas não são iguais.'; err.style.display = 'block'; return }
        const btn = document.getElementById('redef-btn'); btn.disabled = true
        try {
          const r = await axios.post('/api/auth/redefinir-senha', { token, nova_senha: a })
          localStorage.removeItem('vm_token'); localStorage.removeItem('vm_user')
          vm.toast(r.data.message, 'success')
          setTimeout(() => { window.location.href = '/login' }, 1200)
        } catch (e) {
          err.textContent = e.response?.data?.error || 'Não foi possível salvar. Tente de novo.'
          err.style.display = 'block'; btn.disabled = false
        }
      })
    },

    renderLogin(vm) {
      document.getElementById('app').innerHTML = authShell({
        eyebrow: 'Você chegou',
        title: 'Bem-vindo,',
        titleEmphasis: 'plantador.',
        story: 'Seu painel continua esperando por você. Volte para acompanhar escolhas, metas e conquistas com mais clareza.',
        form: `
          <div class="terminal-auth__eyebrow">Entrar na sua conta</div>
          <h2>Bom te ver de novo.</h2>
          <p class="terminal-auth__sub">Acesse seu painel para continuar de onde parou.</p>
          <div id="auth-error" class="terminal-alert" role="alert" aria-live="polite"></div>
          <form id="login-form">
            <div class="terminal-field">
              <label class="terminal-field__label" for="login-email">E-mail</label>
              <div class="terminal-field__input">
                <i class="fas fa-envelope" aria-hidden="true"></i>
                <input type="email" id="login-email" autocomplete="email" placeholder="seu@email.com" required>
              </div>
            </div>
            <div class="terminal-field">
              <label class="terminal-field__label" for="login-senha">Senha</label>
              <div class="terminal-field__input">
                <i class="fas fa-lock" aria-hidden="true"></i>
                <input type="password" id="login-senha" autocomplete="current-password" placeholder="Sua senha" required>
                <button class="terminal-field__action" type="button" id="login-eye" aria-label="Mostrar senha"><i class="fas fa-eye" aria-hidden="true"></i></button>
              </div>
            </div>
            <button class="terminal-btn terminal-btn--primary terminal-btn--large terminal-auth__submit" type="submit" id="login-btn">Entrar <i class="fas fa-arrow-right" aria-hidden="true"></i></button>
          </form>
          <div class="terminal-auth__switch"><a href="/esqueci-senha">Esqueci minha senha</a></div>
          <div class="terminal-auth__switch">Novo por aqui? <a href="/cadastro">Criar conta grátis</a></div>
          <div class="terminal-auth__meta">Acesso protegido por limite de tentativas e sessão autenticada.</div>
          <a class="terminal-back" href="/"><i class="fas fa-arrow-left" aria-hidden="true"></i> Voltar ao site</a>`
      })

      const password = document.getElementById('login-senha')
      const eye = document.getElementById('login-eye')
      eye.addEventListener('click', () => togglePassword(password, eye))

      document.getElementById('login-form').addEventListener('submit', async (event) => {
        event.preventDefault()
        const button = document.getElementById('login-btn')
        const error = document.getElementById('auth-error')
        button.disabled = true
        button.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Entrando...'
        error.style.display = 'none'

        try {
          const response = await axios.post('/api/auth/login', {
            email: document.getElementById('login-email').value.trim(),
            senha: password.value
          })
          localStorage.setItem('vm_token', 'cookie')
          localStorage.setItem('vm_user', JSON.stringify(response.data.user))
          localStorage.setItem('vm_login_at', Date.now().toString())
          window.location.href = '/app'
        } catch (requestError) {
          error.textContent = requestError.response?.data?.error || 'E-mail ou senha inválidos. Tente novamente.'
          error.style.display = 'block'
          button.disabled = false
          button.innerHTML = 'Entrar <i class="fas fa-arrow-right" aria-hidden="true"></i>'
          error.focus?.()
        }
      })
    },

    renderCadastro(vm) {
      document.getElementById('app').innerHTML = authShell({
        eyebrow: 'Comece agora',
        title: 'Plante hoje,',
        titleEmphasis: 'colha amanhã.',
        story: 'Crie uma visão completa do seu dinheiro e transforme pequenos hábitos em decisões que sustentam seus planos.',
        form: `
          <div class="terminal-auth__eyebrow">Criar sua conta</div>
          <h2>Seu primeiro passo é grátis.</h2>
          <p class="terminal-auth__sub">Leva menos de 2 minutos e não pede cartão de crédito.</p>
          <div id="auth-error" class="terminal-alert" role="alert" aria-live="polite"></div>
          <form id="cadastro-form">
            <div class="terminal-field">
              <label class="terminal-field__label" for="cad-nome">Nome completo</label>
              <div class="terminal-field__input">
                <i class="fas fa-user" aria-hidden="true"></i>
                <input type="text" id="cad-nome" autocomplete="name" placeholder="Seu nome completo" minlength="3" required>
              </div>
              <div id="nome-feedback" class="terminal-field__feedback" aria-live="polite"></div>
            </div>
            <div class="terminal-field">
              <label class="terminal-field__label" for="cad-email">E-mail</label>
              <div class="terminal-field__input">
                <i class="fas fa-envelope" aria-hidden="true"></i>
                <input type="email" id="cad-email" autocomplete="email" placeholder="seu@email.com" required>
                <span class="terminal-field__action" id="email-icon" aria-hidden="true"></span>
              </div>
              <div id="email-feedback" class="terminal-field__feedback" aria-live="polite"></div>
            </div>
            <div class="terminal-field">
              <label class="terminal-field__label" for="cad-senha">Senha</label>
              <div class="terminal-field__input">
                <i class="fas fa-lock" aria-hidden="true"></i>
                <input type="password" id="cad-senha" autocomplete="new-password" placeholder="Mínimo de 8 caracteres" minlength="8" required>
                <button class="terminal-field__action" type="button" id="cad-eye" aria-label="Mostrar senha"><i class="fas fa-eye" aria-hidden="true"></i></button>
              </div>
              <div id="senha-strength" class="terminal-strength">
                <div class="terminal-strength__bars" id="strength-bars"><span></span><span></span><span></span><span></span></div>
                <div class="terminal-strength__meta"><span id="strength-label"></span><div id="strength-criteria" class="terminal-strength__criteria"></div></div>
              </div>
            </div>
            <label class="terminal-consent" for="cad-termos">
              <input type="checkbox" id="cad-termos" required>
              <span>Li e concordo com as condições de uso e com o tratamento dos dados necessário para operar minha conta.</span>
            </label>
            <button class="terminal-btn terminal-btn--primary terminal-btn--large terminal-auth__submit" type="submit" id="cad-btn" disabled>Criar conta grátis <i class="fas fa-arrow-right" aria-hidden="true"></i></button>
          </form>
          <div class="terminal-auth__switch">Já tem conta? <a href="/login">Entrar agora</a></div>
          <div class="terminal-auth__meta">Depois do cadastro, você confirma seu e-mail com um código de 6 dígitos.</div>
          <a class="terminal-back" href="/"><i class="fas fa-arrow-left" aria-hidden="true"></i> Voltar ao site</a>`
      })

      const name = document.getElementById('cad-nome')
      const email = document.getElementById('cad-email')
      const password = document.getElementById('cad-senha')
      const consent = document.getElementById('cad-termos')
      const button = document.getElementById('cad-btn')
      const eye = document.getElementById('cad-eye')
      let emailTimer = null
      let emailRequest = 0

      const setFeedback = (element, message, color) => {
        element.textContent = message
        element.style.color = color
      }

      const canSubmit = () => {
        const valid = name.value.trim().length >= 3 && email.dataset.valid === '1' && Number(password.dataset.score || 0) >= 2 && consent.checked
        button.disabled = !valid
      }

      name.addEventListener('input', () => {
        const valid = name.value.trim().length >= 3
        name.style.borderColor = name.value ? (valid ? '#3DDC84' : '#FF6B6B') : ''
        setFeedback(document.getElementById('nome-feedback'), name.value ? (valid ? 'Nome válido' : 'Use pelo menos 3 caracteres') : '', valid ? '#3DDC84' : '#FF6B6B')
        canSubmit()
      })

      email.addEventListener('input', () => {
        clearTimeout(emailTimer)
        const value = email.value.trim()
        const feedback = document.getElementById('email-feedback')
        const icon = document.getElementById('email-icon')
        email.dataset.valid = '0'
        icon.innerHTML = ''
        if (!value) { setFeedback(feedback, '', ''); canSubmit(); return }
        if (!email.checkValidity()) { setFeedback(feedback, 'Informe um e-mail válido', '#FF6B6B'); canSubmit(); return }
        setFeedback(feedback, 'Verificando disponibilidade...', '#7A8B80')
        icon.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'
        const requestId = ++emailRequest
        emailTimer = setTimeout(async () => {
          try {
            const response = await axios.get(`/api/auth/check-email?email=${encodeURIComponent(value)}`)
            if (requestId !== emailRequest) return
            email.dataset.valid = response.data.valid ? '1' : '0'
            email.style.borderColor = response.data.valid ? '#3DDC84' : '#FF6B6B'
            icon.innerHTML = `<i class="fas ${response.data.valid ? 'fa-check' : 'fa-xmark'}"></i>`
            icon.style.color = response.data.valid ? '#3DDC84' : '#FF6B6B'
            setFeedback(feedback, response.data.valid ? response.data.message : response.data.error, response.data.valid ? '#3DDC84' : '#FF6B6B')
          } catch (requestError) {
            if (requestId !== emailRequest) return
            email.dataset.valid = '0'
            icon.innerHTML = '<i class="fas fa-xmark"></i>'
            icon.style.color = '#FF6B6B'
            setFeedback(feedback, 'Não foi possível validar agora. Tente novamente.', '#FF6B6B')
          }
          canSubmit()
        }, 500)
        canSubmit()
      })

      password.addEventListener('input', () => {
        const value = password.value
        const strength = document.getElementById('senha-strength')
        const bars = [...document.querySelectorAll('#strength-bars span')]
        const checks = [
          { ok: value.length >= 8, label: '8+ caracteres' },
          { ok: /[A-Z]/.test(value), label: 'maiúscula' },
          { ok: /[0-9]/.test(value), label: 'número' },
          { ok: /[^A-Za-z0-9]/.test(value), label: 'especial' }
        ]
        const score = checks.filter(item => item.ok).length
        const labels = ['Muito fraca', 'Fraca', 'Média', 'Forte', 'Muito forte']
        const colors = ['#FF6B6B', '#FF6B6B', '#F2C94C', '#3DDC84', '#3DDC84']
        password.dataset.score = String(score)
        strength.style.display = value ? 'block' : 'none'
        bars.forEach((bar, index) => { bar.style.background = index < score ? colors[score] : '#1E2A22' })
        setFeedback(document.getElementById('strength-label'), labels[score], colors[score])
        document.getElementById('strength-criteria').innerHTML = checks.map(item => `<span style="color:${item.ok ? '#3DDC84' : '#7A8B80'}">${item.ok ? '✓' : '·'} ${item.label}</span>`).join('')
        canSubmit()
      })

      eye.addEventListener('click', () => togglePassword(password, eye))
      consent.addEventListener('change', canSubmit)

      document.getElementById('cadastro-form').addEventListener('submit', async (event) => {
        event.preventDefault()
        if (button.disabled) return
        const error = document.getElementById('auth-error')
        button.disabled = true
        button.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Criando conta...'
        error.style.display = 'none'

        try {
          const response = await axios.post('/api/auth/register', {
            nome: name.value.trim(),
            email: email.value.trim(),
            senha: password.value
          })
          localStorage.setItem('vm_token', 'cookie')
          localStorage.setItem('vm_user', JSON.stringify(response.data.user))
          localStorage.setItem('vm_pending_email', email.value.trim())
          window.location.href = '/verificar-email'
        } catch (requestError) {
          error.textContent = requestError.response?.data?.error || 'Erro ao criar conta. Tente novamente.'
          error.style.display = 'block'
          button.innerHTML = 'Criar conta grátis <i class="fas fa-arrow-right" aria-hidden="true"></i>'
          canSubmit()
          error.focus?.()
        }
      })
    },

    renderOTP(vm) {
      const email = localStorage.getItem('vm_pending_email') || ''
      if (!email) { window.location.href = '/cadastro'; return }

      document.getElementById('app').innerHTML = authShell({
        eyebrow: 'Confirme sua identidade',
        title: 'Só falta',
        titleEmphasis: 'uma semente.',
        story: 'Use o código enviado por e-mail para proteger sua conta e seguir para a personalização do VerdeMais.',
        form: `
          <div class="terminal-auth__eyebrow">Verificação por código</div>
          <h2>Confira seu e-mail.</h2>
          <p class="terminal-auth__sub">Enviamos 6 dígitos para <strong class="terminal-auth__email">${esc(email)}</strong>.</p>
          <div id="otp-alert" class="terminal-alert" role="alert" aria-live="polite"></div>
          <div class="terminal-otp" id="otp-inputs" aria-label="Código de verificação">
            ${[0, 1, 2, 3, 4, 5].map(index => `<input type="text" inputmode="numeric" maxlength="1" id="otp-${index}" autocomplete="${index === 0 ? 'one-time-code' : 'off'}" aria-label="Dígito ${index + 1}">`).join('')}
          </div>
          <button class="terminal-btn terminal-btn--primary terminal-btn--large terminal-auth__submit" id="otp-btn" onclick="VM.submitOTP()" style="opacity:.55" type="button">
            <span id="otp-btn-text">Verificar código</span> <i class="fas fa-arrow-right" aria-hidden="true"></i>
          </button>
          <div class="terminal-otp__resend">
            <span>Não recebeu?</span>
            <button id="resend-btn" onclick="VM.resendOTP()" disabled>Reenviar em <span id="resend-countdown">60</span>s</button>
          </div>
          <div class="terminal-otp__expiry"><i class="far fa-clock"></i> Código válido por <span id="otp-expiry">10:00</span></div>
          <div class="terminal-auth__switch"><a href="/cadastro"><i class="fas fa-arrow-left"></i> Usar outro e-mail</a></div>`
      })

      const inputs = Array.from({ length: 6 }, (_, index) => document.getElementById(`otp-${index}`))
      const update = () => {
        const complete = inputs.every(input => input.value.length === 1)
        const button = document.getElementById('otp-btn')
        if (button) button.style.opacity = complete ? '1' : '.55'
      }

      inputs[0].addEventListener('paste', (event) => {
        event.preventDefault()
        const value = (event.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '').slice(0, 6)
        value.split('').forEach((digit, index) => { if (inputs[index]) inputs[index].value = digit })
        inputs[Math.min(value.length, 6) - 1]?.focus()
        update()
      })

      inputs.forEach((input, index) => {
        input.addEventListener('input', () => {
          input.value = input.value.replace(/\D/g, '').slice(-1)
          if (input.value && index < 5) inputs[index + 1].focus()
          update()
        })
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Backspace' && !input.value && index > 0) {
            inputs[index - 1].value = ''
            inputs[index - 1].focus()
            update()
          }
          if (event.key === 'ArrowLeft' && index > 0) inputs[index - 1].focus()
          if (event.key === 'ArrowRight' && index < 5) inputs[index + 1].focus()
          if (event.key === 'Enter') vm.submitOTP()
        })
      })
      inputs[0].focus()

      clearInterval(vm._otpResendTimer)
      clearInterval(vm._otpExpiryTimer)
      let resendSeconds = 60
      vm._otpResendTimer = setInterval(() => {
        resendSeconds -= 1
        const countdown = document.getElementById('resend-countdown')
        const button = document.getElementById('resend-btn')
        if (countdown) countdown.textContent = String(Math.max(0, resendSeconds))
        if (resendSeconds <= 0) {
          clearInterval(vm._otpResendTimer)
          if (button) { button.disabled = false; button.textContent = 'Reenviar código' }
        }
      }, 1000)

      let expirySeconds = 600
      vm._otpExpiryTimer = setInterval(() => {
        expirySeconds -= 1
        const expiry = document.getElementById('otp-expiry')
        if (expiry) {
          const minutes = String(Math.floor(Math.max(0, expirySeconds) / 60)).padStart(2, '0')
          const seconds = String(Math.max(0, expirySeconds) % 60).padStart(2, '0')
          expiry.textContent = `${minutes}:${seconds}`
          if (expirySeconds <= 60) expiry.style.color = '#FF6B6B'
        }
        if (expirySeconds <= 0) {
          clearInterval(vm._otpExpiryTimer)
          vm._showOTPAlert('Código expirado. Solicite um novo.', 'error')
        }
      }, 1000)
    }
  }
})()
