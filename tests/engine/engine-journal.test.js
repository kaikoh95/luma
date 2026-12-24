import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {digestOf} from '../../hub/connector-standing.js'
import {openJournal} from '../../hub/engine-journal.js'
import {openStore} from '../../hub/engine-store.js'
import * as make from '../support/journal-entries.js'
import {createStore} from '../support/store.js'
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

// ---------------------------------------------------------------- the journal over the store of the tests

// Contract S, moves.
const others = [
  'done',
  'running',
  'waiting',
  'reported',
  'blocked',
  'denied',
  'unavailable',
  'stopped',
  'failed',
  'unknown'
].filter(state => state !== 'running')
const moves = {
  running: others,
  waiting: ['running', 'denied', 'stopped', 'blocked', 'unavailable', 'failed'],
  reported: ['done', 'unknown'],
  blocked: ['running', 'denied', 'stopped', 'failed'],
  unavailable: ['running', 'stopped'],
  unknown: ['done', 'reported', 'failed', 'stopped', 'blocked'],
  done: [],
  denied: [],
  stopped: [],
  failed: []
}
// Contract J, PINNING: contractVersion 1 and the one before it.
const versions = [1, 0]

const openOn = (store, time) => openJournal({store, clock: time, moves, versions})
const fresh = () => {
  const time = clock({at: 1000}),
    store = createStore({clock: time})
  return {time, store, journal: openOn(store, time)}
}
const put = (journal, entries, changes = [], options = {}) =>
  journal.transact(() => ({entries, changes, value: 'ok'}), options)
// What stands in a store: every entry and every row.
const picture = store => {
  const reader = store.copy(),
    {entries, tables} = reader.open()
  reader.close()
  const rows = Object.entries(tables)
    .filter(([, map]) => map.size)
    .map(([name, map]) => [name, [...map]])
  return {entries, rows}
}
const turn = () => new Promise(done => setImmediate(done))
const invalid = at => ({code: 'invalid_entry', at})
const badRow = at => ({code: 'invalid_change', at})
const names = (value, list) => assert.deepEqual(Object.keys(value).sort(), list.split(' ').sort())

const steered = (x, text = 'text_s') => make.head({type: 'steered', text, applied: 'held'}, x)
const event = (name, value, x) => make.head({type: 'event', name, value}, x)
const delivered = x => make.head({type: 'delivered'}, x)
const setting = (name, value, x) => make.head({type: 'setting', name, value}, x)
const connected = record => make.head({type: 'connection', record})
const declined = (decline, machine, until) => make.head({type: 'declined', decline, machine, until})
const staged = (draft, x, body) =>
  make.head(
    {
      type: 'draft.staged',
      draft,
      target: make.target,
      base: 1,
      patch: 'text_p',
      patchDigest: 'p',
      author: make.author,
      expires: 9,
      ...body
    },
    x
  )
const closedDraft = (draft, how, x) => make.head({type: 'draft.closed', draft, how}, x)
const closedCard = (handoff, how, x) => make.head({type: 'handoff.closed', handoff, how}, x)
const paused = by => make.head({type: 'paused', by})
const continued = by => make.head({type: 'continued', by})
const stopAsked = by => make.head({type: 'stop.asked', by})
const stopConfirmed = by => make.head({type: 'stop.confirmed', by})
const withdrawn = (launch, x) => make.head({type: 'withdrawn', launch, reason: 'stopped'}, x)
const readEntry = (x, body) =>
  make.head(
    {
      type: 'read',
      receipt: make.receipt({id: 'rcpt_r', outcome: 'done'}),
      data: null,
      restrictedTo: ['m-1'],
      ...body
    },
    {step: 0, ...x}
  )
const launchSettled = (x, body) =>
  make.head(
    {
      type: 'launch.settled',
      receipt: make.receipt({id: 'rcpt_l', outcome: 'reported'}),
      report: null,
      files: [],
      usage: null,
      ...body
    },
    {step: 0, ...x}
  )
// The ROW and the usage row of Contract L, without seq and at.
const actRow = x => ({
  connection: 'conn_a',
  action: 'web.read',
  target: 'addr_a',
  state: 'done',
  receipt: 'rcpt_1',
  route: 'direct',
  count: 1,
  address: {domain: 'example.test', digest: 'd', length: 20},
  ...x
})
const useRow = x => ({
  requester: make.actorRef,
  run: 'run_1',
  call: 'call_1',
  kind: 'turn',
  input: 1,
  cacheRead: 0,
  cacheWrite: 0,
  output: 1,
  reasoning: 0,
  source: 'provider',
  price: 'unpriced',
  ...x
})
const activity = (kind, row, x) => make.head({type: 'activity', kind, row}, x)
const price = x => ({
  currency: 'USD',
  source: 'list',
  at: 1,
  input: 1,
  cacheRead: null,
  cacheWrite: 0,
  output: 2,
  ...x
})

// One whole entry of each of the 30 types of Contract J, TYPES. Each is taken after run.opened of run_1.
const samples = () => ({
  'run.opened': make.runOpened({run: 'run_2'}),
  'operation.reserved': make.reserved(),
  'step.opened': make.stepOpened(),
  'call.intended': make.callIntended(),
  'call.settled': make.callSettled(),
  'draft.staged': staged('draft_1'),
  'draft.closed': closedDraft('draft_1', 'saved'),
  'handoff.raised': make.raised(),
  'handoff.answered': make.answered(),
  'handoff.closed': closedCard('hand_1', 'expired'),
  'effect.intended': make.intended(),
  'effect.settled': make.settledEffect(),
  'launch.intended': make.launchIntended(),
  'launch.settled': launchSettled(),
  withdrawn: withdrawn('op_launch'),
  'stop.asked': stopAsked(make.ownerRef),
  'stop.confirmed': stopConfirmed('executor'),
  steered: steered(),
  paused: paused(make.ownerRef),
  continued: continued(make.ownerRef),
  state: make.stateEntry('run', 'running', 'done'),
  'limit.reserved': make.limitReserved(),
  'limit.settled': make.limitSettled(),
  read: readEntry(),
  delivered: delivered(),
  declined: declined('dd', 'm-1', 5000),
  connection: connected(make.connection()),
  setting: setting('connections', true),
  activity: activity('effect', actRow()),
  event: event('learn', false)
})

test('two transactions never see the same state', async () => {
  const {journal} = fresh()
  await put(journal, [make.runOpened()])
  const next = () =>
    journal.transact(view => {
      const count = view.run('run_1').steers.length
      return {entries: [steered({}, 'text_' + count)], value: count}
    })
  assert.deepEqual(await Promise.all([next(), next(), next()]), [0, 1, 2])
  await journal.close()
})

// The order in which jobs are taken that all wait while a first one is in hand.
const served = async (journal, jobs) => {
  const order = []
  let rest
  await journal.transact(() => {
    rest = jobs.map(([name, lane]) =>
      journal.transact(
        () => {
          order.push(name)
          return {}
        },
        {lane}
      )
    )
    return {}
  })
  await Promise.all(rest)
  return order
}

test("an owner's transaction goes before those that wait", async () => {
  const {journal} = fresh()
  const order = await served(journal, [
    ['background', 'background'],
    ['usual', 'usual'],
    ['owner', 'owner']
  ])
  assert.deepEqual(order, ['owner', 'usual', 'background'])
  await journal.close()
})

test('a usual transaction goes before a background one that waited longer', async () => {
  const {journal} = fresh()
  const order = await served(journal, [
    ['background', 'background'],
    ['usual', 'usual']
  ])
  assert.deepEqual(order, ['usual', 'background'])
  await journal.close()
})

test('a transaction that throws writes nothing, and its own error reaches the caller', async () => {
  const {store, journal} = fresh()
  const boom = new Error('boom')
  await assert.rejects(
    journal.transact(
      () => {
        throw boom
      },
      {flush: true}
    ),
    error => error === boom
  )
  assert.equal(store.counts().appends, 0)
  await journal.close()
})

test('a transaction that answers with a promise is refused and writes nothing', async () => {
  const {store, journal} = fresh()
  await assert.rejects(
    journal.transact(async () => ({entries: [make.runOpened()]})),
    /synchronous/
  )
  assert.equal(store.counts().appends, 0)
  assert.equal(journal.view.run('run_1'), null)
  await journal.close()
})

test('a transaction with nothing to write answers its value and appends nothing', async () => {
  const {store, journal} = fresh()
  assert.equal(await journal.transact(() => ({entries: [], changes: [], value: 7}), {flush: true}), 7)
  assert.equal(await journal.transact(() => ({value: 8})), 8)
  assert.equal(store.counts().appends, 0)
  await journal.close()
})

test('a transaction can decide inside itself whether its append is flushed', async () => {
  const {store, journal} = fresh()
  await journal.transact(() => ({entries: [delivered()], flush: true}), {flush: false})
  assert.equal(store.counts().flushes, 1)
  await journal.transact(() => ({entries: [delivered()], flush: false}), {flush: true})
  assert.deepEqual([store.counts().appends, store.counts().flushes], [2, 1])
  await journal.close()
})

test('the journal alone sets version, sequence and time, and an entry that brings one of them is refused', async () => {
  const {store, journal} = fresh()
  for (const [name, value] of [
    ['v', 1],
    ['seq', 1],
    ['at', 1000]
  ])
    await assert.rejects(put(journal, [{...make.runOpened(), [name]: value}]), invalid('entries.0.' + name))
  assert.equal(store.counts().appends, 0)
  await put(journal, [make.runOpened(), make.reserved()])
  assert.deepEqual(
    journal.after('run_1', 0).map(({v, seq, at}) => [v, seq, at]),
    [
      [1, 1, 1000],
      [1, 2, 1000]
    ]
  )
  await journal.close()
})

test('a failed append applies nothing', async () => {
  const {store, journal} = fresh()
  store.fault({when: 'before'})
  await assert.rejects(put(journal, [make.runOpened()], [make.noteRow('note-1')]), {message: 'not_stored'})
  assert.equal(journal.view.run('run_1'), null)
  assert.equal(journal.view.row('notes', 'note-1'), null)
  assert.equal(journal.view.epoch(), null)
  assert.deepEqual(journal.after('run_1', 0), [])
  await journal.close()
})

