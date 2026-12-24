// What a lesson is (Contract 5.23): which run teaches, the switch, where it goes, the entry and its undo. The views
// and graphs are made by hand, and every value is made up.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sha} from '../../hub/engine-identity.js'
import {credentialIn} from '../../hub/universe.js'
import {newUniverse} from '../../web/universe-client.js'
import {
  destinationOf,
  eventOf,
  fileLesson,
  mayLearn,
  taught,
  undoLesson,
  withdrawSource
} from '../../hub/universe-lesson.js'

// 24 December 2026, 10:00 UTC
const T0 = 1798106400000
const coordinator = '00000000-0000-4000-8000-00000000c001'
const ownerRef = {
  kind: 'coordinator',
  id: coordinator,
  account: 'acct-1',
  machine: coordinator,
  grant: 'none',
  origin: 'none'
}

const receipt = (id, x = {}) => ({
  id,
  action: 'notes.save',
  target: {kind: 'note', id: 'note-1', revision: 4},
  proof: 'read_back',
  outcome: 'done',
  revision: 4,
  ...x
})
const answer = receipt('rcpt_answer', {
  action: 'luma.ask',
  target: {kind: 'chat', id: 'chat-1', revision: null},
  proof: null,
  revision: null
})

// One run and what a view says of it. x replaces fields of the run, and more is {receipts, input, standing, rows}.
function made(
  x = {},
  {receipts = [answer, receipt('rcpt_saved')], input = {text: 'Save the plan'}, standing = 'owner', rows = {}} = {}
) {
  const run = {
    id: 'run_1',
    operation: 'op_1',
    chat: 'chat-1',
    kind: 'turn',
    parent: null,
    requester: ownerRef,
    workspace: 'ws-1',
    account: 'acct-1',
    state: 'done',
    learn: true,
    ...x
  }
  const view = {
    run: id => (id === run.id ? run : null),
    steps: id =>
      id === run.id ? receipts.map((one, index) => ({index, action: one?.action ?? 'luma.ask', receipt: one})) : [],
    operation: id =>
      id === run.operation ? {operation: id, action: 'luma.ask', input: 'text_1', admission: {standing}} : null,
    text: id => (id === 'text_1' ? {id, text: JSON.stringify(input)} : null),
    row: (table, id) => rows[table + '/' + id] ?? null
  }
  return {view, run: run.id}
}
const why = (x, more) => {
  const {view, run} = made(x, more)
  return taught(view, run)
}
const no = code => ({ok: false, why: code})

const entryOf = x => ({
  id: '00000000-0000-4000-8000-0000000000e1',
  title: 'Harbour checklist',
  text: 'Check the moorings before the demo.',
  kind: 'Note',
  tags: [],
  themes: [],
  use: 'reference',
  apply: 'relevant',
  scope: '',
  related: [],
  design: 'amber',
  machine: 'mac',
  ...x
})
const evidence = [
  {receipt: 'rcpt_saved', action: 'notes.save', target: {kind: 'note', id: 'note-1'}, revision: 4},
  {receipt: 'rcpt_other', action: 'files.write', target: {kind: 'file', id: 'file-1'}, revision: 9}
]
const lessonOf = x => ({
  title: 'Release notes',
  text: 'The release notes are kept in the note Release plan.',
  evidence: 'rcpt_saved',
  theme: null,
  tags: ['release'],
  ...x
})
const filing = x => ({
  lesson: lessonOf(),
  event: 'les_' + '1'.repeat(32),
  run: 'run_1',
  chat: 'chat-1',
  machine: 'mac',
  evidence,
  credential: credentialIn,
  ...x
})
const at = t => t.mock.timers.enable({apis: ['Date'], now: T0})
const copy = value => structuredClone(value)

