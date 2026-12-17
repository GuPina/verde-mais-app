import { ativo } from './lib/ativos'
import { CATEGORIAS, EMOJI_CATEGORIA } from './lib/categorias'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { contextStorage } from 'hono/context-storage'
import { bodyLimit } from 'hono/body-limit'
import { limiteGeral } from './lib/protecao'
import authRoutes from './routes/auth'
import receitasRoutes from './routes/receitas'
import despesasRoutes from './routes/despesas'
import metasRoutes from './routes/metas'
import investimentosRoutes from './routes/investimentos'
import dashboardRoutes from './routes/dashboard'
import cartoesRoutes from './routes/cartoes'
import financiamentosRoutes from './routes/financiamentos'
import emprestimosRoutes from './routes/emprestimos'
import lembretesRoutes from './routes/lembretes'
import conquistasRoutes from './routes/conquistas'
import iaRoutes from './routes/ia'
import diagnosticoRoutes from './routes/diagnostico'
import perfilRoutes from './routes/perfil'
import reservaRoutes from './routes/reserva'
import adminRoutes from './routes/admin'
import orcamentosRoutes from './routes/orcamentos'
import recorrenciasRoutes from './routes/recorrencias'
import projecaoRoutes from './routes/projecao'
import asaasRoutes from './routes/asaas'
import comparativoRoutes from './routes/comparativo'
import cdiRoutes from './routes/cdi'
import tagsRoutes from './routes/tags'
import relatorioRoutes from './routes/relatorio'
import alertasCartaoRoutes from './routes/alertas-cartao'
import reservasEspRoutes from './routes/reservas-especializadas'
import assinaturasFantasmaRoutes from './routes/assinaturas-fantasma'
import comprasFantasmaRoutes from './routes/compras-fantasma'
import regra503020Routes from './routes/regra-503020'
import desafio52Routes from './routes/desafio-52'
import amortizacaoRoutes from './routes/amortizacao'
import despesasCompartilhadasRoutes from './routes/despesas-compartilhadas'
import assistenteRoutes from './routes/assistente'
import chatRoutes from './routes/chat'
import importacaoRoutes from './routes/importacao'
import alertasCategoriaRoutes from './routes/alertas-categoria'
import antecipacaoRoutes from './routes/antecipacao'
import categorizacaoRoutes from './routes/categorizacao'
import organizadorRoutes from './routes/organizador'
import aportesRoutes from './routes/aportes'
import bensRoutes from './routes/bens'
import buscaRoutes from './routes/busca'
import pendenciasPassadasRoutes from './routes/pendencias-passadas'
import { terminalLandingPage } from './terminal-landing'

type Bindings = { DB: D1Database; ADMIN_PASSWORD?: string }

const app = new Hono<{ Bindings: Bindings }>()

// ── Erro não tratado: 500 mudo é 500 que ninguém conserta ────────────────────
//
// Não existia `onError`. Qualquer exceção dentro de uma rota virava um 500 com
// corpo vazio: o usuário via "Internal Server Error" no console, o log do
// servidor não dizia qual rota nem qual payload, e a única forma de investigar
// era tentar reproduzir às cegas — o que, para um erro intermitente (reinício
// de deploy, pool do banco fechando), não reproduz.
//
// Agora todo 500 sai com um código curto que aparece nos dois lados: na tela
// para o usuário citar, e no log do Render para eu procurar. O código é só
// tempo + aleatório; não carrega nada do payload, que pode ter valor, cartão
// ou descrição pessoal.
app.onError((err, c) => {
  // 401/403/404 lançados de propósito continuam sendo o que são.
  const status = (err as any)?.status
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return c.json({ error: (err as any)?.message || 'Requisição inválida.' }, status as 400)
  }

  const ref = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6)
  // O `user` só existe quando o requireAuth chegou a rodar; se a exceção veio
  // antes disso, não existe contexto nenhum — daí o try.
  let usuario: any = '-'
  try { usuario = (c as any).get('user')?.id ?? '-' } catch { /* sem contexto */ }

  console.error(
    `[500 ${ref}] ${c.req.method} ${new URL(c.req.url).pathname} user=${usuario}\n` +
    `        ${(err as any)?.name || 'Error'}: ${(err as any)?.message || String(err)}\n` +
    ((err as any)?.stack ? String((err as any).stack).split('\n').slice(1, 6).map(l => '        ' + l.trim()).join('\n') : '')
  )

  return c.json({
    error: 'Algo quebrou do nosso lado ao processar esta ação. Nada foi cobrado nem alterado por essa falha.',
    referencia: ref,
    dica: `Se acontecer de novo, me mande o código ${ref} — é por ele que o erro é encontrado no log.`,
  }, 500)
})

// Contexto da requisição acessível fora da rota (a cota da IA usa para saber
// de qual usuário é a chamada sem mudar a assinatura de cada função).
app.use('*', contextStorage())

// CORS: o app e a API estão no mesmo domínio, então nenhuma origem externa
// precisa ler as respostas. Antes era `origin: '*'`. Se um dia existir um
// cliente em outro domínio, ele entra em CORS_ORIGENS (separado por vírgula).
app.use('/api/*', cors({
  origin: (origem, c) => {
    const lista = String((c.env as any)?.CORS_ORIGENS || '').split(',').map(s => s.trim()).filter(Boolean)
    return lista.includes(origem) ? origem : null
  },
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
}))

// Limites: taxa por IP e tamanho do corpo. Importação aceita foto de extrato
// (até 4 MB de imagem, ~5,5 MB em base64); o resto da API não passa de 2 MB.
app.use('/api/*', limiteGeral)
const corpoGrande = bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => c.json({ error: 'Arquivo grande demais (máximo 8 MB).' }, 413) })
const corpoNormal = bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ error: 'Requisição grande demais (máximo 2 MB).' }, 413) })
app.use('/api/*', (c, next) => new URL(c.req.url).pathname.startsWith('/api/importacao') ? corpoGrande(c, next) : corpoNormal(c, next))