test('an append that was stored and whose answer was lost is found again and applied once', async () => {
  for (const when of ['after-entries', 'after-flush']) {
    const {store, journal} = fresh()
    store.fault({when})
    assert.equal(await put(journal, [make.runOpened(), make.reserved()]), 'ok', when)
    assert.deepEqual(journal.view.run('run_1').operations, ['op_1'])
    assert.equal(journal.after('run_1', 0).length, 2)
    assert.equal(picture(store).entries.length, 2)
    await journal.close()
  }
})

test('a rows-only append that lost its answer is found by the last change of each row', async () => {
  const {store, journal} = fresh()
  store.fault({when: 'after-flush'})
  const changes = [make.noteRow('note-1'), make.noteRow('note-1', {revision: 2}), make.noteRow('note-2')]
  assert.equal(await put(journal, [], changes, {flush: true}), 'ok')
  assert.equal(journal.view.row('notes', 'note-1').revision, 2)
  assert.equal(journal.view.row('notes', 'note-2').revision, 1)
  await journal.close()
})

// A store that dies with its fault: what was not flushed is gone and nobody opens it again in this process.
const mortal = store => {
  let dead = false
  return {
    ...store,
    open() {
      if (dead) throw new Error('writer_held')
      return store.open()
    },
    async append(batch) {
      try {
        return await store.append(batch)
      } catch (error) {
        dead = true
        store.crash()
        throw error
      }
    },
    close() {
      if (!dead) store.close()
    }
  }
}

test('a crash at every append point leaves the state before or after it and nothing between', async () => {
  // One command: three appends, each with entries that must be flushed, the second with its row.
  const steps = [
    journal => put(journal, [make.runOpened(), make.reserved(), make.limitReserved(), make.stepOpened()]),
    journal => put(journal, [make.intended()], [make.noteRow('note-1', {revision: 2})]),
    journal => put(journal, [make.settledEffect(), make.limitSettled(), make.stateEntry(0, 'running', 'done')])
  ]
  const clean = fresh(),
    states = [picture(clean.store)]
  for (const step of steps) {
    await step(clean.journal)
    states.push(picture(clean.store))
  }
  await clean.journal.close()
  // The store faults of Contract J but after-changes, and how many of the appends each leaves.
  const faults = [
    ['before', -1],
    ['after-entries', -1],
    ['after-flush', 0],
    ['lost-unflushed', -1]
  ]
  for (const at of [1, 2, 3])
    for (const [when, offset] of faults) {
      const time = clock({at: 1000}),
        store = createStore({clock: time})
      store.fault({at, when})
      const journal = openOn(mortal(store), time)
      for (const step of steps.slice(0, at)) await step(journal).catch(() => {})
      store.crash()
      assert.deepEqual(picture(store), states[at + offset], when + ' ' + at)
      const again = openOn(store, time)
      assert.equal(again.view.run('run_1') === null, at + offset === 0, when + ' ' + at)
      await again.close()
    }
})

test('a journal opened again over the same store has the same view and goes on with the next sequence number', async () => {
  const {time, store, journal} = fresh()
  await put(
    journal,
    [make.runOpened(), make.reserved(), make.stepOpened(), make.callIntended()],
    [make.noteRow('note-1')]
  )
  const read = view => [
    view.run('run_1'),
    view.steps('run_1'),
    view.operation('op_1'),
    view.call('call_1'),
    view.rows('notes'),
    view.epoch()
  ]
  const before = read(journal.view)
  await journal.close()
  const again = openOn(store, time)
  assert.deepEqual(read(again.view), before)
  await put(again, [delivered()])
  assert.equal(again.after('run_1', 0).at(-1).seq, 5)
  await again.close()
})

test('a second writer on the store closes the old journal, and every later call of it is refused', async () => {
  const time = clock({at: 1000}),
    store = createStore({clock: time})
  let taken = false
  // The other writer takes the store between the close and the open of the old journal.
  const contested = {
    ...store,
    close() {
      store.close()
      if (!taken) {
        taken = true
        store.open()
      }
    }
  }
  const journal = openOn(contested, time)
  const waiting = assert.rejects(journal.changed('run_1'), {message: 'writer_held'})
  store.fault({when: 'before'})
  await assert.rejects(put(journal, [make.runOpened()]), {message: 'writer_held'})
  await waiting
  let ran = false
  await assert.rejects(
    journal.transact(() => {
      ran = true
      return {}
    }),
    {message: 'writer_held'}
  )
  await assert.rejects(journal.changed('run_1'), {message: 'writer_held'})
  assert.equal(ran, false)
  assert.equal(store.counts().appends, 0)
})

test('closing the journal lets the append in hand end and refuses what waits behind it', async () => {
  const time = clock({at: 1000}),
    store = createStore({clock: time, latencyMs: 5})
  const journal = openOn(store, time)
  const inHand = put(journal, [make.runOpened()])
  await turn()
  let ran = false
  const behind = assert.rejects(
    journal.transact(() => {
      ran = true
      return {}
    }),
    {message: 'closed'}
  )
  let closed = false
  const closing = journal.close().then(() => {
    closed = true
  })
  await behind
  assert.equal(closed, false)
  await time.advance(5)
  assert.equal(await inHand, 'ok')
  await closing
  assert.equal(ran, false)
  assert.equal(picture(store).entries.length, 1)
  await assert.rejects(put(journal, [delivered()]), {message: 'closed'})
  store.open()
  store.close()
})

// Contract J, TYPES, the mark F.
const marked = [
  'run.opened',
  'operation.reserved',
  'call.intended',
  'call.settled',
  'draft.staged',
  'draft.closed',
  'handoff.raised',
  'handoff.answered',
  'effect.intended',
  'effect.settled',
  'launch.intended',
  'launch.settled',
  'withdrawn',
  'stop.asked',
  'steered',
  'state',
  'limit.reserved',
  'declined',
  'connection',
  'setting'
]

test('every entry that must stand before what follows is flushed although no caller asked', async () => {
  for (const type of marked) {
    const {store, journal} = fresh()
    await put(journal, [make.runOpened()])
    const before = store.counts().flushes
    await put(journal, [samples()[type]], [], {flush: false})
    assert.equal(store.counts().flushes, before + 1, type)
    await journal.close()
  }
})

test('progress is never flushed', async () => {
  const {store, journal} = fresh()
  await put(journal, [make.runOpened()])
  const before = store.counts().flushes
  await put(journal, [event('progress', 'half')], [], {flush: true})
  await journal.transact(() => ({entries: [event('progress', 'more')], flush: true}))
  assert.equal(store.counts().flushes, before)
  store.crash()
  assert.deepEqual(
    picture(store).entries.map(entry => entry.type),
    ['run.opened']
  )
})

test('a read is not flushed for its own sake', async () => {
  const {store, journal} = fresh()
  await put(journal, [make.runOpened()])
  const before = store.counts().flushes
  await put(journal, [readEntry()])
  assert.equal(store.counts().flushes, before)
  await journal.close()
})

test('each of the 30 entry types is taken, and an entry of any other type is refused', async () => {
  const all = samples()
  assert.equal(Object.keys(all).length, 30)
  for (const [type, entry] of Object.entries(all)) {
    assert.equal(entry.type, type)
    const {journal} = fresh()
    await put(journal, [make.runOpened()])
    assert.equal(await put(journal, [entry]), 'ok', type)
    await journal.close()
  }
  const {store, journal} = fresh()
  for (const type of ['run.closed', 'no.such', 'toString', undefined])
    await assert.rejects(put(journal, [make.head({type})]), invalid('entries.0.type'), String(type))
  assert.equal(store.counts().appends, 0)
  await journal.close()
})

test('an entry with an unknown field, a channel, a capability, a key, a secret or a label outside its two places is refused', async () => {
  const {store, journal} = fresh()
  const refused = [
    [make.reserved({note: 'free text'}), 'note'],
    [make.reserved({channel: 'x'}), 'channel'],
    [make.reserved({capability: 'x'}), 'capability'],
    [make.reserved({key: 'x'}), 'key'],
    [make.reserved({secret: 'x'}), 'secret'],
    [make.reserved({label: 'x'}), 'label'],
    [make.reserved({requester: {...make.actorRef, label: 'mine'}}), 'requester.label'],
    [make.reserved({admission: make.admission({channel: 'x'})}), 'admission.channel'],
    [make.callIntended({route: make.route({secret: 'x'})}), 'route.secret'],
    [staged('draft_1', {}, {author: {...make.author, label: 'mine'}}), 'author.label'],
    [event('progress', {channel: 'x'}), 'value.channel'],
    [event('progress', {capability: 'x'}), 'value.capability'],
    [setting('connections', {key: 'x'}), 'value.key'],
    [setting('connections', {secret: 'x'}), 'value.secret'],
    [setting('connections', {label: 'mine'}), 'value.label']
  ]
  for (const [entry, place] of refused)
    await assert.rejects(put(journal, [entry]), invalid('entries.0.' + place), place)
  assert.equal(store.counts().appends, 0)
  // The two bodies that hold a label.
  await put(journal, [connected(make.connection()), make.launchIntended({label: 'mine'})])
  assert.equal(journal.view.connection('conn_a').label, 'mine')
  assert.equal(journal.view.launch('op_launch').label, 'mine')
  await journal.close()
})

const without = (value, name) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== name))

test('an entry, a receipt or an approver that lacks a field is refused with the place of that field', async () => {
  const {store, journal} = fresh()
  const refused = async (entry, place) => assert.rejects(put(journal, [entry]), invalid('entries.0.' + place), place)
  for (const name of ['epoch', 'workspace', 'account', 'requester', 'run', 'step', 'operation', 'chat', 'asked'])
    await refused(without(make.runOpened(), name), name)
  for (const name of 'v id operation action version target digest run step epoch executor attempt outcome proof revision evidence approver requester at'.split(
    ' '
  ))
    await refused(make.settledEffect({receipt: without(make.receipt(), name)}), 'receipt.' + name)
  for (const name of ['kind', 'id', 'surface', 'proofClass', 'card', 'digest', 'at']) {
    const approver = without(make.approver(), name)
    await refused(make.intended({approver}), 'approver.' + name)
    await refused(make.settledEffect({receipt: make.receipt({approver})}), 'receipt.approver.' + name)
  }
  assert.equal(store.counts().appends, 0)
  await journal.close()
})