test('taught over views made by hand: a greeting, words of a connection, a web page, an asked run, a child, a clip, a draft, a capture and a run that a provider only reported each say no with their code. A saved and read back outcome says yes with its receipt', () => {
  // A greeting, words of a connection and a web page in the context have each set learn to false (Contract E).
  assert.deepEqual(why({learn: false}, {receipts: [answer]}), no('learn'))
  assert.deepEqual(why({learn: false}), no('learn'))
  assert.deepEqual(
    why(
      {learn: false},
      {
        receipts: [
          answer,
          receipt('rcpt_web', {action: 'web.read', target: {kind: 'address', id: 'addr_1', revision: null}})
        ]
      }
    ),
    no('learn')
  )
  // An asked run: a connection stands behind it, or asked it itself.
  assert.deepEqual(why({requester: {...ownerRef, origin: {connection: 'conn_1', grant: 2}}}), no('connection'))
  assert.deepEqual(
    why({requester: {...ownerRef, kind: 'connection', id: 'conn_1', origin: {connection: 'conn_1', grant: 2}}}),
    no('connection')
  )
  assert.deepEqual(why({requester: {...ownerRef, kind: 'device', id: 'device-1'}}), no('requester'))
  assert.deepEqual(why({requester: {...ownerRef, kind: 'web', id: 'web-1'}}, {standing: 'member'}), no('requester'))
  assert.deepEqual(why({kind: 'child', parent: 'run_0'}), no('child'))
  assert.deepEqual(why({}, {input: {text: 'Save the plan', local_only: true}}), no('local_only'))
  assert.deepEqual(why({state: 'failed'}), no('state'))
  // A clip, a draft, a capture and a page prove nothing here, and neither does the answer alone.
  assert.deepEqual(why({}, {receipts: [answer]}), no('proof'))
  assert.deepEqual(
    why(
      {},
      {
        receipts: [
          answer,
          receipt('rcpt_clip', {
            action: 'clipboard.history',
            target: {kind: 'machine', id: coordinator, revision: null}
          })
        ]
      }
    ),
    no('proof')
  )
  assert.deepEqual(
    why(
      {},
      {
        receipts: [
          answer,
          receipt('rcpt_draft', {action: 'notes.draft.change', target: {kind: 'draft', id: 'draft_1', revision: null}})
        ]
      }
    ),
    no('proof')
  )
  assert.deepEqual(
    why(
      {},
      {
        receipts: [
          answer,
          receipt('rcpt_frame', {
            action: 'desktop.inspect',
            target: {kind: 'machine', id: coordinator, revision: null},
            proof: 'confirmed_by_device'
          })
        ]
      }
    ),
    no('proof')
  )
  assert.deepEqual(
    why(
      {},
      {
        receipts: [
          answer,
          receipt('rcpt_take', {action: 'media.read', target: {kind: 'media', id: 'media-1', revision: 1}})
        ]
      }
    ),
    no('proof')
  )
  assert.deepEqual(
    why(
      {},
      {
        receipts: [
          answer,
          receipt('rcpt_page', {
            action: 'browser.act',
            target: {kind: 'tab', id: 'tab-1', revision: null},
            proof: 'confirmed_by_device'
          })
        ]
      }
    ),
    no('proof')
  )
  assert.deepEqual(
    why({}, {receipts: [answer, receipt('rcpt_saved')], rows: {'notes/note-1': {withheld: true}}}),
    no('proof')
  )
  assert.deepEqual(
    why({}, {receipts: [answer, receipt('rcpt_said', {action: 'tasks.run', proof: 'reported_by_provider'})]}),
    no('proof')
  )
  assert.deepEqual(
    why({}, {receipts: [answer, receipt('rcpt_os', {action: 'tasks.run', proof: 'accepted_by_os'})]}),
    no('proof')
  )
  assert.deepEqual(why({}, {receipts: [null]}), no('proof'))

  assert.deepEqual(why(), {
    ok: true,
    evidence: [{receipt: 'rcpt_saved', action: 'notes.save', target: {kind: 'note', id: 'note-1'}, revision: 4}]
  })
  // The owner's web workspace teaches too, and only the proved receipts are evidence.
  assert.deepEqual(
    why(
      {requester: {...ownerRef, kind: 'web', id: 'web-1'}},
      {
        receipts: [
          answer,
          receipt('rcpt_said', {proof: 'reported_by_provider'}),
          receipt('rcpt_device', {
            action: 'machines.command',
            target: {kind: 'machine', id: coordinator, revision: null},
            proof: 'confirmed_by_device',
            revision: null
          })
        ],
        rows: {'notes/note-1': {withheld: false}}
      }
    ),
    {
      ok: true,
      evidence: [
        {receipt: 'rcpt_device', action: 'machines.command', target: {kind: 'machine', id: coordinator}, revision: null}
      ]
    }
  )
})

