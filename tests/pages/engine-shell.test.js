import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createShell} from '../../web/engine-shell.js'
import {fakeDocument, flush} from './dom.js'

test('news is handed on once for a page, and not without agents in the state', async t => {
  await import('../../web/connected-agents.js')
  const document = fakeDocument()
  const before = globalThis.document
  globalThis.document = document
  t.after(() => (globalThis.document = before))
  let account = 'one'
  let state = {engine: {contract: 1}}
  const shell = createShell({
    surface: 'app',
    send: async () => ({}),
    today: async () => {},
    state: () => state,
    go: () => {},
    toast: () => {},
    modal: () => {},
    scope: () => account,
    online: () => true,
    document
  })
  const update = async next => {
    state = next
    shell.update(state)
    await flush()
  }
  await update(state)
  assert.equal(document.body.textContent, '')

  const news = [{connection: 'conn_1', label: 'Desk agent', what: 'new', at: 1}]
  await update({engine: {contract: 1, agents: {news}}})
  await update({engine: {contract: 1, agents: {news}}})
  assert.equal(document.body.textContent.split('New connection: Desk agent').length - 1, 1)

  // Nothing of one account is seen by the next.
  account = 'two'
  await update({engine: {contract: 1}})
  assert.equal(document.body.textContent, '')
})
