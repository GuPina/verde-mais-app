/**
 * VerdeMais — testes automatizados de regressão de segurança
 * ============================================================================
 * Cobre duas camadas:
 *   1) Controles permanentes de `seguranca.ts`, `protecao.ts` e `routes/admin.ts`
 *      (sempre ativos em `npm test`).
 *   2) Gate de regressão da Frente 1 (`QA_FRENTE1=1 npm test`), pronto para
 *      validar as correções de XSS no `/admin`, rate limit / IP confiável,
 *      cookie `Secure` atrás de proxy e validação SSL do Postgres antes do merge.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { Hono } from 'hono'

import { comparaSegura, emitirToken, validarToken, ipDoCliente } from '../src/lib/seguranca'
import { CSP, cabecalhosSeguranca, Limitador, limiteGeral } from '../src/lib/protecao'
import adminRoutes from '../src/routes/admin'

const VALIDAR_FRENTE1 = process.env.QA_FRENTE1 === '1'
const MOTIVO_SKIP_F1 = 'Ative com QA_FRENTE1=1 ao validar o PR fix/frente1-seguranca-e-admin'

function criarContextoHonoFalso(headers: Record<string, string> = {}) {
  const norm = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  const outHeaders = new Map<string, string>()
  let jsonResp: { body: any; status: number; headers?: Record<string, string> } | null = null
  const c = {
    req: {
      header: (nome: string) => norm.get(nome.toLowerCase()),
    },
    header: (nome: string, valor: string) => { outHeaders.set(nome, valor) },
    json: (body: any, status = 200, extraHeaders?: Record<string, string>) => {
      jsonResp = { body, status, headers: extraHeaders }
      return jsonResp
    },
    _outHeaders: outHeaders,
    _jsonResp: () => jsonResp,
  }
  return c
}

function criarDbAdminFalso() {
  const tentativas: Array<{ chave: string; sucesso: number }> = []
  return {
    prepare(sql: string) {
      return {
        bind(...args: any[]) {
          return {
            async first() {
              if (/FROM\s+tentativas_login/i.test(sql)) {
                const chave = String(args[0] ?? '')
                const n = tentativas.filter(t => t.chave === chave && t.sucesso === 0).length
                return { n, total: n, count: n }
              }
              return { total: 0, n: 0 }
            },
            async all() { return { results: [] } },
            async run() {
              if (/INSERT\s+INTO\s+tentativas_login/i.test(sql)) {
                tentativas.push({ chave: String(args[0] ?? ''), sucesso: Number(args[1] ?? 0) })
              } else if (/DELETE\s+FROM\s+tentativas_login/i.test(sql)) {
                const chave = String(args[0] ?? '')
                for (let i = tentativas.length - 1; i >= 0; i--) {
                  if (tentativas[i].chave === chave) tentativas.splice(i, 1)
                }
              }
              return { success: true }
            },
          }
        },
        async first() { return { total: 0, n: 0 } },
        async all() { return { results: [] } },
        async run() { return { success: true } },
      }
    },
  }
}

function montarAppAdmin() {
  const app = new Hono<{ Bindings: { DB: any; ADMIN_PASSWORD?: string } }>()
  app.route('/admin', adminRoutes as any)
  return app
}

// ─── 1. Utilitários criptográficos e tokens (`src/lib/seguranca.ts`) ─────────

test('comparaSegura: compara exatamente sem aceitar prefixos, comprimentos distintos ou alterações', () => {
  assert.equal(comparaSegura('segredo-forte-123', 'segredo-forte-123'), true)
  assert.equal(comparaSegura('', ''), true)
  assert.equal(comparaSegura('segredo-forte-123', 'segredo-forte-124'), false)
  assert.equal(comparaSegura('segredo-forte-123', 'Segredo-forte-123'), false)
  assert.equal(comparaSegura('segredo', 'segredo-maior'), false)
  assert.equal(comparaSegura('segredo-maior', 'segredo'), false)
  assert.equal(comparaSegura('ação-ç', 'ação-ç'), true)
  assert.equal(comparaSegura('ação-ç', 'acao-c'), false)
})

test('emitirToken e validarToken: aceita token íntegro e recusa expirado, adulterado ou com segredo errado', async () => {
  const segredo = 'chave-teste-hmac-verdemais'
  const token = await emitirToken(segredo, 'admin', 300)

  assert.equal(token.split('.').length, 3)
  assert.ok(!token.includes(segredo), 'token nunca deve conter o segredo em texto claro')
  assert.equal(await validarToken(segredo, token), 'admin')

  // Segredo incorreto
  assert.equal(await validarToken('outro-segredo', token), null)

  // Sujeito adulterado
  const [, expira, sig] = token.split('.')
  assert.equal(await validarToken(segredo, `superadmin.${expira}.${sig}`), null)

  // Assinatura adulterada
  const sigAlterada = (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1)
  assert.equal(await validarToken(segredo, `admin.${expira}.${sigAlterada}`), null)

  // Formatos inválidos
  for (const invalido of ['', 'abc', 'a.b', 'a.b.c.d', 'admin.nao-numero.' + sig]) {
    assert.equal(await validarToken(segredo, invalido), null, invalido)
  }

  // Expirado
  const expirado = await emitirToken(segredo, 'admin', -5)
  assert.equal(await validarToken(segredo, expirado), null)
})

test('ipDoCliente: extrai IP único e usa fallback seguro sem cabeçalhos', () => {
  assert.equal(ipDoCliente(criarContextoHonoFalso({})), 'desconhecido')
  assert.equal(ipDoCliente(criarContextoHonoFalso({ 'X-Forwarded-For': '198.51.100.7' })), '198.51.100.7')
  assert.equal(ipDoCliente(criarContextoHonoFalso({ 'X-Real-IP': '203.0.113.42' })), '203.0.113.42')
})

// ─── 2. Cabeçalhos de segurança e CSP (`src/lib/protecao.ts`) ────────────────

test('CSP: trava origens externas, iframe, object e base-uri', () => {
  assert.match(CSP, /default-src 'self'/)
  assert.match(CSP, /connect-src 'self'/)
  assert.match(CSP, /frame-ancestors 'none'/)
  assert.match(CSP, /base-uri 'self'/)
  assert.match(CSP, /form-action 'self'/)
  assert.match(CSP, /object-src 'none'/)
  assert.doesNotMatch(CSP, /https?:\/\//i, 'CSP não deve liberar domínios externos')
  assert.doesNotMatch(CSP, /\*/, 'CSP não deve usar wildcard *')
})