// Contract J, TYPES, and the forms of Contracts Q, S, U and L: for each type the fields that take null, and the
// fields that do not.
const nulls = () => {
  const receipt = make.receipt({approver: make.approver()})
  const inReceipt = 'run step proof revision evidence approver target.revision'.split(' ').map(n => 'receipt.' + n)
  const notInReceipt = 'id operation action version digest epoch executor attempt outcome requester at'
    .split(' ')
    .map(n => 'receipt.' + n)
  const row = (entry, takes, refuses) => ({
    entry,
    takes: takes === '' ? [] : takes.split(' '),
    refuses: refuses.split(' ')
  })
  const full = {
    ...samples(),
    'effect.intended': make.intended({draft: 'draft_1', approver: make.approver()}),
    'effect.settled': make.settledEffect({receipt}),
    'handoff.answered': make.answered({}, {choice: 'x', text: 'text_a'}),
    'launch.settled': launchSettled({}, {receipt, report: 'text_r', usage: make.usage()}),
    'limit.reserved': make.limitReserved({parent: 'resv_0', money: 1}),
    'limit.settled': make.limitSettled({}, make.amounts()),
    read: readEntry({}, {receipt, data: 'text_d', range: {from: 0, to: 1}})
  }
  return [
    row(
      make.runOpened({run: 'run_2', about: {kind: 'goal', id: 'goal_1'}}),
      'turn parent deadline automation draftedBy about',
      'type epoch workspace account requester chat kind contract registry asked about.id'
    ),
    row(
      full['operation.reserved'],
      'chat keySha separateFrom deadline base commit target.revision admission.switches',
      'action version digest input origin minted target target.id admission admission.via'
    ),
    row(full['step.opened'], 'machine provider inputRevision', 'index action title required'),
    row(
      full['call.intended'],
      'route.effort',
      'call purpose route route.model parts transportBytes restrictedTo caps attempt price'
    ),
    row(full['call.settled'], 'reply', 'call outcome kept usage partial'),
    row(full['draft.staged'], 'base target.revision', 'draft target patch patchDigest author expires'),
    row(full['draft.closed'], '', 'draft how'),
    row(
      full['handoff.raised'],
      'reason candidates decline prompt target.revision pinned.0.revision',
      'handoff class target digest card pinned pinned.0.sha expires control private answerers'
    ),
    row(full['handoff.answered'], 'choice text', 'handoff decision digest by surface proofClass'),
    row(full['handoff.closed'], '', 'handoff how'),
    row(full['effect.intended'], 'draft approver target.revision', 'receiptId digest target executor deadline'),
    row(full['effect.settled'], inReceipt.join(' '), ['receipt', ...notInReceipt].join(' ')),
    row(
      full['launch.intended'],
      'label launch.continuity launch.effort launch.approver launch.resultTo.turn launch.target.revision',
      'launch launch.goal launch.machine launch.inputs attempt price'
    ),
    row(full['launch.settled'], [...inReceipt, 'report', 'usage'].join(' '), ['receipt', 'files'].join(' ')),
    row(full.withdrawn, 'launch', 'reason'),
    row(full['stop.asked'], '', 'by'),
    row(full['stop.confirmed'], '', 'by'),
    row(full.steered, '', 'text applied'),
    row(full.paused, '', 'by'),
    row(full.continued, '', 'by'),
    row(full.state, 'reason', 'of from to'),
    row(full['limit.reserved'], 'parent money', 'actor reservation runs dispatches calls wallMs raises localMs'),
    row(full['limit.settled'], 'used used.money', 'reservation bound used.calls'),
    row(
      full.read,
      [...inReceipt, 'data', 'range.to'].join(' '),
      ['receipt', 'restrictedTo', 'range', 'range.from', ...notInReceipt].join(' ')
    ),
    row(full.delivered, 'run step operation', 'type epoch workspace account requester'),
    row(full.declined, '', 'decline machine until'),
    row(full.connection, 'record.approved record.lastUse', 'record record.id record.label record.base record.holds'),
    row(full.setting, 'value', 'name'),
    row(full.activity, 'row.address', 'kind row row.connection row.count'),
    row(full.event, 'value', 'name')
  ]
}

test('each entry type takes null only in the fields where the contract has it', async () => {
  const table = nulls()
  assert.deepEqual(
    table.map(({entry}) => entry.type),
    Object.keys(samples())
  )
  const wrong = []
  for (const {entry, takes, refuses} of table)
    for (const [path, expected] of [...takes.map(p => [p, true]), ...refuses.map(p => [p, false])]) {
      const changed = structuredClone(entry),
        keys = path.split('.')
      keys.slice(0, -1).reduce((at, key) => at[key], changed)[keys.at(-1)] = null
      const {journal} = fresh()
      await put(journal, [make.runOpened()])
      // A state change that is null does not start from the state that stands either, so it is refused all the same.
      const taken = await put(journal, [changed]).then(
        () => true,
        () => false
      )
      if (taken !== expected) wrong.push(entry.type + ' ' + path + (taken ? ' taken' : ' refused'))
      await journal.close()
    }
  assert.deepEqual(wrong, [])
})

test('a row of a table that is not named, or under another ID than its own, is refused', async () => {
  const {store, journal} = fresh()
  for (const table of ['secrets', 'rows', 'toString'])
    await assert.rejects(put(journal, [], [{table, id: 'x', value: {}}]), badRow('changes.0.table'), table)
  await assert.rejects(put(journal, [], [{table: 'secrets', id: 'x', value: null}]), badRow('changes.0.table'))
  await assert.rejects(
    put(journal, [], [{table: 'notes', id: 'other', value: make.item('note-1')}]),
    badRow('changes.0.value.id')
  )
  assert.equal(store.counts().appends, 0)
  await journal.close()
})

// Contract J, ITEM ROW.
const itemFields =
  'kind id revision title account workspace author draftedBy withheld restrictedTo draftOf ownerOfChat universe status operation digest body'.split(
    ' '
  )

test('an item row with a field missing, one too many or an unknown kind is refused with its place', async () => {
  const {store, journal} = fresh()
  const refused = (value, place) =>
    assert.rejects(put(journal, [], [{table: 'notes', id: 'note-1', value}]), badRow('changes.0.value.' + place), place)
  for (const name of itemFields) await refused(without(make.item('note-1'), name), name)
  await refused(make.item('note-1', {extra: 1}), 'extra')
  await refused(make.item('note-1', {kind: 'clip'}), 'kind')
  assert.equal(store.counts().appends, 0)
  await journal.close()
})

test('a row revision is a whole number from 1', async () => {
  const {journal} = fresh()
  for (const revision of [0, -1, 1.5, '1', null])
    await assert.rejects(
      put(journal, [], [make.noteRow('note-1', {revision})]),
      badRow('changes.0.value.revision'),
      String(revision)
    )
  await put(journal, [], [make.noteRow('note-1', {revision: 1})])
  await journal.close()
})

test('an entry of the previous contract version is read, and one of an unknown version stops the opening', async () => {
  const time = clock({at: 1000}),
    store = createStore({clock: time})
  const plant = async entry => {
    store.open()
    await store.append({entries: [entry], changes: [], flush: true})
    store.close()
  }
  await plant({v: 0, seq: 1, at: 1, ...make.runOpened()})
  const journal = openOn(store, time)
  assert.equal(journal.view.run('run_1').state, 'running')
  await put(journal, [make.reserved()])
  assert.deepEqual(
    journal.after('run_1', 0).map(entry => [entry.v, entry.seq]),
    [
      [0, 1],
      [1, 2]
    ]
  )
  await journal.close()
  await plant({v: 7, seq: 3, at: 3, ...make.runOpened({run: 'run_2'})})
  assert.throws(() => openOn(store, time), /unknown_version/)
  // A refused opening leaves no writer behind.
  store.open()
  store.close()
})

test('a call or a launch from before prices were kept reads as unpriced', async () => {
  const {time, store, journal} = fresh()
  const call = make.callIntended(),
    launched = make.launchIntended()
  assert.ok(!('price' in call) && !('price' in launched))
  await put(journal, [make.runOpened(), call, launched])
  await journal.close()
  const again = openOn(store, time)
  assert.equal(again.view.call('call_1').price, 'unpriced')
  assert.equal(again.view.launch('op_launch').price, 'unpriced')
  await again.close()
})

test('a run that was opened without naming a goal or a schedule reads as being about none', async () => {
  const {journal} = fresh()
  const entry = make.runOpened()
  assert.ok(!('about' in entry))
  await put(journal, [entry])
  assert.equal(journal.view.run('run_1').about, null)
  await journal.close()
})

test('only a state entry moves a state', async () => {
  const {journal} = fresh()
  await put(journal, [make.runOpened(), make.reserved(), make.limitReserved(), make.stepOpened()])
  await put(journal, [make.raised(), make.answered(), make.intended()])
  await put(journal, [make.settledEffect(), make.limitSettled(), stopAsked(make.ownerRef), stopConfirmed('provider')])
  await put(journal, [paused(make.ownerRef), delivered()])
  assert.equal(journal.view.run('run_1').state, 'running')
  assert.equal(journal.view.steps('run_1')[0].state, 'running')
  await put(journal, [make.stateEntry(0, 'running', 'done'), make.stateEntry('run', 'running', 'done')])
  assert.equal(journal.view.run('run_1').state, 'done')
  assert.equal(journal.view.steps('run_1')[0].state, 'done')
  await journal.close()
})

test('a state change that does not start from the state that stands, or that the contract does not allow, is refused', async () => {
  const {store, journal} = fresh()
  await put(journal, [make.runOpened(), make.stepOpened()])
  const refused = (entries, place = 'entries.0.to') => assert.rejects(put(journal, entries), invalid(place))
  await refused([make.stateEntry('run', 'waiting', 'running')])
  await refused([make.stateEntry(0, 'blocked', 'running')])
  await refused([make.stateEntry('run', 'running', 'running')])
  await put(journal, [make.stateEntry('run', 'running', 'waiting')])
  await refused([make.stateEntry('run', 'waiting', 'done')])
  await put(journal, [make.stateEntry(0, 'running', 'done')])
  await refused([make.stateEntry(0, 'done', 'failed')])
  // The second change of one append starts from where the first one left it.
  const appends = store.counts().appends
  await refused(
    [make.stateEntry('run', 'waiting', 'running'), make.stateEntry('run', 'waiting', 'running')],
    'entries.1.to'
  )
  assert.equal(store.counts().appends, appends)
  assert.equal(journal.view.run('run_1').state, 'waiting')
  await journal.close()
})

