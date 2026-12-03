"""Varre todas as telas do VerdeMais no navegador, com sessão autenticada."""
import json, sys, re
from playwright.sync_api import sync_playwright

BASE = 'http://localhost:3300'
cred = json.load(open('/tmp/claude-0/qa/credenciais.json'))

TELAS = [
    'dashboard', 'despesas', 'receitas', 'cartoes', 'metas', 'orcamentos',
    'recorrencias', 'lembretes', 'desafio', 'investimentos', 'analise-cartoes',
    'aportes', 'reserva', 'reservas-esp', 'financiamentos', 'emprestimos',
    'patrimonio', 'projecao', 'diagnostico', 'comparativo', 'relatorios',
    'simulacao', 'amortizacao', 'recebimentos', 'organizador', 'tags',
    'conquistas', 'importacao', 'perfil', 'regra',
]

falhas, erros_console, vazias = [], [], []

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    pg = b.new_page(viewport={'width': 1440, 'height': 900})

    # As bibliotecas agora são servidas pelo próprio app. Qualquer pedido para
    # fora é defeito (CDN esquecido) e é bloqueado e contado aqui.
    externos = []
    def fora(route):
        externos.append(route.request.url); route.abort()
    pg.route(re.compile(r'^https?://(?!localhost)'), fora)

    # Entra pelo formulário, como uma pessoa: a sessão vai num cookie HttpOnly.
    pg.goto(BASE + '/login')
    pg.fill('#login-email', cred['email']); pg.fill('#login-senha', cred['senha'])
    pg.click('#login-btn'); pg.wait_for_url('**/app**', timeout=20000)
    print('sessão aberta\n')

    for t in TELAS:
        msgs = []
        pg.on('console', lambda m, acc=msgs: acc.append(f'[{m.type}] {m.text}') if m.type == 'error' else None)
        pg.on('pageerror', lambda e, acc=msgs: acc.append(f'[pageerror] {e}'))
        try:
            pg.goto(f'{BASE}/app/{t}', wait_until='networkidle', timeout=25000)
            pg.wait_for_timeout(1200)
            texto = pg.inner_text('body').strip()
            quebrado = pg.locator('.td-error, .error-state').count()
            # Rolagem horizontal é sempre defeito: ou um elemento pede largura
            # que o contêiner não tem, ou alguém cravou um px onde devia ser %.
            # Foi assim que a lista de parcelas saiu com o rodapé cortado — o
            # `.modal-card` tinha max-width:440px no estilo INLINE, e nenhuma
            # folha de estilo conseguia baixar esse teto.
            transbordo = pg.evaluate(
                "() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1")
            pg.screenshot(path=f'/tmp/claude-0/qa/shots/{t}.png', full_page=True)
            reais = [m for m in msgs if 'favicon' not in m and 'net::ERR' not in m]
            marca = '  '
            if transbordo:
                falhas.append((t, 'a página rola para o lado')); marca = '🔴'
            if quebrado:
                falhas.append((t, 'estado de erro renderizado na tela')); marca = '🔴'
            elif len(texto) < 220:
                vazias.append((t, len(texto))); marca = '🟡'
            if reais:
                erros_console.append((t, reais[:3])); marca = '🔴' if marca == '  ' else marca
            print(f'{marca} {t:<18} {len(texto):>6} car  {len(reais)} erro(s) de console')
        except Exception as e:
            falhas.append((t, str(e)[:120])); print(f'🔴 {t:<18} NÃO CARREGOU: {str(e)[:80]}')
        pg.remove_listener('console', lambda m: None) if False else None
    b.close()

json.dump({'falhas': falhas, 'console': erros_console, 'vazias': vazias},
          open('/tmp/claude-0/qa/telas.json', 'w'), indent=1, ensure_ascii=False)
print('pedidos para fora do app:', sorted(set(externos)) or 'nenhum')
print(f'\n{len(falhas)} tela(s) quebrada(s) · {len(erros_console)} com erro de console · {len(vazias)} suspeitas de vazia')