test('cabecalhosSeguranca: aplica todos os cabeçalhos obrigatórios e só envia HSTS em HTTPS', () => {
  const cHttp = criarContextoHonoFalso()
  cabecalhosSeguranca(cHttp, false)
  assert.equal(cHttp._outHeaders.get('Content-Security-Policy'), CSP)
  assert.equal(cHttp._outHeaders.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(cHttp._outHeaders.get('X-Frame-Options'), 'DENY')
  assert.equal(cHttp._outHeaders.get('Referrer-Policy'), 'strict-origin-when-cross-origin')
  assert.equal(cHttp._outHeaders.get('Cross-Origin-Opener-Policy'), 'same-origin')
  assert.match(cHttp._outHeaders.get('Permissions-Policy') || '', /camera=\(\)/)
  assert.equal(cHttp._outHeaders.get('Strict-Transport-Security'), undefined)

  const cHttps = criarContextoHonoFalso()
  cabecalhosSeguranca(cHttps, true)
  assert.equal(cHttps._outHeaders.get('Strict-Transport-Security'), 'max-age=31536000; includeSubDomains')
})

// ─── 3. Rate limiting (`Limitador` e `limiteGeral`) ──────────────────────────

test('Limitador: bloqueia exatamente acima do limite, isola por chave e libera ao fim da janela', () => {
  const lim = new Limitador(3, 10_000)
  const t0 = 1_000_000

  assert.equal(lim.consumir('ip-a', t0).ok, true)
  assert.equal(lim.consumir('ip-a', t0 + 100).ok, true)
  assert.equal(lim.consumir('ip-a', t0 + 200).ok, true)

  const bloqueado = lim.consumir('ip-a', t0 + 300)
  assert.equal(bloqueado.ok, false)
  assert.ok(bloqueado.espera >= 1 && bloqueado.espera <= 10)

  // Outro IP não é afetado
  assert.equal(lim.consumir('ip-b', t0 + 300).ok, true)

  // Após expirar a janela, volta a permitir
  assert.equal(lim.consumir('ip-a', t0 + 10_000).ok, true)
})

test('limiteGeral: devolve 429 com Retry-After ao exceder 600 chamadas do mesmo IP', async () => {
  const ipUnico = `198.51.100.${Math.floor(10 + Math.random() * 200)}`
  let chamadasNext = 0
  for (let i = 0; i < 600; i++) {
    const c = criarContextoHonoFalso({ 'X-Forwarded-For': ipUnico })
    await limiteGeral(c, async () => { chamadasNext++ })
    assert.equal(c._jsonResp(), null)
  }
  assert.equal(chamadasNext, 600)

  const cEstouro = criarContextoHonoFalso({ 'X-Forwarded-For': ipUnico })
  let rodouNext = false
  await limiteGeral(cEstouro, async () => { rodouNext = true })
  assert.equal(rodouNext, false)
  const resp = cEstouro._jsonResp()
  assert.ok(resp, 'deve responder JSON 429')
  assert.equal(resp!.status, 429)
  assert.ok(Number(resp!.headers?.['Retry-After']) >= 1)
})

// ─── 4. Autenticação e blindagem base do `/admin` (`src/routes/admin.ts`) ────

test('/admin: fail-closed (503) quando ADMIN_PASSWORD não está configurada', async () => {
  const app = montarAppAdmin()
  const env = { DB: criarDbAdminFalso() }

  const rApi = await app.fetch(new Request('http://localhost/admin/api/stats'), env)
  assert.equal(rApi.status, 503)

  const rHtml = await app.fetch(new Request('http://localhost/admin'), env)
  assert.equal(rHtml.status, 503)
})

test('/admin: bloqueia sem credencial, recusa token na query string e autentica apenas por cookie HMAC', async () => {
  const app = montarAppAdmin()
  const senhaAdmin = 'SenhaSuperForte#2026'
  const env = { DB: criarDbAdminFalso(), ADMIN_PASSWORD: senhaAdmin }

  // Sem credencial
  const rApi401 = await app.fetch(new Request('http://localhost/admin/api/stats'), env)
  assert.equal(rApi401.status, 401)

  const rRedirect = await app.fetch(new Request('http://localhost/admin'), env)
  assert.equal(rRedirect.status, 302)
  assert.equal(rRedirect.headers.get('location'), '/admin/login')

  // Token em query string nunca deve autenticar
  const tokenValido = await emitirToken(senhaAdmin, 'admin', 3600)
  const rQuery = await app.fetch(
    new Request(`http://localhost/admin/api/stats?token=${encodeURIComponent(tokenValido)}`),
    env,
  )
  assert.equal(rQuery.status, 401)

  // Senha errada não emite cookie
  const formErrado = new URLSearchParams({ senha: 'errada' })
  const rErrado = await app.fetch(new Request('http://localhost/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '203.0.113.10' },
    body: formErrado.toString(),
  }), env)
  assert.equal(rErrado.headers.get('set-cookie'), null)

  // Senha certa emite cookie HttpOnly + SameSite=Strict sem vazar a senha em claro
  const formCerto = new URLSearchParams({ senha: senhaAdmin })
  const rCerto = await app.fetch(new Request('http://localhost/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '203.0.113.11' },
    body: formCerto.toString(),
  }), env)
  assert.equal(rCerto.status, 302)
  const cookie = rCerto.headers.get('set-cookie') || ''
  assert.match(cookie, /admin_token=/)
  assert.match(cookie, /HttpOnly/i)
  assert.match(cookie, /SameSite=Strict/i)
  assert.ok(!cookie.includes(senhaAdmin), 'cookie não pode conter a senha em texto puro')

  // Cookie emitido autentica o painel
  const parCookie = cookie.split(';')[0]
  const rPainel = await app.fetch(new Request('http://localhost/admin', {
    headers: { Cookie: parCookie },
  }), env)
  assert.equal(rPainel.status, 200)
})

