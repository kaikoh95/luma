// History in the portal: what stands first, and a confirmation that is bound to what was shown.
import assert from 'node:assert/strict'
import test from 'node:test'
import {requestsOf, workspaceHistory} from '../../site/public/workspace-history.js'
import {fakeDocument, flush} from './dom.js'

const device = {id: 'd', name: 'Studio', platform: 'macos', online: true, shared: false, accountId: 'owner'}
const job = (id, more) => ({
  id,
  target: 'd',
  from: 'me',
  status: 'pending',
  canReview: true,
  action: 'timer',
  value: '60',
  summary: 'Timer 60',
  ...more
})
const stateOf = jobs => ({self: 'me', account: {id: 'owner'}, devices: [{...device, capabilities: ['timer']}], jobs})

test('requests that need the person stand first, then what runs, then the rest', () => {
  const state = stateOf([job('old', {status: 'done'}), job('run', {status: 'running'}), job('ask')])
  assert.deepEqual(
    requestsOf(state).map(row => row.id),
    ['ask', 'run', 'old']
  )
})

test('a confirmation approves the request that was shown, and nothing once it changed', async () => {
  let state = stateOf([job('ask')])
  const sent = []
  let change = false
  const document = fakeDocument()
  const host = document.createElement('div')
  const history = workspaceHistory({
    host,
    state: () => state,
    send: async (op, data, id) => sent.push([op, id]),
    run: work => work(),
    say: () => {},
    ask: () => {
      if (change) state = stateOf([job('ask', {value: '900'})])
      return true
    }
  })
  history.render(state)
  const press = () => host.children[0].children.find(one => one.textContent === 'Run on Studio').onclick()
  change = true
  await press()
  await flush()
  assert.deepEqual(sent, [])
  change = false
  await press()
  assert.deepEqual(sent, [['approve', 'ask']])
})
