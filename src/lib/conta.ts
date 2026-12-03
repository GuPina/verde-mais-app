/**
 * Exportar e excluir a conta (LGPD: acesso, portabilidade e eliminação).
 *
 * As tabelas vêm do catálogo do Postgres, não de uma lista escrita à mão:
 * tabela nova com `user_id` entra na exportação e na exclusão sozinha.
 */
import { emTransacao } from './d1-compat'

// Credenciais e controles internos: não são "dados do titular" e expor
// sessões ou hashes num arquivo baixável seria um risco a mais.
const FORA_DA_EXPORTACAO = new Set(['sessions', 'email_verifications', 'senha_redefinicoes', 'tentativas_login'])

interface Mapa {
  comUserId: string[]
  /** Tabelas sem user_id que pertencem ao usuário por uma chave estrangeira. */
  filhas: { tabela: string; coluna: string; pai: string }[]
}

let cache: Mapa | null = null

async function mapear(db: any): Promise<Mapa> {
  if (cache) return cache
  const com = await db.prepare(
    `SELECT DISTINCT table_name AS t FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'user_id' AND table_name <> 'users'
     ORDER BY 1`).all()
  const comUserId = (com.results || []).map((r: any) => String(r.t))
  const fk = await db.prepare(
    `SELECT k.conrelid::regclass::text AS tabela, a.attname AS coluna, k.confrelid::regclass::text AS pai
       FROM pg_constraint k
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey)
      WHERE k.contype = 'f' AND array_length(k.conkey, 1) = 1`).all()
  const tem = new Set(comUserId)
  const filhas = (fk.results || [])
    .filter((r: any) => !tem.has(r.tabela) && r.tabela !== 'users' && tem.has(r.pai))
    .map((r: any) => ({ tabela: String(r.tabela), coluna: String(r.coluna), pai: String(r.pai) }))
  cache = { comUserId, filhas }
  return cache
}

// Nome vindo do catálogo, mas validado mesmo assim: a camada d1-compat troca
// aspas duplas por simples (herança do SQLite), então não dá para citar.
const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`nome de tabela inesperado: ${s}`)
  return s
}

export async function exportarConta(db: any, userId: number) {
  const { comUserId, filhas } = await mapear(db)
  const u = await db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first()
  if (u) delete u.senha
  const dados: Record<string, any[]> = {}
  for (const t of comUserId) {
    if (FORA_DA_EXPORTACAO.has(t)) continue
    const r = await db.prepare(`SELECT * FROM ${ident(t)} WHERE user_id = ?`).bind(userId).all()
    if (r.results?.length) dados[t] = r.results
  }
  for (const f of filhas) {
    if (FORA_DA_EXPORTACAO.has(f.tabela)) continue
    const r = await db.prepare(
      `SELECT x.* FROM ${ident(f.tabela)} x JOIN ${ident(f.pai)} p ON p.id = x.${ident(f.coluna)} WHERE p.user_id = ?`
    ).bind(userId).all()
    if (r.results?.length) dados[f.tabela] = (dados[f.tabela] || []).concat(r.results)
  }
  return { gerado_em: new Date().toISOString(), formato: 'verdemais-exportacao-v1', usuario: u, dados }
}

export async function excluirConta(db: any, userId: number): Promise<number> {
  const { comUserId } = await mapear(db)
  return emTransacao(db, async (tx) => {
    let linhas = 0
    // Primeiro o que não tem chave estrangeira para users (não cairia no
    // cascade); depois o próprio usuário, que leva o resto junto.
    for (const t of comUserId) {
      const r = await tx.prepare(`DELETE FROM ${ident(t)} WHERE user_id = ?`).bind(userId).run()
      linhas += r.meta?.changes || 0
    }
    const r = await tx.prepare('DELETE FROM users WHERE id = ?').bind(userId).run()
    if (!r.meta?.changes) throw new Error('usuário não encontrado')
    return linhas + 1
  })
}
