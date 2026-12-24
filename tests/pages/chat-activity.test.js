// Contract 5.15, part 1: Agent activity of one turn, drawn from plain values into the document double.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {drawActivity} from '../../web/chat-activity.js'
import {fakeDocument} from './dom.js'

const usage = (more = {}) => ({
  input: 120,
  cacheRead: 30,
  cacheWrite: 10,
  output: 40,
  reasoning: 5,
  cost: null,
  ...more
})
const call = (more = {}) => ({
  call: 'call_1',
  kind: 'model',
  phase: 'answer',
  machine: null,
  provider: 'provider_a',
  model: 'model_a',
  effort: 'medium',
  permission: 'read',
  attempt: 1,
  state: 'done',
  ms: 1500,
  usage: usage(),
  ...more
})
const turn = (state, activity, more = {}) => ({
  id: 'turn_1',
  state,
  reason: null,
  paused: false,
  steps: [],
  activity,
  ...more
})
const activity = (calls, total, more = {}) => ({revision: 7, partial: false, calls, total, ...more})

function drawn(first, options) {
  const document = fakeDocument()
  const view = drawActivity(document.body, first, options)
  const root = document.body.querySelector('.luma-activity')
  const part = name => root.querySelector(`.luma-activity-${name}`)
  return {
    document,
    view,
    root,
    part,
    text: () => root.textContent,
    headline: () => part('headline').textContent,
    receipts: () => part('receipts').children.map(node => node.textContent),
    value(list, name) {
      const nodes = part(list).children
      return nodes[nodes.findIndex(node => node.tag === 'dt' && node.textContent === name) + 1].textContent
    }
  }
}
const noZero = text => assert.doesNotMatch(text, /(^|[^\d.,])0([^\d.,]|$)/)

test('activity: partial that grows, final, a stopped turn with one open attempt, a late figure once, two attempts, a provider without usage. Unavailable stands where a value is missing, and no 0', () => {
  // Partial that grows: the reducer adds the usage events up before a page has named the calls.
  const d = drawn(turn('running', {revision: 3, partial: true, calls: [], total: {input: 100, output: 20}}))
  assert.equal(d.headline(), 'Running · Input 100 · Output 20 · so far')
  assert.match(d.part('account').textContent, /^Partial\. This turn is still running\./)
  assert.equal(d.value('usage', 'Reasoning'), 'Unavailable')
  assert.equal(d.value('usage', 'Cost'), 'Unavailable')
  assert.equal(d.value('settings', 'Model'), 'Unavailable')
  noZero(d.text())
  d.view.update(turn('running', {revision: 5, partial: true, calls: [], total: {input: 260, output: 75}}))
  assert.equal(d.headline(), 'Running · Input 260 · Output 75 · so far')

  // Final: the receipt of the coordinator, with the cost as the provider reported it.
  const cost = {amount: 12300, currency: 'USD', basis: 'reported'}
  d.view.update(turn('done', activity([call({usage: usage({cost})})], usage({cost}))))
  assert.equal(d.headline(), 'Done · Input 120 · Output 40')
  assert.equal(d.part('account').textContent, 'Final. Revision 7.')
  assert.equal(d.value('usage', 'Cost'), '0.0123 USD, reported by the provider')
  assert.equal(d.value('usage', 'Cached, read'), '30')
  assert.deepEqual(d.receipts(), ['Attempt 1 · Model call · provider_a model_a · Done · 1.5 s · 120 in · 40 out'])

  // A stopped turn with one open attempt: the subtotal is labelled, and 'at least' stands for what is not known.
  const lost = {
    input: 'unknown',
    cacheRead: 'unknown',
    cacheWrite: 'unknown',
    output: 'unknown',
    reasoning: 'unknown',
    cost: null
  }
  const open = call({call: 'call_2', attempt: 2, state: 'unknown', ms: null, usage: lost})
  const stopped = partial =>
    turn('stopped', activity([call(), open], {...usage(), reasoning: 5}, {partial, revision: partial ? 7 : 9}))
  d.view.update(stopped(true))
  assert.equal(d.headline(), 'Stopped · Input At least 120 · Output At least 40 · so far')
  assert.match(d.part('account').textContent, /^Partial\. One attempt is not confirmed/)
  assert.equal(
    d.receipts()[1],
    'Attempt 2 · Model call · provider_a model_a · Not known · Time unavailable · in unavailable · out unavailable'
  )
  noZero(d.text())

  // A late figure, once: the entry of the same call takes the place of the first, and no row is added.
  const late = call({call: 'call_2', attempt: 2, ms: 900, usage: usage({input: 80, output: 10})})
  d.view.update(turn('stopped', activity([call(), late], usage({input: 200, output: 50}), {revision: 9})))
  assert.equal(d.receipts().length, 2)
  assert.equal(d.receipts()[1], 'Attempt 2 · Model call · provider_a model_a · Done · 0.9 s · 80 in · 10 out')
  assert.equal(d.part('account').textContent, 'Final. Revision 9.')

  // Two attempts: the headline is input and output of that turn over all of them (decision 5e.7).
  assert.equal(d.headline(), 'Stopped · Input 200 · Output 50')

  // A provider without usage: null in every count and no cost.
  const none = {input: null, cacheRead: null, cacheWrite: null, output: null, reasoning: null, cost: null}
  d.view.update(
    turn('done', activity([call({kind: 'provider', model: null, effort: null, permission: null, usage: none})], none))
  )
  assert.equal(d.headline(), 'Done · Usage unavailable')
  for (const name of ['Input', 'Cached, read', 'Cached, written', 'Output', 'Reasoning', 'Cost'])
    assert.equal(d.value('usage', name), 'Unavailable')
  assert.equal(d.value('settings', 'Effort'), 'Unavailable')
  noZero(d.text())
})

