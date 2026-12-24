import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createOperations} from '../../hub/engine-operations.js'
import {sha} from '../../hub/engine-identity.js'
import {openJournal} from '../../hub/engine-journal.js'
import {clock as scripted} from '../support/clock.js'
import {createStore} from '../support/store.js'
import {actorRef, admission, head, intended, raised, runOpened} from '../support/journal-entries.js'

// Plain data copied from the contracts. No file of another piece is imported.
const DAY = 86400000
const limits = {keyDays: 30, declineMs: DAY, declinesToPause: 3}
const secret = Buffer.alloc(32, 7)
const change = {id: 'notes.draft.change', version: 1, retry: 'keyed'}
const save = {id: 'notes.save', version: 1, retry: 'keyed'}
const read = {id: 'notes.read', version: 1, retry: 'safe'}
const note = {kind: 'note', id: 'note_1', revision: 'r1'}
const machine = '2b6f0cc9-04d1-4ea7-9f5e-0a8b0f3c2d11'
const key = 'k'.repeat(22),
  other = 'm'.repeat(22)

const owner = (kind = 'coordinator') => ({
  kind,
  id: 'surface_' + kind,
  account: {id: 'account_1', standing: 'owner'},
  workspace: 'ws_1',
  machine,
  origin: 'none',
  author: {kind: 'owner', id: 'account_1', label: 'none'}
})
const agent = (id = 'conn_1') => ({
  ...owner('connection'),
  id,
  origin: {connection: id, grant: 1},
  author: {kind: 'connection', id, label: 'none'}
})
const actorKey = r => (r.origin === 'none' ? r.kind + ':' + r.id : 'connection:' + r.origin.connection)

// The smallest view with the functions Contract J names, filled from the entries under test
function store(clock) {
  const rows = {
    operations: new Map(),
    texts: new Map(),
    intents: new Map(),
    declines: [],
    handoffs: new Map(),
    runs: new Map(),
    steps: new Map()
  }
  const view = {
    operation: op => rows.operations.get(op) ?? null,
    openByDigest: (actor, digest) =>
      [...rows.operations.values()].filter(
        o =>
          actorKey(o.requester) === actor &&
          o.digest === digest &&
          (['running', 'waiting', 'unknown'].includes(rows.runs.get(o.run)?.state ?? 'running') || !o.delivered)
      ),
    intents: op => rows.intents.get(op) ?? [],
    decline: (at, digest, now) => {
      const mine = rows.declines.filter(d => d.machine === at)
      const held = mine.find(d => d.decline === digest && d.until > now)
      return {until: held?.until ?? null, recent: mine.filter(d => d.until > now).length}
    },
    handoff: id => rows.handoffs.get(id) ?? null,
    run: id => rows.runs.get(id) ?? null,
    steps: run => rows.steps.get(run) ?? []
  }
  const apply = ({entries = [], changes = []}, requester) => {
    for (const {type, ...body} of entries) {
      if (type === 'operation.reserved')
        rows.operations.set(body.operation, {...body, step: null, at: clock.now(), requester, delivered: false})
      if (type === 'delivered') rows.operations.get(body.operation).delivered = true
      if (type === 'declined') rows.declines.push({...body, at: clock.now()})
    }
    for (const c of changes) rows[c.table].set(c.id, c.value)
  }
  return {rows, view, apply}
}

function setup() {
  const clock = {
    time: 1_000_000,
    now() {
      return this.time
    }
  }
  const operations = createOperations({clock, secret, limits})
  const s = store(clock)
  // One keyed call as the gate makes it: identify, repeatOf, conflictOf, reserve
  function call({
    requester = agent(),
    action = change,
    target = note,
    input = {title: 'T'},
    key: k = key,
    chat = null,
    origin,
    separateFrom = null,
    decline = null,
    run = 'run_' + s.rows.operations.size
  } = {}) {
    origin ??=
      requester.kind === 'connection'
        ? ['connection', requester.id, k]
        : ['client', requester.account.id, requester.workspace, k]
    const id = operations.identify({requester, action, input, target, key: k, fresh: 'op_fresh', origin, minted: false})
    if (!id.ok) return id
    const repeat = operations.repeatOf(s.view, {...id, action, version: action.version, chat})
    if (!repeat.ok || repeat.repeat) return repeat
    const conflict = operations.conflictOf(s.view, {requester, ...id, origin: origin[0], separateFrom, decline})
    if (!conflict.ok) return conflict
    const made = operations.reserve(s.view, {
      ...id,
      action,
      version: action.version,
      target,
      input,
      chat,
      origin: origin[0],
      minted: false,
      separateFrom,
      deadline: null,
      base: null,
      admission: {epoch: 7},
      requester,
      run,
      commit: null
    })
    s.apply(made, requester)
    return {ok: true, repeat: null, operation: id.operation, digest: id.digest, made}
  }
  return {clock, operations, ...s, call}
}

