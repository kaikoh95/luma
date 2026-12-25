// Today's operations on notes over the rows of a real host. The expected answers are written here: the refusals of
// today's organizer are told by the start of the SHA-256 of their words.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createNotesService, notesOf} from '../hub/notes-service.js'
import {createWorkspace} from '../hub/workspace.js'
import {baseId} from '../hub/coordinator.js'
import {account, notesWorld, workspace} from './support/notes-world.js'

const phone = 'phone'
const member = '33333333-3333-4333-8333-333333333333'
const uuid = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`

async function setup(t) {
  const world = await notesWorld(t)
  const made = (given = {}) =>
    createNotesService({
      workspace: world.host.workspace,
      view: world.host.view,
      clock: world.clock,
      newId: world.newId,
      ...given
    })
  const service = made()
  const call = async (method, data, options, who = account, self = phone) => {
    await world.clock.advance(1000)
    return service[method](who, self, data, options)
  }
  const create = async (text, more = {}) => (await call('create', {kind: 'notes', text, ...more})).notes[0]
  const checkpoint = async (id, text, more = {}) =>
    (await call('create', {kind: 'notes', text, checkpoint: true, draftId: id, ...more})).saved
  const count = table => world.host.view.rows(table).length
  return {...world, made, service, call, create, checkpoint, count}
}

const refused = (status, words) => error => {
  assert.equal(error.status, status)
  if (words) {
    const hashed = createHash('sha256').update(error.message).digest('hex').slice(0, 12)
    assert.ok(words === error.message || words === hashed, 'other words: ' + hashed)
  }
  return true
}

// ---------------------------------------------------------------- the words of today, by hash where they are long
const words = {
  member: 'e70994db1c74',
  missing: 'e4f0c02c2a54',
  version: '62e2abbd24d0',
  done: '0384e888d72e',
  filter: '02d52dd7a189',
  query: '5893e734ccc2',
  draftId: 'ba60ed2c95a0',
  saved: '5749a4c849b9',
  gone: 'fcb62a4d3708',
  changed: '6534bb9d0cd1',
  pinned: '83482c693757',
  pinState: '6f1b4127b1e7',
  line: '605037d9eecb',
  noTask: '4c7b92568ae0',
  checked: 'e21cea162126',
  tickState: 'bfccf2c19bac',
  save: 'Choose a note to save.',
  kind: 'Choose notes or timers.',
  text: 'Enter valid note text.',
  revision: 'Choose a valid note revision.',
  page: 'Choose a valid page.',
  saveNote: 'Choose a saved note.',
  select: 'Select a saved note.'
}

// An answer without the IDs and times that it made, which are checked for their form alone.
function plain(answer) {
  const note = value => {
    if (!value || typeof value.text !== 'string') return value
    const {id, createdAt, updatedAt, version, ...rest} = value
    assert.ok(id && version)
    for (const time of [createdAt, updatedAt]) assert.match(time, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/)
    return rest
  }
  const {now, ...rest} = answer
  if (rest.notes) {
    assert.equal(typeof now, 'number')
    rest.notes = rest.notes.map(note)
  }
  for (const name of ['saved', 'note']) if (rest[name]) rest[name] = note(rest[name])
  return rest
}

const list = (notes, {total = notes.length, all = total, pinned = 0, drafts = 0, open = 0, ...more} = {}) => ({
  autosave: true,
  pageSize: 10,
  libraryV1: true,
  publishV1: true,
  noteFilter: 'all',
  noteQuery: '',
  notePage: 0,
  notes,
  totalNotes: total,
  noteCount: all,
  pinnedCount: pinned,
  draftCount: drafts,
  openTaskCount: open,
  ...more
})
const draftOf = (text, hasPublished = false) => ({text, draft: true, hasPublished})

test('one list of 60 requests goes to handleOrganizer of today and to the service: answers and errors are equal, but for IDs and times that each makes', async t => {
  const {call} = await setup(t)
  // The note of each text as the last answer showed it.
  const seen = new Map()
  const at = text => ({kind: 'notes', id: seen.get(text).id, version: seen.get(text).version})
  const milk = {text: 'Milk and bread'}
  const tasks = {text: '- [ ] call\n- [x] done'}
  const ticked = {text: '- [x] call\n- [x] done'}
  const oat = {text: 'Oat milk'}
  const plan = draftOf('Plan #work')
  const two = draftOf('Plan two', true)
  const empty = draftOf('')
  const written = draftOf('Written')
  const open = {text: '- [ ] open'}
  const fail = (status, message) => ({status, message})
  const save = (text, more) => ({kind: 'notes', checkpoint: true, text, ...more})
  const make = (text, more) => ({kind: 'notes', text, ...more})
  const all = (notes, more) => list(notes, {all: 4, drafts: 2, open: 1, ...more})

  const cases = [
    ['list', {}, list([])],
    ['draft', {}, {autosave: true, publishV1: true}],
    ['create', make('  Milk and bread  '), list([milk])],
    ['create', make(tasks.text), list([tasks, milk], {open: 1})],
    ['create', save(plan.text, {draftId: uuid(1), draft: true}), {saved: plan}],
    ['create', save(plan.text, {draftId: uuid(1), draft: true}), {saved: plan}],
    ['create', save('Another', {draftId: uuid(1)}), fail(409, words.saved)],
    ['create', save('x', {draftId: 'nope'}), fail(400, words.draftId)],
    ['create', save('x', {kind: 'timers', draftId: uuid(3)}), fail(400, words.save)],
    ['create', make('   '), fail(400, words.text)],
    ['create', {text: 'x'}, fail(400, words.kind)],
    ['create', make('x', {draft: 'yes'}), fail(400, words.revision)],
    ['create', save('', {draftId: uuid(2), draft: true}), {saved: empty}],
    ['list', {noteFilter: 'drafts'}, all([empty, plan], {total: 2, noteFilter: 'drafts'})],
    ['list', {noteFilter: 'bogus'}, fail(400, words.filter)],
    ['list', {noteQuery: 'q'.repeat(121)}, fail(400, words.query)],
    ['list', {notePage: -1}, fail(400, words.page)],
    ['list', {timerPage: 'x'}, fail(400, words.page)],
    ['list', {noteQuery: ' milk '}, all([milk], {total: 1, noteQuery: 'milk'})],
    ['list', {noteQuery: '#work'}, all([plan], {total: 1, noteQuery: '#work'})],
    ['list', {noteFilter: 'tasks'}, all([tasks], {total: 1, noteFilter: 'tasks'})],
    ['edit', () => ({...at(milk.text), text: oat.text}), all([empty, plan, tasks, oat])],
    ['edit', () => ({...at(oat.text), version: 'old', text: 'x'}), fail(409, words.changed)],
    ['edit', {kind: 'notes', id: 'none', version: 'old', text: 'x'}, fail(404, words.gone)],
    ['edit', () => ({...at(oat.text), text: 7}), fail(400, words.text)],
    ['pin', () => ({...at(oat.text), pinned: true}), all([{...oat, pinned: true}, empty, plan, tasks], {pinned: 1})],
    ['pin', () => ({...at(oat.text), pinned: true}), fail(409, words.pinState)],
    ['pin', () => ({...at(oat.text), pinned: 'yes'}), fail(400, words.pinned)],
    ['list', {noteFilter: 'pinned'}, all([{...oat, pinned: true}], {total: 1, pinned: 1, noteFilter: 'pinned'})],
    ['pin', () => ({...at(oat.text), pinned: false}), all([empty, plan, tasks, oat])],
    ['toggle', () => ({...at(tasks.text), line: 0, checked: true}), all([empty, plan, ticked, oat], {open: 0})],
    ['toggle', () => ({...at(ticked.text), line: 0, checked: true}), fail(409, words.tickState)],
    ['toggle', () => ({...at(ticked.text), line: 9, checked: false}), fail(400, words.noTask)],
    ['toggle', () => ({...at(ticked.text), line: -1, checked: false}), fail(400, words.line)],
    ['toggle', () => ({...at(ticked.text), line: 0, checked: 'y'}), fail(400, words.checked)],
    ['toggle', () => ({...at(ticked.text), version: 'old', line: 0, checked: false}), fail(409, words.changed)],
    ['publish', () => at(oat.text), {saved: oat}],
    ['publish', () => at(plan.text), {saved: {text: plan.text}}],
    ['edit', () => ({...at(plan.text), text: two.text, draft: true}), all([empty, two, ticked, oat], {open: 0})],
    ['published', () => ({id: seen.get(two.text).id}), {note: {text: plan.text}}],
    ['published', () => ({kind: 'notes', id: seen.get(oat.text).id}), {note: oat}],
    ['published', () => ({id: seen.get('').id}), {note: null}],
    ['published', {id: 'none'}, fail(404, words.missing)],
    ['published', {id: uuid(1), accountId: account}, fail(403, words.member)],
    ['published', {id: 7}, fail(400, words.saveNote)],
    ['draft', () => ({id: seen.get(two.text).id}), {autosave: true, publishV1: true, note: two}],
    ['draft', {id: 'none'}, fail(404, words.missing)],
    ['draft', () => ({...at(ticked.text), checkLine: 0}), fail(409, words.done)],
    ['create', make(open.text), list([open, empty, two, ticked, oat], {drafts: 2, open: 1})],
    ['draft', () => ({...at(open.text), checkLine: 0}), {openLine: 0}],
    ['draft', () => ({...at(open.text), version: 'old', checkLine: 0}), fail(409, words.version)],
    ['draft', {checkLine: 0}, fail(400, words.select)],
    ['edit', () => ({...at(oat.text), version: 'old', text: oat.text, checkpoint: true}), {saved: oat}],
    ['edit', () => ({...at(''), text: written.text, checkpoint: true}), {saved: written}],
    ['edit', () => ({...at(oat.text), kind: undefined, text: 'x', checkpoint: true}), fail(400, words.save)],
    ['publish', () => ({...at(written.text), accountId: account}), fail(403, words.member)],
    ['remove', () => ({...at(oat.text), version: 'old'}), fail(409, words.changed)],
    ['remove', () => at(oat.text), list([open, written, two, ticked], {drafts: 2, open: 1})],
    ['remove', () => at(oat.text), fail(404, words.gone)],
    ['toggle', () => ({...at(open.text), line: 0, checked: true, checkpoint: true}), fail(400, words.save)]
  ]
  assert.equal(cases.length, 60)

  for (const [index, [method, given, expected]] of cases.entries()) {
    const data = typeof given === 'function' ? given() : given
    const what = `request ${index + 1}, ${method}`
    if (expected.status) {
      await assert.rejects(call(method, data), refused(expected.status, expected.message), what)
      continue
    }
    const answer = await call(method, data)
    for (const note of [...(answer.notes ?? []), answer.saved, answer.note])
      if (typeof note?.text === 'string' && method !== 'published') seen.set(note.text, note)
    if (expected.openLine === 0) assert.deepEqual(answer, {note: {id: data.id, version: data.version}, openLine: 0})
    else assert.deepEqual(plain(answer), expected, what)
  }
})

test('an old version of a note with another text: 409, nothing is written and no held row is made, also where a write of another client comes between the check and the append', async t => {
  const {call, create, made, count, row, host} = await setup(t)
  const first = await create('One')
  const data = {kind: 'notes', id: first.id, version: first.version}
  await call('edit', {...data, text: 'Two'})
  const edits = count('edits')
  await assert.rejects(call('edit', {...data, text: 'Three'}), refused(409, words.changed))
  assert.equal(count('edits'), edits)

  const present = (await call('draft', {id: first.id})).note
  let between = true
  const racing = made({
    workspace: {
      ...host.workspace,
      async submitLocal(input) {
        if (between) {
          between = false
          await call('edit', {...data, version: present.version, text: 'Theirs'})
        }
        return host.workspace.submitLocal(input)
      }
    }
  })
  await assert.rejects(
    racing.edit(account, phone, {...data, version: present.version, text: 'Mine'}),
    refused(409, words.changed)
  )
  assert.equal(row('notes', first.id).body.text, 'Theirs')
  assert.equal(count('edits'), edits + 1)
  assert.equal(count('held'), 0)
})

test('the same create with draftId twice after a lost answer: one note. The same checkpoint edit twice: saved, one revision', async t => {
  const {call, made, count, row, host} = await setup(t)
  let lost = true
  const losing = made({
    workspace: {
      ...host.workspace,
      async submitLocal(input) {
        const answer = await host.workspace.submitLocal(input)
        if (!lost) return answer
        lost = false
        throw Error('the answer is lost')
      }
    }
  })
  const data = {kind: 'notes', text: 'Kept', checkpoint: true, draftId: uuid(1)}
  await assert.rejects(losing.create(account, phone, data), /lost/)
  const again = (await losing.create(account, phone, data)).saved
  assert.equal(count('notes'), 1)

  // Two that are under way at once have one operation between them.
  const both = {...data, draftId: uuid(2)}
  const answers = await Promise.all([call('create', both), call('create', both)])
  assert.equal(answers[0].saved.id, answers[1].saved.id)
  assert.equal(count('notes'), 2)

  const edit = {kind: 'notes', id: again.id, version: again.version, text: 'Kept and more', checkpoint: true}
  const one = await call('edit', edit)
  const two = await call('edit', edit)
  assert.deepEqual(two, one)
  assert.equal(row('notes', again.id).revision, 2)
})

test('an equal text writes nothing', async t => {
  const {call, create, count, row} = await setup(t)
  const note = await create('Same')
  const edits = count('edits')
  const data = {kind: 'notes', id: note.id, version: note.version, text: 'Same'}
  await call('edit', {...data, checkpoint: true})
  assert.equal(count('edits'), edits)
  const after = await call('edit', data)
  assert.equal(after.notes[0].version, note.version)
  assert.equal(row('notes', note.id).revision, 1)
})

test("a member sees and changes only the own notebook, and no owner's", async t => {
  const {call, create, made, host, clock, newId, row} = await setup(t)
  const own = await create('The owner')
  const theirs = made({
    workspace: createWorkspace({
      journal: host.parts.journal,
      clock,
      newId,
      workspace,
      account: member,
      member: true
    })
  })
  const answer = await theirs.create(member, 'member-phone', {kind: 'notes', text: 'The member'})
  assert.deepEqual(
    answer.notes.map(note => note.text),
    ['The member']
  )
  assert.equal(row('notes', answer.notes[0].id).author.kind, 'member')
  assert.deepEqual(
    (await call('list', {})).notes.map(note => note.text),
    ['The owner']
  )

  const mine = {kind: 'notes', id: own.id, version: own.version}
  await assert.rejects(theirs.edit(member, 'member-phone', {...mine, text: 'x'}), refused(404, words.gone))
  await assert.rejects(theirs.remove(member, 'member-phone', mine), refused(404, words.gone))
  await assert.rejects(theirs.published(member, 'member-phone', {id: own.id}), refused(404, words.missing))
  const member1 = answer.notes[0]
  await assert.rejects(
    call('edit', {kind: 'notes', id: member1.id, version: member1.version, text: 'x'}),
    refused(404, words.gone)
  )
  await theirs.edit(member, 'member-phone', {kind: 'notes', id: member1.id, version: member1.version, text: 'Changed'})
  assert.equal(row('notes', member1.id).body.text, 'Changed')
})

test('with withheld true a new note, and an edit, tick and publish of one that stands, mark it', async t => {
  const {call, create, checkpoint, row} = await setup(t)
  const held = {withheld: true}
  const fresh = (await call('create', {kind: 'notes', text: 'Local'}, held, account, baseId)).notes[0]
  assert.equal(row('notes', fresh.id).withheld, true)
  const edited = await create('Edited')
  const ticked = await create('- [ ] tick')
  const published = await checkpoint(uuid(1), 'Publish', {draft: true})
  const data = note => ({kind: 'notes', id: note.id, version: note.version})
  await call('edit', {...data(edited), text: 'Edited here'}, held, account, baseId)
  await call('toggle', {...data(ticked), line: 0, checked: true}, held, account, baseId)
  await call('publish', data(published), held, account, baseId)
  for (const note of [edited, ticked, published]) assert.equal(row('notes', note.id).withheld, true)
  // What is held back is for this machine alone.
  assert.equal((await call('list', {})).noteCount, 0)
  assert.equal((await call('list', {}, undefined, account, baseId)).noteCount, 4)
})

test('search, tags, order, pages of ten and the cut at 5,000 characters as today', async t => {
  const {call, create} = await setup(t)
  const long = 'a'.repeat(4999) + '😀' + 'b'.repeat(100)
  await create(long)
  for (let number = 1; number <= 11; number++) await create(`Note ${number}${number === 3 ? ' #Home' : ''}`)
  const first = await call('list', {})
  assert.deepEqual([first.notes.length, first.totalNotes, first.notePage], [10, 12, 0])
  assert.equal(first.notes[0].text, 'Note 11')
  const last = await call('list', {notePage: 9})
  assert.equal(last.notePage, 1)
  assert.deepEqual(
    last.notes.map(note => [note.text.length, note.excerpt]),
    [
      [6, undefined],
      [5000, true]
    ]
  )
  assert.ok(last.notes[1].text.isWellFormed())
  const whole = await call('draft', {id: last.notes[1].id})
  assert.equal(whole.note.text, long)
  assert.equal(whole.note.version, last.notes[1].version)
  assert.equal((await call('list', {noteQuery: '#home'})).notes[0].text, 'Note 3 #Home')
  assert.equal((await call('list', {noteQuery: 'NOTE 11'})).totalNotes, 1)
  // A new note is shown on the page where it stands, after the pinned ones.
  const made = await call('create', {kind: 'notes', text: 'Newest'})
  assert.equal(made.notes[0].text, 'Newest')
  const again = await call('create', {kind: 'notes', text: 'Once more', notePage: 1})
  assert.equal(again.notePage, 0)
})

test('two creates of equal text without draftId: two notes. Pin, unpin, pin ends pinned. A tick of another line at a used version: 409', async t => {
  const {call, create, count, row} = await setup(t)
  await create('- [ ] one\n- [ ] two')
  const note = await create('- [ ] one\n- [ ] two')
  assert.equal(count('notes'), 2)

  let current = note
  for (const pinned of [true, false, true]) {
    const answer = await call('pin', {kind: 'notes', id: note.id, version: current.version, pinned})
    current = answer.notes.find(entry => entry.id === note.id)
  }
  assert.equal(row('notes', note.id).body.pinned, true)

  const used = {kind: 'notes', id: note.id, version: current.version, checked: true}
  await call('toggle', {...used, line: 0})
  await assert.rejects(call('toggle', {...used, line: 1}), refused(409, words.changed))
})

test('a host has one service of notes', async t => {
  const {host} = await setup(t)
  assert.equal(notesOf(host), notesOf(host))
  const answer = await notesOf(host).create(account, phone, {kind: 'notes', text: 'Through the host'})
  assert.equal(answer.notes[0].text, 'Through the host')
})

test('a note moves to another Universe by an edit, and a copy that is kept of it stays there', async t => {
  const {host, put, addNote, newId} = await notesWorld(t)
  const space = (id, first) => ({
    table: 'universes',
    id,
    value: {
      id,
      kind: 'universe',
      revision: 1,
      title: id,
      account,
      workspace,
      author: {kind: 'owner', id: account, label: 'none'},
      draftedBy: null,
      withheld: false,
      restrictedTo: 'none',
      draftOf: 'none',
      ownerOfChat: 'none',
      universe: 'none',
      status: 'known',
      operation: null,
      digest: null,
      body: {origin: 'local', first}
    }
  })
  await put(space('home', true), space('work', false))
  await addNote('n1', 'one')
  const send = (change, on, more = {}) =>
    host.workspace.submitLocal({
      account,
      device: 'mac',
      operation: newId('op_'),
      kind: 'note',
      id: 'n1',
      base: host.view.row('notes', 'n1').revision,
      change,
      on,
      ...more
    })
  const move = (to, from) => send({op: 'edit', fields: {universe: to}}, {universe: from})
  assert.equal((await move('nowhere', 'home')).code, 'invalid_input')
  assert.equal((await move('work', 'home')).outcome, 'applied', 'the ID of the first Universe reads as none')
  assert.equal(host.view.row('notes', 'n1').universe, 'work')
  assert.equal(host.view.row('notes', 'n1').revision, 2)
  const late = await send({op: 'edit', fields: {text: 'other'}}, {text: 'never there'})
  assert.equal(late.outcome, 'held')
  const kept = await send({op: 'resolve', held: late.held, choice: 'new'}, null)
  const copies = host.view.rows('notes').filter(row => row.id !== 'n1')
  assert.equal(kept.ok, true)
  assert.deepEqual(
    copies.map(row => row.universe),
    ['work']
  )
  assert.equal((await move('home', 'work')).outcome, 'applied')
  assert.equal(host.view.row('notes', 'n1').universe, 'none')

  const theirs = createWorkspace({
    journal: host.parts.journal,
    clock: {now: () => 1},
    newId,
    workspace,
    account: member,
    keys: null,
    member: true
  })
  const refused = await theirs.submitLocal({
    account: member,
    device: 'mac',
    operation: newId('op_'),
    kind: 'note',
    id: 'm1',
    base: null,
    change: {op: 'create', fields: {text: 'mine', universe: 'work'}},
    on: null
  })
  assert.equal(refused.code, 'invalid_input')
})
