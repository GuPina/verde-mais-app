import test from 'node:test'
import assert from 'node:assert/strict'
import { Transacao } from '../src/lib/d1-compat'
import { transacional } from '../src/lib/transacional'

function clienteFalso(falhaEm: (sql: string) => boolean) {
  const log: string[] = []
  return {
    log,
    async query(sql: string) {
      log.push(sql.split(' ').slice(0, 3).join(' '))
      if (falhaEm(sql)) throw new Error('falhou: ' + sql)
      return { rows: [{ id: 1 }], rowCount: 1 }
    },
  }
}

test('Transacao: falha engolida desfaz só o próprio comando (savepoint)', async () => {
  const cli = clienteFalso((s) => s.startsWith('INSERT INTO ruim'))
  const tx = new Transacao({} as any, cli as any)
  await tx.prepare('INSERT INTO ruim (a) VALUES (?)').bind(1).run().catch(() => {})
  await tx.prepare('INSERT INTO boa (a) VALUES (?)').bind(2).run()
  assert.deepEqual(cli.log, [
    'SAVEPOINT vm_sp_1', 'INSERT INTO ruim', 'ROLLBACK TO SAVEPOINT',
    'SAVEPOINT vm_sp_2', 'INSERT INTO boa', 'RELEASE SAVEPOINT vm_sp_2',
  ])
})

test('Transacao: comandos em paralelo não cruzam savepoints', async () => {
  const cli = clienteFalso(() => false)
  const tx = new Transacao({} as any, cli as any)
  await Promise.all([1, 2, 3].map(i => tx.prepare('UPDATE t SET a = ? WHERE id = 1').bind(i).run()))
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(cli.log.slice(i * 3, i * 3 + 3), [`SAVEPOINT vm_sp_${i + 1}`, 'UPDATE t SET', `RELEASE SAVEPOINT vm_sp_${i + 1}`])
  }
})

function contexto(status: number) {
  const env = { DB: null as any, OUTRA: 'x' }
  const eventos: string[] = []
  env.DB = {
    async transacao(fn: any) {
      eventos.push('begin')
      try { const r = await fn({ tx: true }); eventos.push('commit'); return r } catch (e) { eventos.push('rollback'); throw e }
    },
  }
  const c: any = { env, res: null, error: undefined }
  const next = async () => { eventos.push(`rota usa tx=${!!c.env.DB.tx} outra=${c.env.OUTRA}`); c.res = new Response(null, { status }) }
  return { c, env, eventos, next }
}

test('transacional: 2xx confirma, 4xx/5xx desfaz, e o env compartilhado não é tocado', async () => {
  for (const [status, fim] of [[200, 'commit'], [400, 'rollback'], [500, 'rollback']] as const) {
    const { c, env, eventos, next } = contexto(status)
    await transacional(c, next)
    assert.deepEqual(eventos, ['begin', 'rota usa tx=true outra=x', fim], `status ${status}`)
    assert.equal(c.env, env, 'env não foi restaurado')
    assert.equal(c.res.status, status, 'resposta da rota se perdeu')
    assert.equal(env.DB.tx, undefined)
  }
})