test('an old turn that kept its settings alone shows them, and every figure reads Unavailable', () => {
  const kept = {
    input: 'unknown',
    cacheRead: 'unknown',
    cacheWrite: 'unknown',
    output: 'unknown',
    reasoning: 'unknown',
    cost: null
  }
  const old = call({call: 'old:t', phase: 'unknown', attempt: 'unknown', state: 'unknown', ms: 'unknown', usage: kept})
  const d = drawn(turn('done', {revision: 0, partial: false, calls: [old], total: kept}, {kind: 'earlier'}))
  assert.deepEqual(
    ['Model', 'Effort', 'Permissions'].map(name => d.value('settings', name)),
    ['model_a', 'medium', 'read']
  )
  assert.equal(d.value('usage', 'Input'), 'Unavailable')
  assert.equal(d.headline(), 'Done · Usage unavailable')
  assert.equal(d.part('account').textContent, 'Final.')
  noZero(d.text())
})

test('one component in one order: summary, state, steps, model, effort and permission, receipts, usage. Folded it is one line', () => {
  const steps = [{index: 0, title: 'Read the note', state: 'blocked', reason: 'unsupported', say: null}]
  const d = drawn(turn('blocked', activity([call()], usage()), {reason: 'unsupported', steps}))
  assert.equal(d.root.tag, 'details')
  assert.equal(d.root.open, false)
  assert.deepEqual(
    d.root.children.map(node => node.tag),
    ['summary', 'div']
  )
  assert.deepEqual(
    d.root.children[1].children.map(node => node.className),
    [
      'luma-activity-state',
      'luma-activity-why',
      'luma-activity-steps',
      'luma-activity-settings',
      'luma-activity-receipts',
      'luma-activity-usage',
      'luma-activity-account'
    ]
  )
  // A reason of the platform stands inside it.
  assert.equal(d.part('why').textContent, 'This cannot be done here.')
  assert.equal(d.part('steps').textContent, 'Read the note · Blocked · This cannot be done here.')
  // The provider's quota is not here.
  assert.doesNotMatch(d.text(), /quota|limit/i)
})

test('both frames draw the same nodes with the same words, and details that arrive are written into the nodes that stand', () => {
  const first = turn('running', activity([call({state: 'running', ms: null})], usage(), {partial: true}))
  const full = drawn(first, {open: true, frame: 'full'}),
    popup = drawn(first, {open: true, frame: 'popup'})
  const tree = d =>
    d.root.all().map(node => [node.tag, node.className, node.hidden, node.childNodes.length ? '' : node.textContent])
  assert.deepEqual(tree(full), tree(popup))
  const before = full.root.all()
  full.view.update(
    turn('running', activity([call({state: 'running', ms: null})], usage({output: 90}), {partial: true}))
  )
  assert.deepEqual(full.root.all(), before)
  assert.equal(full.value('usage', 'Output'), '90')
})
