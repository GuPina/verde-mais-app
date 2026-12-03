/**
 * Middleware: a rota inteira roda numa transação.
 *
 * Usado nas gravações de várias linhas (compra parcelada, geração de parcelas,
 * vincular em massa, lançar vários meses...). Antes, uma falha no meio deixava
 * metade gravada — foi assim que parcelas de outubro sumiram. Agora: resposta
 * 2xx/3xx confirma; erro (exceção ou status >= 400) desfaz tudo.
 *
 * `c.env` é trocado só para esta requisição (o objeto de bindings é
 * compartilhado entre requisições e não é tocado).
 */
class Desfazer extends Error {}

export async function transacional(c: any, next: any) {
  const db = c.env?.DB
  if (typeof db?.transacao !== 'function') return next()
  const original = c.env
  try {
    await db.transacao(async (tx: any) => {
      c.env = { ...original, DB: tx }
      await next()
      if (c.error || (c.res && c.res.status >= 400)) throw new Desfazer()
    })
  } catch (e) {
    if (!(e instanceof Desfazer)) throw e
  } finally {
    c.env = original
  }
}
