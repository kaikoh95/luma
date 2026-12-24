// Contract 5.20, FLOW: the saved recordings as rows of the store. Every recording is made up.
import assert from 'node:assert/strict'
import test from 'node:test'
import {flowOf, flowsOf, removeFlow, saveFlow} from '../../hub/beam-flows.js'
import {openJournal} from '../../hub/engine-journal.js'
import {clock} from '../support/clock.js'
import {createStore} from '../support/store.js'

const idOf = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const flow = (number, revision = 1) => ({
  id: idOf(number),
  name: 'Made-up ' + number,
  url: 'https://made-up.example/start',
  steps: [{op: 'click', label: 'Next', role: 'button'}],
  revision
})
// What a save takes: the FLOW and the account that saves it.
const saving = (number, revision) => ({...flow(number, revision), account: 'account_1'})

// The view of Contract J over a plain map, with the changes of a save applied to it.
function table() {
  const texts = new Map()
  const view = {
    row: (name, id) => (name === 'texts' ? (texts.get(id) ?? null) : null),
    rows: name => (name === 'texts' ? [...texts.values()] : [])
  }
  const apply = got => {
    for (const {id, value} of got.changes ?? [])
      if (value === null) texts.delete(id)
      else texts.set(id, value)
    return got
  }
  return {view, apply, texts}
}

test('flows: a save on an older revision is refused, 101 are refused, a remove twice is one', () => {
  const {view, apply, texts} = table()
  assert.deepEqual(apply(saveFlow(view, saving(1))).value, flow(1))
  assert.equal(apply(saveFlow(view, saving(1, 2))).ok, true)
  for (const stale of [flow(1, 2), flow(1, 1), flow(1, 4), flow(2, 2)])
    assert.deepEqual(saveFlow(view, {...stale, account: 'account_1'}), {ok: false, code: 'stale_revision'})

  for (let number = 2; number <= 100; number++) apply(saveFlow(view, saving(number)))
  assert.equal(flowsOf(view).length, 100)
  assert.deepEqual(saveFlow(view, saving(101)), {ok: false, code: 'limit_reached'})
  assert.equal(apply(saveFlow(view, saving(100, 2))).ok, true)

  assert.deepEqual(removeFlow(view, {id: idOf(1), revision: 1}), {ok: false, code: 'stale_revision'})
  const first = apply(removeFlow(view, {id: idOf(1), revision: 2}))
  assert.deepEqual(first.changes, [{table: 'texts', id: 'text_flow_' + idOf(1), value: null}])
  const second = removeFlow(view, {id: idOf(1), revision: 2})
  assert.deepEqual(second, {ok: true, entries: [], changes: [], value: {deleted: idOf(1)}})
  assert.equal(texts.size, 99)
  assert.equal(flowOf(view, idOf(1)), null)
})

test('a save that today would not take is refused and writes nothing', () => {
  const {view} = table()
  const bad = [
    {...flow(1), account: undefined},
    {...saving(1), id: 'not-an-id'},
    {...saving(1), name: ''},
    {...saving(1), url: 'http://made-up.example/'},
    {...saving(1), steps: []},
    {...saving(1), steps: Array(37).fill(flow(1).steps[0])},
    {...saving(1), steps: [{op: 'click', label: 'Next', role: 'menu'}]}
  ]
  for (const input of bad) assert.deepEqual(saveFlow(view, input), {ok: false, code: 'invalid_input'})
})

test('a saved flow passes the journal, stays after a second open of the store and is its account’s', async () => {
  const store = createStore()
  const time = clock({at: 1000})
  const open = () => openJournal({store, clock: time, moves: {}, versions: [1]})
  let journal = await open()
  await journal.transact(view => saveFlow(view, saving(1)), {flush: true, lane: 'owner'})
  await journal.transact(view => saveFlow(view, saving(1, 2)), {flush: true, lane: 'owner'})
  await journal.close()

  journal = await open()
  assert.deepEqual(flowsOf(journal.view), [flow(1, 2)])
  assert.deepEqual(flowOf(journal.view, idOf(1)), flow(1, 2))
  assert.equal(journal.view.text('text_flow_' + idOf(1)).author.id, 'account_1')
  await journal.close()
})