test('three surfaces in three chats give one digest, and one key with another chat is key_reused', () => {
  const {operations, call} = setup()
  const ask = (requester, chat, k) =>
    operations.identify({
      requester,
      action: change,
      input: {title: 'T', chat},
      target: note,
      key: k,
      fresh: null,
      origin: ['client', requester.account.id, requester.workspace, k],
      minted: false
    })
  const answers = [
    ask(owner('coordinator'), 'chat_app', key),
    ask(owner('web'), 'chat_portal', other),
    ask(agent(), 'chat_agent', key)
  ]
  assert.equal(new Set(answers.map(a => a.digest)).size, 1)
  const plain = operations.identify({
    requester: agent(),
    action: change,
    input: {title: 'T', wait: 5, cursor: 'c', include_text: false, separate_from: 'op_x', key},
    target: note,
    key,
    fresh: null,
    origin: ['connection', 'conn_1', key],
    minted: false
  })
  assert.equal(plain.digest, answers[0].digest)

  call({requester: owner(), chat: 'chat_app'})
  assert.deepEqual(call({requester: owner(), chat: 'chat_portal'}), {ok: false, code: 'key_reused'})
})

test('two calls at one moment give one reservation', () => {
  const {rows, operations, view, call} = setup()
  const first = call(),
    second = call()
  assert.equal(second.repeat, first.operation)
  assert.equal(rows.operations.size, 1)
  assert.throws(() =>
    operations.reserve(view, {
      operation: first.operation,
      action: change,
      version: 1,
      target: note,
      digest: first.digest,
      input: {title: 'T'},
      chat: null,
      origin: 'connection',
      keySha: null,
      minted: false,
      separateFrom: null,
      deadline: null,
      base: null,
      admission: null,
      requester: agent(),
      run: 'run_9',
      commit: null
    })
  )
})

test('the same key returns the stored result, also after a restart', () => {
  const {clock, rows, view, call} = setup()
  const first = call()
  const at = clock.time
  clock.time += DAY
  // A restart keeps the journal and loses everything held by the operations object
  const again = createOperations({clock, secret, limits})
  const id = again.identify({
    requester: agent(),
    action: change,
    input: {title: 'T'},
    target: note,
    key,
    fresh: null,
    origin: ['connection', 'conn_1', key],
    minted: false
  })
  assert.equal(id.operation, first.operation)
  assert.deepEqual(again.repeatOf(view, {...id, action: change, version: 1, chat: null}), {
    ok: true,
    repeat: first.operation,
    at,
    settled: false
  })
  rows.runs.set(rows.operations.get(first.operation).run, {state: 'done'})
  assert.equal(again.repeatOf(view, {...id, action: change, version: 1, chat: null}).settled, true)
})

test('a step, bridge or commit operation is settled by its own step', () => {
  const {rows, operations, view, call} = setup()
  const id = call({origin: ['bridge', 'run_1', 'op_launch', key], run: 'run_1'})
  Object.assign(rows.operations.get(id.operation), {step: 0, origin: 'bridge'})
  rows.runs.set('run_1', {state: 'running'})
  const settled = (state, reason = null) => {
    rows.steps.set('run_1', [{index: 0, state, reason}])
    return operations.repeatOf(view, {
      operation: id.operation,
      digest: id.digest,
      action: change,
      version: 1,
      chat: null
    }).settled
  }
  assert.deepEqual(
    ['running', 'waiting', 'blocked', 'done', 'unknown'].map(state => settled(state)),
    [false, false, false, true, true]
  )
  assert.equal(settled('blocked', 'machine_offline'), true)
})

