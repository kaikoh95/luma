// Contract 5.6, 4: how long the row of an ended connection stays in the list.
import assert from 'node:assert/strict'
import test from 'node:test'
import {agentRows} from '../../hub/connector-rows.js'
import {connection} from '../support/journal-entries.js'

const day = 86400000
const now = 1_800_000_000_000

// The list as the page gets it, over one ended connection that was approved and last used 100 days ago.
function listed({endedAt, at}) {
  const used = now - 100 * day
  const record = connection({base: 'ended', approved: {by: 'acct-1', at: used, surface: 'app'}})
  const view = {
    activity: () => [{at: used, kind: 'effect', row: {connection: record.id}}],
    connections: () => [record],
    lastHeld: id => (id === record.id ? endedAt : null),
    waiting: () => [],
    running: () => []
  }
  const access = {
    stateOf: () => ({state: 'ended', code: null}),
    settings: () => ({connections: true}),
    union: () => null
  }
  const {rows} = agentRows({
    view,
    access,
    now: at,
    machines: [{id: 'm-0', name: 'Mac', here: true}],
    served: {},
    seen: {},
    live: {},
    launcher: () => ({node: 'node', script: 'luma.js'}),
    gates: {sentences: () => []},
    signedIn: true
  })
  return rows.map(row => row.connection)
}

test('an ended connection that was approved and last used 100 days ago stays for 30 days from the end by view.lastHeld, and goes after them. Where lastHeld gives null the later of approval and last use counts', () => {
  assert.deepEqual(listed({endedAt: now, at: now}), ['conn_a'])
  assert.deepEqual(listed({endedAt: now, at: now + 30 * day}), ['conn_a'])
  assert.deepEqual(listed({endedAt: now, at: now + 30 * day + 1}), [])
  // No end in the journal: 100 days after the last sign of it the row is gone, and 30 days after that sign it stood.
  assert.deepEqual(listed({endedAt: null, at: now}), [])
  assert.deepEqual(listed({endedAt: null, at: now - 70 * day}), ['conn_a'])
})
