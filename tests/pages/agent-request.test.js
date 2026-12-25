// The card of a program that asks to use Luma, in the shared modal: only a pressed button answers.
import assert from 'node:assert/strict'
import test from 'node:test'
import {agentRequests} from '../../web/agent-request.js'
import {fakeDocument, flush} from './dom.js'
import {loadModal} from './modal.js'

test('Escape answers nothing, and No refuses once', async () => {
  const document = fakeDocument({markup: true})
  globalThis.document = document
  globalThis.window = /** @type {any} */ ({})
  loadModal(document, globalThis.window)
  const calls = []
  const call = async entry => {
    calls.push(entry)
    if (entry !== 'agents.list') return {}
    const row = id => ({connection: id, asked: {words: 'Read your notes'}})
    return {rows: [row('one'), row('two')], machines: [{here: true, name: 'Desk Mac'}]}
  }
  const requests = agentRequests({surface: 'app', engine: {call}}, {document, choose() {}})
  const cards = () => document.body.querySelectorAll('dialog')
  requests.update([{connection: 'one'}, {connection: 'two'}])
  await flush()
  cards()[0].dispatch('cancel')
  await flush()
  assert.deepEqual(calls, ['agents.list', 'agents.list'])
  assert.equal(cards().length, 1)
  cards()[0]
    .querySelectorAll('button')
    .find(node => node.textContent === 'No')
    .click()
  await flush()
  assert.deepEqual(calls.slice(2), ['agents.refuse'])
  assert.equal(cards().length, 0)
})
