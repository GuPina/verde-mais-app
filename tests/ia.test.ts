import test from 'node:test'
import assert from 'node:assert/strict'
import { baseIA, cotaDiariaIA, IA_URL_PADRAO } from '../src/lib/ia'

test('IA: sem OPENAI_BASE_URL vai para a API oficial, nunca para proxy de terceiros', () => {
  assert.equal(baseIA({}), IA_URL_PADRAO)
  assert.equal(baseIA({ OPENAI_BASE_URL: 'https://meu.proxy/v1/' }), 'https://meu.proxy/v1')
  assert.ok(!baseIA(undefined).includes('genspark'))
})

test('IA: cota diária padrão 100, configurável, ignora valor inválido', () => {
  assert.equal(cotaDiariaIA({}), 100)
  assert.equal(cotaDiariaIA({ IA_COTA_DIARIA: '30' }), 30)
  assert.equal(cotaDiariaIA({ IA_COTA_DIARIA: 'abc' }), 100)
  assert.equal(cotaDiariaIA({ IA_COTA_DIARIA: '-5' }), 100)
})