test('a short, missing, reused and old key each give their code', () => {
  const {clock, operations, call} = setup()
  for (const [requester, origin] of [
    [agent(), 'connection'],
    [owner(), 'client'],
    [owner('run'), 'bridge']
  ]) {
    for (const k of [null, 'short'])
      assert.deepEqual(
        operations.identify({
          requester,
          action: change,
          input: {},
          target: note,
          key: k,
          fresh: null,
          origin: [origin, 'a', 'b', k],
          minted: false
        }),
        {ok: false, code: 'key_required'}
      )
  }
  call()
  assert.deepEqual(call({input: {title: 'Another'}}), {ok: false, code: 'key_reused'})
  clock.time += 30 * DAY
  assert.equal(call().ok, true)
  clock.time += 1
  assert.deepEqual(call(), {ok: false, code: 'key_expired'})
})

test('an action without a key takes the fresh ID, and a step makes its own', () => {
  const {operations} = setup()
  const base = {requester: agent(), action: read, input: {}, target: note, key: null, fresh: 'op_fresh', minted: false}
  const plain = operations.identify({...base, origin: ['connection', 'conn_1', null]})
  assert.deepEqual([plain.operation, plain.keySha], ['op_fresh', null])
  const step = operations.identify({...base, origin: ['step', 'run_1', 0, 'none', 0]})
  assert.match(step.operation, /^op_[A-Za-z0-9_-]{32}$/)
  assert.equal(step.keySha, null)
  assert.equal(operations.identify({...base, origin: ['step', 'run_1', 0, 'none', 0]}).operation, step.operation)
  assert.notEqual(
    operations.identify({...base, input: {q: 1}, origin: ['step', 'run_1', 0, 'none', 0]}).operation,
    step.operation
  )
})

test('equal content under a new key is a possible repeat, and separate_from runs it', () => {
  const {rows, operations, view, apply, call} = setup()
  const first = call()
  assert.deepEqual(call({key: other}), {ok: false, code: 'possible_repeat', operation: first.operation})
  // Another actor's equal content is its own
  assert.equal(call({requester: agent('conn_2'), key: 'n'.repeat(22)}).ok, true)
  const second = call({key: other, separateFrom: first.operation})
  assert.equal(second.ok, true)
  assert.notEqual(second.operation, first.operation)
  // Naming one does not name the other
  assert.equal(call({key: 'p'.repeat(22), separateFrom: first.operation}).operation, second.operation)
  // Finished and delivered operations no longer stand in the way
  for (const id of [first.operation, second.operation]) {
    rows.runs.set(rows.operations.get(id).run, {state: 'done'})
    apply(operations.delivered(view, id))
    assert.deepEqual(operations.delivered(view, id), {entries: []})
  }
  assert.equal(call({key: 'q'.repeat(22)}).ok, true)
})

test("the owner's equal content under a new ID is a new operation", () => {
  const {rows, call} = setup()
  const first = call({requester: owner()}),
    second = call({requester: owner(), key: other})
  assert.equal(second.ok, true)
  assert.notEqual(second.operation, first.operation)
  assert.equal(rows.operations.size, 2)
})

test("a workflow's own step is never a possible repeat", () => {
  const {call} = setup()
  const run = {...agent(), kind: 'run', id: 'run_1'}
  const step = call({requester: run, origin: ['step', 'run_1', 0, 'none', 0], key: null, run: 'run_1'})
  assert.equal(step.ok, true)
  // Neither is it compared with a call, nor a call with it
  const asked = call({requester: run, origin: ['bridge', 'run_1', 'op_launch', key]})
  assert.equal(asked.ok, true)
  const next = call({requester: run, origin: ['step', 'run_1', 1, 'none', 0], key: null, run: 'run_1'})
  assert.equal(next.ok, true)
})

// Discards the handoff of one card. The record carries the decline digest the gate made
function discard(s, operation, digest, id = 'hand_1') {
  s.rows.handoffs.set(id, {id, operation, decline: digest})
  const answer = s.operations.declined(s.view, id)
  s.apply(answer)
  return answer
}

