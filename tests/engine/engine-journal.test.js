import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {openJournal} from '../../hub/engine-journal.js'
import {openStore} from '../../hub/engine-store.js'
import {clock} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

// The two forms of a row of clips, as plain data copied from Contract 5.22.
const clip = {
  form: 'clip',
  id: 'clip_1',
  revision: 1,
  account: 'account_1',
  workspace: 'ws_1',
  device: 'device_1',
  kind: 'file',
  text: null,
  name: 'a.txt',
  mime: 'text/plain',
  size: 3,
  fingerprint: 'f1',
  file: {id: 'clip_1', name: 'a.txt', size: 3, raw: 3, pieces: 1},
  createdAt: '2026-01-01T00:00:00.000Z'
}
const policy = {
  form: 'policy',
  id: 'policy_account_1',
  revision: 1,
  account: 'account_1',
  workspace: 'ws_1',
  days: 30
}

// A journal over the real store, in a folder of the test's own. open() again is a restart.
function host(t) {
  const file = join(tempFolder(t), 'store')
  const time = clock({at: 1000})
  let store, journal
  const open = () => {
    store = openStore({file, key: Buffer.alloc(32, 7), id: 'store_1', machine: 'machine_1', program: 'program_1'})
    journal = openJournal({store, clock: time, moves: {}, versions: [1]})
  }
  open()
  t.after(() => journal.close())
  return {
    open,
    close: () => journal.close(),
    put: (id, value) => journal.transact(() => ({changes: [{table: 'clips', id, value}]})),
    write: answer => journal.transact(() => answer),
    row: (table, id) => journal.view.row(table, id),
    rows: table => journal.view.rows(table),
    snapshot: () => store.snapshot()
  }
}

test('a CLIP and a POLICY are written, read, replaced and taken away. A field too many, one that is missing, another form and a wrong days are refused and nothing is written', async t => {
  const h = host(t)
  await h.put(clip.id, clip)
  await h.put(policy.id, policy)
  assert.deepEqual(h.row('clips', clip.id), clip)
  assert.deepEqual(h.row('clips', policy.id), policy)

  const {device, ...short} = clip
  const refused = [
    [{...clip, extra: 'x'}, 'changes.0.value.extra'],
    [short, 'changes.0.value.device'],
    [{...clip, form: 'other'}, 'changes.0.value.form'],
    [{...policy, days: 14}, 'changes.0.value.days']
  ]
  for (const [value, at] of refused) await assert.rejects(h.put(value.id, value), {code: 'invalid_change', at})
  assert.deepEqual(h.rows('clips'), [clip, policy])

  await h.put(policy.id, {...policy, revision: 2, days: 0})
  assert.equal(h.row('clips', policy.id).days, 0)
  await h.put(clip.id, null)
  await h.put(policy.id, null)
  assert.deepEqual(h.rows('clips'), [])
})

test('both forms come back from the real store after it was closed and opened, and stand in its snapshot', async t => {
  const h = host(t)
  await h.put(clip.id, clip)
  await h.put(policy.id, policy)
  await h.close()
  h.open()
  assert.deepEqual(h.rows('clips'), [clip, policy])
  assert.deepEqual(
    h.snapshot().items.map(({table, text}) => [table, JSON.parse(text)]),
    [
      ['clips', clip],
      ['clips', policy]
    ]
  )
})

test('a store that was made before the table opens as before', async t => {
  const h = host(t)
  // Such a store holds rows of the older tables and none of clips.
  const held = {
    id: 'held_1',
    workspace: 'ws_1',
    account: 'account_1',
    item: 'note_1',
    device: 'device_1',
    at: 1,
    base: null,
    change: {},
    on: null,
    closed: null
  }
  await h.write({changes: [{table: 'held', id: held.id, value: held}]})
  await h.close()
  h.open()
  assert.deepEqual(h.rows('held'), [held])
  assert.deepEqual(h.rows('clips'), [])
})

test('a refused row with a code and the connection none is refused with its place, and one without a code opens as before', async t => {
  const h = host(t)
  const row = {
    connection: 'none',
    action: 'none',
    target: 'none',
    state: 'refused',
    receipt: 'none',
    route: 'direct',
    count: 1,
    address: null
  }
  const entry = value => ({
    type: 'activity',
    epoch: 'epoch_1',
    workspace: 'ws_1',
    account: 'account_1',
    requester: {
      kind: 'coordinator',
      id: 'surface_1',
      account: 'account_1',
      machine: 'machine_1',
      grant: 'none',
      origin: 'none'
    },
    run: null,
    step: null,
    operation: null,
    kind: 'refused',
    row: value
  })
  await assert.rejects(h.write({entries: [entry({...row, code: 'limit_reached'})]}), {
    code: 'invalid_entry',
    at: 'entries.0.row.code'
  })
  assert.deepEqual(h.snapshot().log, [])

  await h.write({entries: [entry(row)]})
  await h.close()
  h.open()
  assert.equal(h.snapshot().log.length, 1)
})
