/**
 * "Hoje" no calendário do usuário (Brasília), não no relógio do servidor.
 *
 * O servidor roda em UTC. Entre 21h e meia-noite de Brasília o UTC já está no
 * dia seguinte — e, no último dia do mês, no mês seguinte. Era isso que fazia
 * uma despesa paga às 22h cair como "amanhã", o mês corrente virar antes da
 * hora e um vencimento de hoje aparecer como vencido.
 *
 * Regra do projeto: data de calendário (hoje, mês corrente, vencido ou não)
 * vem daqui. Carimbo de data/hora (created_at, expiração de sessão) continua
 * em UTC com `new Date().toISOString()`.
 */
export const FUSO = 'America/Sao_Paulo'

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit' })

/** 'YYYY-MM-DD' de hoje em Brasília. */
export function hojeBR(agora: Date = new Date()): string {
  return fmt.format(agora)
}

/** 'YYYY-MM' do mês corrente em Brasília. */
export function mesBR(agora: Date = new Date()): string {
  return hojeBR(agora).slice(0, 7)
}

export function anoBR(agora: Date = new Date()): number {
  return Number(hojeBR(agora).slice(0, 4))
}

/** Mês corrente 1–12 em Brasília. */
export function mesNumBR(agora: Date = new Date()): number {
  return Number(hojeBR(agora).slice(5, 7))
}

/**
 * Um Date cujos getters (getFullYear/getMonth/getDate/getDay) devolvem o
 * calendário de Brasília num servidor em UTC. Serve para o código que já fazia
 * aritmética de calendário com `new Date()`. Não use o resultado como carimbo
 * de data/hora (toISOString sairia 3 h antes).
 */
export function agoraBR(agora: Date = new Date()): Date {
  const [a, m, d] = hojeBR(agora).split('-').map(Number)
  const utc = new Date(agora.getTime())
  const h = utc.getUTCHours(), mi = utc.getUTCMinutes(), s = utc.getUTCSeconds()
  // Hora de Brasília = UTC − 3 (sem horário de verão desde 2019).
  const hBR = (h + 21) % 24
  return new Date(Date.UTC(a, m - 1, d, hBR, mi, s))
}