test('mayLearn over every row of its table, with release false and true: an opt-out always wins', () => {
  // [learning as stored, ran, sameRoute, release, the answer]. A missing learning is today's yes.
  const table = [
    [true, false, false, false, true],
    [true, false, true, false, true],
    [true, true, false, false, true],
    [true, true, true, false, true],
    [undefined, false, false, false, true],
    [undefined, false, true, false, true],
    [undefined, true, false, false, true],
    [undefined, true, true, false, true],
    [false, false, false, false, false],
    [false, false, true, false, false],
    [false, true, false, false, false],
    [false, true, true, false, false],
    [true, false, false, true, false],
    [true, false, true, true, false],
    [true, true, false, true, false],
    [true, true, true, true, true],
    [undefined, false, false, true, false],
    [undefined, false, true, true, false],
    [undefined, true, false, true, false],
    [undefined, true, true, true, true],
    [false, false, false, true, false],
    [false, false, true, true, false],
    [false, true, false, true, false],
    [false, true, true, true, false]
  ]
  for (const [learning, ran, sameRoute, release, answer] of table)
    assert.equal(
      mayLearn({universe: {learning}, ran, sameRoute, release}),
      answer,
      JSON.stringify({learning, ran, sameRoute, release})
    )
})

test('one Universe read, two read, none read with one open, and none that may learn', () => {
  const a = {id: 'uni-a', learning: true},
    b = {id: 'uni-b', learning: true},
    off = {id: 'uni-off', learning: false}
  // Every entry read belongs to one Universe: there, whatever else is open.
  assert.deepEqual(destinationOf({read: ['uni-a', 'uni-a'], open: [a, b]}), {universe: 'uni-a'})
  // Two graphs read are not two destinations: the owner chooses.
  assert.deepEqual(destinationOf({read: ['uni-a', 'uni-b'], open: [a, b]}), {pending: true})
  assert.deepEqual(destinationOf({read: [], open: [a]}), {universe: 'uni-a'})
  assert.deepEqual(destinationOf({read: [], open: [a, off]}), {universe: 'uni-a'})
  assert.deepEqual(destinationOf({read: [], open: [a, b]}), {pending: true})
  // None that may learn: an opt-out, a source that is not open, and nothing at all.
  assert.deepEqual(destinationOf({read: [], open: [off]}), {none: 'off'})
  assert.deepEqual(destinationOf({read: ['uni-off'], open: [a, off]}), {none: 'off'})
  assert.deepEqual(destinationOf({read: ['uni-off', 'uni-b'], open: [off, {...b, learning: false}]}), {none: 'off'})
  assert.deepEqual(destinationOf({read: ['uni-locked'], open: [a]}), {none: 'closed'})
  assert.deepEqual(destinationOf({read: [], open: []}), {none: 'closed'})
})

test('one event for a run, and another for another run', () => {
  const event = eventOf({digest: sha, workspace: 'ws-1', run: 'run_1'})
  assert.equal(event, 'les_' + sha(['lesson', 'ws-1', 'run_1']).slice('sha256:'.length, 'sha256:'.length + 32))
  assert.match(event, /^les_[0-9a-f]{32}$/)
  assert.equal(eventOf({digest: sha, workspace: 'ws-1', run: 'run_1'}), event)
  assert.notEqual(eventOf({digest: sha, workspace: 'ws-1', run: 'run_2'}), event)
  assert.notEqual(eventOf({digest: sha, workspace: 'ws-2', run: 'run_1'}), event)
})