test('a read step that is opened together with its read starts in the outcome of its receipt', async () => {
  const {time, store, journal} = fresh()
  const receipt = make.receipt({id: 'rcpt_r', outcome: 'blocked'})
  await put(journal, [make.runOpened(), make.stepOpened(), readEntry({}, {receipt})])
  assert.equal(journal.view.steps('run_1')[0].state, 'blocked')
  assert.equal(journal.view.run('run_1').state, 'running')
  await journal.close()
  const again = openOn(store, time)
  assert.equal(again.view.steps('run_1')[0].state, 'blocked')
  await again.close()
})

test('the newest answer is the one with the higher sequence number, also when the clock went back', async () => {
  const {time, store, journal} = fresh()
  const cards = id => make.raised({}, {handoff: id})
  await put(journal, [make.runOpened(), make.reserved(), cards('hand_1'), cards('hand_2')])
  await put(journal, [make.answered({}, {handoff: 'hand_2'})])
  await journal.close()
  const again = openOn(store, time.skew(-500))
  await put(again, [make.answered({}, {handoff: 'hand_1'})])
  assert.ok(again.view.handoff('hand_1').answeredAt < again.view.handoff('hand_2').answeredAt)
  assert.equal(again.view.answered('op_1', ['approval']).id, 'hand_1')
  await again.close()
})

test("asking twice from one place in a run's history gives the same events in order", async () => {
  const {journal} = fresh()
  await put(journal, [make.runOpened(), make.reserved()])
  await put(journal, [make.runOpened({run: 'run_2'}), make.stepOpened(), delivered()])
  const first = journal.after('run_1', 1)
  assert.deepEqual(
    first.map(entry => entry.seq),
    [2, 4, 5]
  )
  assert.deepEqual(journal.after('run_1', 1), first)
  await journal.close()
})

test('waiting for a change ends at the next entry of that run and not at one of another run', async () => {
  const {journal} = fresh()
  let ended = false
  const next = journal.changed('run_1').then(() => {
    ended = true
  })
  await put(journal, [make.runOpened({run: 'run_2'})])
  await turn()
  assert.equal(ended, false)
  await put(journal, [make.runOpened()])
  await next
  assert.equal(ended, true)
  await journal.close()
})

test('waiting for a change ends when the caller gives it up', async () => {
  const {journal} = fresh()
  const abort = new AbortController(),
    reason = new Error('gave up')
  const next = assert.rejects(journal.changed('run_1', abort.signal), error => error === reason)
  abort.abort(reason)
  await next
  await assert.rejects(journal.changed('run_1', abort.signal), error => error === reason)
  await journal.close()
})

test('what a reader changes in an answer does not change the journal', async () => {
  const {journal} = fresh()
  await put(journal, [make.runOpened(), make.reserved(), make.stepOpened()], [make.noteRow('note-1')])
  const read = () => [
    journal.view.run('run_1'),
    journal.view.operation('op_1'),
    journal.view.steps('run_1'),
    journal.view.rows('notes'),
    journal.after('run_1', 0)
  ]
  const before = read()
  const [run, operation, steps, rows, events] = read()
  run.operations.push('other')
  operation.target.id = 'other'
  steps[0].title = 'other'
  rows[0].body.text = 'other'
  events[0].chat = 'other'
  assert.deepEqual(read(), before)
  await journal.close()
})

// Contract J, VIEW: each function, with what it takes.
const finds = {
  row: ['notes', 'x'],
  text: ['x'],
  run: ['x'],
  runByOperation: ['x'],
  operation: ['x'],
  call: ['x'],
  draft: ['x'],
  handoff: ['x'],
  answered: ['x', ['save']],
  launch: ['x'],
  receipt: ['x'],
  chat: ['x'],
  connection: ['x'],
  setting: ['x'],
  lastHeld: ['x'],
  epoch: []
}
const lists = {
  rows: ['notes'],
  steps: ['x'],
  openByDigest: ['a', 'd'],
  drafts: ['a'],
  waiting: [{}],
  receipts: ['x'],
  reservations: ['x'],
  commit: ['x'],
  saves: ['x'],
  intents: ['x'],
  running: [null],
  connections: [],
  recent: [null, null],
  runsAbout: ['goal', 'x'],
  unsettled: [],
  chats: [],
  activity: []
}

test('a view function that finds nothing answers null, and one that lists answers an empty list', async () => {
  const {journal} = fresh(),
    view = journal.view
  for (const [name, args] of Object.entries(finds)) assert.equal(view[name](...args), null, name)
  for (const [name, args] of Object.entries(lists)) assert.deepEqual(view[name](...args), [], name)
  await journal.close()
})

test('each function of the view answers the fields of the contract and no other', async () => {
  const {journal} = fresh(),
    view = journal.view
  assert.deepEqual(
    Object.keys(view).sort(),
    [
      ...Object.keys(finds),
      ...Object.keys(lists),
      'used',
      'decline',
      'activitySeq',
      'step',
      'receiptsOf',
      'stepRows'
    ].sort()
  )
  const zero = make.amounts(),
    amounts = Object.keys(zero).join(' ')
  await put(
    journal,
    [make.runOpened(), make.reserved(), make.limitReserved(), make.stepOpened(), make.callIntended()],
    [make.noteRow('note-1'), make.textRow('text_in', '{}')]
  )
  await put(journal, [
    make.raised(),
    make.launchIntended(),
    staged('draft_1'),
    steered(),
    connected(make.connection()),
    declined('dd', 'm-1', 5000),
    make.intended(),
    make.reserved({operation: 'op_save', target: {kind: 'draft', id: 'draft_1', revision: null}, commit: 'op_1'}),
    activity('effect', actRow())
  ])
  names(
    view.run('run_1'),
    'id operation chat turn kind parent contract registry asked deadline automation draftedBy about requester workspace account epoch at state reason paused pausedBy stop confirmed learn restrictedTo addresses operations calls launches handoffs children steers openedSeq seq'
  )
  assert.deepEqual(view.runByOperation('op_save'), view.run('run_1'))
  names(view.run('run_1').steers[0], 'text applied at seq')
  names(
    view.steps('run_1')[0],
    'index action title required machine provider inputRevision operation state reason approval attempt receipt data range at seq'
  )
  names(
    view.call('call_1'),
    'call run step operation at seq purpose route parts transportBytes caps attempt price settled'
  )
  names(view.launch('op_launch'), 'launch run step operation at seq attempt label price settled withdrawn')
  names(view.running(null)[0], 'run operation step actor chat at')
  names(view.used(null, 0), 'settled open')
  names(view.used(null, 0).open, amounts)
  names(view.used(null, 0).settled, amounts)
  names(view.reservations('op_1')[0], 'reservation actor parent run at ' + amounts)
  const operationFields =
    'action version target digest input chat origin keySha minted separateFrom deadline base commit admission operation run step at requester workspace account delivered'
  for (const row of [
    view.operation('op_1'),
    view.openByDigest('connection:conn_a', 'd1')[0],
    view.commit('op_1')[0],
    view.saves('draft_1')[0],
    view.recent(null, null)[0]
  ])
    names(row, operationFields)
  names(view.draft('draft_1'), 'draft target base patch patchDigest author expires operation requester closed')
  assert.deepEqual(view.drafts('connection:conn_a'), [view.draft('draft_1')])
  const handoffFields =
    'id class run step operation reason target expires control digest card pinned candidates decline prompt private answerers state by at seq answeredAt decision surface proofClass choice text'
  names(view.handoff('hand_1'), handoffFields)
  names(view.waiting({})[0], handoffFields)
  names(view.intents('op_1')[0], 'type at body settled')
  names(view.decline('m-1', 'dd', 10), 'until recent')
  names(view.chat('chat_1'), 'rows runs revision')
  names(view.chats()[0], 'id runs at seq state')
  names(view.activity()[0], 'seq at kind run row')

  await put(journal, [
    make.answered(),
    make.callSettled(),
    make.settledEffect(),
    make.limitSettled(),
    stopAsked(make.ownerRef),
    stopConfirmed('executor'),
    withdrawn('op_launch')
  ])
  names(view.answered('op_1', ['approval']), handoffFields)
  names(view.call('call_1').settled, 'at outcome kept usage reply partial')
  names(view.launch('op_launch').withdrawn, 'at reason')
  names(view.run('run_1').stop, 'by at')
  names(view.run('run_1').confirmed, 'by at')
  await put(journal, [make.launchIntended({operation: 'op_1'}), launchSettled()])
  names(view.launch('op_launch').settled, 'at receipt report files usage')
  await journal.close()
})

test('text can be dropped without touching its entry', async () => {
  const {journal} = fresh()
  await put(journal, [make.runOpened(), make.reserved()], [make.textRow('text_in', '{"draft":"d"}')])
  const entries = journal.after('run_1', 0),
    row = journal.view.text('text_in')
  await put(journal, [], [{table: 'texts', id: 'text_in', value: {...row, text: null}}])
  assert.deepEqual(journal.after('run_1', 0), entries)
  assert.deepEqual(journal.view.text('text_in'), {...row, text: null})
  await journal.close()
})

test('the input of an operation is read back after a restart', async () => {
  const {time, store, journal} = fresh()
  await put(journal, [make.runOpened(), make.reserved()], [make.textRow('text_in', '{"draft":"d"}')])
  store.crash()
  const again = openOn(store, time)
  assert.equal(again.view.text(again.view.operation('op_1').input).text, '{"draft":"d"}')
  await again.close()
})

