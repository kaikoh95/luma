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
    run: id => journal.view.run(id),
    steps: run => journal.view.steps(run),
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

const head = {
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
  step: null,
  operation: null
}
const opened = (run, parent) => ({
  ...head,
  type: 'run.opened',
  run,
  chat: 'chat_1',
  kind: parent ? 'child' : 'turn',
  contract: 'contract_1',
  registry: 'registry_1',
  turn: null,
  parent,
  deadline: null,
  asked: [],
  automation: null,
  draftedBy: null
})
const read = (run, restrictedTo, more = {}) => ({
  ...head,
  type: 'read',
  run,
  step: 0,
  data: null,
  restrictedTo,
  receipt: {
    v: 1,
    id: 'receipt_' + run,
    operation: 'operation_1',
    action: 'notes.read',
    version: 1,
    target: {kind: 'note', id: 'note_1', revision: null},
    digest: 'digest_1',
    run,
    step: 0,
    epoch: 1,
    executor: {kind: 'coordinator', machine: 'machine_1'},
    attempt: 1,
    outcome: 'succeeded',
    proof: null,
    revision: null,
    evidence: null,
    approver: null,
    requester: head.requester,
    at: 1000
  },
  ...more
})

test('a run that another run opened starts with the restriction of that run, and one without a known parent starts with none', async t => {
  const h = host(t)
  await h.write({entries: [opened('run_a', null)]})
  await h.write({entries: [read('run_a', ['machine_1'])]})
  await h.write({entries: [opened('run_b', 'run_a'), opened('run_c', 'run_gone'), opened('run_d', null)]})
  assert.deepEqual(h.run('run_b').restrictedTo, ['machine_1'])
  assert.equal(h.run('run_c').restrictedTo, 'none')
  assert.equal(h.run('run_d').restrictedTo, 'none')
})

test('what narrows a run narrows the run that opened it, and the one before that, and leaves a run beside it', async t => {
  const h = host(t)
  await h.write({entries: [opened('run_a', null), opened('run_b', 'run_a'), opened('run_c', 'run_b')]})
  await h.write({entries: [opened('run_d', null)]})
  await h.write({entries: [read('run_c', ['machine_1'])]})
  for (const id of ['run_a', 'run_b', 'run_c']) assert.deepEqual(h.run(id).restrictedTo, ['machine_1'])
  assert.equal(h.run('run_d').restrictedTo, 'none')
})

test('a read may say the range that was read, and its step shows it, or null', async t => {
  const h = host(t)
  const step = index => ({
    ...head,
    type: 'step.opened',
    run: 'run_a',
    step: index,
    index,
    action: 'notes.read',
    title: 'Read a note',
    required: true,
    machine: null,
    provider: null,
    inputRevision: null
  })
  const readAt = (index, more) => ({...read('run_a', ['machine_1'], more), step: index})
  await h.write({entries: [opened('run_a', null)]})
  await h.write({entries: [step(0), step(1), step(2)]})
  await h.write({entries: [readAt(0, {range: {from: 0, to: 40}}), readAt(1, {range: {from: 7, to: null}})]})
  await h.write({entries: [readAt(2)]})
  assert.deepEqual(
    h.steps('run_a').map(row => row.range),
    [{from: 0, to: 40}, {from: 7, to: null}, null]
  )
})

test('a range with a field too many or too few, or a number that is not whole and from 0, is refused', async t => {
  const h = host(t)
  await h.write({entries: [opened('run_a', null)]})
  const refused = [
    [{from: 0, to: 1, extra: 2}, 'entries.0.range.extra'],
    [{from: 0}, 'entries.0.range.to'],
    [{from: -1, to: 1}, 'entries.0.range.from'],
    [{from: null, to: 1}, 'entries.0.range.from'],
    [{from: 0, to: 1.5}, 'entries.0.range.to'],
    [null, 'entries.0.range']
  ]
  for (const [range, at] of refused)
    await assert.rejects(h.write({entries: [read('run_a', ['machine_1'], {range})]}), {code: 'invalid_entry', at})
})