test('a decline holds for the machine for 24 hours, and the third pauses', () => {
  const s = setup()
  const {clock, operations, call} = s
  const shown = {patch: 'sha256:1', text: 'T'}
  const digest = operations.declineDigest({action: change, target: note, shown})
  assert.equal(operations.declineDigest({action: change, target: note, shown: {text: 'T', patch: 'sha256:1'}}), digest)
  const first = call()
  const answer = discard(s, first.operation, digest)
  assert.deepEqual(answer, {
    entries: [{type: 'declined', decline: digest, machine, until: clock.time + DAY}],
    pause: null
  })
  // Another connection of the machine, another key, the same content
  assert.deepEqual(call({requester: agent('conn_2'), key: other, decline: digest}), {ok: false, code: 'declined'})
  for (const origin of ['step', 'bridge', 'client', 'schedule'])
    assert.deepEqual(
      operations.conflictOf(s.view, {
        requester: agent(),
        operation: 'op_n',
        digest: 'd',
        origin,
        separateFrom: null,
        decline: digest
      }),
      {ok: false, code: 'declined'}
    )
  assert.deepEqual(
    operations.conflictOf(s.view, {
      requester: owner(),
      operation: 'op_n',
      digest: 'd',
      origin: 'client',
      separateFrom: null,
      decline: digest
    }),
    {ok: true}
  )
  clock.time += DAY
  assert.equal(call({key: 'n'.repeat(22), decline: digest, separateFrom: first.operation}).ok, true)

  const a = call({key: 'a'.repeat(22), input: {n: 1}}),
    b = call({key: 'b'.repeat(22), input: {n: 2}}),
    c = call({key: 'c'.repeat(22), input: {n: 3}})
  clock.time += DAY
  assert.equal(discard(s, a.operation, 'x', 'hand_a').pause, null)
  assert.equal(discard(s, b.operation, 'y', 'hand_b').pause, null)
  assert.equal(discard(s, c.operation, 'z', 'hand_c').pause, 'conn_1')
})

test('a discard counts as one decline', () => {
  const s = setup()
  const first = s.call()
  assert.equal(discard(s, first.operation, 'digest').entries.length, 1)
  assert.equal(s.rows.declines.length, 1)
  // The owner's own card carries no digest and counts nothing
  assert.deepEqual(discard(s, first.operation, null, 'hand_2'), {entries: [], pause: null})
  assert.equal(s.rows.declines.length, 1)
})

const patch = 'sha256:patch'
test('a commit has one digest whatever its draft ID is', () => {
  const {operations} = setup()
  const a = operations.commitOf({draft: 'draft_a', patchDigest: patch, note: 'note_1', base: 'r1', version: 1})
  const b = operations.commitOf({draft: 'draft_b', patchDigest: patch, note: 'note_1', base: 'r1', version: 1})
  assert.equal(a.digest, b.digest)
  assert.notEqual(a.operation, b.operation)
  assert.deepEqual(a.target, note)
  assert.deepEqual([a.action, a.version], ['notes.save', 1])
  const made = operations.commitOf({draft: 'draft_a', patchDigest: patch, note: 'new', base: null, version: 1})
  assert.deepEqual(made.target, {kind: 'note', id: 'new', revision: null})
  assert.notEqual(made.digest, a.digest)
})

const reserveCommit = (s, commit, requester = owner(), run = 'run_save') => {
  const made = s.operations.reserve(s.view, {
    ...commit,
    action: save,
    input: {draft: 'draft_a'},
    chat: null,
    origin: 'commit',
    keySha: null,
    minted: false,
    separateFrom: null,
    deadline: null,
    base: 'r1',
    admission: {epoch: 7},
    requester,
    run,
    commit: null
  })
  s.apply(made, requester)
  return made
}

test('a second Save of one draft returns the first receipt', () => {
  const s = setup()
  const commit = s.operations.commitOf({draft: 'draft_a', patchDigest: patch, note: 'note_1', base: 'r1', version: 1})
  reserveCommit(s, commit)
  s.rows.intents.set(commit.operation, [{type: 'effect.intended'}])
  const again = s.operations.repeatOf(s.view, {...commit, action: save, chat: null})
  assert.equal(again.repeat, commit.operation)
  assert.throws(() => reserveCommit(s, commit))
})