test('a step lists its input revision, machine, approval, operation, attempt and receipt', async () => {
  const {journal} = fresh()
  await put(journal, [make.runOpened(), make.reserved(), {...make.stepOpened(), inputRevision: 7}])
  await put(journal, [make.raised()])
  assert.equal(journal.view.steps('run_1')[0].approval, null)
  await put(journal, [make.answered(), make.callIntended({attempt: 2}), make.intended()])
  await put(journal, [make.settledEffect()])
  const [step] = journal.view.steps('run_1')
  assert.deepEqual(
    [step.inputRevision, step.machine, step.approval, step.operation, step.attempt, step.receipt.id],
    [7, 'm-0', 'card-d', 'op_1', 2, 'rcpt_1']
  )
  await journal.close()
})

test('a run, its steers, steps, calls and handoffs say where they stand in the journal', async () => {
  const {journal} = fresh()
  await put(journal, [make.runOpened(), make.reserved()])
  await put(journal, [make.stepOpened(), make.callIntended(), make.raised(), steered()])
  await put(journal, [make.answered()])
  const {view} = journal
  assert.deepEqual([view.run('run_1').openedSeq, view.run('run_1').seq], [1, 7])
  assert.deepEqual(
    [view.steps('run_1')[0].seq, view.call('call_1').seq, view.handoff('hand_1').seq, view.run('run_1').steers[0].seq],
    [3, 4, 5, 6]
  )
  await journal.close()
})

test('a run lists as its children only the child runs that it opened, oldest first', async () => {
  const {journal} = fresh()
  const child = (run, parent, kind = 'child') => make.runOpened({run, parent, kind, operation: 'op_' + run})
  await put(journal, [make.runOpened()])
  await put(journal, [child('run_c2', 'run_1')])
  await put(journal, [
    child('run_b', 'run_1', 'bridge'),
    child('run_w', 'run_1', 'workflow'),
    make.runOpened({run: 'run_x'}),
    child('run_y', 'run_x'),
    child('run_c1', 'run_1')
  ])
  assert.deepEqual(journal.view.run('run_1').children, ['run_c2', 'run_w', 'run_c1'])
  assert.deepEqual(journal.view.run('run_c1').children, [])
  await journal.close()
})

test('a run says who asked for its stop and when the stop was confirmed', async () => {
  const {time, journal} = fresh()
  await put(journal, [make.runOpened()])
  assert.deepEqual([journal.view.run('run_1').stop, journal.view.run('run_1').confirmed], [null, null])
  await time.advance(10)
  await put(journal, [stopAsked(make.ownerRef)])
  assert.equal(journal.view.run('run_1').confirmed, null)
  await time.advance(10)
  await put(journal, [stopConfirmed('executor')])
  assert.deepEqual(journal.view.run('run_1').stop, {by: make.ownerRef, at: 1010})
  assert.deepEqual(journal.view.run('run_1').confirmed, {by: 'executor', at: 1020})
  await journal.close()
})

test('a run may be learned from unless its opening said that it may not', async () => {
  const {time, store, journal} = fresh()
  await put(journal, [make.runOpened()])
  await put(journal, [make.runOpened({run: 'run_2'}), event('learn', false, {run: 'run_2'})])
  assert.deepEqual([journal.view.run('run_1').learn, journal.view.run('run_2').learn], [true, false])
  await journal.close()
  const again = openOn(store, time)
  assert.deepEqual([again.view.run('run_1').learn, again.view.run('run_2').learn], [true, false])
  await again.close()
})

test('a run lists the receipts of its effects, launches and reads, and a read without a run is found by its receipt', async () => {
  const {journal} = fresh()
  const typed = make.receipt({id: 'rcpt_t', run: null, step: null})
  await put(journal, [make.runOpened(), make.reserved(), make.stepOpened(), make.intended(), make.launchIntended()])
  await put(journal, [make.settledEffect(), launchSettled(), readEntry()])
  await put(journal, [make.head({type: 'read', receipt: typed, data: null}, {run: null, step: null, operation: null})])
  assert.deepEqual(
    journal.view.receipts('run_1').map(receipt => receipt.id),
    ['rcpt_1', 'rcpt_l', 'rcpt_r']
  )
  assert.deepEqual(journal.view.receipt('rcpt_t'), typed)
  await journal.close()
})

test("an operation's open intents and its answered card are found after a restart", async () => {
  const {time, store, journal} = fresh()
  await put(journal, [make.runOpened(), make.reserved(), make.stepOpened(), make.raised()])
  await put(journal, [make.answered(), make.intended()])
  store.crash()
  const again = openOn(store, time)
  assert.deepEqual(
    again.view.intents('op_1').map(intent => [intent.type, intent.settled]),
    [['effect.intended', false]]
  )
  assert.equal(again.view.answered('op_1', ['approval']).id, 'hand_1')
  assert.equal(again.view.answered('op_1', ['save']), null)
  await again.close()
})

test('an operation lists only its reservations that are still open', async () => {
  const {journal} = fresh()
  const reserve = (reservation, x) => make.limitReserved({reservation, ...x})
  await put(journal, [reserve('resv_1'), reserve('resv_2'), reserve('resv_3', {operation: 'op_2'})])
  await put(journal, [make.limitSettled({reservation: 'resv_1'})])
  assert.deepEqual(
    journal.view.reservations('op_1').map(row => row.reservation),
    ['resv_2']
  )
  await journal.close()
})

test('an intent is settled by its receipt, by the end of its launch or by its withdrawal, and by nothing else', async () => {
  const {journal} = fresh()
  const own = operation => ({operation, run: 'run_' + operation})
  const launch = op => make.launchIntended({...own(op), launch: make.launch({operation: 'l_' + op})})
  const intend = (op, x) => make.intended({...own(op), receiptId: 'rcpt_' + op, ...x})
  const settled = op => journal.view.intents(op).map(intent => intent.settled)
  const ops = ['effect', 'launch', 'called', 'gone', 'stopped', 'open', 'openl']
  await put(
    journal,
    ops.map(op => make.runOpened(own(op)))
  )
  await put(journal, [
    intend('effect'),
    launch('launch'),
    make.callIntended({...own('called'), call: 'call_c'}),
    intend('gone'),
    launch('stopped'),
    intend('open'),
    launch('openl')
  ])
  // What says something about these operations without being one of the four.
  for (const op of ['open', 'openl'])
    await put(
      journal,
      [
        stopAsked(make.ownerRef),
        stopConfirmed('executor'),
        delivered(),
        make.limitSettled(),
        make.stateEntry('run', 'running', 'stopped'),
        make.settledEffect({receipt: make.receipt({id: 'rcpt_other'})})
      ].map(entry => ({...entry, ...own(op), run: entry.type === 'state' ? own(op).run : entry.run}))
    )
  for (const op of ops) assert.deepEqual(settled(op), [false], op)
  await put(journal, [
    make.settledEffect({...own('effect'), receipt: make.receipt({id: 'rcpt_effect'})}),
    launchSettled(own('launch')),
    make.callSettled({...own('called'), call: 'call_c'}),
    withdrawn(null, own('gone')),
    withdrawn('l_stopped', own('stopped'))
  ])
  for (const op of ['effect', 'launch', 'called', 'gone', 'stopped']) assert.deepEqual(settled(op), [true], op)
  for (const op of ['open', 'openl']) assert.deepEqual(settled(op), [false], op)
  await journal.close()
})

// A run with its operation, both under one name. `head` stands on both, `reservation` on the operation alone.
const ran = (name, reservation, head) => {
  const own = {run: 'run_' + name, operation: 'op_' + name, ...head}
  return [make.runOpened({...own, chat: 'chat_' + name}), make.reserved({...own, ...reservation})]
}
const own = name => ({run: 'run_' + name, operation: 'op_' + name})
const ended = name => make.stateEntry('run', 'running', 'done', own(name))

test('after a restart the unsettled work is each open intent, each running or waiting step and each running run', async () => {
  const {time, store, journal} = fresh()
  await put(journal, [
    ...ran('intent'),
    make.intended(own('intent')),
    ended('intent'),
    ...ran('running'),
    ...ran('step', {step: 0}),
    make.stepOpened(own('step')),
    ended('step'),
    ...ran('waits', {step: 0}),
    make.stepOpened(own('waits')),
    make.stateEntry(0, 'running', 'waiting', own('waits')),
    ended('waits'),
    ...ran('over', {step: 0}),
    make.stepOpened(own('over')),
    make.intended({...own('over'), receiptId: 'rcpt_over'}),
    make.settledEffect({...own('over'), receipt: make.receipt({id: 'rcpt_over'})}),
    make.stateEntry(0, 'running', 'done', own('over')),
    ended('over')
  ])
  store.crash()
  const again = openOn(store, time)
  assert.deepEqual(again.view.unsettled(), ['op_intent', 'op_running', 'op_step', 'op_waits'])
  await again.close()
})

test('the recent list holds what waits or runs, and with a time also what has an entry since then', async () => {
  const {time, journal} = fresh()
  await put(journal, [
    ...ran('runs'),
    ...ran('waits'),
    make.stateEntry('run', 'running', 'waiting', own('waits')),
    ...ran('old'),
    ended('old'),
    ...ran('late'),
    ended('late')
  ])
  await time.advance(100)
  await put(journal, [delivered(own('late'))])
  const recent = since => journal.view.recent('connection:conn_a', since).map(row => row.operation)
  assert.deepEqual(recent(null), ['op_runs', 'op_waits'])
  assert.deepEqual(recent(1100), ['op_runs', 'op_waits', 'op_late'])
  assert.deepEqual(recent(1000), ['op_runs', 'op_waits', 'op_old', 'op_late'])
  assert.deepEqual(journal.view.recent('connection:conn_b', 0), [])
  assert.equal(journal.view.recent(null, 0).length, 4)
  await journal.close()
})

test('equal requests of an actor stay listed until they are final and delivered', async () => {
  const {journal} = fresh()
  const listed = () => journal.view.openByDigest('connection:conn_a', 'd1').map(row => row.operation)
  await put(journal, [
    ...ran('a'),
    ...ran('b'),
    ...ran('c'),
    ...ran('other', {digest: 'd2'}),
    ...ran('owner', {}, {requester: make.ownerRef})
  ])
  assert.deepEqual(listed(), ['op_a', 'op_b', 'op_c'])
  await put(journal, [ended('a'), delivered(own('b')), make.stateEntry('run', 'running', 'unknown', own('c'))])
  await put(journal, [delivered(own('c'))])
  assert.deepEqual(listed(), ['op_a', 'op_b', 'op_c'])
  await put(journal, [delivered(own('a'))])
  assert.deepEqual(listed(), ['op_b', 'op_c'])
  await put(journal, [ended('b')])
  assert.deepEqual(listed(), ['op_c'])
  await journal.close()
})

