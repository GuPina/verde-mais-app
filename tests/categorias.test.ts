import test from 'node:test'
import assert from 'node:assert/strict'
import { CATEGORIAS, EMOJI_CATEGORIA, categoriaCanonica, slugCategoria } from '../src/lib/categorias'

test('categorias: uma lista só, todas com ícone', () => {
  assert.ok(CATEGORIAS.length >= 15)
  assert.equal(new Set(CATEGORIAS).size, CATEGORIAS.length, 'nome repetido no vocabulário')
  for (const c of CATEGORIAS) assert.ok(EMOJI_CATEGORIA[c], `sem ícone: ${c}`)
  assert.ok(CATEGORIAS.includes('Outros'))
})

test('categorias: nomes antigos caem no vocabulário', () => {
  for (const [antigo, novo] of [['Supermercado', 'Mercado'], ['Roupas', 'Vestuário'], ['Saúde/Farmácia', 'Saúde'], ['alimentacao', 'Alimentação']]) {
    assert.equal(categoriaCanonica(antigo), novo, antigo)
  }
})

test('categorias: slug de Orçamentos sem acento e minúsculo', () => {
  assert.equal(slugCategoria('Cuidados pessoais'), 'cuidados pessoais')
  assert.equal(slugCategoria('Alimentação'), 'alimentacao')
  assert.equal(slugCategoria('Combustível'), 'combustivel')
})