test('an entry is added with receipt, target, revision, machine and time. The same text again files nothing. An unedited one of Luma is updated and keeps its former text in learning.previous', t => {
  at(t)
  const graph = newUniverse()
  const first = fileLesson(graph, filing())
  assert.equal(graph.entries.length, 1)
  const [entry] = graph.entries
  assert.deepEqual(first, {entry: entry.id, action: 'Added', previous: null})
  assert.equal(entry.title, 'Release notes')
  assert.equal(entry.text, 'The release notes are kept in the note Release plan.')
  assert.deepEqual(
    [entry.use, entry.apply, entry.machine, entry.source],
    ['reference', 'relevant', 'mac', 'chats/chat-1']
  )
  assert.deepEqual(entry.tags, ['release'])
  assert.deepEqual(entry.learning, {
    action: 'Added',
    date: '2026-12-24T10:00:00.000Z',
    turn: 'run_1',
    evidence: 'rcpt_saved',
    event: 'les_' + '1'.repeat(32),
    machine: 'mac',
    revision: 4
  })

  // The same text again, from another event and under another title: nothing.
  const before = copy(graph)
  assert.equal(
    fileLesson(
      graph,
      filing({
        event: 'les_' + '2'.repeat(32),
        run: 'run_2',
        lesson: lessonOf({
          title: 'Where the notes are',
          text: '  the release   NOTES are kept in the note release plan. '
        })
      })
    ),
    null
  )
  assert.deepEqual(graph, before)
  // A receipt that was not handed over, and no lesson: nothing.
  assert.equal(fileLesson(graph, filing({lesson: lessonOf({text: 'Another text.', evidence: 'rcpt_unknown'})})), null)
  assert.equal(fileLesson(graph, filing({lesson: null})), null)
  assert.deepEqual(graph, before)

  // Other text under the same title on the same machine: Luma's own unedited entry is updated.
  t.mock.timers.setTime(T0 + 60_000)
  const second = fileLesson(
    graph,
    filing({
      event: 'les_' + '3'.repeat(32),
      run: 'run_3',
      chat: 'chat-3',
      lesson: lessonOf({text: 'The release notes moved to the file notes.md.', evidence: 'rcpt_other'})
    })
  )
  assert.deepEqual(second, {entry: entry.id, action: 'Updated', previous: {revision: 4}})
  assert.equal(graph.entries.length, 1)
  assert.equal(entry.text, 'The release notes moved to the file notes.md.')
  assert.equal(entry.learning.previous, 'The release notes are kept in the note Release plan.')
  assert.deepEqual(
    [
      entry.learning.action,
      entry.learning.date,
      entry.learning.turn,
      entry.learning.evidence,
      entry.learning.event,
      entry.learning.machine,
      entry.learning.revision,
      entry.source
    ],
    ['Updated', '2026-12-24T10:01:00.000Z', 'run_3', 'rcpt_other', 'les_' + '3'.repeat(32), 'mac', 9, 'chats/chat-3']
  )

  // The same title on another machine is another entry beside it.
  const third = fileLesson(
    graph,
    filing({
      event: 'les_' + '4'.repeat(32),
      machine: '00000000-0000-4000-8000-00000000d001',
      lesson: lessonOf({text: 'On the desk the notes are in Documents.'})
    })
  )
  assert.equal(third.action, 'Added')
  assert.equal(graph.entries.length, 2)
  assert.equal(graph.entries[1].learning.machine, '00000000-0000-4000-8000-00000000d001')
})

test('an entry that a person edited, an instruction and one with an original are never changed, neither by fileLesson nor by undoLesson', t => {
  at(t)
  const event = 'les_' + '5'.repeat(32)
  const learning = {
    action: 'Added',
    date: '2026-12-24T09:59:59.000Z',
    turn: 'run_0',
    evidence: 'rcpt_old',
    event,
    machine: 'mac',
    revision: 2
  }
  const cases = {
    'a person wrote it': entryOf({title: 'Release notes'}),
    'a person edited it': entryOf({title: 'Release notes', learning: {...learning, edited: true}}),
    'an instruction': entryOf({title: 'Release notes', learning, use: 'instruction', apply: 'always'}),
    'one with an original': entryOf({
      title: 'Release notes',
      learning,
      original: {id: 'orig-1', name: 'notes.pdf', type: 'application/pdf'}
    })
  }
  for (const [name, entry] of Object.entries(cases)) {
    const graph = {...newUniverse(), entries: [entry]}
    const before = copy(graph)
    assert.equal(fileLesson(graph, filing()), null, name)
    assert.deepEqual(graph, before, name)
    assert.deepEqual(
      undoLesson(graph, {event, entry: entry.id, action: 'Added', previous: null}),
      {ok: false, code: 'edited'},
      name
    )
    assert.deepEqual(
      undoLesson(graph, {event, entry: entry.id, action: 'Updated', previous: {revision: 2}}),
      {ok: false, code: 'edited'},
      name
    )
    assert.deepEqual(graph, before, name)
  }
  // An entry of another event, and one that is gone, are not as this event left them.
  const graph = {...newUniverse(), entries: [entryOf({learning})]}
  const before = copy(graph)
  assert.deepEqual(
    undoLesson(graph, {event: 'les_' + '6'.repeat(32), entry: graph.entries[0].id, action: 'Added', previous: null}),
    {ok: false, code: 'edited'}
  )
  assert.deepEqual(undoLesson(graph, {event, entry: 'gone', action: 'Added', previous: null}), {
    ok: false,
    code: 'edited'
  })
  assert.deepEqual(graph, before)
})

