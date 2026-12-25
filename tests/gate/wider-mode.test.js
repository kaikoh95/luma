import {test} from 'node:test'
import assert from 'node:assert/strict'
import {gateWorld, machine, registry, route} from '../support/gate.js'
import {controlButtons} from '../../web/request-card.js'

const FULL = 'bypassPermissions'
const program = modes => ({model: null, effort: null, modes, confirmed: true})
const setting = `providers.program.${machine}.claude`
const node = (id, kind, y, more = {}) => ({id, kind, x: 0, y, text: '', ...more})
const drawn = text =>
  JSON.stringify({
    nodes: [
      node('a', 'human', 0),
      node('b', 'luma', 1),
      node('c', 'phase', 2, {text, choice: {id: 'claude'}}),
      node('d', 'result', 3)
    ],
    edges: ['ab', 'bc', 'cd'].map(id => ({id, from: id[0], to: id[1], label: ''}))
  })

async function world() {
  const w = await gateWorld({registry})
  w.catalogue.allows = () => true
  w.routes = [route({provider: 'claude', type: 'cli', holds: ['machine-run'], permissions: ['default', 'plan', FULL]})]
  return w
}
let asked = 0
const byModel = (w, run, action, input) => ({
  ...w.stepCall(run, {action, input}),
  origin: ['step', run.run, ++asked, 'call_' + asked, 0]
})

test('a model’s save of a step with no mode asks where it would run wider than the turn', async () => {
  const w = await world()
  const run = await w.seedRun()
  const save = () => w.check(byModel(w, run, 'workflows.save', {name: 'N', drawn: drawn('Tidy')}))
  await w.set(setting, program({default: FULL, chat: 'plan'}))
  assert.equal((await save()).needs, 'press')
  await w.set(setting, program({default: FULL}))
  assert.equal((await save()).needs, 'none')
})

test('a full access that nobody pressed for names no card away from a model’s task', async () => {
  const w = await world()
  const run = await w.seedRun()
  const pin = {machine, provider: 'claude', model: null, effort: null, mode: FULL}
  const task = () => w.check(byModel(w, run, 'tasks.run', {machine, provider: 'claude', goal: 'x', mode: FULL}))
  await w.set('route.chat.chat_1', pin)
  assert.equal((await task()).needs, 'press')
  await w.set('route.chat.chat_1', {...pin, confirmed: true})
  assert.equal((await task()).needs, 'none')
})

test('Approve for this chat on a link covers its site, and another site asks again', async () => {
  const w = await world()
  const run = await w.seedRun()
  const open = address => byModel(w, run, 'devices.run.browse', {machine, action: 'browse', app: 'Safari', address})
  const first = open('https://example.com/a')
  const step = first.origin[2]
  const admitted = await w.admit(first, {step})
  // The card carries the site that its button names.
  const asks = controlButtons(admitted.raise.card).find(one => one.choice === 'chat')
  assert.equal(asks.word, 'Approve https://example.com for this chat')
  await w.answer(await w.raise(first, admitted, {step, wait: false}), {decision: 'approve', choice: 'chat'})
  assert.equal((await w.check(open('https://example.com/b?q=1'))).needs, 'none')
  assert.equal((await w.check(open('https://other.example/?q=secret'))).needs, 'press')
})
