// The rules for a replaced step, an ended turn and a dead dispatch stand once, in hub/engine-contract.js, and a command
// of a long run does not read the run's log again.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {counted, deadDispatch, replacedBy, turnEnded} from '../../hub/engine-contract.js'
import {createWorld, ids} from '../support/world.js'

// A view of made-up operations: each has a digest, and some have an intent in the journal.
const viewOf = (digests, intents = []) => ({
  operation: id => (id in digests ? {operation: id, digest: digests[id]} : null),
  intents: id => (intents.includes(id) ? [{type: 'effect.intended'}] : [])
})
const step = (index, action, state, more = {}) => ({
  index,
  action,
  state,
  reason: null,
  operation: 'op_' + index,
  ...more
})

test('each of the three rules gives the same answer to the gate and to the run owner, from one function', () => {
  // A replaced step: over with no intent, and a later step of the run asks for the same.
  const view = viewOf({op_1: 'same', op_2: 'same', op_3: 'same', op_4: 'other'}, ['op_2'])
  const steps = [
    step(0, 'luma.ask', 'running'),
    step(1, 'tasks.run', 'blocked', {reason: 'busy'}),
    step(2, 'tasks.run', 'unavailable'),
    step(3, 'tasks.run', 'running'),
    step(4, 'tasks.run', 'denied'),
    step(5, 'notes.read', 'done', {operation: 'read_5'})
  ]
  const turn = {kind: 'turn'}
  assert.equal(replacedBy(view, turn, steps, steps[1]), steps[3])
  // One that may have had its effect, one that goes on, one that no later step asks again and a read stay.
  for (const index of [2, 3, 4, 5]) assert.equal(replacedBy(view, turn, steps, steps[index]), null, String(index))
  assert.deepEqual(
    counted(view, turn, steps).map(s => s.index),
    [0, 2, 3, 4, 5]
  )
  // A workflow's own steps replace none of each other, and a pause that cut a step does not end it.
  assert.equal(counted(view, {kind: 'workflow'}, steps).length, steps.length)
  const cut = steps.with(1, step(1, 'tasks.run', 'blocked'))
  assert.equal(replacedBy(view, turn, cut, cut[1]), null)
  // The run owner knows the digest of an operation that its own append reserves.
  const later = [...steps, step(6, 'tasks.run', 'running')]
  const digestOf = id => (id === 'op_6' ? 'other' : view.operation(id)?.digest)
  assert.equal(replacedBy(view, turn, later, later[4], digestOf), later[6])

  // An ended turn: its own step is done, unavailable, or blocked for a reason.
  const own = (state, reason = null) => [step(0, 'luma.ask', state, {reason}), step(1, 'tasks.run', 'done')]
  assert.deepEqual(
    [own('done'), own('unavailable'), own('blocked', 'busy'), own('blocked'), own('running'), own('waiting')].map(
      turnEnded
    ),
    [true, true, true, false, false, false]
  )

  // A dead dispatch: a tasks.run that is unavailable or blocked for a reason.
  assert.deepEqual(
    [
      step(1, 'tasks.run', 'unavailable'),
      step(1, 'tasks.run', 'blocked', {reason: 'busy'}),
      step(1, 'tasks.run', 'blocked'),
      step(1, 'tasks.run', 'failed'),
      step(1, 'web.read', 'blocked', {reason: 'busy'})
    ].map(deadDispatch),
    [true, true, false, false, false]
  )

  // One function: the gate and the run owner take the three from the contract file and keep no copy of their own.
  for (const file of ['engine-gate.js', 'engine.js']) {
    const text = readFileSync(new URL('../../hub/' + file, import.meta.url), 'utf8')
    const taken = text.slice(0, text.indexOf("from './engine-contract.js'"))
    for (const name of ['replacedBy', 'turnEnded', 'deadDispatch']) {
      assert.ok(taken.includes(name), file + ' takes ' + name)
      assert.doesNotMatch(text, new RegExp('(const|function) ' + name + '\\b'), file + ' has its own ' + name)
    }
  }
})

// The journal with a count of what it hands out of one run: the entries of its log and the copied rows of its steps.
const counting = counts => real => {
  const view = Object.freeze({
    ...real.view,
    steps: run => {
      const rows = real.view.steps(run)
      counts.steps += rows.length
      return rows
    }
  })
  return Object.freeze({
    ...real,
    view,
    transact: (fn, options) => real.transact(() => fn(view), options),
    after: (run, seq) => {
      const entries = real.after(run, seq)
      counts.entries += entries.length
      return entries
    }
  })
}

test('the 400th command of a run reads as many entries as the second one, counted by a scripted store', async t => {
  const counts = {entries: 0, steps: 0}
  const w = await createWorld({parts: {journal: counting(counts)}})
  t.after(() => w.close())
  // The owner's provider run on the desk, and its way back.
  const asked = await w.start('tasks.run', {machine: ids.desk, provider: 'claude', goal: 'Run the checks.'}, {wait: 0})
  await w.settle()
  await w.clock.advance(1000)
  await w.settle()
  const [launched] = w.machines.launches
  const channel = {via: 'bridge', capability: launched.capability, peer: launched.peer}
  const key = n => '7e570000-0000-4000-8000-' + String(n).padStart(12, '0')
  const read = []
  for (let n = 1; n <= 400; n++) {
    const before = {...counts}
    const input = {note: ids.note, base_revision: n, content: 'Text ' + n, key: key(n)}
    const made = await w.done(w.tool(channel, {tool: 'notes_draft', input}))
    await w.settle()
    assert.equal(made.state, 'done', 'command ' + n)
    read[n] = {entries: counts.entries - before.entries, steps: counts.steps - before.steps}
  }
  assert.equal(w.view.row('notes', ids.note).revision, 401)
  assert.equal(w.view.steps(asked.ids.run).length, 801)
  assert.deepEqual(read[400], read[2])
  // The count is a live one: a look at the whole run copies every step of it.
  await w.call('inspect', {operation: asked.ids.operation})
  assert.ok(counts.steps >= 801)
})
