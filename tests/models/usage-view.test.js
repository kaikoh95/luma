import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createUsageView} from '../../hub/usage-view.js'

test('a search of the sessions finds one by its category, by the chat that handed it work and by each model it used', () => {
  const requester = {kind: 'coordinator', account: 'a'}
  const used = (call, run, at) => ({at, kind: 'usage', row: {call, run, requester, price: 'unpriced', use: {}}})
  const activity = [used('first', 'child', 1), used('second', 'child', 2)]
  const runs = {child: {chat: 'chat_child', parent: 'main', operation: 'op'}, main: {chat: 'chat_main'}}
  const imported = {accounts: {owner: {sessions: [{id: 'old', category: 'Provider check'}]}}}
  const view = {
    activity: () => activity,
    row: () => ({sha: 'x', text: JSON.stringify(imported)}),
    run: id => runs[id],
    operation: () => null,
    call: id => ({route: {host: 'm', provider: 'openai', model: 'model-' + id, type: 'api'}})
  }
  const usage = createUsageView({
    names: {machine: () => 'Desk', chat: id => (id === 'chat_main' ? 'Holiday plan' : null)}
  })
  const found = query => usage.sessions(view, {account: 'a', standing: 'owner', query}).items.map(item => item.chat)
  assert.deepEqual(found('holiday'), ['chat_child'])
  assert.deepEqual(found('model-first'), ['chat_child'])
  assert.deepEqual(found('model-second'), ['chat_child'])
  assert.deepEqual(found('provider check'), [null])
})
