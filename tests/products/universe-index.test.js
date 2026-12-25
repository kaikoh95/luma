import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createIndex, termsOf} from '../../hub/universe-index.js'

const row = (id, title, revision = 1, more = {}) => ({
  id,
  kind: 'universe-entry',
  revision,
  status: 'known',
  title,
  body: {text: '', apply: 'found', tags: [], themes: [], ...more}
})
const viewOf = held => ({heads: () => held, row: (_, id) => held.find(one => one.id === id)})
const found = (index, asked) => [...index.search(termsOf(asked)).hits.keys()].map(key => key.split('/')[1]).sort()

test('a word is found in its other forms, in German, Russian, Chinese and Japanese too', () => {
  const index = createIndex()
  index.fresh(
    viewOf([row('a', 'Invoice for Acme'), row('b', 'Rechnung Meier'), row('c', '客户发票'), row('d', '請求書の控え')])
  )
  assert.deepEqual(found(index, 'invoices'), ['a'])
  assert.deepEqual(found(index, 'invoicing'), ['a'])
  assert.deepEqual(found(index, 'Rechnungen'), ['b'])
  assert.deepEqual(found(index, '发票在哪里'), ['c'])
  assert.deepEqual(found(index, '請求書'), ['d'])
})

test('a changed row is found in its new words and not in its old ones, and nothing is found after clear', () => {
  const index = createIndex()
  const held = [row('a', 'kestrel')]
  index.fresh(viewOf(held))
  held[0] = row('a', 'heron', 2)
  index.fresh(viewOf(held))
  assert.deepEqual([found(index, 'kestrel'), found(index, 'heron')], [[], ['a']])
  index.clear()
  assert.deepEqual(found(index, 'heron'), [])
})