test('undo of an added and of an updated entry gives the graph of before. A withdrawn source makes apply mention', t => {
  at(t)
  const person = entryOf({id: '00000000-0000-4000-8000-0000000000e2', title: 'Harbour'})
  const graph = {...newUniverse(), entries: [person], themes: [{id: 'theme-1', title: 'Sailing'}]}
  const empty = copy(graph)

  // Added, with a theme that the lesson made.
  const eventA = 'les_' + 'a'.repeat(32)
  const added = fileLesson(graph, filing({event: eventA, lesson: lessonOf({theme: 'Releases'})}))
  assert.equal(graph.themes.length, 2)
  const afterAdd = copy(graph)

  // Updated by a second event, and that undone: the graph after the first.
  const eventB = 'les_' + 'b'.repeat(32)
  t.mock.timers.setTime(T0 + 60_000)
  const updated = fileLesson(
    graph,
    filing({
      event: eventB,
      run: 'run_2',
      chat: 'chat-2',
      lesson: lessonOf({text: 'The release notes moved to the file notes.md.', evidence: 'rcpt_other'})
    })
  )
  assert.equal(updated.action, 'Updated')
  // The first event no longer stands in the entry, so its undo changes nothing.
  const afterUpdate = copy(graph)
  assert.deepEqual(undoLesson(graph, {event: eventA, ...added}), {ok: false, code: 'edited'})
  assert.deepEqual(graph, afterUpdate)
  assert.deepEqual(undoLesson(graph, {event: eventB, ...updated}), {ok: true})
  assert.deepEqual(graph, afterAdd)

  // A withdrawn source: the unedited lesson that names its receipt is only mentioned, once.
  assert.deepEqual(withdrawSource(graph, ['rcpt_other']), [])
  assert.deepEqual(withdrawSource(graph, ['rcpt_saved']), [added.entry])
  assert.equal(graph.entries.find(entry => entry.id === added.entry).apply, 'mention')
  assert.equal(person.apply, 'relevant')
  assert.deepEqual(withdrawSource(graph, ['rcpt_saved']), [])

  // The added one undone: the graph of before, the theme of the lesson with it. Twice changes nothing.
  assert.deepEqual(undoLesson(graph, {event: eventA, ...added}), {ok: true})
  assert.deepEqual(graph, empty)
  assert.deepEqual(undoLesson(graph, {event: eventA, ...added}), {ok: false, code: 'edited'})
  assert.deepEqual(graph, empty)

  // An edited lesson keeps its apply when its source goes.
  const kept = {
    ...newUniverse(),
    entries: [entryOf({learning: {action: 'Added', evidence: 'rcpt_saved', event: eventA, edited: true}})]
  }
  assert.deepEqual(withdrawSource(kept, ['rcpt_saved']), [])
  assert.equal(kept.entries[0].apply, 'relevant')
})

test('a lesson with a credential gives null', t => {
  at(t)
  const graph = newUniverse()
  const secret = ['sk', 'madeup', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'].join('-')
  const asked = []
  const credential = text => (asked.push(text), text.includes(secret))
  for (const lesson of [
    lessonOf({text: 'The key is ' + secret}),
    lessonOf({title: secret}),
    lessonOf({theme: secret}),
    lessonOf({tags: ['release', secret]})
  ])
    assert.equal(fileLesson(graph, filing({lesson, credential})), null)
  assert.deepEqual(graph, newUniverse())
  assert.ok(asked.length >= 4)
})
