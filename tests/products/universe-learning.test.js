// Contract 5.23, THE LEARNER: one lesson from one proved outcome. A journal over the simulated store, the real
// limits, activity and keeper, the scripted clock and models, and two made-up sources. Every value is made up.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createActivity} from '../../hub/engine-activity.js'
import {limits as figures, moves} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {openJournal} from '../../hub/engine-journal.js'
import {createLimits} from '../../hub/engine-limits.js'
import {universesAttach} from '../../hub/universe-doors.js'
import {createLearner, lessonDoors} from '../../hub/universe-learning.js'
import {eventOf} from '../../hub/universe-lesson.js'
import {newUniverse} from '../../web/universe-client.js'
import {clock as scripted} from '../support/clock.js'
import {
  callIntended,
  callSettled,
  head,
  intended,
  item,
  receipt,
  reserved,
  route,
  runOpened,
  settledEffect,
  stateEntry,
  stepOpened,
  textRow
} from '../support/journal-entries.js'
import {models as modelPort} from '../support/models.js'
import {createStore} from '../support/store.js'

const T0 = 1_800_000_000_000
const day = 86_400_000
const account = 'account-ada',
  workspace = 'workspace-1',
  machine = '99999999-9999-4999-8999-999999999999'
const home = '00000000-0000-4000-8000-000000000001'
const second = '00000000-0000-4000-8000-000000000002'
const localScope = 'luma-local:' + home
const linkedScope = 'https://lumatest.example/auth/v1/made-up'
const linkedHome = (() => {
  const hex = createHash('sha256').update(linkedScope).digest('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
})()
const owner = {kind: 'coordinator', id: machine, account, machine, grant: 'none', origin: 'none'}
const asker = {...owner, account: {id: account, standing: 'owner'}}
const entryId = n => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`
const person = (n, more = {}) => ({
  id: entryId(n),
  title: 'Entry ' + n,
  text: 'Text of entry ' + n,
  kind: 'Note',
  tags: [],
  themes: [],
  use: 'reference',
  apply: 'relevant',
  scope: '',
  related: [],
  ...more
})
const graphOf = (name, more = {}) => ({...newUniverse(), name, ...more})
const said = (n, more = {}) => ({
  title: 'Harbour plan ' + n,
  text: 'The harbour plan ' + n + ' is kept in the note of that name.',
  evidence: 'rcpt_' + n,
  theme: null,
  tags: ['harbour'],
  ...more
})
const usage = {input: 900, cacheRead: 0, cacheWrite: 0, output: 60, reasoning: 0, source: 'provider'}
const line = lesson => ({text: JSON.stringify({lesson}), usage})
const eventFor = n => eventOf({digest: sha, workspace, run: 'run_' + n})

// A SOURCE over one document in memory, written under the version that was read.
function source(scope, graph) {
  const s = {state: graph ? 'open' : 'none', version: graph ? 1 : null, graph, reads: 0, writes: 0}
  s.port = {
    state: () => s.state,
    until: () => null,
    version: async () => (s.state === 'open' ? s.version : null),
    async read() {
      if (s.state !== 'open') throw Object.assign(Error('universe_locked'), {status: 503})
      s.reads++
      return {scope, version: s.version, graph: structuredClone(s.graph)}
    },
    words: async () => '',
    async write({expected, graph}) {
      await s.before?.()
      if (expected !== s.version) throw Object.assign(Error('stale'), {status: 409})
      s.version++
      s.graph = structuredClone(graph)
      s.writes++
      await s.after?.()
      return {version: s.version}
    }
  }
  // A person's edit: the document moves on, and today's route tells the keeper.
  s.edit = change => {
    change(s.graph)
    s.version++
    s.changed?.()
  }
  return s
}

// One host: a store, its journal, the keeper and the learner. open() again is a start of the host.
function world({
  store,
  time = scripted({at: T0}),
  local = graphOf('Home'),
  linked = null,
  lines = [],
  release = false
} = {}) {
  store ??= createStore({clock: time})
  const w = {
    store,
    time,
    local: local?.port ? local : source(localScope, local),
    linked: linked?.port ? linked : source(linkedScope, linked),
    models: modelPort(lines),
    // Each value of an event as it was written, in order.
    states: []
  }
  w.sources = {local: w.local.port, linked: w.linked.port}
  w.open = async () => {
    const journal = openJournal({store, clock: time, moves, versions: [1]})
    let ids = 0
    w.journal = journal
    w.view = journal.view
    w.limits = createLimits({clock: time, limits: figures, newId: prefix => prefix + ids++})
    const seen = {
      ...journal,
      view: journal.view,
      transact: (fn, options) =>
        journal.transact(view => {
          const made = fn(view)
          for (const entry of made.entries ?? [])
            if (entry.type === 'setting' && entry.name.startsWith('lesson.les_'))
              w.states.push(entry.value.run + ' ' + entry.value.state)
          return made
        }, options)
    }
    w.host = {
      parts: {journal: seen, limits: w.limits, activity: createActivity({clock: time, secret: Buffer.alloc(32, 1)})},
      view: journal.view,
      machine,
      epoch: () => 1,
      inside: {account, workspace}
    }
    w.attached = await universesAttach({
      host: w.host,
      made: {dir: null, hub: {device: () => ({name: 'Made-up Mac'})}},
      channelOf: () => ({account: {id: account}, workspace}),
      clock: time,
      sources: w.sources
    })
    w.keeper = w.attached.keeper
    w.local.changed = () => w.keeper.changed('local')
    w.linked.changed = () => w.keeper.changed('linked')
    await w.keeper.settled()
    w.learner = createLearner({host: w.host, sources: w.sources, models: w.models, clock: time, release})
    await w.settle()
    return w
  }
  w.settle = async () => {
    await w.learner.sweep()
    await w.keeper.settled()
  }
  w.close = async () => {
    w.learner.close()
    w.attached.close()
    await w.journal.close()
  }
  w.restart = async () => {
    await w.close()
    return w.open()
  }
  // The host is started again so much later. The clock is a new one, so that no beat in between is walked.
  w.later = async ms => {
    await w.close()
    w.time = time = scripted({at: time.now() + ms})
    return w.open()
  }
  w.value = n => w.view.setting('lesson.' + eventFor(n)) ?? null
  w.usage = () => w.view.activity().filter(entry => entry.kind === 'usage')
  w.lessons = (origin = 'local') =>
    [w[origin].graph, ...(w[origin].graph.universes || [])].flatMap(graph =>
      graph.entries.filter(entry => entry.learning?.event)
    )
  w.door = input =>
    lessonDoors()['knowledge.lessons'].run({view: w.view, host: w.host, channel: {}, requester: asker, input})
  return w
}

// A turn of the owner that ended: its ask, one call, and one step with a receipt. more replaces what differs.
async function ran(
  w,
  n,
  {
    learn = true,
    requester = owner,
    parent = null,
    state = 'done',
    proof = 'read_back',
    action = 'notes.save',
    target = {kind: 'note', id: 'note-' + n, revision: 3},
    read = [],
    text = 'Save the harbour plan ' + n
  } = {}
) {
  const run = 'run_' + n,
    operation = 'op_' + n,
    call = 'call_' + n
  const x = {run, operation, requester, account, workspace}
  const proved = receipt({
    id: 'rcpt_' + n,
    operation,
    run,
    step: 1,
    action,
    target,
    proof,
    revision: target.revision,
    requester,
    executor: {kind: 'coordinator', machine}
  })
  await w.journal.transact(
    () => ({
      entries: [
        runOpened({...x, chat: 'chat_' + n, turn: 'turn_' + n, kind: parent ? 'child' : 'turn', parent}),
        reserved({
          ...x,
          action: 'luma.ask',
          target: {kind: 'chat', id: 'chat_' + n, revision: null},
          input: 'text_in_' + n,
          origin: 'client'
        }),
        stepOpened({...x, action: 'luma.ask', title: 'Ask', machine}, 0),
        ...(learn ? [] : [head({type: 'event', name: 'learn', value: false}, x)]),
        callIntended({...x, call, purpose: 'reasoning-only', route: route({host: machine})})
      ],
      changes: [textRow('text_in_' + n, JSON.stringify({text}))]
    }),
    {flush: true, lane: 'owner'}
  )
  await w.journal.transact(
    () => ({
      entries: [
        callSettled({...x, call, reply: 'text_out_' + n}),
        stepOpened({...x, action, machine}, 1),
        intended({...x, receiptId: proved.id, target, step: 1}),
        settledEffect({...x, receipt: proved, step: 1}),
        ...read.flatMap((id, i) => [
          stepOpened({...x, action: 'universe.read', title: 'Read', machine}, 2 + i),
          head(
            {
              type: 'read',
              receipt: receipt({
                id: 'rcpt_' + n + '_read_' + i,
                operation,
                run,
                step: 2 + i,
                action: 'universe.read',
                target: {kind: 'universe-entry', id, revision: 1},
                proof: 'dispatched',
                revision: null,
                requester,
                executor: {kind: 'coordinator', machine}
              }),
              data: null
            },
            {...x, step: 2 + i}
          )
        ]),
        stateEntry(1, 'running', 'done', x),
        stateEntry(0, 'running', state, x),
        stateEntry('run', 'running', state, x)
      ],
      changes: [textRow('text_out_' + n, 'The plan ' + n + ' is saved.')]
    }),
    {flush: true, lane: 'owner'}
  )
}

test('each run that taught refuses, a greeting and words of a connection among them: the value none, and no model was called', async () => {
  const w = await world().open()
  // A greeting, an owner's turn with words of a connection and one with outside text have each set learn to false.
  await ran(w, 1, {learn: false, text: 'hello'})
  await ran(w, 2, {learn: false})
  await ran(w, 3, {learn: false, action: 'web.read', target: {kind: 'address', id: 'addr_1', revision: null}})
  // A run that failed and one that a provider only reported.
  await ran(w, 6, {state: 'failed'})
  await ran(w, 7, {proof: 'reported_by_provider'})
  await w.settle()
  assert.deepEqual(
    [1, 2, 3, 6, 7].map(n => [w.value(n).state, w.value(n).code]),
    [
      ['none', 'learn'],
      ['none', 'learn'],
      ['none', 'learn'],
      ['none', 'state'],
      ['none', 'proof']
    ]
  )
  assert.equal(w.models.calls.length, 0)
  assert.equal(w.usage().length, 0)
  assert.deepEqual(w.lessons(), [])
  assert.equal(w.local.writes, 0)
  // A value says who and why, and nothing else.
  assert.deepEqual(w.value(1), {
    event: eventFor(1),
    run: 'run_1',
    state: 'none',
    at: T0,
    origin: null,
    universe: null,
    entry: null,
    action: null,
    previous: null,
    evidence: null,
    until: null,
    code: 'learn'
  })
  // No row of a Universe is a lesson, so universe.read has none to give.
  assert.deepEqual(
    w.view.rows('universes').filter(row => row.kind === 'universe-entry'),
    []
  )
  await w.close()
})

test('a run of a connection and a child of a run get no value at all', async () => {
  const w = await world().open()
  // A run that a connection asked for, one of them failed, and a child of a run.
  await ran(w, 1, {requester: {...owner, origin: {connection: 'conn_a', grant: 2}}})
  await ran(w, 2, {requester: {...owner, kind: 'connection'}, state: 'failed'})
  await ran(w, 3, {parent: 'run_9'})
  await w.settle()
  assert.deepEqual(
    [1, 2, 3].map(n => w.value(n)),
    [null, null, null]
  )
  // Nothing was flushed for them, the place of the sweep neither.
  assert.equal(w.view.setting('lesson.cursor') ?? null, null)
  assert.deepEqual(w.learner.list(w.view), [])
  assert.equal(w.models.calls.length, 0)
  // Every other ended run keeps its value none with the code, beside them and after them.
  await ran(w, 4, {learn: false})
  await w.settle()
  assert.deepEqual([w.value(4).state, w.value(4).code], ['none', 'learn'])
  assert.deepEqual(
    [1, 2, 3].map(n => w.value(n)),
    [null, null, null]
  )
  await w.close()
})

test('one saved and read back outcome: one entry, with its receipt, target, revision, machine and time, and one usage row of kind learning', async () => {
  const w = await world({lines: [line(said(1, {theme: 'Harbour'}))]}).open()
  await ran(w, 1)
  // 5 s after the run ended, by the clock.
  await w.time.advance(5_000)
  await w.settle()

  const [entry] = w.lessons()
  assert.equal(w.lessons().length, 1)
  assert.equal(entry.title, 'Harbour plan 1')
  assert.deepEqual(
    [entry.use, entry.apply, entry.machine, entry.source],
    ['reference', 'relevant', 'mac', 'chats/chat_1']
  )
  assert.deepEqual(entry.learning, {
    action: 'Added',
    date: entry.learning.date,
    turn: 'run_1',
    evidence: 'rcpt_1',
    event: eventFor(1),
    machine: 'mac',
    revision: 3,
    theme: w.local.graph.themes[0].id
  })
  assert.equal(w.local.writes, 1)
  // taught, then asking, then filed: the value names the receipt and its target, and no word.
  assert.deepEqual(w.states, ['run_1 asking', 'run_1 filed'])
  assert.deepEqual(w.value(1), {
    event: eventFor(1),
    run: 'run_1',
    state: 'filed',
    at: T0 + 5_000,
    origin: 'local',
    universe: home,
    entry: entry.id,
    action: 'Added',
    previous: null,
    evidence: {receipt: 'rcpt_1', action: 'notes.save', target: {kind: 'note', id: 'note-1'}, revision: 3},
    until: null,
    code: null
  })

  // One call: purpose reasoning-only and tools [], on the route of the run, with at most 8,192 bytes of input.
  assert.equal(w.models.calls.length, 1)
  const [call] = w.models.calls
  assert.equal(call.purpose, 'reasoning-only')
  assert.deepEqual(call.tools, [])
  assert.deepEqual(call.route, route({host: machine}))
  assert.deepEqual(
    call.parts.map(part => [part.name, part.trusted]),
    [
      ['wrapper', true],
      ['other', false]
    ]
  )
  assert.ok(Buffer.byteLength(call.parts[0].text) <= 2000)
  assert.ok(Buffer.byteLength(call.parts[1].text) <= 8192)
  assert.deepEqual(JSON.parse(call.parts[1].text), {
    request: 'Save the harbour plan 1',
    answer: 'The plan 1 is saved.',
    evidence: [{receipt: 'rcpt_1', action: 'notes.save', target: {kind: 'note', id: 'note-1'}, revision: 3}]
  })

  // One usage row of kind learning, with that run, and no entry of the run itself.
  assert.deepEqual(
    w.usage().map(entry => [entry.run, entry.row]),
    [
      [
        null,
        {
          requester: owner,
          run: 'run_1',
          call: call.call,
          kind: 'learning',
          input: 900,
          cacheRead: 0,
          cacheWrite: 0,
          output: 60,
          reasoning: 0,
          source: 'provider',
          price: 'unpriced'
        }
      ]
    ]
  )
  assert.equal(w.view.run('run_1').state, 'done')

  // The row of the entry is Luma's, with its event and time, and the door gives the value with its title.
  const row = w.view.row('universes', entry.id)
  assert.deepEqual(row.author, {kind: 'luma', id: 'learning', label: 'Luma'})
  assert.deepEqual(row.body.learned, {event: eventFor(1), action: 'Added', at: entry.learning.date})
  assert.deepEqual(await w.door({universe: home, cursor: null}), {
    items: [{...w.value(1), title: 'Harbour plan 1', text: row.body.text, apply: 'found', learned: row.body.learned}],
    cursor: null
  })
  assert.deepEqual(w.learner.list(w.view), [w.value(1)])
  await assert.rejects(
    lessonDoors()['knowledge.lessons'].run({
      view: w.view,
      host: w.host,
      channel: {},
      requester: {...asker, kind: 'connection'},
      input: {}
    }),
    {code: 'not_found'}
  )
  await w.close()
})

test('the same run again after a restart, after a lost answer and with two sweeps at once: still one', async () => {
  const w = await world({lines: [line(said(1))]}).open()
  await ran(w, 1)
  // The document is written, and its answer is lost.
  w.local.after = () => {
    w.local.after = null
    throw new Error('lost')
  }
  await Promise.all([w.learner.sweep(), w.learner.sweep()])
  await Promise.all([w.learner.sweep(), w.learner.sweep()])
  await w.keeper.settled()
  // The document has the entry of the event already: that makes it filed, with no second write.
  assert.equal(w.value(1).state, 'filed')
  assert.equal(w.value(1).entry, w.lessons()[0].id)
  await w.restart()
  await w.time.advance(60_000)
  await w.settle()
  assert.equal(w.lessons().length, 1)
  assert.equal(w.models.calls.length, 1)
  assert.equal(w.local.writes, 1)
  assert.deepEqual(w.states, ['run_1 asking', 'run_1 filed'])

  // An answer of the model that is lost: the call may have been paid, so nothing asks again.
  w.models.script({answer: 'lost'})
  await ran(w, 2)
  await w.settle()
  await w.restart()
  await w.settle()
  assert.equal(w.value(2).state, 'lost')
  assert.equal(w.models.calls.length, 2)
  assert.equal(w.usage().length, 2)
  assert.equal(w.lessons().length, 1)
  await w.close()
})

test('undone: the entry is gone or has its text of before, and neither a sweep nor a restart nor a restore of a backup that was made after the undo brings it back. A backup made before it brings the lesson of its time, and lost says so', async () => {
  const first = said(1)
  const w = await world({
    lines: [line(first), line(said(2, {title: first.title, text: 'The harbour plan moved to the file plan.md.'}))]
  }).open()
  await ran(w, 1)
  await w.settle()
  await ran(w, 2)
  await w.settle()
  const [entry] = w.lessons()
  // previous: the second lesson updated the first, and keeps its text inside the document alone.
  assert.equal(w.lessons().length, 1)
  assert.deepEqual([w.value(2).action, w.value(2).previous], ['Updated', {revision: 3}])
  assert.equal(entry.learning.previous, first.text)

  // A backup before the undo, with the document of its time.
  await w.close()
  const before = {store: w.store.copy(), graph: structuredClone(w.local.graph)}
  await w.open()

  // The updated one undone: its text of before. The first event no longer stands in it.
  assert.deepEqual(await w.learner.undo({event: eventFor(2)}), {ok: true})
  assert.equal(w.lessons()[0].text, first.text)
  assert.equal(w.lessons()[0].learning.event, eventFor(1))
  assert.equal(w.value(2).state, 'undone')
  // The added one undone: gone.
  assert.deepEqual(await w.learner.undo({event: eventFor(1)}), {ok: true})
  assert.deepEqual(w.lessons(), [])
  assert.deepEqual(await w.learner.undo({event: eventFor(1)}), {ok: false, code: 'not_found'})

  // A sweep, the clock and a restart bring nothing back.
  await w.time.advance(60_000)
  await w.settle()
  await w.restart()
  await w.settle()
  assert.deepEqual(w.lessons(), [])
  assert.equal(w.models.calls.length, 2)

  // A restore of a backup that was made after the undo: the values are undone there too.
  await w.close()
  const after = await world({
    store: w.store.copy(),
    time: w.time,
    local: structuredClone(w.local.graph)
  }).open()
  await after.time.advance(60_000)
  await after.settle()
  assert.deepEqual([after.value(1).state, after.value(2).state], ['undone', 'undone'])
  assert.deepEqual(after.lessons(), [])
  assert.equal(after.models.calls.length, 0)
  await after.close()

  // A backup made before it brings the lesson of its time.
  const earlier = await world({store: before.store, time: w.time, local: before.graph}).open()
  await earlier.settle()
  assert.deepEqual([earlier.value(1).state, earlier.value(2).state], ['filed', 'filed'])
  assert.equal(earlier.lessons().length, 1)
  assert.equal(earlier.lessons()[0].learning.event, eventFor(2))
  assert.equal(earlier.models.calls.length, 0)
  await earlier.close()
})

test('an entry that a person edited is never changed', async () => {
  const kept = person(1, {
    title: 'Harbour plan 1',
    machine: 'mac',
    learning: {action: 'Added', date: '2026-12-24T10:00:00.000Z', turn: 'run_0', evidence: 'rcpt_0', edited: true}
  })
  const w = await world({local: graphOf('Home', {entries: [kept]}), lines: [line(said(1)), line(said(2))]}).open()
  // A lesson under the title of an entry that a person edited files nothing.
  await ran(w, 1)
  await w.settle()
  assert.deepEqual([w.value(1).state, w.value(1).code], ['none', 'not_filed'])
  assert.deepEqual(w.local.graph.entries, [kept])
  assert.equal(w.local.writes, 0)

  // A lesson that a person edited after it was filed is not undone.
  await ran(w, 2)
  await w.settle()
  w.local.edit(graph => {
    const entry = graph.entries.find(one => one.learning?.event === eventFor(2))
    entry.text = 'The plan is with the harbour master.'
    entry.learning.edited = true
  })
  const edited = structuredClone(w.local.graph)
  assert.deepEqual(await w.learner.undo({event: eventFor(2)}), {ok: false, code: 'edited'})
  assert.deepEqual(w.local.graph, edited)
  assert.equal(w.value(2).state, 'filed')
  await w.close()
})

test('two Universes read: pending, the choice of the owner files it, and after 14 days it is none', async () => {
  const other = {...graphOf('Sailing', {entries: [person(2)]}), id: second}
  const w = await world({
    local: graphOf('Home', {entries: [person(1)], universes: [other]}),
    lines: [line(said(1)), line(said(4))]
  }).open()
  // Two read: pending, and nothing is asked of a model.
  await ran(w, 1, {read: [entryId(1), entryId(2)]})
  await ran(w, 2, {read: [entryId(2), entryId(1)]})
  await w.settle()
  assert.deepEqual(
    [1, 2].map(n => [w.value(n).state, w.value(n).until, w.value(n).universe]),
    [
      ['pending', T0 + 14 * day, null],
      ['pending', T0 + 14 * day, null]
    ]
  )
  assert.equal(w.models.calls.length, 0)

  // The choice of the owner files it there.
  assert.deepEqual(await w.learner.choose({event: eventFor(1), universe: second}), {ok: true})
  assert.deepEqual([w.value(1).state, w.value(1).universe, w.value(1).until], ['filed', second, null])
  assert.equal(w.local.graph.universes[0].entries.length, 2)
  assert.equal(w.local.graph.entries.length, 1)
  assert.deepEqual(w.states, ['run_1 pending', 'run_2 pending', 'run_1 asking', 'run_1 filed'])
  assert.deepEqual(await w.learner.choose({event: eventFor(1), universe: home}), {ok: false, code: 'not_found'})

  // One Universe read: there, though two are open. None read with two open: pending.
  await ran(w, 4, {read: [entryId(1)]})
  await ran(w, 5)
  await w.settle()
  assert.deepEqual([w.value(4).state, w.value(4).universe], ['filed', home])
  assert.equal(w.value(5).state, 'pending')

  // After 14 days it is none, and no choice takes it up.
  await w.later(14 * day)
  assert.deepEqual([w.value(2).state, w.value(2).code], ['none', 'expired'])
  assert.deepEqual(await w.learner.choose({event: eventFor(2), universe: home}), {ok: false, code: 'not_found'})
  assert.equal(w.models.calls.length, 2)
  await w.close()
})

test('the switch turned off between the call and the write: nothing is written. The document moved on: read again and judged again', async () => {
  const w = await world().open()
  // The owner turns learning off while the model is asked.
  w.models.script(() => {
    w.local.edit(graph => (graph.settings = {...graph.settings, learning: false}))
    return line(said(1))
  })
  await ran(w, 1)
  await w.settle()
  assert.deepEqual([w.value(1).state, w.value(1).code], ['none', 'off'])
  assert.equal(w.local.writes, 0)
  assert.deepEqual(w.lessons(), [])
  // The switch is off: the next run is none before any call.
  await ran(w, 2)
  await w.settle()
  assert.deepEqual([w.value(2).state, w.value(2).code], ['none', 'off'])
  assert.equal(w.models.calls.length, 1)

  // On again. A person adds an entry between the read and the write: both stand afterwards.
  w.local.edit(graph => (graph.settings.learning = true))
  await w.keeper.settled()
  w.models.script(line(said(3)))
  w.local.before = () => {
    w.local.before = null
    w.local.edit(graph => graph.entries.push(person(9)))
  }
  await ran(w, 3)
  await w.settle()
  assert.equal(w.value(3).state, 'filed')
  assert.deepEqual(
    w.local.graph.entries.map(entry => entry.title),
    ['Entry 9', 'Harbour plan 3']
  )
  assert.equal(w.local.writes, 1)

  // The switch is off when the document is read again: nothing is written.
  w.models.script(line(said(4)))
  w.local.before = () => {
    w.local.before = null
    w.local.edit(graph => (graph.settings.learning = false))
  }
  await ran(w, 4)
  await w.settle()
  assert.deepEqual([w.value(4).state, w.value(4).code], ['none', 'off'])
  assert.equal(w.local.writes, 1)
  await w.close()
})

test("an owner's call that waits for the same slot goes first", async () => {
  const w = await world({lines: [line(said(1))]}).open()
  const order = []
  // An owner's call holds the slot of the provider connection of the run.
  const held = await w.limits.enter('p-1', 'owner')
  await ran(w, 1)
  const swept = w.learner.sweep()
  swept.then(() => order.push('learning'))
  for (let i = 0; i < 20; i++) await new Promise(done => setImmediate(done))
  // The learner waits: asking is written, and no model is called.
  assert.equal(w.value(1).state, 'asking')
  assert.equal(w.models.calls.length, 0)
  // A second owner's call arrives later and goes first all the same.
  const later = w.limits.enter('p-1', 'owner').then(release => {
    order.push('owner')
    assert.equal(w.models.calls.length, 0)
    release()
  })
  held()
  await Promise.all([later, swept])
  assert.deepEqual(order, ['owner', 'learning'])
  assert.equal(w.value(1).state, 'filed')
  await w.close()
})

test('ended after each step of the ORDER: at most one call and one entry', async () => {
  // After (2): asking is flushed, the host ends while the model is asked.
  const a = await world({lines: [{...line(said(1)), hold: true}]}).open()
  await ran(a, 1)
  const cut = a.learner.sweep().catch(() => {})
  for (let i = 0; i < 20; i++) await new Promise(done => setImmediate(done))
  assert.equal(a.value(1).state, 'asking')
  await a.close()
  await cut
  a.store.crash()
  a.models.script(line(said(1)))
  await a.open()
  await a.time.advance(60_000)
  await a.settle()
  assert.equal(a.value(1).state, 'lost')
  assert.equal(a.models.calls.length, 1)
  assert.deepEqual(a.lessons(), [])
  await a.close()

  // After (5): the model has answered, and the document cannot be read.
  const b = await world().open()
  await ran(b, 1)
  const read = b.local.port.read
  let failing = false
  b.local.port.read = async () => {
    if (failing) throw new Error('down')
    return read()
  }
  b.models.script(() => {
    failing = true
    return line(said(1))
  })
  await b.settle()
  assert.equal(b.value(1).state, 'asking')
  failing = false
  await b.restart()
  await b.settle()
  assert.equal(b.value(1).state, 'lost')
  assert.equal(b.models.calls.length, 1)
  assert.equal(b.usage().length, 1)
  assert.deepEqual(b.lessons(), [])
  await b.close()

  // After (7): the document is written, and the value filed is not stored.
  const c = await world({lines: [line(said(1))]}).open()
  await ran(c, 1)
  c.local.after = () => {
    c.local.after = null
    c.learner.close()
    throw new Error('ended')
  }
  await c.settle()
  assert.equal(c.value(1).state, 'asking')
  assert.equal(c.lessons().length, 1)
  await c.restart()
  await c.settle()
  assert.equal(c.value(1).state, 'filed')
  assert.equal(c.value(1).entry, c.lessons()[0].id)
  assert.equal(c.models.calls.length, 1)
  assert.equal(c.lessons().length, 1)
  assert.equal(c.local.writes, 1)
  await c.close()
})

test('after a lesson and an update in a linked Universe the title, the text and the former text of the entry are searched in the settings, in an opened bundle and, after a pause, in the store: not found', async () => {
  const first = said(1, {title: 'Quay ledger', text: 'The quay ledger lies in the green folder.'})
  const next = said(2, {title: 'Quay ledger', text: 'The quay ledger moved to the blue drawer.'})
  const w = await world({local: null, linked: graphOf('Shared'), lines: [line(first), line(next)]}).open()
  await ran(w, 1)
  await w.settle()
  await ran(w, 2)
  await w.settle()
  const [entry] = w.lessons('linked')
  assert.deepEqual([w.value(1).universe, w.value(2).action], [linkedHome, 'Updated'])
  assert.deepEqual([entry.text, entry.learning.previous], [next.text, first.text])
  const words = ['Quay ledger', 'green folder', 'blue drawer']
  const found = value => words.filter(word => JSON.stringify(value).includes(word))

  // The settings: no value of an event holds a word, and neither does the door for a Universe that is closed.
  assert.deepEqual(found(w.learner.list(w.view)), [])
  // The linked access is paused: its rows are emptied at once.
  w.linked.state = 'paused'
  w.keeper.changed('linked')
  await w.keeper.settled()
  assert.deepEqual(found(await w.door({})), [])
  await w.close()
  // The store as a new start reads it: its entries, which a bundle takes, and its tables.
  const {entries, tables} = w.store.open()
  w.store.close()
  assert.ok(entries.some(entry => entry.type === 'setting' && entry.name === 'lesson.' + eventFor(2)))
  assert.deepEqual(found(entries), [])
  assert.deepEqual(found(Object.values(tables).map(table => [...table.values()])), [])
})

test('one at a time and 20 for a day', async () => {
  let active = 0,
    most = 0
  const w = await world().open()
  for (let n = 1; n <= 22; n++) {
    await ran(w, n)
    // The last two are never asked, so they have no line.
    if (n > 20) continue
    w.models.script(() => {
      most = Math.max(most, ++active)
      queueMicrotask(() => active--)
      return line(said(n))
    })
  }
  await w.settle()
  assert.equal(most, 1)
  assert.equal(w.models.calls.length, 20)
  assert.equal(w.lessons().length, 20)
  assert.deepEqual(
    [20, 21, 22].map(n => [w.value(n).state, w.value(n).code]),
    [
      ['filed', null],
      ['none', 'limit'],
      ['none', 'limit']
    ]
  )
  // One usage row of kind learning for each call.
  assert.deepEqual(
    w.usage().map(entry => entry.row.kind),
    Array(20).fill('learning')
  )
  // A day later the next one is asked.
  await w.later(day)
  await ran(w, 23)
  w.models.script(line(said(23)))
  await w.settle()
  assert.deepEqual([w.value(23).state, w.value(23).code], ['filed', null])
  await w.close()
})

test('a source that is deleted: its lesson goes along only when mentioned', async () => {
  const w = await world({lines: [line(said(1)), line(said(2))]}).open()
  await w.journal.transact(() => ({entries: [], changes: [{table: 'notes', id: 'note-1', value: item('note-1')}]}))
  await ran(w, 1)
  await ran(w, 2)
  await w.settle()
  assert.deepEqual(
    w.lessons().map(entry => entry.apply),
    ['relevant', 'relevant']
  )
  // The note that proved the first lesson is deleted.
  await w.journal.transact(() => ({
    entries: [],
    changes: [{table: 'notes', id: 'note-1', value: item('note-1', {revision: 2, status: 'deleted'})}]
  }))
  await w.time.advance(60_000)
  await w.settle()
  assert.deepEqual(
    w.lessons().map(entry => entry.apply),
    ['asked', 'relevant']
  )
  assert.deepEqual([w.value(1).state, w.value(1).code, w.value(2).code], ['filed', 'source_gone', null])
  // No search finds it any more.
  assert.equal(w.view.row('universes', w.value(1).entry).body.apply, 'named')
  const writes = w.local.writes
  await w.time.advance(60_000)
  await w.settle()
  assert.equal(w.local.writes, writes)
  await w.close()
})

test('an answer that is no lesson, one with a receipt that was not handed over and one that is too long file nothing', async () => {
  const w = await world({
    lines: [
      line(null),
      line(said(2, {evidence: 'rcpt_9'})),
      line(said(3, {text: 'x'.repeat(1100)})),
      {answer: 'refused', code: 'limited'},
      line(said(5, {text: 'The key is ' + ['sk', 'madeup', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'].join('-')}))
    ]
  }).open()
  for (let n = 1; n <= 5; n++) await ran(w, n)
  await w.settle()
  assert.deepEqual(
    [1, 2, 3, 4, 5].map(n => [w.value(n).state, w.value(n).code]),
    [
      ['none', 'nothing'],
      ['none', 'invalid_answer'],
      ['none', 'too_long'],
      ['none', 'limited'],
      ['none', 'not_filed']
    ]
  )
  assert.deepEqual(w.lessons(), [])
  assert.equal(w.local.writes, 0)
  assert.equal(w.usage().length, 5)
  await w.close()
})

test('release true (row 27): learning goes on only where it ran before, one notice names the others, the stored choice keeps its value, and an opt-out always wins', async () => {
  const w = await world({
    release: true,
    local: graphOf('Home', {reviewed: ['turn_0']}),
    linked: graphOf('Far'),
    lines: [line(said(1))]
  }).open()
  const stored = structuredClone(w.linked.graph.settings)
  // Both are open and on. Without the release this is pending between the two. Now only Home may learn.
  await ran(w, 1)
  await w.settle()
  assert.deepEqual([w.value(1).state, w.value(1).universe], ['filed', home])
  assert.equal(w.lessons('linked').length, 0)
  assert.deepEqual(w.view.setting('lesson.notice').universes, [linkedHome])
  assert.deepEqual(w.linked.graph.settings, stored)
  assert.equal(w.linked.writes, 0)

  // Off where it ran: nothing is asked and nothing is written. The notice is not written a second time.
  const notice = w.view.setting('lesson.notice')
  w.local.edit(graph => (graph.settings = {...graph.settings, learning: false}))
  await w.keeper.settled()
  await ran(w, 2)
  await w.settle()
  assert.deepEqual([w.value(2).state, w.value(2).code], ['none', 'off'])
  assert.equal(w.local.writes, 1)
  assert.deepEqual(w.view.setting('lesson.notice'), notice)
  await w.close()
})
