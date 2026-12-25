// The recordings of Beam as rows of the store: they can be read, and nothing writes them any more. All made up.
import assert from 'node:assert/strict'
import test from 'node:test'
import {flowOfInput, flowRow, flowsOf} from '../../hub/beam-flows.js'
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

test('a recording passes the journal, stays after a second open of the store and is its account’s', async () => {
  const store = createStore()
  const time = clock({at: 1000})
  const open = () => openJournal({store, clock: time, moves: {}, versions: [1]})
  let journal = await open()
  const row = flowRow(flowOfInput(flow(1, 2)), {kind: 'owner', id: 'account_1', label: 'none'})
  await journal.transact(() => ({ok: true, changes: [{table: 'texts', id: row.id, value: row}]}), {
    flush: true,
    lane: 'owner'
  })
  await journal.close()

  journal = await open()
  assert.deepEqual(flowsOf(journal.view), [flow(1, 2)])
  assert.equal(journal.view.text('text_flow_' + idOf(1)).author.id, 'account_1')
  await journal.close()
})
