// A read on a machine, and what a read step keeps.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {contractVersion, moves} from '../../hub/engine-contract.js'
import {openJournal} from '../../hub/engine-journal.js'
import {done, engineWorld} from '../support/engine.js'
import {other} from '../support/gate.js'

const input = {machine: other, tab: 'tab_1', address: 'https://example.com/a'}
const receiptOf = command => ({
  v: contractVersion,
  id: command.receiptId,
  operation: command.operation,
  action: command.action,
  version: command.version,
  target: command.target,
  digest: command.digest,
  run: command.run,
  step: command.step,
  epoch: command.epoch,
  executor: {kind: 'machine', machine: other},
  attempt: 1,
  outcome: 'done',
  proof: 'read_back',
  revision: null,
  evidence: null,
  approver: null,
  requester: command.requester,
  at: 0
})

test('a read on a machine goes as look, is one step with required false, reserves nothing and is asked again after a restart', async () => {
  const sent = []
  let answering = false
  const w = await engineWorld({
    script: async RUN => (await RUN.step({action: 'browser.read', input, callId: 'use_1'}), done),
    link: {
      send: async (machine, message) => {
        sent.push([machine, message.op])
        if (!answering) return new Promise(() => {})
        return {ok: true, receipt: receiptOf(message.body), data: []}
      }
    }
  })
  const {ids} = await w.ask()
  const view = w.journal.view
  const reads = () => view.steps(ids.run).filter(one => one.action === 'browser.read')
  assert.deepEqual(sent, [[other, 'look']])
  assert.equal(reads().length, 1)
  assert.equal(reads()[0].required, false)
  const [held] = view.reservations(reads()[0].operation)
  for (const name of ['dispatches', 'calls', 'fetches', 'raises']) assert.equal(held[name], 0, name)

  answering = true
  await w.restart()
  // The turn starts again and asks: the read that was cut stays blocked, and a look is sent again.
  assert.deepEqual(sent, [
    [other, 'look'],
    [other, 'look']
  ])
  assert.deepEqual(
    reads().map(one => one.state),
    ['blocked', 'done']
  )
})

// A read that answers one item with what was asked.
const answering = w => () => ({
  ok: true,
  data: [
    {
      kind: 'note',
      author: w.owner.author,
      at: w.clock.now(),
      value: {title: 'Plan'},
      source: null,
      restrictedTo: 'none',
      partial: false,
      omitted: 0,
      sources: []
    }
  ],
  evidence: null,
  omitted: 0,
  cursor: null
})

// Each use is a step of one ask.
async function reading(...uses) {
  const w = await engineWorld({
    script: async RUN => {
      for (const [n, [action, more]] of uses.entries())
        await RUN.step({action, input: {note: 'note_1', ...more}, callId: 'use_' + n, place: n})
      return done
    }
  })
  await w.put('note', 'note_1', {title: 'Plan', body: {diagrams: []}})
  w.products.read = answering(w)
  const {ids} = await w.ask()
  return {w, run: ids.run, step: action => w.journal.view.steps(ids.run).find(one => one.action === action)}
}

test('a diagrams.query as a step of a run keeps its items, one with no run and a notes.read keep none', async () => {
  const {w, step} = await reading(['diagrams.query', {query: 'find'}], ['notes.read', {}])
  const kept = w.journal.view.text(step('diagrams.query').data).text
  assert.equal(JSON.parse(kept)[0].value.title, 'Plan')
  assert.equal(step('notes.read').data ?? null, null)

  const alone = await w.ask({action: 'diagrams.query', input: {note: 'note_1', query: 'find'}})
  assert.equal(alone.ids.run, null)
  assert.equal(alone.data[0].value.title, 'Plan')
})

test('a read step with from and to has them as range after a restart, and a diagrams.query with a node in to has none', async () => {
  const {w, run} = await reading(
    ['notes.read', {from: 2, to: 9}],
    ['diagrams.query', {query: 'path', node: 'a', to: 'b'}]
  )
  await w.restart()
  await w.journal.close()
  // The journal as a host that starts again reads it from the store.
  const stored = openJournal({store: w.store, clock: w.clock, moves, versions: [1, 0]}).view.steps(run)
  assert.deepEqual(stored.find(one => one.action === 'notes.read').range, {from: 2, to: 9})
  assert.equal(stored.find(one => one.action === 'diagrams.query').range ?? null, null)
})