// ─── 5. Gate de regressão da Frente 1 (`QA_FRENTE1=1 npm test`) ──────────────
//
// Estes testes validam as correções específicas da branch `fix/frente1-seguranca-e-admin`
// (XSS no `/admin`, bypass de IP no rate limit, flag Secure atrás de proxy,
// rate limit no `/admin/login` e validação SSL do Postgres).

function escaparHtmlMinimo(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function criarElementoFake(tag = 'div') {
  let _html = ''
  const children: any[] = []
  const attrs = new Map<string, string>()
  const el: any = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    style: { cssText: '' },
    children,
    dataset: {},
    setAttribute(k: string, v: string) { attrs.set(k, String(v)) },
    getAttribute(k: string) { return attrs.get(k) ?? null },
    addEventListener() {},
    remove() {},
    appendChild(child: any) { children.push(child); return child },
    querySelectorAll() { return [] },
    querySelector() { return null },
    get innerHTML() {
      if (_html) return _html
      return children.map(c => (typeof c === 'string' ? c : c.outerHTML)).join('')
    },
    set innerHTML(v: string) { _html = String(v); children.length = 0 },
    get textContent() { return _html },
    set textContent(v: string) { _html = escaparHtmlMinimo(String(v)); children.length = 0 },
    get outerHTML() {
      const attrsStr = Array.from(attrs.entries())
        .map(([k, v]) => ` ${k}="${escaparHtmlMinimo(v)}"`).join('')
      return `<${tag}${attrsStr}>${this.innerHTML}</${tag}>`
    },
  }
  return el
}