test('the saves that wait on one commit and the saves of one draft are listed oldest first', async () => {
  const {journal} = fresh()
  const save = (operation, x) =>
    make.reserved({operation, target: {kind: 'draft', id: 'draft_1', revision: null}, commit: 'op_c', ...x})
  await put(journal, [make.runOpened(), save('op_s2')])
  await put(journal, [
    save('op_s1'),
    save('op_other', {target: {kind: 'draft', id: 'draft_2', revision: null}, commit: 'op_d'}),
    save('op_s3')
  ])
  const ids = rows => rows.map(row => row.operation)
  assert.deepEqual(ids(journal.view.commit('op_c')), ['op_s2', 'op_s1', 'op_s3'])
  assert.deepEqual(ids(journal.view.saves('draft_1')), ['op_s2', 'op_s1', 'op_s3'])
  await journal.close()
})

test('a commit that was reserved again shows its newest reservation', async () => {
  const {journal} = fresh()
  await put(journal, [make.runOpened(), make.reserved({digest: 'first'})])
  await put(journal, [make.reserved({digest: 'second', base: 3})])
  assert.deepEqual([journal.view.operation('op_1').digest, journal.view.operation('op_1').base], ['second', 3])
  assert.deepEqual(journal.view.run('run_1').operations, ['op_1'])
  await journal.close()
})

test('a closed draft leaves the open list and can still be read', async () => {
  const {journal} = fresh()
  const open = () => journal.view.drafts('connection:conn_a').map(row => row.draft)
  await put(journal, [staged('draft_1'), staged('draft_2'), staged('draft_3')])
  assert.deepEqual(open(), ['draft_1', 'draft_2', 'draft_3'])
  await put(journal, [closedDraft('draft_1', 'saved'), closedDraft('draft_2', 'discarded')])
  assert.deepEqual(open(), ['draft_3'])
  assert.deepEqual([journal.view.draft('draft_1').closed, journal.view.draft('draft_2').closed], ['saved', 'discarded'])
  assert.equal(journal.view.draft('draft_1').patchDigest, 'p')
  await journal.close()
})

test('a card that was answered, withdrawn, expired, replaced or stopped no longer waits', async () => {
  const {journal} = fresh()
  const ids = ['answered', 'withdrawn', 'expired', 'replaced', 'stopped', 'open']
  await put(journal, [make.runOpened(), ...ids.map(id => make.raised({}, {handoff: id}))])
  await put(journal, [
    make.answered({}, {handoff: 'answered'}),
    ...['withdrawn', 'expired', 'replaced', 'stopped'].map(how => closedCard(how, how))
  ])
  assert.deepEqual(
    journal.view.waiting({}).map(card => card.id),
    ['open']
  )
  // Contract H: one closed with how stopped reads withdrawn.
  assert.deepEqual(
    ids.map(id => journal.view.handoff(id).state),
    ['answered', 'withdrawn', 'expired', 'replaced', 'withdrawn', 'open']
  )
  await journal.close()
})

test('open cards are found by run, by operation, by connection and by target', async () => {
  const {journal} = fresh()
  const card = (handoff, x, body) => make.raised(x, {handoff, ...body})
  await put(journal, [
    ...ran('a'),
    ...ran('b'),
    card('h1', own('a')),
    card('h2', own('b'), {target: {kind: 'machine', id: 'm-1', revision: null}}),
    card('h3', {...own('b'), requester: make.ownerRef}, {target: {kind: 'note', id: 'note-2', revision: null}})
  ])
  const found = filter => journal.view.waiting(filter).map(row => row.id)
  assert.deepEqual(found({}), ['h1', 'h2', 'h3'])
  assert.deepEqual(found({run: 'run_a'}), ['h1'])
  assert.deepEqual(found({operation: 'op_b'}), ['h2', 'h3'])
  assert.deepEqual(found({connection: 'conn_a'}), ['h1', 'h2'])
  assert.deepEqual(found({connection: 'conn_b'}), [])
  assert.deepEqual(found({target: {kind: 'note', id: 'note-1'}}), ['h1'])
  assert.deepEqual(found({target: {kind: 'machine', id: 'note-1'}}), [])
  await journal.close()
})

test('only an approved address card adds its address to those allowed in the run', async () => {
  const {journal} = fresh()
  const address = {kind: 'address', id: 'addr_a', revision: null}
  const cards = {
    approved: [address, 'approve'],
    declined: [address, 'decline'],
    device: [{kind: 'machine', id: 'm-1', revision: null}, 'approve'],
    open: [address, null]
  }
  for (const [name, [target, decision]] of Object.entries(cards)) {
    const card = JSON.stringify({addresses: ['https://example.test/' + name]})
    await put(
      journal,
      [
        ...(name === 'approved' ? [make.runOpened()] : []),
        make.raised({}, {handoff: name, target, card: 'text_' + name})
      ],
      [make.textRow('text_' + name, card)]
    )
    if (decision) await put(journal, [make.answered({}, {handoff: name, decision})])
  }
  assert.deepEqual(journal.view.run('run_1').addresses, ['https://example.test/approved'])
  await journal.close()
})

test('a run is restricted to the machines that every one of its calls may reach', async () => {
  const {time, store, journal} = fresh()
  const call = (id, restrictedTo) => make.callIntended({call: id, restrictedTo})
  const restricted = () => journal.view.run('run_1').restrictedTo
  await put(journal, [make.runOpened()])
  await put(journal, [call('call_1', 'none')])
  assert.equal(restricted(), 'none')
  await put(journal, [call('call_2', ['m-1', 'm-2'])])
  await put(journal, [call('call_3', 'none')])
  await put(journal, [call('call_4', ['m-2', 'm-3'])])
  assert.deepEqual(restricted(), ['m-2'])
  await put(journal, [call('call_5', ['m-1'])])
  assert.deepEqual(restricted(), [])
  await journal.close()
  const again = openOn(store, time)
  assert.deepEqual(again.view.run('run_1').restrictedTo, [])
  await again.close()
})

test('a paused run says who paused it, until it is continued', async () => {
  const {journal} = fresh()
  const stands = () => [journal.view.run('run_1').paused, journal.view.run('run_1').pausedBy]
  await put(journal, [make.runOpened()])
  assert.deepEqual(stands(), [false, null])
  await put(journal, [paused(make.actorRef)])
  await put(journal, [paused(make.ownerRef)])
  assert.deepEqual(stands(), [true, make.ownerRef])
  await put(journal, [continued(make.ownerRef)])
  assert.deepEqual(stands(), [false, null])
  await journal.close()
})

test('a reservation counts for its actor, whoever stands in the head', async () => {
  const {journal} = fresh()
  await put(journal, [
    make.runOpened(),
    make.limitReserved({requester: make.ownerRef}),
    make.limitReserved({reservation: 'resv_2', actor: 'coordinator:m-0'})
  ])
  const {view} = journal
  assert.deepEqual(
    view.running('connection:conn_a').map(row => row.actor),
    ['connection:conn_a']
  )
  assert.equal(view.used('connection:conn_a', 0).open.calls, 2)
  assert.deepEqual(
    view.running('coordinator:m-0').map(row => row.actor),
    ['coordinator:m-0']
  )
  assert.equal(view.used('coordinator:m-0', 0).open.calls, 2)
  await journal.close()
})

test('a run holds a place from its reservation until that is settled', async () => {
  const {journal} = fresh()
  await put(journal, [make.runOpened()])
  assert.deepEqual(journal.view.running(null), [])
  await put(journal, [make.limitReserved(), make.limitReserved({reservation: 'resv_2', runs: 0})])
  assert.deepEqual(journal.view.running(null), [
    {run: 'run_1', operation: 'op_1', step: null, actor: 'connection:conn_a', chat: 'chat_1', at: 1000}
  ])
  // The end of the run alone gives no place back.
  await put(journal, [make.stateEntry('run', 'running', 'done')])
  assert.equal(journal.view.running(null).length, 1)
  await put(journal, [make.limitSettled()])
  assert.deepEqual(journal.view.running(null), [])
  await journal.close()
})

test('use is counted for one connection, for all connections of one machine and for all connections together', async () => {
  const {journal} = fresh()
  const of = (name, connection, machine) => {
    const requester = {...make.actorRef, id: connection, machine, origin: {connection, grant: 2}}
    return [
      make.runOpened({run: name, requester}),
      make.limitReserved({run: name, reservation: name, actor: 'connection:' + connection, requester, calls: 1})
    ]
  }
  const mine = {...make.ownerRef, machine: 'm-1'}
  await put(journal, [
    ...of('a', 'conn_a', 'm-1'),
    ...of('b', 'conn_b', 'm-1'),
    ...of('c', 'conn_c', 'm-2'),
    make.runOpened({run: 'o', requester: mine}),
    make.limitReserved({run: 'o', reservation: 'o', actor: 'coordinator:m-0', requester: mine, calls: 1})
  ])
  for (const [key, runs] of [
    ['connection:conn_a', ['a']],
    ['machine:m-1', ['a', 'b']],
    [null, ['a', 'b', 'c']]
  ]) {
    assert.deepEqual(
      journal.view.running(key).map(row => row.run),
      runs,
      String(key)
    )
    assert.equal(journal.view.used(key, 0).open.calls, runs.length, String(key))
  }
  await journal.close()
})

test('what was used counts from the given time on, and at its full bound where the use is not known', async () => {
  const {time, journal} = fresh()
  const reserve = reservation => make.limitReserved({reservation, calls: 5})
  await put(journal, [reserve('early'), reserve('known'), reserve('unknown')])
  await put(journal, [make.limitSettled({reservation: 'early'}, make.amounts({calls: 1}))])
  await time.advance(100)
  await put(journal, [
    make.limitSettled({reservation: 'known'}, make.amounts({calls: 2})),
    make.limitSettled({reservation: 'unknown'})
  ])
  const calls = since => journal.view.used(null, since).settled.calls
  assert.equal(calls(1100), 7)
  assert.equal(calls(1000), 8)
  assert.equal(calls(1101), 0)
  assert.equal(journal.view.used(null, 0).open.calls, 0)
  await journal.close()
})