// API Routes
app.route('/api/auth', authRoutes)
app.route('/api/receitas', receitasRoutes)
app.route('/api/despesas', despesasRoutes)
app.route('/api/metas', metasRoutes)
app.route('/api/investimentos', investimentosRoutes)
app.route('/api/dashboard', dashboardRoutes)
app.route('/api/cartoes', cartoesRoutes)
app.route('/api/financiamentos', financiamentosRoutes)
app.route('/api/emprestimos', emprestimosRoutes)
app.route('/api/lembretes', lembretesRoutes)
app.route('/api/conquistas', conquistasRoutes)
app.route('/api/ia', iaRoutes)
app.route('/api/diagnostico', diagnosticoRoutes)
app.route('/api/perfil', perfilRoutes)
app.route('/api/reserva', reservaRoutes)
app.route('/api/orcamentos', orcamentosRoutes)
app.route('/api/recorrencias', recorrenciasRoutes)
app.route('/api/projecao', projecaoRoutes)
app.route('/api/asaas', asaasRoutes)
app.route('/api/comparativo', comparativoRoutes)
app.route('/api/cdi', cdiRoutes)
app.route('/api/tags', tagsRoutes)
app.route('/api/relatorio', relatorioRoutes)
app.route('/api/alertas-cartao', alertasCartaoRoutes)
// ── v3.0 — Novas Funcionalidades ──
app.route('/api/reservas-esp', reservasEspRoutes)
app.route('/api/reservas-especializadas', reservasEspRoutes) // alias
app.route('/api/assinaturas-fantasma', assinaturasFantasmaRoutes)
app.route('/api/compras-fantasma', comprasFantasmaRoutes)
app.route('/api/regra-503020', regra503020Routes)
app.route('/api/desafio-52', desafio52Routes)
app.route('/api/amortizacao', amortizacaoRoutes)
app.route('/api/despesas-compartilhadas', despesasCompartilhadasRoutes)
app.route('/api/assistente', assistenteRoutes)
app.route('/api/chat', chatRoutes)
app.route('/api/importacao', importacaoRoutes)
app.route('/api/alertas-categoria', alertasCategoriaRoutes)
app.route('/api/antecipacao', antecipacaoRoutes)
app.route('/api/categorizacao', categorizacaoRoutes)
app.route('/api/organizador', organizadorRoutes)
app.route('/api/aportes', aportesRoutes)
app.route('/api/bens', bensRoutes)
app.route('/api/busca', buscaRoutes)
app.route('/api/pendencias-passadas', pendenciasPassadasRoutes)

// Alias: POST /api/chat/mensagem → /api/assistente/chat (compatibilidade)
app.post('/api/chat/mensagem', async (c) => {
  const newUrl = new URL(c.req.url)
  newUrl.pathname = '/api/assistente/chat'
  const newReq = new Request(newUrl.toString(), { method: 'POST', headers: c.req.raw.headers, body: c.req.raw.body })
  // Despacho interno: no Node um fetch() para si mesmo seria um round-trip HTTP
  // real, consumindo uma conexão do próprio servidor para se atender.
  return app.fetch(newReq, c.env)
})

// Admin panel — protegido por Basic Auth
app.route('/admin', adminRoutes)