function carregarAdminJsEmSandbox() {
  const caminho = path.resolve(process.cwd(), 'public/static/admin.js')
  const codigo = fs.readFileSync(caminho, 'utf8')
  const elementos = new Map<string, any>()
  const bodyChildren: any[] = []

  const sandbox: any = {
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    encodeURIComponent,
    decodeURIComponent,
    JSON,
    Object,
    Array,
    String,
    Number,
    Math,
    Date,
    RegExp,
    window: { location: { href: '' } },
    document: {
      addEventListener() {},
      getElementById(id: string) {
        if (!elementos.has(id)) elementos.set(id, criarElementoFake('div'))
        return elementos.get(id)
      },
      createElement(tag: string) { return criarElementoFake(tag) },
      createTextNode(txt: string) { return escaparHtmlMinimo(txt) },
      querySelectorAll() { return [] },
      querySelector() { return null },
      body: {
        appendChild(child: any) { bodyChildren.push(child); return child },
        children: bodyChildren,
      },
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
  }

  vm.createContext(sandbox)
  vm.runInContext(codigo, sandbox, { filename: 'public/static/admin.js' })
  return { sandbox, elementos, bodyChildren }
}

function contemHandlerNaoEscapadoEmTag(html: string): boolean {
  // Inspeciona apenas tags HTML reais (<...>), ignorando texto já escapado (&lt;...&gt;).
  // Dentro de cada tag, remove valores entre aspas já fechadas para não acusar falso-positivo
  // em atributos seguros como title="&lt;img src=x onerror=alert(1)&gt;".
  const tags = html.match(/<[a-z][^>]*>/gi) || []
  for (const tag of tags) {
    const semValoresAspas = tag.replace(/"[^"]*"|'[^']*'/g, '""')
    if (/\bon(?:error|load|mouseover)\s*=/i.test(semValoresAspas)) return true
  }
  return false
}

test('[Frente 1 / XSS] admin.js: renderUsersTable e openPlanModal escapam payload HTML em nome e email',
  { skip: VALIDAR_FRENTE1 ? false : MOTIVO_SKIP_F1 }, () => {
    const { sandbox, elementos, bodyChildren } = carregarAdminJsEmSandbox()
    const payloadNome = `<img src=x onerror=alert(1)>'"><script>alert(2)</script>`
    const payloadEmail = `" onmouseover="alert(3)" <svg onload=alert(4)>@evil.test`

    sandbox.renderUsersTable([{
      id: 99,
      nome: payloadNome,
      email: payloadEmail,
      plano: 'free',
      receitas: 1,
      despesas: 2,
      investimentos: 0,
      metas: 0,
      conquistas: 0,
      data_criacao: '2026-12-16',
    }], 'all-users-body')

    const htmlTabela = String(elementos.get('all-users-body')?.innerHTML || '')
    assert.doesNotMatch(htmlTabela, /<img\b/i, 'tag <img> não escapada na tabela de usuários')
    assert.doesNotMatch(htmlTabela, /<script\b/i, 'tag <script> não escapada na tabela de usuários')
    assert.doesNotMatch(htmlTabela, /<svg\b/i, 'tag <svg> não escapada na tabela de usuários')
    assert.equal(contemHandlerNaoEscapadoEmTag(htmlTabela), false, 'handler inline (onerror/onload/onmouseover) vazou em tag HTML da tabela')
    assert.match(htmlTabela, /&lt;img\b/i, 'payload HTML deve permanecer escapado (&lt;img...) na tabela')

    if (typeof sandbox.openPlanModal === 'function') {
      sandbox.openPlanModal(99, payloadNome, 'free', 'all-users-body')
      const modal = bodyChildren[bodyChildren.length - 1]
      const htmlModal = String(modal?.innerHTML || '')
      assert.doesNotMatch(htmlModal, /<img\b/i, 'tag <img> não escapada no modal de plano')
      assert.doesNotMatch(htmlModal, /<script\b/i, 'tag <script> não escapada no modal de plano')
      assert.equal(contemHandlerNaoEscapadoEmTag(htmlModal), false, 'handler inline vazou em tag HTML no modal de plano')
      assert.match(htmlModal, /&lt;img\b/i, 'payload HTML deve permanecer escapado (&lt;img...) no modal de plano')
    }
  })

test('[Frente 1 / XSS] admin.js: formatCell escapa HTML inclusive em textos com mais de 60 caracteres',
  { skip: VALIDAR_FRENTE1 ? false : MOTIVO_SKIP_F1 }, () => {
    const { sandbox } = carregarAdminJsEmSandbox()
    const curto = sandbox.formatCell('<script>alert(1)</script>')
    assert.doesNotMatch(curto, /<script\b/i)
    assert.match(curto, /&lt;script&gt;/i)

    const longo = sandbox.formatCell('<img src=x onerror=alert(1)>' + 'A'.repeat(80))
    assert.doesNotMatch(longo, /<img\b/i, 'formatCell truncou >60 chars sem escapar HTML')
    assert.equal(contemHandlerNaoEscapadoEmTag(longo), false, 'handler onerror vazou em tag HTML no formatCell >60 chars')
    assert.match(longo, /&lt;img\b/i, 'formatCell deve preservar payload escapado (&lt;img...)')
  })

test('[Frente 1 / Rate limit] ipDoCliente: ignora CF-Connecting-IP forjado e não cai em spoof no 1º IP de X-Forwarded-For',
  { skip: VALIDAR_FRENTE1 ? false : MOTIVO_SKIP_F1 }, () => {
    const ip1 = ipDoCliente(criarContextoHonoFalso({
      'CF-Connecting-IP': '1.2.3.4',
      'X-Forwarded-For': '9.9.9.9, 198.51.100.50',
    }))
    const ip2 = ipDoCliente(criarContextoHonoFalso({
      'CF-Connecting-IP': '5.6.7.8',
      'X-Forwarded-For': '8.8.8.8, 198.51.100.50',
    }))
    assert.equal(ip1, '198.51.100.50', 'deve usar o salto confiável adicionado pelo proxy')
    assert.equal(ip2, '198.51.100.50', 'alternar CF-Connecting-IP ou 1º XFF não pode mudar o IP')
  })

test('[Frente 1 / Admin] POST /admin/login: marca cookie Secure sob X-Forwarded-Proto=https e limita força bruta (429)',
  { skip: VALIDAR_FRENTE1 ? false : MOTIVO_SKIP_F1 }, async () => {
    const app = montarAppAdmin()
    const senhaAdmin = 'SenhaSuperForte#2026'
    const env = { DB: criarDbAdminFalso(), ADMIN_PASSWORD: senhaAdmin }

    // Cookie Secure atrás de proxy HTTPS
    const rOk = await app.fetch(new Request('http://verdemais.onrender.com/admin/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-For': '198.51.100.70',
      },
      body: new URLSearchParams({ senha: senhaAdmin }).toString(),
    }), env)
    assert.equal(rOk.status, 302)
    assert.match(rOk.headers.get('set-cookie') || '', /;\s*Secure\b/i, 'cookie admin_token deve incluir Secure atrás de proxy HTTPS')

    // Força bruta em /admin/login precisa retornar 429
    let recebeu429 = false
    for (let i = 0; i < 25; i++) {
      const r = await app.fetch(new Request('http://verdemais.onrender.com/admin/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-For': '198.51.100.71',
        },
        body: new URLSearchParams({ senha: `errada-${i}` }).toString(),
      }), env)
      if (r.status === 429) { recebeu429 = true; break }
    }
    assert.equal(recebeu429, true, 'POST /admin/login deve retornar 429 após tentativas repetidas')
  })

test('[Frente 1 / SSL] d1-compat.ts e scripts/migrate.mjs: não desabilitam validação de certificado TLS',
  { skip: VALIDAR_FRENTE1 ? false : MOTIVO_SKIP_F1 }, () => {
    for (const rel of ['src/lib/d1-compat.ts', 'scripts/migrate.mjs']) {
      const conteudo = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8')
      assert.doesNotMatch(conteudo, /rejectUnauthorized\s*:\s*false/, `${rel} ainda usa rejectUnauthorized: false`)
    }
  })