test('when a reservation was settled twice, only the newer amount counts', async () => {
  const {journal} = fresh()
  await put(journal, [make.limitReserved({calls: 5})])
  await put(journal, [make.limitSettled({}, make.amounts({calls: 4}))])
  await put(journal, [make.limitSettled({}, make.amounts({calls: 2}))])
  assert.equal(journal.view.used(null, 0).settled.calls, 2)
  await journal.close()
})

test('a reservation inside another counts only the cards it raised', async () => {
  const {journal} = fresh()
  await put(journal, [make.limitReserved({reservation: 'child', parent: 'resv_0', calls: 5, raises: 2})])
  const nothing = Object.fromEntries(Object.keys(make.amounts()).map(name => [name, name === 'money' ? null : 0]))
  assert.deepEqual(journal.view.used(null, 0).open, {...nothing, raises: 2})
  await put(journal, [make.limitSettled({reservation: 'child'}, make.amounts({calls: 3, raises: 1}))])
  assert.deepEqual(journal.view.used(null, 0).settled, {...nothing, raises: 1})
  await journal.close()
})

test('what a run does for a connection is listed under that connection and not under the run', async () => {
  const {journal} = fresh()
  const requester = {...make.actorRef, kind: 'run', id: 'run_parent'}
  await put(journal, [make.runOpened({requester}), make.reserved({requester}), staged('draft_1', {requester})])
  const {view} = journal
  assert.equal(view.recent('connection:conn_a', null).length, 1)
  assert.equal(view.openByDigest('connection:conn_a', 'd1').length, 1)
  assert.equal(view.drafts('connection:conn_a').length, 1)
  assert.deepEqual(view.recent('run:run_parent', null), [])
  assert.deepEqual(view.openByDigest('run:run_parent', 'd1'), [])
  assert.deepEqual(view.drafts('run:run_parent'), [])
  await journal.close()
})

test('a decline is counted while it lasts, whatever its digest', async () => {
  const {journal} = fresh()
  await put(journal, [
    declined('a', 'm-1', 50),
    declined('b', 'm-1', 500),
    declined('c', 'm-1', 600),
    declined('d', 'm-2', 600)
  ])
  assert.deepEqual(journal.view.decline('m-1', 'b', 100), {until: 500, recent: 2})
  assert.deepEqual(journal.view.decline('m-1', 'a', 100), {until: null, recent: 2})
  assert.deepEqual(journal.view.decline('m-1', 'c', 600), {until: null, recent: 0})
  await journal.close()
})

test('the revision of a chat is that of its newest run or steer', async () => {
  const {time, store, journal} = fresh()
  const revision = () => journal.view.chat('chat_1').revision
  const seeded = make.item('chat_2', {kind: 'chat', body: {rows: []}})
  await put(journal, [], [{table: 'chats', id: 'chat_2', value: seeded}])
  assert.equal(journal.view.chat('chat_2').revision, 0)
  await put(journal, [make.runOpened()])
  await put(journal, [make.reserved()])
  assert.equal(revision(), 1)
  await put(journal, [steered()])
  assert.equal(revision(), 3)
  await put(journal, [make.runOpened({run: 'run_2'})])
  assert.equal(revision(), 4)
  await journal.close()
  const again = openOn(store, time)
  assert.equal(again.view.chat('chat_1').revision, 4)
  await again.close()
})

test('chats are listed newest first, each as waiting, running or idle', async () => {
  const {time, journal} = fresh()
  const open = (run, chat) => make.runOpened({run, chat})
  const move = (run, from, to) => make.stateEntry('run', from, to, {run})
  await put(journal, [open('r1', 'idle'), open('r2', 'waits'), open('r3', 'waits')])
  await time.advance(10)
  await put(journal, [open('r4', 'runs')])
  await put(journal, [move('r1', 'running', 'done'), move('r2', 'running', 'waiting')])
  const listed = () => journal.view.chats().map(chat => [chat.id, chat.runs, chat.state])
  assert.deepEqual(listed(), [
    ['runs', 1, 'running'],
    ['idle', 1, 'idle'],
    ['waits', 2, 'waiting']
  ])
  await time.advance(10)
  await put(journal, [open('r5', 'idle')])
  assert.deepEqual(listed()[0], ['idle', 2, 'running'])
  await journal.close()
})

test('the runs about one goal or one schedule are listed oldest first', async () => {
  const {time, store, journal} = fresh()
  const open = (run, kind, id) => make.runOpened({run, about: {kind, id}})
  await put(journal, [open('r2', 'goal', 'x')])
  await put(journal, [open('r1', 'goal', 'x'), open('s1', 'schedule', 'x'), open('g1', 'goal', 'y')])
  await journal.close()
  const again = openOn(store, time)
  assert.deepEqual(again.view.runsAbout('goal', 'x'), ['r2', 'r1'])
  assert.deepEqual(again.view.runsAbout('schedule', 'x'), ['s1'])
  await again.close()
})

test("a setting, a connection and the coordinator's epoch read as they were last written", async () => {
  const {journal} = fresh()
  await put(journal, [setting('connections', false), connected(make.connection())])
  await put(journal, [
    setting('connections', true, {epoch: 2}),
    {...connected(make.connection({reportedName: 'renamed'})), epoch: 2},
    {...connected(make.connection({id: 'conn_b', label: 'other'})), epoch: 2}
  ])
  assert.equal(journal.view.setting('connections'), true)
  assert.equal(journal.view.connection('conn_a').reportedName, 'renamed')
  assert.deepEqual(
    journal.view.connections().map(row => row.id),
    ['conn_a', 'conn_b']
  )
  assert.equal(journal.view.epoch(), 2)
  await journal.close()
})

test('a connection was last held when a new hold or its end was written, and not when another field changed', async () => {
  const {time, journal} = fresh()
  const owner = {kind: 'pause', by: 'owner', at: 1},
    idle = {kind: 'pause', by: 'idle', at: 2}
  const write = async (x, expected) => {
    await time.advance(10)
    await put(journal, [connected(make.connection(x))])
    assert.equal(journal.view.lastHeld('conn_a'), expected)
  }
  await write({}, null)
  await write({holds: [owner]}, 1020)
  await write({holds: [owner], reportedName: 'renamed'}, 1020)
  await write({holds: [owner, idle]}, 1040)
  await write({holds: []}, 1040)
  await write({base: 'ended'}, 1060)
  await write({base: 'ended', reportedName: 'again'}, 1060)
  await journal.close()
})

test('activity lists every activity entry, oldest first, with its row as journalled', async () => {
  const {journal} = fresh()
  const refused = actRow({connection: 'none', state: 'denied', address: null})
  await put(journal, [make.runOpened(), activity('refused', refused, {run: null})])
  await put(journal, [activity('effect', actRow()), activity('read', actRow()), activity('usage', useRow())])
  const listed = journal.view.activity()
  assert.deepEqual(
    listed.map(row => [row.seq, row.at, row.kind, row.run]),
    [
      [2, 1000, 'refused', null],
      [3, 1000, 'effect', 'run_1'],
      [4, 1000, 'read', 'run_1'],
      [5, 1000, 'usage', 'run_1']
    ]
  )
  assert.deepEqual(
    listed.map(row => row.row),
    [refused, actRow(), actRow(), useRow()]
  )
  assert.deepEqual(
    ['refused', 'effect', 'read', 'usage'].map(kind => journal.view.activitySeq(kind)),
    [2, 3, 4, 5]
  )
  await journal.close()
})

test('each kind of activity has its own row form, and an activity of another kind is refused', async () => {
  const {store, journal} = fresh()
  for (const kind of ['effect', 'read', 'refused']) {
    await put(journal, [activity(kind, actRow())])
    await assert.rejects(put(journal, [activity(kind, useRow())]), {code: 'invalid_entry'}, kind)
  }
  await put(journal, [activity('usage', useRow())])
  await assert.rejects(put(journal, [activity('usage', actRow())]), {code: 'invalid_entry'})
  await assert.rejects(put(journal, [activity('other', actRow())]), invalid('entries.0.kind'))
  assert.equal(store.counts().appends, 4)
  await journal.close()
})

test('a refused activity row keeps the code of a call, budget or price limit and no other code', async () => {
  const {journal} = fresh()
  const codes = ['limit_reached', 'budget_reached', 'unpriced_route']
  for (const code of codes) await put(journal, [activity('refused', actRow({code}))])
  assert.deepEqual(
    journal.view.activity().map(row => row.row.code),
    codes
  )
  for (const code of ['busy', 'declined', null])
    await assert.rejects(
      put(journal, [activity('refused', actRow({code}))]),
      invalid('entries.0.row.code'),
      String(code)
    )
  for (const kind of ['effect', 'read'])
    await assert.rejects(
      put(journal, [activity(kind, actRow({code: 'limit_reached'}))]),
      invalid('entries.0.row.code'),
      kind
    )
  await journal.close()
})

test('usage keeps the cost that a provider reported and refuses a price that is not a whole number from 0', async () => {
  const {journal} = fresh()
  const cost = {currency: 'USD', amount: 12}
  const usage = make.usage({cost})
  await put(journal, [make.runOpened(), make.callIntended({price: price()}), make.launchIntended({price: price()})])
  await put(journal, [make.callSettled({usage}), launchSettled({operation: 'op_1'}, {usage})])
  assert.deepEqual(journal.view.call('call_1').settled.usage.cost, cost)
  assert.deepEqual(journal.view.launch('op_launch').settled.usage.cost, cost)
  assert.deepEqual(journal.view.call('call_1').price, price())
  for (const amount of [-1, 1.5, '1', null]) {
    const what = String(amount)
    const bad = make.usage({cost: {currency: 'USD', amount}})
    await assert.rejects(put(journal, [make.callSettled({usage: bad})]), invalid('entries.0.usage.cost.amount'), what)
    await assert.rejects(put(journal, [launchSettled({}, {usage: bad})]), invalid('entries.0.usage.cost.amount'), what)
    if (amount === null) continue
    const wrong = price({input: amount})
    await assert.rejects(put(journal, [make.callIntended({price: wrong})]), invalid('entries.0.price.input'), what)
    await assert.rejects(put(journal, [make.launchIntended({price: wrong})]), invalid('entries.0.price.input'), what)
  }
  await journal.close()
})

