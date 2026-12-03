/**
 * Vocabulário único de categorias de despesa.
 *
 * Antes havia cinco listas: a da IA (categorizacao.ts), a da Central de
 * organização (identidade.ts), a de Orçamentos (em slug, com "fixo" e
 * "supermercado"), os apelidos de Despesas e as listas espalhadas no app.js —
 * cada tela oferecia nomes diferentes para a mesma coisa, e era assim que
 * nasciam "Mercado" e "Supermercado", "Roupas" e "Vestuário".
 *
 * A lista é a da Central (VOCABULARIO, em identidade.ts, com sinônimos e
 * `categoriaCanonica`). Todo o resto — IA, Orçamentos e o frontend (que a
 * recebe embutida na página) — lê daqui.
 */
import { VOCABULARIO, categoriaCanonica } from './identidade'

export const CATEGORIAS: readonly string[] = VOCABULARIO
export { categoriaCanonica }

export const EMOJI_CATEGORIA: Record<string, string> = {
  'Moradia': '🏠', 'Mercado': '🛒', 'Alimentação': '🍽️', 'Transporte': '🚗', 'Combustível': '⛽',
  'Saúde': '🏥', 'Educação': '📚', 'Lazer': '🎮', 'Viagem': '✈️', 'Vestuário': '👕',
  'Cuidados pessoais': '💈', 'Pets': '🐾', 'Assinaturas': '📱', 'Software': '💻', 'Serviços': '🧰',
  'Impostos e taxas': '🧾', 'Financiamentos': '🏦', 'Empréstimos': '💳', 'Presentes e doações': '🎁', 'Outros': '📦',
}

/** Forma de comparação usada em Orçamentos: minúscula e sem acento. */
export function slugCategoria(nome: string): string {
  return String(nome || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim()
}