test('a commit that was refused before its effect can be reserved again', () => {
  const s = setup()
  const commit = s.operations.commitOf({draft: 'draft_a', patchDigest: patch, note: 'note_1', base: 'r1', version: 1})
  reserveCommit(s, commit)
  const second = reserveCommit(s, commit, owner('web'), 'run_again')
  assert.equal(second.entries[0].run, 'run_again')
  assert.equal(s.view.operation(commit.operation).run, 'run_again')
  // Only a commit: any other operation that exists is refused
  const plain = s.call()
  assert.throws(() =>
    s.operations.reserve(s.view, {
      operation: plain.operation,
      action: change,
      version: 1,
      target: note,
      digest: plain.digest,
      input: {},
      origin: 'connection',
      requester: agent(),
      run: 'run_x'
    })
  )
})

test('the stored input of a commit names its draft and its digest does not', () => {
  const s = setup()
  const commit = s.operations.commitOf({draft: 'draft_a', patchDigest: patch, note: 'note_1', base: 'r1', version: 1})
  const made = reserveCommit(s, commit)
  const id = 'text_' + commit.operation.slice(3)
  const text = '{"draft":"draft_a"}'
  assert.equal(made.entries[0].input, id)
  assert.deepEqual(made.changes, [
    {
      table: 'texts',
      id,
      value: {id, author: owner().author, text, bytes: Buffer.byteLength(text), sha: sha(Buffer.from(text))}
    }
  ])
  assert.equal(
    s.operations.commitOf({draft: 'draft_b', patchDigest: patch, note: 'note_1', base: 'r1', version: 1}).digest,
    commit.digest
  )
})

test('the secret is the bytes and the action is the registry row', () => {
  const {clock, operations} = setup()
  const commit = {draft: 'draft_a', patchDigest: patch, note: 'note_1', base: 'r1', version: 1}
  assert.throws(() => createOperations({clock, secret: () => secret, limits}).commitOf(commit))
  const made = operations.reserve(setup().view, {
    operation: 'op_1',
    action: save,
    version: 1,
    target: note,
    digest: 'd',
    input: {},
    origin: 'commit',
    requester: owner(),
    run: 'run_1'
  })
  assert.equal(made.entries[0].action, 'notes.save')
  assert.throws(() => operations.declineDigest({action: undefined, target: note, shown: {}}))
})