test('a usage row from before cache writes were counted is read with that number unknown', async () => {
  const time = clock({at: 1000}),
    store = createStore({clock: time})
  const older = without(useRow(), 'cacheWrite')
  // Planted: it was stored by an earlier step, and no journal of today writes it.
  store.open()
  await store.append({entries: [{v: 1, seq: 1, at: 1, ...activity('usage', older)}], changes: [], flush: true})
  store.close()
  const journal = openOn(store, time)
  assert.deepEqual(journal.view.activity()[0].row, {...older, cacheWrite: null})
  await journal.close()
})

// Contract N, limits, whole.
const limits = {
  connections: 10,
  callsPerMinute: {local: 60, paired: 20, hosted: 20, allLocal: 120},
  runs: {each: 2, all: 2},
  held: {each: 2, all: 4},
  openCards: {each: 3, all: 10},
  raisesPerDay: 30,
  asksPerDay: 50,
  drafts: {open: 20, bytes: 2097152, days: 7},
  web: {fetches: 200, bytes: 52428800, addresses: 30},
  localOnly: {dayMs: 600000, askMs: 60000},
  dispatch: {calls: 8, wallMs: 600000, outputBytes: 262144},
  waitMs: {usual: 20000, most: 25000},
  call: {bytes: 16384, large: 65536},
  line: 262144,
  channels: {all: 16, label: 4},
  helloMs: 5000,
  cardMs: 86400000,
  deviceCardMs: 900000,
  declineMs: 86400000,
  declinesToPause: 3,
  keyDays: 30,
  activityDays: 90,
  page: 20000,
  inline: 2000,
  reportBytes: 24000,
  turnCalls: 6,
  childDepth: 2,
  childFanOut: 4,
  clockSkewMs: 60000,
  lostContactMs: 35000,
  pollMs: 1000
}

test('a connection is recorded with the limits of the contract, and an unknown limit is refused', async () => {
  const {journal} = fresh()
  await put(journal, [connected(make.connection({limits}))])
  assert.deepEqual(journal.view.connection('conn_a').limits, limits)
  for (const [value, place] of [
    [{...limits, note: 1}, 'note'],
    [{...limits, runs: {each: 2, more: 1}}, 'runs.more'],
    [{...limits, channels: {all: 16, label: 'mine'}}, 'channels.label']
  ])
    await assert.rejects(
      put(journal, [connected(make.connection({limits: value}))]),
      invalid('entries.0.record.limits.' + place)
    )
  await journal.close()
})

test('switches are recorded whole, on a connection and in an admission', async () => {
  const {journal} = fresh()
  const {switches} = make.connection()
  const record = value => connected(make.connection({switches: value}))
  const admitted = value => make.reserved({admission: make.admission({switches: value})})
  await put(journal, [record(switches), make.runOpened(), admitted(switches)])
  assert.deepEqual(journal.view.connection('conn_a').switches, switches)
  assert.deepEqual(journal.view.operation('op_1').admission.switches, switches)
  const short = without(switches, 'web_address')
  await assert.rejects(put(journal, [record(short)]), invalid('entries.0.record.switches.web_address'))
  await assert.rejects(put(journal, [admitted(short)]), invalid('entries.0.admission.switches.web_address'))
  const more = {...switches, standing: 'press'}
  await assert.rejects(put(journal, [record(more)]), invalid('entries.0.record.switches.standing'))
  await assert.rejects(put(journal, [admitted(more)]), invalid('entries.0.admission.switches.standing'))
  await journal.close()
})

test('a card may pin a route without a digest, and anything else only with one', async () => {
  const {journal} = fresh()
  const pin = (kind, sha) => make.raised({}, {pinned: [{kind, id: 'x', revision: 1, sha}]})
  await put(journal, [pin('route', null)])
  await put(journal, [pin('route', 's')])
  for (const kind of ['note', 'draft', 'media'])
    await assert.rejects(put(journal, [pin(kind, null)]), invalid('entries.0.pinned.0.sha'), kind)
  await journal.close()
})

test('a row of clips in each of its two forms is taken and a mixed one is refused', async t => {
  const h = host(t)
  await h.put(clip.id, clip)
  await h.put(policy.id, policy)
  assert.deepEqual(h.rows('clips'), [clip, policy])
  const mixed = [
    [{...clip, days: 30}, 'changes.0.value.days'],
    [{...policy, device: 'device_1'}, 'changes.0.value.device'],
    [{...policy, kind: 'file', text: null}, 'changes.0.value.kind'],
    [{...clip, ...policy, form: 'clip'}, 'changes.0.value.days'],
    [{...clip, ...policy}, 'changes.0.value.device']
  ]
  for (const [value, at] of mixed) await assert.rejects(h.put(value.id, value), {code: 'invalid_change', at})
  assert.deepEqual(h.rows('clips'), [clip, policy])
})

// One standing grant of Contract 5.25 for the connection of the support file, with the digest that fits.
const standingGrant = (name, what, x = {}) => {
  const {id = 'stand_' + 'g'.repeat(22), connection = 'conn_a'} = x
  const given = {by: '00000000-0000-4000-8000-000000000001', at: 500, surface: 'app'}
  return {id, connection, covers: what, given, digest: digestOf(id, connection, name, what, given)}
}

test('a connection and an admission hold a standing grant in its closed form, and switches that are not good are refused at switches', async () => {
  const {store, journal} = fresh()
  const press = {...make.connection().switches, version: 2}
  const grant = standingGrant('web_address', {host: 'docs.example.com'})
  const good = {...press, web_address: {value: 'standing', grants: [grant]}}
  const record = value => connected(make.connection({switches: value}))
  const admitted = value => make.reserved({admission: make.admission({switches: value})})
  await put(journal, [record(good), make.runOpened(), admitted(good)])
  assert.deepEqual(journal.view.connection('conn_a').switches, good)
  assert.deepEqual(journal.view.operation('op_1').admission.switches, good)
  const appends = store.counts().appends

  const bad = [
    {...press, version: 3},
    {...press, device_action: 'standing'},
    {...press, device_action: null},
    {...press, web_address: {value: 'standing', grants: []}},
    {...press, web_address: {value: 'standing', grants: [{...grant, more: 1}]}},
    {...press, web_address: {value: 'standing', grants: [{...grant, digest: 'sha256:' + '0'.repeat(64)}]}},
    {
      ...press,
      web_address: {value: 'standing', grants: [standingGrant('web_address', grant.covers, {connection: 'conn_b'})]}
    },
    {...good, version: 1}
  ]
  for (const value of bad) {
    await assert.rejects(put(journal, [record(value)]), invalid('entries.0.record.switches'), JSON.stringify(value))
    await assert.rejects(
      put(journal, [admitted(value)]),
      invalid('entries.0.admission.switches'),
      JSON.stringify(value)
    )
  }
  // The hosted door takes no grant.
  await assert.rejects(
    put(journal, [connected(make.connection({door: 'hosted', switches: good}))]),
    invalid('entries.0.record.switches')
  )
  assert.equal(store.counts().appends, appends)
  await journal.close()
})

test('an approver of kind standing names its grant with no surface, no proof and no card, and no other mix is written', async () => {
  const {store, journal} = fresh()
  const standing = x => ({
    kind: 'standing',
    id: 'stand_' + 'g'.repeat(22),
    surface: 'none',
    proofClass: 'none',
    card: null,
    digest: 'sha256:' + 'a'.repeat(64),
    at: 500,
    ...x
  })
  await put(journal, [make.runOpened(), make.intended({approver: standing()})])
  await put(journal, [make.settledEffect({receipt: make.receipt({approver: standing()})})])
  assert.deepEqual(journal.view.receipts('run_1').at(-1).approver, standing())
  const appends = store.counts().appends

  const refused = async (approver, place) => {
    await assert.rejects(put(journal, [make.intended({approver})]), invalid('entries.0.approver.' + place), place)
    await assert.rejects(
      put(journal, [make.settledEffect({receipt: make.receipt({approver})})]),
      invalid('entries.0.receipt.approver.' + place),
      place
    )
  }
  await refused(standing({surface: 'app'}), 'surface')
  await refused(standing({proofClass: 'os-prompt'}), 'proofClass')
  await refused(standing({card: 'hand_1'}), 'card')
  await refused(standing({id: null}), 'id')
  await refused(standing({digest: null}), 'digest')
  await refused(standing({more: 1}), 'more')
  for (const name of ['id', 'surface', 'proofClass', 'card', 'digest', 'at'])
    await refused(without(standing(), name), name)
  // A person's approver has its card as before.
  await refused(make.approver({card: null}), 'card')
  assert.equal(store.counts().appends, appends)
  await journal.close()
})

test('a connection is recorded with a time without the portal or with none, an entry without the field reads as null, and another time is refused', async () => {
  const {journal} = fresh()
  await put(journal, [connected(make.connection())])
  assert.equal(journal.view.connection('conn_a').away, null)
  assert.equal(journal.view.connections()[0].away, null)
  for (const after of [900000, 3600000, 86400000]) {
    await put(journal, [connected(make.connection({away: {after, since: 1000}}))])
    assert.deepEqual(journal.view.connection('conn_a').away, {after, since: 1000})
  }
  await put(journal, [connected(make.connection({away: null}))])
  assert.equal(journal.view.connection('conn_a').away, null)
  for (const [value, place] of [
    [{after: 300000, since: 1000}, 'away.after'],
    [{after: '900000', since: 1000}, 'away.after'],
    [{after: 900000}, 'away.since'],
    [{after: 900000, since: null}, 'away.since'],
    [{after: 900000, since: 1000, more: 1}, 'away.more'],
    [900000, 'away']
  ])
    await assert.rejects(
      put(journal, [connected(make.connection({away: value}))]),
      invalid('entries.0.record.' + place)
    )
  // A hold by portal-away is one more hold of the record.
  await put(journal, [connected(make.connection({holds: [{kind: 'pause', by: 'portal-away', at: 1000}]}))])
  assert.equal(journal.view.lastHeld('conn_a'), 1000)
  await journal.close()
})
