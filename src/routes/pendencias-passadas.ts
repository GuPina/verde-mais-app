/**
 * VerdeMais — Endpoint leve de Pendências do Passado (GET /api/pendencias-passadas)
 * ============================================================================
 * Evita carregar o payload completo de GET /api/dashboard apenas para atualizar
 * selos do menu lateral e o chip "Atrasadas (N)".
 */
import { Hono } from 'hono'
import { requireAuth } from './auth'
import { buscarPendenciasPassadas } from '../lib/pendencias-passadas'

type Bindings = { DB: D1Database }
type Variables = { user: { id: number; nome: string; email: string; plano: string } }

const pendenciasPassadas = new Hono<{ Bindings: Bindings; Variables: Variables }>()

// GET /api/pendencias-passadas
pendenciasPassadas.get('/', requireAuth, async (c) => {
  const user = c.get('user')
  const resultado = await buscarPendenciasPassadas(c.env.DB, user.id)
  return c.json(resultado)
})

export default pendenciasPassadas