// Health check
// Só o que um health check precisa. Versão, fase interna e lista de features
// eram um mapa gratuito do que existe aqui dentro para quem sonda o serviço.
app.get('/api/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }))

// Service Worker — servido inline para evitar problemas de CORS/path no wrangler
app.get('/sw.js', (c) => {
  const swContent = `// VerdeMais Service Worker v2
const CACHE = 'vm-v2'

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('push', (e) => {
  let d = {}
  try { d = e.data?.json() || {} } catch(_) {}
  const title   = d.title   || 'VerdeMais'
  const options = {
    body:    d.body    || 'Nova notificação',
    icon:    d.icon    || '/favicon.svg',
    badge:   '/favicon.svg',
    tag:     d.tag     || 'vm',
    vibrate: d.urgente ? [200,100,200] : [100],
    data:    { url: d.url || '/app' }
  }
  e.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = e.notification.data?.url || '/app'
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(wcs => {
      for (const wc of wcs) {
        if ('focus' in wc) { wc.focus(); wc.postMessage({ type: 'NAVIGATE', url }); return }
      }
      if (clients.openWindow) return clients.openWindow(url)
    })
  )
})
`
  return c.text(swContent, 200, {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Service-Worker-Allowed': '/',
    'Cache-Control': 'no-cache'
  })
})

// Landing Page
app.get('/', (c) => {
  return c.html(terminalLandingPage())
})

// App pages - serve SPA
app.get('/app', (c) => c.html(appShell()))
app.get('/app/*', (c) => c.html(appShell()))
app.get('/login', (c) => c.html(appShell()))
app.get('/cadastro', (c) => c.html(appShell()))
app.get('/verificar-email', (c) => c.html(appShell()))
app.get('/esqueci-senha', (c) => c.html(appShell()))
app.get('/redefinir-senha', (c) => c.html(appShell()))
app.get('/onboarding', (c) => c.html(appShell()))
app.get('/onboarding/*', (c) => c.html(appShell()))

function landingPage() {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>VerdeMais – Organize hoje. Conquiste amanhã.</title>
  <meta name="description" content="VerdeMais é seu mentor financeiro digital. Organize suas finanças, trace metas e construa patrimônio com estratégia.">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="${ativo('/static/vendor/tailwind.css')}">
  <link rel="stylesheet" href="${ativo('/static/vendor/fontawesome.min.css')}">
  <script src="${ativo('/static/vendor/chart.umd.min.js')}"></script>
  <style>
    :root {
      --verde: #208040;
      --verde-claro: #2FBF71;
      --cinza-escuro: #1a1a2e;
      --card-bg: #16213e;
    }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body { font-family: 'Segoe UI', system-ui, sans-serif; background: #0f0f1a; color: #fff; overflow-x: hidden; }
    
    .gradient-text { background: linear-gradient(135deg, #2FBF71, #208040); -webkit-background-clip: text; -webkit-text-fill-color: transparent; background-clip: text; }
    .btn-primary { background: linear-gradient(135deg, #2FBF71, #208040); color: #fff; padding: 14px 32px; border-radius: 50px; font-weight: 700; font-size: 1rem; border: none; cursor: pointer; transition: all 0.3s; display: inline-flex; align-items: center; gap: 8px; text-decoration: none; }
    .btn-primary:hover { transform: translateY(-2px); box-shadow: 0 10px 30px rgba(47,191,113,0.4); }
    .btn-outline { border: 2px solid #2FBF71; color: #2FBF71; padding: 12px 28px; border-radius: 50px; font-weight: 600; cursor: pointer; transition: all 0.3s; background: transparent; font-size: 0.95rem; text-decoration: none; display: inline-flex; align-items: center; gap: 8px; }
    .btn-outline:hover { background: #2FBF71; color: #fff; }
    .card { background: rgba(255,255,255,0.05); border: 1px solid rgba(47,191,113,0.15); border-radius: 20px; padding: 32px; transition: all 0.3s; backdrop-filter: blur(10px); }
    .card:hover { border-color: rgba(47,191,113,0.4); transform: translateY(-4px); box-shadow: 0 20px 40px rgba(47,191,113,0.1); }
    .glow { box-shadow: 0 0 40px rgba(47,191,113,0.15); }
    
    nav { position: fixed; top: 0; left: 0; right: 0; z-index: 100; padding: 20px 5%; display: flex; align-items: center; justify-content: space-between; background: rgba(15,15,26,0.8); backdrop-filter: blur(20px); border-bottom: 1px solid rgba(47,191,113,0.1); }
    .logo { display: flex; align-items: center; gap: 10px; font-size: 1.5rem; font-weight: 800; }
    .logo-icon { width: 40px; height: 40px; background: linear-gradient(135deg, #2FBF71, #208040); border-radius: 10px; display: flex; align-items: center; justify-content: center; font-size: 1.2rem; }
    
    .hero { min-height: 100vh; display: flex; align-items: center; padding: 120px 5% 80px; position: relative; overflow: hidden; }
    .hero::before { content: ''; position: absolute; top: -50%; left: -50%; width: 200%; height: 200%; background: radial-gradient(ellipse at center, rgba(47,191,113,0.08) 0%, transparent 60%); pointer-events: none; }
    
    .floating { animation: float 6s ease-in-out infinite; }
    @keyframes float { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-20px); } }
    @keyframes shake { 0%,100%{transform:translateX(0)} 25%{transform:translateX(-6px)} 75%{transform:translateX(6px)} }
    @keyframes fadeSlideIn { from{opacity:0;transform:translateY(16px)} to{opacity:1;transform:translateY(0)} }
    
    .mockup { background: rgba(255,255,255,0.05); border: 1px solid rgba(47,191,113,0.2); border-radius: 24px; padding: 24px; backdrop-filter: blur(20px); }
    
    .stat-card { background: rgba(47,191,113,0.1); border: 1px solid rgba(47,191,113,0.2); border-radius: 16px; padding: 20px; }
    
    .feature-icon { width: 60px; height: 60px; background: linear-gradient(135deg, rgba(47,191,113,0.2), rgba(32,128,64,0.2)); border-radius: 16px; display: flex; align-items: center; justify-content: center; font-size: 1.5rem; margin-bottom: 20px; border: 1px solid rgba(47,191,113,0.3); }
    
    .plan-card { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 24px; padding: 36px; transition: all 0.3s; }
    .plan-card.featured { background: linear-gradient(135deg, rgba(47,191,113,0.15), rgba(32,128,64,0.1)); border-color: #2FBF71; transform: scale(1.05); }
    .plan-card:hover { border-color: rgba(47,191,113,0.5); }
    
    .check { color: #2FBF71; margin-right: 8px; }
    .x-mark { color: #666; margin-right: 8px; }
    
    section { padding: 100px 5%; }
    .section-title { font-size: 2.5rem; font-weight: 800; text-align: center; margin-bottom: 16px; }
    .section-sub { color: #888; text-align: center; font-size: 1.1rem; margin-bottom: 60px; max-width: 600px; margin-left: auto; margin-right: auto; }
    
    footer { background: rgba(255,255,255,0.02); border-top: 1px solid rgba(255,255,255,0.05); padding: 60px 5% 40px; }
    
    .faq-item { border-bottom: 1px solid rgba(255,255,255,0.08); padding: 24px 0; cursor: pointer; }
    .faq-answer { display: none; color: #aaa; margin-top: 12px; line-height: 1.7; }
    .faq-item.open .faq-answer { display: block; }
    .faq-item.open .faq-icon { transform: rotate(180deg); }
    .faq-icon { transition: transform 0.3s; }
    
    @media (max-width: 768px) {
      .hero { padding: 100px 5% 60px; }
      .section-title { font-size: 2rem; }
      .plan-card.featured { transform: scale(1); }
    }
    
    .particles { position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; overflow: hidden; }
    .particle { position: absolute; width: 4px; height: 4px; background: #2FBF71; border-radius: 50%; opacity: 0.3; animation: rise linear infinite; }
    @keyframes rise { 0% { transform: translateY(100vh) scale(0); opacity: 0; } 10% { opacity: 0.4; } 90% { opacity: 0.2; } 100% { transform: translateY(-100px) scale(1); opacity: 0; } }
  </style>
</head>
<body>

<!-- NAVBAR -->
<nav>
  <div class="logo">
    <div class="logo-icon">💚</div>
    <span class="gradient-text">VerdeMais</span>
  </div>
  <div style="display:flex;gap:12px;align-items:center;">
    <a href="#features" style="color:#aaa;text-decoration:none;font-size:0.9rem;display:none;" class="md-show">Funcionalidades</a>
    <a href="#planos" style="color:#aaa;text-decoration:none;font-size:0.9rem;display:none;" class="md-show">Planos</a>
    <a href="/login" class="btn-outline" style="padding:10px 20px;font-size:0.85rem;">Entrar</a>
    <a href="/cadastro" class="btn-primary" style="padding:10px 20px;font-size:0.85rem;">Começar Grátis</a>
  </div>
</nav>

<!-- HERO -->
<section class="hero">
  <div class="particles" id="particles"></div>
  <div style="max-width:1400px;margin:0 auto;display:grid;grid-template-columns:1fr 1fr;gap:80px;align-items:center;width:100%;">
    <div>
      <div style="display:inline-flex;align-items:center;gap:8px;background:rgba(47,191,113,0.1);border:1px solid rgba(47,191,113,0.3);padding:8px 16px;border-radius:50px;margin-bottom:32px;font-size:0.85rem;color:#2FBF71;">
        <span>🚀</span> Lançamento — Plano Free para sempre
      </div>
      <h1 style="font-size:3.5rem;font-weight:900;line-height:1.1;margin-bottom:24px;">
        Seu <span class="gradient-text">Mentor</span><br>Financeiro<br>Digital
      </h1>
      <p style="color:#aaa;font-size:1.2rem;line-height:1.7;margin-bottom:40px;max-width:500px;">
        Organize suas finanças, trace metas ousadas e construa patrimônio com estratégia e clareza. <strong style="color:#2FBF71;">VerdeMais</strong> transforma disciplina financeira em conquistas reais.
      </p>
      <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:48px;">
        <a href="/cadastro" class="btn-primary">
          <i class="fas fa-rocket"></i> Começar Gratuitamente
        </a>
        <a href="#features" class="btn-outline">
          <i class="fas fa-play-circle"></i> Ver como funciona
        </a>
      </div>
      <div style="display:flex;gap:32px;">
        <div>
          <div style="font-size:1.8rem;font-weight:800;color:#2FBF71;">R$ 0</div>
          <div style="color:#666;font-size:0.85rem;">plano free, sem prazo</div>
        </div>
        <div>
          <div style="font-size:1.8rem;font-weight:800;color:#2FBF71;">20+</div>
          <div style="color:#666;font-size:0.85rem;">módulos financeiros</div>
        </div>
        <div>
          <div style="font-size:1.8rem;font-weight:800;color:#2FBF71;">🇧🇷</div>
          <div style="color:#666;font-size:0.85rem;">feito para o Brasil</div>
        </div>
      </div>
    </div>
    
    <!-- DASHBOARD MOCKUP -->
    <div class="floating glow mockup" style="max-width:480px;margin-left:auto;">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:20px;">
        <div style="width:12px;height:12px;background:#ff5f57;border-radius:50%;"></div>
        <div style="width:12px;height:12px;background:#febc2e;border-radius:50%;"></div>
        <div style="width:12px;height:12px;background:#28c840;border-radius:50%;"></div>
        <span style="color:#555;font-size:0.75rem;margin-left:8px;">dashboard • março 2026</span>
      </div>
      
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px;">
        <div class="stat-card">
          <div style="color:#888;font-size:0.75rem;margin-bottom:4px;">💰 Saldo do Mês</div>
          <div style="font-size:1.4rem;font-weight:800;color:#2FBF71;">R$ 2.840</div>
          <div style="color:#2FBF71;font-size:0.75rem;">▲ 12% vs anterior</div>
        </div>
        <div class="stat-card" style="background:rgba(255,80,80,0.08);border-color:rgba(255,80,80,0.2);">
          <div style="color:#888;font-size:0.75rem;margin-bottom:4px;">💸 Despesas</div>
          <div style="font-size:1.4rem;font-weight:800;color:#ff6b6b;">R$ 4.160</div>
          <div style="color:#ff6b6b;font-size:0.75rem;">▼ 8% vs anterior</div>
        </div>
      </div>
      
      <div style="background:rgba(47,191,113,0.05);border:1px solid rgba(47,191,113,0.15);border-radius:12px;padding:16px;margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:0.8rem;color:#888;">Score Financeiro</span>
          <span style="font-size:1.1rem;font-weight:700;color:#2FBF71;">78/100</span>
        </div>
        <div style="background:rgba(255,255,255,0.1);border-radius:50px;height:8px;overflow:hidden;">
          <div style="background:linear-gradient(90deg,#2FBF71,#208040);width:78%;height:100%;border-radius:50px;"></div>
        </div>
        <div style="font-size:0.72rem;color:#2FBF71;margin-top:6px;">Saúde financeira boa 👍</div>
      </div>
      
      <div style="background:rgba(255,255,255,0.03);border-radius:12px;padding:12px;margin-bottom:8px;">
        <div style="font-size:0.75rem;color:#666;margin-bottom:8px;">Meta: Reserva de Emergência</div>
        <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
          <span style="font-size:0.8rem;">R$ 8.000</span>
          <span style="font-size:0.8rem;color:#2FBF71;">68%</span>
        </div>
        <div style="background:rgba(255,255,255,0.1);border-radius:50px;height:6px;">
          <div style="background:#2FBF71;width:68%;height:100%;border-radius:50px;"></div>
        </div>
      </div>

      <div style="display:flex;gap:8px;">
        <div style="flex:1;background:rgba(47,191,113,0.08);border-radius:10px;padding:10px;text-align:center;">
          <div style="font-size:0.7rem;color:#666;">Investido</div>
          <div style="font-weight:700;color:#2FBF71;font-size:0.9rem;">R$ 12.5k</div>
        </div>
        <div style="flex:1;background:rgba(255,255,255,0.04);border-radius:10px;padding:10px;text-align:center;">
          <div style="font-size:0.7rem;color:#666;">Metas</div>
          <div style="font-weight:700;font-size:0.9rem;">3 ativas</div>
        </div>
        <div style="flex:1;background:rgba(255,255,255,0.04);border-radius:10px;padding:10px;text-align:center;">
          <div style="font-size:0.7rem;color:#666;">Disciplina</div>
          <div style="font-weight:700;color:#2FBF71;font-size:0.9rem;">94%</div>
        </div>
      </div>
    </div>
  </div>
</section>

<!-- FEATURES -->
<section id="features" style="background:rgba(255,255,255,0.01);">
  <h2 class="section-title">Tudo que você precisa para <span class="gradient-text">crescer financeiramente</span></h2>
  <p class="section-sub">Do controle diário de gastos até a construção de patrimônio — tudo numa plataforma só.</p>
  
  <div style="max-width:1200px;margin:0 auto;display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:24px;">
    ${[
      { icon: '📊', badge: null,     title: 'Dashboard em Tempo Real',       desc: 'Visão 360° das suas finanças. Saldo do mês, receitas, despesas, metas, investimentos e dívidas em uma tela só.' },
      { icon: '💸', badge: 'free',   title: 'Controle de Despesas',          desc: 'Categorize gastos, crie parcelas automáticas, vincule ao cartão e monitore vencimentos. 30 lançamentos/mês no Free.' },
      { icon: '💰', badge: 'free',   title: 'Receitas & Entradas',           desc: 'Registre salário, freelances e rendimentos. Veja o histórico por categoria e acompanhe a evolução mensal.' },
      { icon: '🎯', badge: 'free',   title: 'Metas Financeiras',             desc: 'Casa, carro, viagem, aposentadoria. O sistema calcula quanto poupar por mês para alcançar cada objetivo.' },
      { icon: '🛡️', badge: 'free',   title: 'Reserva de Emergência',         desc: 'Área dedicada para montar e acompanhar sua reserva. Marcos de 1/3/6/12 meses e dicas educativas.' },
      { icon: '💳', badge: 'free',   title: 'Gestão de Cartões',             desc: 'Controle limite, fatura e gastos de cada cartão. Compras parceladas, lançamentos retroativos e fechamento automático.' },
      { icon: '📈', badge: 'free',   title: 'Investimentos',                 desc: 'CDB, Tesouro, Ações, FIIs, Cripto, Caixinha CDI e mais. Acompanhe rentabilidade e diversificação da carteira.' },
      { icon: '🏠', badge: 'free',   title: 'Financiamentos & Empréstimos',  desc: 'Gerencie financiamentos imobiliários, veiculares e empréstimos. PRICE/SAC, simulação e amortização extraordinária.' },
      { icon: '🔔', badge: 'free',   title: 'Lembretes de Contas',           desc: 'Nunca pague multa por atraso. Configure alertas de vencimento para qualquer conta recorrente.' },
      { icon: '🧠', badge: 'premium', title: 'Score de Saúde Financeira',    desc: 'Pontuação de 0 a 100 com análise detalhada: taxa de poupança, comprometimento de dívidas e metas.' },
      { icon: '🤖', badge: 'premium', title: 'Análise com IA',               desc: 'Insights personalizados, alertas de padrão de consumo, análise da regra 50/30/20 e sugestões de economia.' },
      { icon: '📋', badge: 'premium', title: 'Relatórios & Simulações',      desc: 'Relatório anual mês a mês e simulador de investimentos: CDB, Tesouro, Ações, FII e projeções.' },
    ].map(f => `
      <div class="card" style="position:relative;">
        ${f.badge ? `<div style="position:absolute;top:16px;right:16px;background:${f.badge==='free'?'rgba(47,191,113,0.15)':'linear-gradient(135deg,rgba(162,155,254,0.2),rgba(47,191,113,0.15))'};color:${f.badge==='free'?'#2FBF71':'#a29bfe'};border:1px solid ${f.badge==='free'?'rgba(47,191,113,0.3)':'rgba(162,155,254,0.4)'};font-size:0.7rem;padding:3px 10px;border-radius:50px;font-weight:700;">${f.badge==='free'?'🌱 Free':'💎 Premium'}</div>` : ''}
        <div class="feature-icon">${f.icon}</div>
        <h3 style="font-size:1.1rem;font-weight:700;margin-bottom:12px;">${f.title}</h3>
        <p style="color:#888;line-height:1.6;font-size:0.9rem;">${f.desc}</p>
      </div>
    `).join('')}
  </div>
</section>

<!-- COMO FUNCIONA -->
<section>
  <h2 class="section-title">Simples como deve ser</h2>
  <p class="section-sub">Em menos de 2 minutos você já tem controle total das suas finanças.</p>
  <div style="max-width:900px;margin:0 auto;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:40px;text-align:center;">
    ${[
      { n: '01', icon: '👤', title: 'Crie sua conta', desc: 'Cadastro gratuito em 30 segundos. Sem cartão de crédito.' },
      { n: '02', icon: '💵', title: 'Adicione seus dados', desc: 'Informe receitas, despesas e investimentos.' },
      { n: '03', icon: '🎯', title: 'Defina suas metas', desc: 'O sistema calcula o caminho para você.' },
      { n: '04', icon: '🏆', title: 'Conquiste resultados', desc: 'Acompanhe sua evolução e construa patrimônio.' }
    ].map(s => `
      <div style="position:relative;">
        <div style="font-size:0.75rem;color:#2FBF71;font-weight:700;margin-bottom:12px;letter-spacing:2px;">${s.n}</div>
        <div style="font-size:2.5rem;margin-bottom:16px;">${s.icon}</div>
        <h3 style="font-weight:700;margin-bottom:8px;">${s.title}</h3>
        <p style="color:#777;font-size:0.9rem;line-height:1.5;">${s.desc}</p>
      </div>
    `).join('')}
  </div>
</section>

<!-- PLANOS -->
<section id="planos" style="background:rgba(255,255,255,0.01);">
  <h2 class="section-title">Planos para cada fase da sua <span class="gradient-text">jornada</span></h2>
  <p class="section-sub">Comece grátis e evolua conforme suas necessidades crescem.</p>
  
  <div style="max-width:1100px;margin:0 auto;display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:24px;align-items:start;">
    
    <div class="plan-card">
      <div style="font-size:0.8rem;letter-spacing:2px;color:#888;margin-bottom:12px;">🌱 FREE</div>
      <div style="font-size:3rem;font-weight:900;margin-bottom:4px;">R$ 0</div>
      <div style="color:#666;margin-bottom:28px;">Para sempre, sem cartão</div>
      <ul style="list-style:none;margin-bottom:32px;display:flex;flex-direction:column;gap:12px;">
        <li><span class="check">✓</span> Dashboard completo</li>
        <li><span class="check">✓</span> Até 30 despesas e 10 receitas/mês</li>
        <li><span class="check">✓</span> Até 3 metas financeiras</li>
        <li><span class="check">✓</span> Até 3 investimentos</li>
        <li><span class="check">✓</span> Até 2 cartões e 5 lembretes</li>
        <li><span class="check">✓</span> Reserva de emergência</li>
        <li><span class="check">✓</span> 1 Financiamento e 2 Empréstimos</li>
        <li><span class="check">✓</span> Conquistas e gamificação</li>
        <li><span class="x-mark">✕</span> <span style="color:#555;">Score financeiro</span></li>
        <li><span class="x-mark">✕</span> <span style="color:#555;">Análise com IA</span></li>
        <li><span class="x-mark">✕</span> <span style="color:#555;">Relatório anual</span></li>
        <li><span class="x-mark">✕</span> <span style="color:#555;">Simulador de investimentos</span></li>
      </ul>
      <a href="/cadastro" class="btn-outline" style="width:100%;justify-content:center;">Começar Grátis</a>
    </div>
    
    <div class="plan-card featured">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <div style="font-size:0.8rem;letter-spacing:2px;color:#2FBF71;">💎 PREMIUM</div>
        <div style="background:#2FBF71;color:#fff;font-size:0.7rem;padding:4px 10px;border-radius:50px;font-weight:700;">MAIS POPULAR</div>
      </div>
      <div style="font-size:3rem;font-weight:900;margin-bottom:4px;">R$ 19<span style="font-size:1rem;color:#888;">/mês</span></div>
      <div style="color:#666;margin-bottom:28px;">Faturado mensalmente</div>
      <ul style="list-style:none;margin-bottom:32px;display:flex;flex-direction:column;gap:12px;">
        <li><span class="check">✓</span> Tudo do Free, sem limites</li>
        <li><span class="check">✓</span> Despesas, receitas e metas ilimitadas</li>
        <li><span class="check">✓</span> Até 10 cartões e lembretes ilimitados</li>
        <li><span class="check">✓</span> Investimentos e financiamentos ilimitados</li>
        <li><span class="check">✓</span> Score de saúde financeira (0-100)</li>
        <li><span class="check">✓</span> Análise com IA e insights personalizados</li>
        <li><span class="check">✓</span> Relatório anual completo</li>
        <li><span class="check">✓</span> Simulador de investimentos</li>
        <li><span class="check">✓</span> Amortização extraordinária</li>
        <li><span class="check">✓</span> Exportar em PDF</li>
      </ul>
      <a href="/cadastro" class="btn-primary" style="width:100%;justify-content:center;">Assinar Premium</a>
    </div>
    
    <div class="plan-card">
      <div style="font-size:0.8rem;letter-spacing:2px;color:#888;margin-bottom:12px;">🚀 PRO</div>
      <div style="font-size:3rem;font-weight:900;margin-bottom:4px;">R$ 49<span style="font-size:1rem;color:#888;">/mês</span></div>
      <div style="color:#666;margin-bottom:28px;">Para investidores exigentes</div>
      <ul style="list-style:none;margin-bottom:32px;display:flex;flex-direction:column;gap:12px;">
        <li><span class="check">✓</span> Tudo do Premium</li>
        <li><span class="check">✓</span> Cartões ilimitados</li>
        <li><span class="check">✓</span> Projeção patrimonial avançada</li>
        <li><span class="check">✓</span> Regra 50/30/20 personalizável</li>
        <li><span class="check">✓</span> Suporte prioritário</li>
      </ul>
      <a href="/cadastro" class="btn-outline" style="width:100%;justify-content:center;">Assinar Pro</a>
    </div>
  </div>
</section>

<!-- SEGURANÇA -->
<section>
  <div style="max-width:1000px;margin:0 auto;text-align:center;">
    <h2 class="section-title">Como seus dados são <span class="gradient-text">protegidos</span></h2>
    <p class="section-sub">Sem jargão: exatamente o que fazemos com as suas informações.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:20px;">
      ${[
        { icon: '🔐', title: 'Senhas', desc: 'Guardadas com PBKDF2, 100 mil iterações' },
        { icon: '🛡️', title: 'Em trânsito', desc: 'Todo o tráfego cifrado com TLS' },
        { icon: '🔒', title: 'Sessões', desc: 'Tokens com validade e limite de tentativas' },
        { icon: '🤝', title: 'Seus dados', desc: 'Nunca vendidos nem cedidos a terceiros' }
      ].map(s => `
        <div class="card" style="text-align:center;padding:24px;">
          <div style="font-size:2rem;margin-bottom:12px;">${s.icon}</div>
          <div style="font-weight:700;margin-bottom:6px;">${s.title}</div>
          <div style="color:#777;font-size:0.85rem;">${s.desc}</div>
        </div>
      `).join('')}
    </div>
  </div>
</section>

<!-- FAQ -->
<section style="background:rgba(255,255,255,0.01);">
  <h2 class="section-title">Perguntas <span class="gradient-text">frequentes</span></h2>
  <div style="max-width:700px;margin:0 auto;" id="faq">
    ${[
      { q: 'O plano Free é realmente gratuito para sempre?', a: 'Sim! O plano Free do VerdeMais não tem prazo de expiração. Você pode usar as funcionalidades básicas sem pagar nada, para sempre.' },
      { q: 'Meus dados financeiros ficam seguros?', a: 'Sua senha é guardada com PBKDF2 (100 mil iterações) e nunca em texto claro, todo o tráfego é cifrado com TLS e o banco fica em infraestrutura gerenciada com criptografia em repouso. Seus dados não são vendidos nem cedidos a terceiros.' },
      { q: 'Posso cancelar minha assinatura quando quiser?', a: 'Sim, sem multa e sem burocracia. Se cancelar, você continua com acesso até o fim do período pago, depois migra automaticamente para o Free.' },
      { q: 'O aplicativo funciona no celular?', a: 'Sim! VerdeMais é responsivo e funciona perfeitamente em qualquer dispositivo — desktop, tablet ou smartphone.' },
      { q: 'Dá para importar meus extratos?', a: 'Sim — o VerdeMais importa extratos e faturas em CSV, com detecção de duplicatas e categorização automática. Integração direta com bancos via Open Banking não existe hoje e não tem data definida.' }
    ].map((f, i) => `
      <div class="faq-item" onclick="toggleFaq(${i})">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-weight:600;">${f.q}</span>
          <i class="fas fa-chevron-down faq-icon" style="color:#2FBF71;"></i>
        </div>
        <div class="faq-answer">${f.a}</div>
      </div>
    `).join('')}
  </div>
</section>

<!-- CTA FINAL -->
<section style="text-align:center;padding:80px 5%;">
  <div style="max-width:600px;margin:0 auto;">
    <div style="font-size:3rem;margin-bottom:16px;">💚</div>
    <h2 style="font-size:2.5rem;font-weight:800;margin-bottom:16px;">Pronto para assumir o controle?</h2>
    <p style="color:#888;margin-bottom:40px;font-size:1.1rem;">Crie sua conta e comece a organizar as finanças hoje. O plano gratuito não expira.</p>
    <a href="/cadastro" class="btn-primary" style="font-size:1.1rem;padding:16px 40px;">
      <i class="fas fa-rocket"></i> Criar minha conta grátis
    </a>
    <div style="margin-top:16px;color:#555;font-size:0.85rem;">Sem cartão de crédito • Setup em 2 minutos • Cancele quando quiser</div>
  </div>
</section>

<!-- FOOTER -->
<footer>
  <div style="max-width:1200px;margin:0 auto;">
    <div style="display:grid;grid-template-columns:2fr 1fr 1fr 1fr;gap:40px;margin-bottom:48px;">
      <div>
        <div class="logo" style="margin-bottom:16px;">
          <div class="logo-icon">💚</div>
          <span class="gradient-text">VerdeMais</span>
        </div>
        <p style="color:#666;line-height:1.7;font-size:0.9rem;max-width:280px;">Seu mentor financeiro digital. Organize hoje, conquiste amanhã.</p>
      </div>
      <div>
        <div style="font-weight:700;margin-bottom:16px;">Produto</div>
        <div style="display:flex;flex-direction:column;gap:10px;">
          <a href="#features" style="color:#666;text-decoration:none;font-size:0.9rem;">Funcionalidades</a>
          <a href="#planos" style="color:#666;text-decoration:none;font-size:0.9rem;">Preços</a>
          <a href="/app" style="color:#666;text-decoration:none;font-size:0.9rem;">Acessar App</a>
        </div>
      </div>
      <div>
        <div style="font-weight:700;margin-bottom:16px;">Legal</div>
        <div style="display:flex;flex-direction:column;gap:10px;">
          <a href="#" style="color:#666;text-decoration:none;font-size:0.9rem;">Privacidade</a>
          <a href="#" style="color:#666;text-decoration:none;font-size:0.9rem;">Termos de Uso</a>
          <a href="#" style="color:#666;text-decoration:none;font-size:0.9rem;">LGPD</a>
        </div>
      </div>
      <div>
        <div style="font-weight:700;margin-bottom:16px;">Contato</div>
        <div style="display:flex;flex-direction:column;gap:10px;">
          <a href="#" style="color:#666;text-decoration:none;font-size:0.9rem;">contato@verdemais.app</a>
          <a href="#" style="color:#666;text-decoration:none;font-size:0.9rem;">Suporte</a>
        </div>
      </div>
    </div>
    <div style="border-top:1px solid rgba(255,255,255,0.05);padding-top:24px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
      <div style="color:#555;font-size:0.85rem;">© 2026 VerdeMais. Todos os direitos reservados.</div>
      <div style="color:#555;font-size:0.85rem;">Feito com 💚 no Brasil</div>
    </div>
  </div>
</footer>

<script>
  // Particles
  const container = document.getElementById('particles')
  for (let i = 0; i < 20; i++) {
    const p = document.createElement('div')
    p.className = 'particle'
    p.style.left = Math.random() * 100 + '%'
    p.style.animationDuration = (5 + Math.random() * 10) + 's'
    p.style.animationDelay = (Math.random() * 10) + 's'
    p.style.width = (2 + Math.random() * 4) + 'px'
    p.style.height = p.style.width
    container.appendChild(p)
  }

  // FAQ
  function toggleFaq(i) {
    const items = document.querySelectorAll('.faq-item')
    items[i].classList.toggle('open')
  }
</script>
</body>
</html>`
}

function appShell() {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>VerdeMais – Finanças</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="${ativo('/static/vendor/tailwind.css')}">
  <link rel="stylesheet" href="${ativo('/static/vendor/fontawesome.min.css')}">
  <script src="${ativo('/static/vendor/chart.umd.min.js')}"></script>
  <script src="${ativo('/static/vendor/axios.min.js')}"></script>
  <link rel="stylesheet" href="${ativo('/static/app.css')}">
  <link rel="stylesheet" href="${ativo('/static/terminal-public.css')}">
  <link rel="stylesheet" href="${ativo('/static/terminal-dashboard.css')}">
  <link rel="stylesheet" href="${ativo('/static/terminal-onboarding.css')}">
  <link rel="stylesheet" href="${ativo('/static/terminal-screens.css')}">
  <link rel="stylesheet" href="${ativo('/static/terminal-ds.css')}">
  <link rel="stylesheet" href="${ativo('/static/terminal-motion.css')}">
</head>
<body>
  <script>window.VM_CATEGORIAS = ${JSON.stringify(CATEGORIAS)}; window.VM_CAT_EMOJI = ${JSON.stringify(EMOJI_CATEGORIA)}</script>
  <div id="app">
    <div style="min-height:100vh;background:#0f0f1a;display:flex;align-items:center;justify-content:center;">
      <div style="text-align:center;">
        <div style="font-size:3rem;margin-bottom:16px;">💚</div>
        <div style="color:#2FBF71;font-size:1.2rem;font-weight:600;">Carregando VerdeMais...</div>
      </div>
    </div>
  </div>
  <script src="${ativo('/static/terminal-actions.js')}"></script>
  <script src="${ativo('/static/terminal-ledger-core.js')}"></script>
  <script src="${ativo('/static/terminal-despesas.js')}"></script>
  <script src="${ativo('/static/terminal-receitas.js')}"></script>
  <script src="${ativo('/static/terminal-nav.js')}"></script>
  <script src="${ativo('/static/terminal-pendencias.js')}"></script>
  <script src="${ativo('/static/terminal-proxima-acao.js')}"></script>
  <script src="${ativo('/static/terminal-cmd.js')}"></script>
  <script src="${ativo('/static/terminal-auth.js')}"></script>
  <script src="${ativo('/static/terminal-dashboard.js')}"></script>
  <script src="${ativo('/static/terminal-onboarding.js')}"></script>
  <script src="${ativo('/static/terminal-metas.js')}"></script>
  <script src="${ativo('/static/terminal-orcamentos.js')}"></script>
  <script src="${ativo('/static/terminal-recorrencias.js')}"></script>
  <script src="${ativo('/static/terminal-lembretes.js')}"></script>
  <script src="${ativo('/static/terminal-desafio.js')}"></script>
  <script src="${ativo('/static/terminal-investimentos.js')}"></script>
  <script src="${ativo('/static/terminal-patrimonio.js')}"></script>
  <script src="${ativo('/static/terminal-analise-cartoes.js')}"></script>
  <script src="${ativo('/static/terminal-cartoes.js')}"></script>
  <script src="${ativo('/static/terminal-aportes.js')}"></script>
  <script src="${ativo('/static/terminal-reserva.js')}"></script>
  <script src="${ativo('/static/terminal-reservas-esp.js')}"></script>
  <script src="${ativo('/static/terminal-financiamentos.js')}"></script>
  <script src="${ativo('/static/terminal-emprestimos.js')}"></script>
  <script src="${ativo('/static/terminal-antecipacao.js')}"></script>
  <script src="${ativo('/static/terminal-recebimentos.js')}"></script>
  <script src="${ativo('/static/terminal-diagnostico.js')}"></script>
  <script src="${ativo('/static/terminal-projecao.js')}"></script>
  <script src="${ativo('/static/terminal-comparativo.js')}"></script>
  <script src="${ativo('/static/terminal-relatorios.js')}"></script>
  <script src="${ativo('/static/terminal-simulacao.js')}"></script>
  <script src="${ativo('/static/terminal-regra.js')}"></script>
  <script src="${ativo('/static/terminal-amortizacao.js')}"></script>
  <script src="${ativo('/static/terminal-perfil.js')}"></script>
  <script src="${ativo('/static/terminal-alertas-cartao.js')}"></script>
  <script src="${ativo('/static/terminal-despesas-compartilhadas.js')}"></script>
  <script src="${ativo('/static/terminal-conquistas.js')}"></script>
  <script src="${ativo('/static/terminal-tags.js')}"></script>
  <script src="${ativo('/static/terminal-organizador.js')}"></script>
  <script src="${ativo('/static/terminal-assinaturas-fantasma.js')}"></script>
  <script src="${ativo('/static/terminal-compras-fantasma.js')}"></script>
  <script src="${ativo('/static/terminal-importacao.js')}"></script>
  <script src="${ativo('/static/terminal-assistente.js')}"></script>
  <script src="${ativo('/static/terminal-anim.js')}"></script>
  <script src="${ativo('/static/app.js')}"></script>
  <script src="${ativo('/static/terminal-cartoes-modais.js')}"></script>
  <script src="${ativo('/static/terminal-lancamento-modal.js')}"></script>
  <script>
    // Registrar Service Worker para notificações push
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js', { scope: '/' })
          .then(reg => {
            window._swReg = reg
            // Ouvir mensagens do SW (ex: navegação)
            navigator.serviceWorker.addEventListener('message', e => {
              if (e.data?.type === 'NAVIGATE' && window.VM) {
                const page = e.data.url.replace('/app/', '').replace('/app', '') || 'dashboard'
                VM.navigate(page)
              }
            })
          }).catch(() => {})
      })
    }
  </script>
</body>
</html>`
}

export default app
