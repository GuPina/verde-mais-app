/**
 * Versão de cache dos estáticos, calculada do conteúdo.
 *
 * Antes cada <script src="/static/x.js?v=20261108-1"> era trocado à mão a cada
 * deploy; esquecer servia o arquivo velho por até um ano (o server.ts manda
 * `immutable` quando a URL tem ?v=). Agora o ?v= é um hash do próprio arquivo:
 * mudou o conteúdo, muda a URL.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const cache = new Map<string, string>()
const boot = Date.now().toString(36)

/** '/static/app.js' → '/static/app.js?v=3f9a1c02be' */
export function ativo(url: string): string {
  let v = cache.get(url)
  if (!v) {
    try {
      const arq = path.join(process.cwd(), 'public', url.replace(/^\//, ''))
      v = createHash('sha256').update(readFileSync(arq)).digest('hex').slice(0, 10)
    } catch {
      v = boot // arquivo ausente: ao menos troca a cada deploy
    }
    cache.set(url, v)
  }
  return `${url}?v=${v}`
}
