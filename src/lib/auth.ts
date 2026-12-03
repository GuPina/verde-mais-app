/**
 * Senhas e tokens de sessão.
 *
 * Senha: PBKDF2-SHA256 com 600 mil iterações (recomendação atual da OWASP).
 * O formato antigo `sal:hash` (100 mil iterações) continua sendo aceito e é
 * regravado no formato novo no primeiro login bem-sucedido — ninguém precisa
 * trocar a senha.
 *
 * Token de sessão: o navegador recebe o token num cookie HttpOnly; o banco
 * guarda só o SHA-256 dele. Quem ler a tabela `sessions` não consegue entrar
 * como ninguém, e um script injetado na página não consegue ler o cookie.
 */
import { comparaSegura } from './seguranca'

export const ITERACOES = 600_000
const ITERACOES_LEGADO = 100_000
export const SENHA_MINIMA = 8
export const SESSAO_DIAS = 7

const hex = (buf: ArrayBuffer | Uint8Array) =>
  Array.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
const deHex = (s: string) => new Uint8Array((s.match(/.{2}/g) || []).map(b => parseInt(b, 16)))

async function derivar(senha: string, sal: Uint8Array, iteracoes: number): Promise<string> {
  const chave = await crypto.subtle.importKey('raw', new TextEncoder().encode(senha), 'PBKDF2', false, ['deriveBits'])
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: sal, iterations: iteracoes, hash: 'SHA-256' }, chave, 256))
}

export async function hashPassword(senha: string): Promise<string> {
  const sal = crypto.getRandomValues(new Uint8Array(16))
  return `pbkdf2$${ITERACOES}$${hex(sal)}$${await derivar(senha, sal, ITERACOES)}`
}

export async function verifyPassword(senha: string, guardado: string): Promise<boolean> {
  try {
    if (typeof senha !== 'string' || typeof guardado !== 'string') return false
    if (guardado.startsWith('pbkdf2$')) {
      const [, it, sal, hash] = guardado.split('$')
      const n = Number(it)
      if (!(n > 0) || !sal || !hash) return false
      return comparaSegura(await derivar(senha, deHex(sal), n), hash)
    }
    const [sal, hash] = guardado.split(':')
    if (!sal || !hash) return false
    return comparaSegura(await derivar(senha, deHex(sal), ITERACOES_LEGADO), hash)
  } catch {
    return false
  }
}

/** true quando o hash guardado está abaixo do padrão atual e deve ser regravado. */
export function precisaRehash(guardado: string): boolean {
  if (!guardado?.startsWith('pbkdf2$')) return true
  return Number(guardado.split('$')[1]) < ITERACOES
}

export function generateToken(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)))
}

/** O que vai para a coluna sessions.token: nunca o token em si. */
export async function hashToken(token: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))
}

export function getTokenExpiry(): string {
  const d = new Date()
  d.setDate(d.getDate() + SESSAO_DIAS)
  return d.toISOString()
}

/** Cria a sessão no banco e devolve o token (que só o cliente guarda). */
export async function criarSessao(db: any, userId: number, validade = getTokenExpiry()): Promise<string> {
  const token = generateToken()
  await db.prepare('INSERT INTO sessions (user_id, token, expires_at) VALUES (?, ?, ?)')
    .bind(userId, await hashToken(token), validade).run()
  return token
}

function ehHttps(c: any): boolean {
  const proto = c.req.header('X-Forwarded-Proto') || new URL(c.req.url).protocol.replace(':', '')
  return String(proto).split(',')[0].trim() === 'https'
}

/** Cabeçalho Set-Cookie da sessão (HttpOnly: JavaScript da página não lê). */
export function cookieSessao(c: any, token: string): string {
  return `vm_token=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSAO_DIAS * 86400}${ehHttps(c) ? '; Secure' : ''}`
}

export function cookieSair(c: any): string {
  return `vm_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${ehHttps(c) ? '; Secure' : ''}`
}
