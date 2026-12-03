/**
 * Cabeçalhos de segurança e limite de requisições.
 *
 * CSP: o app ainda monta HTML com `onclick="..."` (mais de mil pontos), então
 * script inline precisa continuar permitido. O ganho é o resto: nenhum script,
 * estilo, fonte ou conexão sai para outro domínio (as bibliotecas agora são
 * servidas daqui), o app não pode ser embutido em iframe de terceiro e nada de
 * <base>/<object> injetado. Somado ao escape de texto e ao cookie HttpOnly, um
 * texto malicioso vindo de extrato não tem para onde mandar o que roubasse.
 */
import { ipDoCliente } from './seguranca'

export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ')

export function cabecalhosSeguranca(c: any, https: boolean) {
  c.header('Content-Security-Policy', CSP)
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('X-Frame-Options', 'DENY')
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
  c.header('Cross-Origin-Opener-Policy', 'same-origin')
  if (https) c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
}

/**
 * Janela fixa por chave, em memória. Um único processo no Render: não precisa
 * de Redis. Reinício zera os contadores, o que só afrouxa por um minuto.
 */
export class Limitador {
  private contagem = new Map<string, { inicio: number; n: number }>()
  constructor(private max: number, private janelaMs: number) {}

  /** true = pode seguir; false = estourou. Devolve também quantos segundos faltam. */
  consumir(chave: string, agora = Date.now()): { ok: boolean; espera: number } {
    let e = this.contagem.get(chave)
    if (!e || agora - e.inicio >= this.janelaMs) {
      e = { inicio: agora, n: 0 }
      this.contagem.set(chave, e)
      if (this.contagem.size > 50_000) this.limpar(agora)
    }
    e.n++
    return { ok: e.n <= this.max, espera: Math.ceil((e.inicio + this.janelaMs - agora) / 1000) }
  }

  private limpar(agora: number) {
    for (const [k, e] of this.contagem) if (agora - e.inicio >= this.janelaMs) this.contagem.delete(k)
  }
}

// 600 chamadas por minuto por IP: um uso normal (o dashboard dispara dezenas
// de uma vez) fica muito abaixo; um script em laço, não.
const geral = new Limitador(600, 60_000)

export async function limiteGeral(c: any, next: any) {
  const r = geral.consumir(ipDoCliente(c))
  if (!r.ok) {
    return c.json({ error: 'Muitas requisições em pouco tempo. Espere alguns segundos.' }, 429,
      { 'Retry-After': String(r.espera) })
  }
  await next()
}
