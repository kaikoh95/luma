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
    view,
    root,
    part,
    text: () => root.textContent,
    lines: name => part(name).children.map(node => node.textContent),
    // The value of a row of Run usage, or null where the row is not shown.
    value(list, name) {
      const nodes = part(list).children
      const at = nodes.findIndex(node => node.tag === 'dt' && node.textContent === name)
      return at < 0 || nodes[at].hidden ? null : nodes[at + 1].textContent
    }
  }
}

test('the steps and calls stand one line each, and the rest behind Run usage', () => {
  const steps = [
    {index: 0, action: 'luma.ask', title: 'Ask Luma', state: 'done', reason: null, say: null},
    {index: 1, action: 'notes.read', title: 'Read the note', state: 'blocked', reason: 'unsupported', say: null}
  ]
  const cost = {amount: 12300, currency: 'USD', basis: 'reported'}
  const d = drawn(turn('done', activity([call({usage: usage({cost})})], usage({cost})), {steps}))
  assert.equal(d.root.open, false)
  assert.deepEqual(d.lines('steps'), ['Read the note · Blocked · This cannot be done here.'])
  assert.deepEqual(d.lines('receipts'), ['provider_a model_a · 1.5 s'])
  assert.equal(d.part('figures').textContent, '160 tokens · $0.01 · 1.5 s model time')
  assert.equal(d.part('run').tag, 'details')
  assert.ok(!d.part('run').open)
  assert.equal(d.value('usage', 'Cost'), '$0.01, reported by the provider')
})

test('a value that is not known has no row, and no figure is made up', () => {
  const none = {input: null, cacheRead: null, cacheWrite: null, output: null, reasoning: null, cost: null}
  const d = drawn(
    turn('done', activity([call({kind: 'provider', model: null, effort: null, permission: null, usage: none})], none))
  )
  assert.doesNotMatch(d.text(), /Unavailable/)
  assert.equal(d.value('usage', 'Input'), null)
  assert.equal(d.value('settings', 'Effort'), null)
  assert.equal(d.part('figures').textContent, 'Tokens unknown · 1.5 s model time')
  // A figure that arrives later takes its row.
  d.view.update(turn('done', activity([call()], usage())))
  assert.equal(d.value('usage', 'Input'), '120')
})
