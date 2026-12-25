// What a lesson is (Contract 5.23): where it goes, the entry and its undo. The graphs are made by hand, and every value
// is made up.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sha} from '../../hub/engine-identity.js'
import {credentialIn} from '../../hub/universe.js'
import {newUniverse} from '../../web/universe-client.js'
import {destinationOf, eventOf, fileLesson, undoLesson, withdrawSource} from '../../hub/universe-lesson.js'

// 24 December 2026, 10:00 UTC
const T0 = 1798106400000
const evidenceOf = (receipt, kind, revision) => ({
  receipt,
  action: kind + 's.save',
  target: {kind, id: kind + '-1'},
  revision
})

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
const evidence = [evidenceOf('rcpt_saved', 'note', 4), evidenceOf('rcpt_other', 'file', 9)]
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

test('undo of an added and of an updated entry gives the graph of before. A withdrawn source makes apply asked', t => {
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
  assert.equal(graph.entries.find(entry => entry.id === added.entry).apply, 'asked')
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

test('one that replaces another keeps the former text for undo, and what a person edited is never overwritten', t => {
  at(t)
  const graph = newUniverse()
  const first = fileLesson(graph, filing())
  const before = copy(graph.entries[0])
  t.mock.timers.setTime(T0 + 60_000)
  const event = 'les_' + 'c'.repeat(32)
  const better = lessonOf({title: 'Release notes', text: 'They moved to notes.md.', replaces: first.entry})
  const made = fileLesson(graph, filing({event, lesson: better}))
  assert.deepEqual([made.entry, made.action, graph.entries.length], [first.entry, 'Updated', 1])
  assert.equal(graph.entries[0].text, 'They moved to notes.md.')
  assert.deepEqual(undoLesson(graph, {event, ...made}), {ok: true})
  assert.equal(graph.entries[0].text, before.text)
  assert.deepEqual(graph.entries[0].learning, before.learning)

  graph.entries[0].learning.edited = true
  const proposed = fileLesson(graph, filing({event: 'les_' + 'd'.repeat(32), lesson: better}))
  assert.equal(proposed.action, 'Added')
  assert.equal(graph.entries[0].text, before.text)
  assert.equal(graph.entries.find(entry => entry.id === proposed.entry).apply, 'asked')
})
