/**
 * Acesso à IA (API compatível com OpenAI) num lugar só.
 *
 * Antes sete rotas usavam por padrão um proxy de terceiros
 * (genspark.ai/api/llm_proxy) quando OPENAI_BASE_URL não estava definida —
 * descrições e valores financeiros saíam para lá sem ninguém ter escolhido.
 * Agora o destino é explícito: OPENAI_BASE_URL, ou a API oficial da OpenAI.
 * Sem OPENAI_API_KEY nada sai e cada tela usa a regra local.
 *
 * Cota: IA_COTA_DIARIA chamadas por usuário por dia (padrão 100). Estourou,
 * a chamada responde 429 como se viesse do provedor — e as telas, que já
 * sabem lidar com falha da IA, caem na regra local.
 */
import { getContext } from 'hono/context-storage'

export const IA_URL_PADRAO = 'https://api.openai.com/v1'

export function baseIA(env: any): string {
  return String(env?.OPENAI_BASE_URL || IA_URL_PADRAO).replace(/\/$/, '')
}

export function modeloIA(): string {
  return process.env.OPENAI_MODEL || 'gpt-5.4-mini'
}

export function cotaDiariaIA(env?: any): number {
  const n = Number(env?.IA_COTA_DIARIA ?? process.env.IA_COTA_DIARIA)
  return Number.isFinite(n) && n > 0 ? n : 100
}

/** Conta uma chamada do usuário hoje (fuso de Brasília). Devolve se ainda cabe. */
export async function consumirCotaIA(db: any, userId: number, limite: number): Promise<boolean> {
  const r = await db.prepare(
    `INSERT INTO ia_uso (user_id, dia, chamadas) VALUES (?, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 1)
     ON CONFLICT (user_id, dia) DO UPDATE SET chamadas = ia_uso.chamadas + 1
     RETURNING chamadas`
  ).bind(userId).first()
  return Number(r?.chamadas ?? 0) <= limite
}

function contexto(): any {
  try { return getContext() } catch { return null }
}

/** `fetch` para o provedor de IA, com a cota do usuário da requisição atual. */
export async function fetchIA(url: string, init: RequestInit): Promise<Response> {
  const c = contexto()
  const userId = c?.get?.('user')?.id
  const db = c?.env?.DB
  if (userId && db) {
    let cabe = true
    try { cabe = await consumirCotaIA(db, Number(userId), cotaDiariaIA(c.env)) } catch { /* sem tabela: não bloqueia */ }
    if (!cabe) {
      return new Response(JSON.stringify({ error: { message: 'cota diária de IA atingida' } }),
        { status: 429, headers: { 'Content-Type': 'application/json' } })
    }
  }
  return fetch(url, init)
}