test('no key is stored', () => {
  const {rows, call} = setup()
  const done = call()
  assert.ok(!JSON.stringify([done.made, [...rows.operations.values()]]).includes(key))
  assert.match(done.made.entries[0].keySha, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(done.made.entries[0].origin, 'connection')
  // Even when the whole origin list is handed over
  const {operations, view} = setup()
  const made = operations.reserve(view, {
    operation: 'op_1',
    action: change,
    version: 1,
    target: note,
    digest: 'd',
    input: {},
    origin: ['connection', 'conn_1', key],
    requester: agent(),
    run: 'run_1'
  })
  assert.ok(!JSON.stringify(made).includes(key))
})

test('a repeat is found although its own effect moved the revision', () => {
  const {operations, view, call} = setup()
  const first = call()
  // The resend reads the note at its new revision, so its digest is of the revision it names
  const resend = operations.identify({
    requester: agent(),
    action: change,
    input: {title: 'T'},
    target: note,
    key,
    fresh: null,
    origin: ['connection', 'conn_1', key],
    minted: false
  })
  assert.equal(operations.repeatOf(view, {...resend, action: change, version: 1, chat: null}).repeat, first.operation)
})

test('a resend that names no chat is the same operation although the run made a chat', () => {
  const {rows, call} = setup()
  const first = call()
  rows.runs.set(rows.operations.get(first.operation).run, {state: 'done', chat: 'chat_made_by_luma'})
  assert.equal(call().repeat, first.operation)
})

test('each line of the repeat table has a test of its own', async t => {
  await t.test('same key, same operation digest, same chat: the stored receipt with the first time', () => {
    const {clock, call} = setup()
    const first = call({chat: 'chat_1'}),
      at = clock.time
    clock.time += 1000
    assert.deepEqual(call({chat: 'chat_1'}), {ok: true, repeat: first.operation, at, settled: false})
  })
  await t.test('same key after 30 days: key_expired', () => {
    const {clock, call} = setup()
    call()
    clock.time += 30 * DAY + 1
    assert.deepEqual(call(), {ok: false, code: 'key_expired'})
  })
  await t.test('same key, other operation digest or another chat: key_reused', () => {
    const {call} = setup()
    call({chat: 'chat_1'})
    assert.equal(call({chat: 'chat_1', input: {title: 'U'}}).code, 'key_reused')
    assert.equal(call({chat: 'chat_2'}).code, 'key_reused')
    assert.equal(call({chat: null}).code, 'key_reused')
    assert.equal(call({chat: 'chat_1', target: {...note, revision: 'r2'}}).code, 'key_reused')
    assert.equal(call({chat: 'chat_1', action: {...change, version: 2}}).code, 'key_reused')
    assert.equal(call({chat: 'chat_1', action: {...change, id: 'notes.other'}}).code, 'key_reused')
  })
  await t.test('no key: key_required', () => {
    assert.deepEqual(setup().call({key: null}), {ok: false, code: 'key_required'})
  })
  await t.test('new key, same digest, while the first is open: possible_repeat, naming the first', () => {
    const {rows, call} = setup()
    const first = call()
    for (const state of ['waiting', 'running', 'unknown', 'done']) {
      rows.runs.set(rows.operations.get(first.operation).run, {state})
      assert.deepEqual(call({key: other}), {ok: false, code: 'possible_repeat', operation: first.operation}, state)
    }
  })
  await t.test('same decline digest after a decline: declined for 24 hours', () => {
    const s = setup()
    const first = s.call()
    discard(s, first.operation, 'digest')
    s.clock.time += DAY - 1
    assert.deepEqual(s.call({key: other, decline: 'digest'}), {ok: false, code: 'declined'})
    s.clock.time += 1
    assert.equal(s.call({key: 'n'.repeat(22), decline: 'digest', separateFrom: first.operation}).ok, true)
  })
})

const elsewhere = '7c1e2a90-8d3b-4f6a-b1c2-5a9e0d4f7b21'

test('a request sent again from another surface of the same account is the same operation', () => {
  const {rows, call} = setup()
  const first = call({requester: owner('coordinator')}),
    again = call({requester: owner('web')})
  assert.equal(first.ok, true)
  assert.equal(again.repeat, first.operation)
  assert.equal(rows.operations.size, 1)
})

test('a reservation keeps whether Luma made its key', () => {
  const {operations, view} = setup()
  const reserve = minted =>
    operations.reserve(view, {
      operation: 'op_1',
      action: change,
      version: 1,
      target: note,
      digest: 'd',
      input: {},
      origin: 'client',
      minted,
      requester: owner(),
      run: 'run_1'
    }).entries[0].minted
  assert.equal(reserve(true), true)
  assert.equal(reserve(false), false)
})

test('a read that waits for a choice is stored with no key and with the origin none', () => {
  const {operations, view} = setup()
  const found = operations.identify({
    requester: agent(),
    action: read,
    input: {},
    target: note,
    key: null,
    fresh: 'op_fresh',
    origin: ['connection', 'conn_1', null],
    minted: false
  })
  // The gate names no origin for a read that is no step of a turn
  const [entry] = operations.reserve(view, {
    ...found,
    action: read,
    version: 1,
    target: note,
    input: {},
    origin: null,
    requester: agent(),
    run: 'run_1'
  }).entries
  assert.equal(entry.keySha, null)
  assert.equal(entry.origin, 'none')
})

test('a decline on one machine does not refuse the same request from another machine', () => {
  const s = setup()
  const digest = s.operations.declineDigest({action: change, target: note, shown: {text: 'T'}})
  discard(s, s.call().operation, digest)
  assert.deepEqual(s.call({requester: agent('conn_2'), key: other, decline: digest}), {ok: false, code: 'declined'})
  const away = {...agent('conn_3'), machine: elsewhere}
  assert.equal(s.call({requester: away, key: 'n'.repeat(22), decline: digest}).ok, true)
})

test('another target or another shown text is not covered by an earlier decline', () => {
  const s = setup()
  const {operations} = s
  const made = over => operations.declineDigest({action: change, target: note, shown: {text: 'T'}, ...over})
  discard(s, s.call().operation, made())
  const answer = decline =>
    operations.conflictOf(s.view, {
      requester: agent(),
      operation: 'op_n',
      digest: 'other',
      origin: 'connection',
      separateFrom: null,
      decline
    })
  assert.deepEqual(answer(made()), {ok: false, code: 'declined'})
  for (const over of [{target: {...note, id: 'note_2'}}, {target: {...note, revision: 'r2'}}, {shown: {text: 'U'}}])
    assert.deepEqual(answer(made(over)), {ok: true}, Object.keys(over)[0])
})

test('the third decline of calls from inside a run pauses the connection behind that run', () => {
  const s = setup()
  const inside = {...agent('conn_1'), kind: 'run', id: 'run_1'}
  const paused = [1, 2, 3].map(n => {
    const made = s.call({
      requester: inside,
      origin: ['bridge', 'run_1', 'op_launch', 'k'.repeat(21) + n],
      key: 'k'.repeat(21) + n,
      input: {n}
    })
    return discard(s, made.operation, 'digest_' + n, 'hand_' + n).pause
  })
  assert.deepEqual(paused, [null, null, 'conn_1'])
})

test('a save of another change or on another base revision has another digest', () => {
  const {operations} = setup()
  const save = over =>
    operations.commitOf({draft: 'draft_a', patchDigest: patch, note: 'note_1', base: 'r1', version: 1, ...over}).digest
  assert.notEqual(save({patchDigest: 'sha256:other'}), save())
  assert.notEqual(save({base: 'r2'}), save())
})

// Operations over the real journal and the store of the tests. restart() is a crash: what was not flushed is gone,
// and nothing that stood in memory comes back.
function joined() {
  const time = scripted({at: 1_000_000})
  const store = createStore({clock: time})
  const world = {time, store}
  const restart = () => {
    store.crash()
    open()
  }
  const open = () => {
    world.journal = openJournal({store, clock: time, moves: {}, versions: [1]})
    world.operations = createOperations({clock: time, secret, limits})
  }
  open()
  const requester = {...agent('conn_a'), machine: actorRef.machine}
  const asked = (k = key) => ({
    requester,
    action: change,
    input: {title: 'T'},
    target: note,
    key: k,
    fresh: null,
    origin: ['connection', 'conn_a', k],
    minted: false
  })
  // One keyed call as the gate makes it, in one transaction
  const send = (k = key, run = 'run_1') =>
    world.journal.transact(view => {
      const {operations} = world
      const id = operations.identify(asked(k))
      const repeat = operations.repeatOf(view, {...id, action: change, version: 1, chat: null})
      if (!repeat.ok || repeat.repeat) return {value: repeat}
      const conflict = operations.conflictOf(view, {requester, ...id, origin: 'connection', decline: null})
      if (!conflict.ok) return {value: conflict}
      const made = operations.reserve(view, {
        ...id,
        action: change,
        version: 1,
        target: note,
        input: {title: 'T'},
        origin: ['connection', 'conn_a', k],
        minted: false,
        admission: admission(),
        requester,
        run
      })
      return {
        entries: [runOpened({run, operation: id.operation}), ...made.entries.map(entry => head(entry))],
        changes: made.changes,
        value: {ok: true, repeat: null, operation: id.operation, digest: id.digest}
      }
    })
  const reservations = (...runs) =>
    runs.flatMap(run => world.journal.after(run, 0)).filter(entry => entry.type === 'operation.reserved')
  return Object.assign(world, {restart, requester, send, reservations})
}

test('two requests with one key at the same moment store one operation in the journal', async () => {
  const w = joined()
  const [first, second] = await Promise.all([w.send(key, 'run_1'), w.send(key, 'run_2')])
  assert.equal(first.repeat, null)
  assert.equal(second.repeat, first.operation)
  assert.equal(w.reservations('run_1', 'run_2').length, 1)
})

test('a request sent again after a crash and a restart finds its first operation and opens no second', async () => {
  const w = joined()
  const first = await w.send()
  const at = w.time.now()
  w.restart()
  await w.time.advance(1000)
  assert.deepEqual(await w.send(key, 'run_2'), {ok: true, repeat: first.operation, at, settled: false})
  assert.equal(w.reservations('run_1', 'run_2').length, 1)
})

test('a request whose append was never stored can be sent again with the same key and is stored once', async () => {
  const w = joined()
  w.store.fault({when: 'before'})
  await assert.rejects(w.send(), {message: 'not_stored'})
  assert.equal(w.reservations('run_1').length, 0)
  const again = await w.send()
  assert.equal(again.repeat, null)
  w.restart()
  assert.equal(w.reservations('run_1').length, 1)
  assert.equal(w.journal.view.operation(again.operation).operation, again.operation)
})

test('a request that was stored just before a crash cut off its answer is found by its key after the restart', async () => {
  const w = joined()
  w.store.fault({when: 'after-flush'})
  // The crash takes the answer with it, so nothing of it is used here
  await w.send()
  w.restart()
  const again = await w.send(key, 'run_2')
  assert.equal(again.repeat, w.reservations('run_1')[0].operation)
  assert.equal(w.reservations('run_1', 'run_2').length, 1)
})

test('a second Save after a crash and a restart finds the first commit and intends no second effect', async () => {
  const w = joined()
  const press = () =>
    w.journal.transact(view => {
      const commit = w.operations.commitOf({
        draft: 'draft_a',
        patchDigest: patch,
        note: 'note_1',
        base: 'r1',
        version: 1
      })
      const found = w.operations.repeatOf(view, {...commit, action: save, chat: null})
      if (found.repeat) return {value: found}
      const made = w.operations.reserve(view, {
        ...commit,
        action: save,
        input: {draft: 'draft_a'},
        origin: 'commit',
        admission: admission(),
        requester: w.requester,
        run: 'run_save'
      })
      const named = {run: 'run_save', operation: commit.operation}
      return {
        entries: [
          runOpened(named),
          ...made.entries.map(entry => head(entry)),
          intended({...named, draft: 'draft_a', target: commit.target})
        ],
        changes: made.changes,
        value: found
      }
    })
  assert.equal((await press()).repeat, null)
  w.restart()
  const second = await press()
  const [reserved] = w.reservations('run_save')
  assert.equal(second.repeat, reserved.operation)
  assert.equal(w.journal.view.intents(reserved.operation).length, 1)
})

test('after a restart an equal request under a new key is still a possible repeat', async () => {
  const w = joined()
  const first = await w.send()
  w.restart()
  assert.deepEqual(await w.send(other, 'run_2'), {ok: false, code: 'possible_repeat', operation: first.operation})
})

test('after a restart a declined request is still refused within its 24 hours', async () => {
  const w = joined()
  const {operation} = await w.send()
  const named = {run: 'run_1', operation}
  await w.journal.transact(() => ({entries: [raised(named, {decline: 'decline_1'})]}))
  await w.journal.transact(view => ({
    entries: w.operations.declined(view, 'hand_1').entries.map(entry => head(entry, named))
  }))
  w.restart()
  const answer = () =>
    w.operations.conflictOf(w.journal.view, {
      requester: w.requester,
      operation: 'op_n',
      digest: 'other',
      origin: 'connection',
      separateFrom: null,
      decline: 'decline_1'
    })
  await w.time.advance(DAY - 1)
  assert.deepEqual(answer(), {ok: false, code: 'declined'})
  await w.time.advance(1)
  assert.deepEqual(answer(), {ok: true})
})

test('the operations file uses the identity file and no other file of Luma', () => {
  const source = readFileSync(new URL('../../hub/engine-operations.js', import.meta.url), 'utf8')
  const imports = [
    ...source.matchAll(
      /(?:^|\n)\s*(?:import|export)[^;\n]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g
    )
  ].map(match => match.slice(1).find(Boolean))
  assert.deepEqual(imports, ['./engine-identity.js'])
})
