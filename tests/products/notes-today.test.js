// Contract 5.11, 4: today's hub over the rows of notes, with a real host in a temporary folder. Nothing listens, and
// the only clients are functions of the hub and the door.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {Goals} from '../../hub/goals.js'
import {localInventory, visibleNotes} from '../../hub/local-work.js'
import {readNoteReferences} from '../../hub/note-references.js'
import {speechDoors, transcriptsOf} from '../../hub/note-transcripts.js'
import {notesDoors} from '../../hub/notes-door.js'
import {notesToday} from '../../hub/notes-today.js'
import {handleOrganizer} from '../../hub/organizer.js'
import {spanOf} from '../../hub/workspace-texts.js'
import {item} from '../support/journal-entries.js'
import * as vault from '../../web/workspace-crypto.js'
import {account, notesWorld, wav, workspace} from '../support/notes-world.js'
import {tempFolder} from '../support/temp.js'

const far = '2099-01-01T00:00:00.000Z'
const pairing = 'pair_1',
  app = 'app-1'
const member = '33333333-3333-4333-8333-333333333333'
const uuid = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const old = {id: 'old', text: 'A note of the old store', createdAt: '2026-01-01T00:00:00.000Z'}

const phone = {id: pairing, name: 'Phone', platform: 'web', accountId: 'owner', cloudPin: 'pin', expiresAt: far}
const emptyWork = () => ({chatIds: [], noteIds: [], workflowIds: [], goalIds: [], scheduleIds: [], reviewed: true})

function newHub(t, adapters) {
  const hub = new Hub(tempFolder(t), {hostPlatform: 'macos'})
  hub.data.notes = [{...old}]
  hub.data.devices = [{...phone}]
  hub.data.cloud = {machineId: 'machine', expires: 4_070_908_800_000, localWork: emptyWork()}
  hub.save()
  hub.adapters = adapters
  return hub
}
const storedNotes = hub => JSON.stringify(JSON.parse(readFileSync(hub.file, 'utf8')).notes)

async function setup(t) {
  const world = await notesWorld(t, {today: {notes: notesToday}, doors: {...notesDoors, ...speechDoors}})
  const adapter = /** @type {any} */ (world.today.notes)
  // A real hub always has chats and the rows of goals. Here no chat stands, and today's lists stand in for the rows.
  const chat = {localChats: () => [], gone: () => false, forgetMember: async () => {}}
  const hub = newHub(t, {...world.today, chat, workflows: undefined})
  const shared = []
  hub.publicNotes = {
    signedIn: true,
    async publicNote(self, op, id, text) {
      shared.push([op, id, text])
      return {op, id}
    }
  }
  const ask = (data, self = baseId) => handleOrganizer(hub, self, {kind: 'notes', ...data})
  const rows = () => adapter.notebook(hub, null)
  let drafts = 0
  const create = async (text, more = {}) => {
    const answer = await ask({op: 'create', text, checkpoint: true, draftId: uuid(++drafts), ...more})
    return answer.saved
  }
  return {world, adapter, hub, shared, ask, rows, create}
}

const goalHub = (hub, id, output) => {
  const steps = [
    {kind: 'draft', state: 'done', detail: 'a'},
    {kind: 'check', state: 'done', detail: 'b'},
    {kind: 'revise', state: 'done', detail: output},
    {kind: 'save', state: 'queued', detail: ''}
  ]
  hub.data.goals = [{id, owner: baseId, mode: 'write', state: 'active', index: 3, steps, brief: 'x', target: baseId}]
  return new Goals(hub)
}

const noteJob = (id, value) => ({id, action: 'note', value, from: baseId, target: baseId, status: 'running'})

test('the device note, the note of a goal, state, a reference in a message, previews and a share go to the rows, and luma.json keeps its notes byte for byte', async t => {
  const {world, adapter, hub, shared, ask, rows} = await setup(t)
  const before = storedNotes(hub)

  const job = noteJob(uuid(101), 'From a phone')
  hub.data.jobs.push(job)
  await hub.runLocal(job)
  assert.equal(job.status, 'done')
  assert.equal(world.row('notes', uuid(101)).body.text, 'From a phone')

  const goals = goalHub(hub, uuid(102), 'What the goal wrote')
  await goals.tick()
  assert.equal(world.row('notes', uuid(102)).body.text, 'What the goal wrote')
  assert.equal(hub.data.goals[0].steps[3].state, 'done')

  assert.deepEqual(
    hub
      .state(baseId)
      .notes.map(note => note.id)
      .sort(),
    [uuid(101), uuid(102)]
  )

  const note = rows().find(row => row.id === uuid(101))
  const listed = await ask({op: 'list'})
  const version = listed.notes.find(row => row.id === note.id).version
  const [reference] = await readNoteReferences(hub, baseId, [version])
  assert.equal(reference.text, 'From a phone')

  const history = await handleOrganizer(hub, baseId, {op: 'previewHistory', id: note.id})
  assert.deepEqual(history.previews, [])
  await ask({op: 'sharePublicNote', id: note.id, version})
  assert.deepEqual(shared, [['sharePublicNote', note.id, 'From a phone']])
  assert.equal(await adapter.aside(hub, 'shared_notes', x => x), JSON.stringify([note.id]))
  assert.equal(hub.data.sharedNoteIds, undefined)

  // A shared note is taken back before it goes, and a request that is refused takes nothing back.
  await assert.rejects(ask({op: 'remove', id: note.id, version: 'stale'}), {status: 409})
  assert.equal(shared.length, 1)
  await ask({op: 'remove', id: note.id, version})
  assert.equal(shared.at(-1)[0], 'revokePublicNote')
  assert.equal(world.row('notes', note.id).status, 'deleted')

  assert.equal(await hub.edit({kind: 'notes', id: uuid(102)}).then(answer => answer.ok), true)
  assert.equal(world.row('notes', uuid(102)).status, 'deleted')
  assert.equal(storedNotes(hub), before)
})

test('the note of a goal that the person removed comes back with the new text', async t => {
  const {world, hub} = await setup(t)
  await goalHub(hub, uuid(102), 'first').tick()
  await hub.edit({kind: 'notes', id: uuid(102)})
  await goalHub(hub, uuid(102), 'second').tick()
  const row = world.row('notes', uuid(102))
  assert.deepEqual([row.status, row.body.text, hub.data.goals[0].steps[3].state], ['known', 'second', 'done'])
})

test('a write into the projection throws, so no place of the hub still changes a note in memory', async t => {
  const {rows, create} = await setup(t)
  await create('Mine', {draft: true})
  const [note] = rows()
  assert.throws(() => {
    note.text = 'other'
  }, TypeError)
  assert.throws(() => rows().push(note), TypeError)
  assert.equal(rows()[0].text, 'Mine')
})

test('a fault of the engine: a request about a note gets 503 coordinator_offline and nothing is written in the old store. state answers with chats, devices and notesOffline, and a save of a chat row goes through', async t => {
  const hub = newHub(t, {notes: notesToday({host: null})})
  const before = storedNotes(hub)
  for (const data of [{op: 'list'}, {op: 'create', text: 'x'}, {op: 'remove', id: 'old', version: 'v'}])
    await assert.rejects(async () => handleOrganizer(hub, baseId, {kind: 'notes', ...data}), {
      status: 503,
      code: 'coordinator_offline'
    })
  const state = hub.state(baseId)
  assert.deepEqual([state.notes, state.notesOffline, state.devices.length > 0], [[], true, true])
  hub.data.chatRuns = [{turnId: 't', chatId: 'c', self: baseId, account: 'owner'}]
  hub.save()
  assert.equal(JSON.parse(readFileSync(hub.file, 'utf8')).chatRuns.length, 1)
  assert.equal(storedNotes(hub), before)
})

test('hub.adapters with notes null: a request about a note, the device note, the note of a goal, notes.create and edit() are refused with 503 coordinator_offline, state has no notes and notesOffline, and luma.json keeps its notes byte for byte', async t => {
  const hub = newHub(t, {notes: null})
  const before = storedNotes(hub)
  const refused = {status: 503, code: 'coordinator_offline'}
  assert.throws(() => handleOrganizer(hub, baseId, {kind: 'notes', op: 'list'}), refused)
  assert.throws(() => handleOrganizer(hub, baseId, {kind: 'notes', op: 'create', text: 'x'}), refused)
  assert.throws(() => hub.edit({kind: 'notes', id: 'old'}), refused)

  const job = noteJob(uuid(101), 'x')
  await hub.runLocal(job)
  assert.deepEqual([job.status, job.result], ['failed', 'coordinator_offline'])

  await goalHub(hub, uuid(102), 'out').tick()
  assert.deepEqual([hub.data.goals[0].state, hub.data.goals[0].steps[3].detail], ['blocked', 'coordinator_offline'])

  const state = hub.state(baseId)
  assert.deepEqual([state.notes, state.notesOffline], [[], true])
  // Timers go on, with an empty notebook beside them.
  const answer = handleOrganizer(hub, baseId, {kind: 'timers', op: 'create', seconds: 60})
  assert.deepEqual([answer.notes, answer.timers.length], [[], 1])
  assert.equal(storedNotes(hub), before)
})

test('a fault in the append: the device job, the step of a goal, notes.create of today’s Luma and edit() each say that they failed. Without it each says done only after the row is there', async t => {
  const {world, hub, ask, create} = await setup(t)
  const kept = await create('Kept')
  const now = world.clock.now
  world.clock.now = () => {
    throw Error('disk')
  }
  const job = noteJob(uuid(101), 'x')
  await hub.runLocal(job)
  assert.equal(job.status, 'failed')
  await goalHub(hub, uuid(102), 'out').tick()
  assert.equal(hub.data.goals[0].state, 'blocked')
  await assert.rejects(ask({op: 'create', text: 'x'}))
  await assert.rejects(hub.edit({kind: 'notes', id: kept.id}))
  assert.equal(world.row('notes', uuid(101)), null)
  assert.equal(world.row('notes', uuid(102)), null)
  assert.equal(world.row('notes', kept.id).status, 'known')

  world.clock.now = now
  const made = await ask({op: 'create', text: 'now it works'})
  assert.equal(made.noteCount, 2)
  await hub.edit({kind: 'notes', id: kept.id})
  assert.equal(world.row('notes', kept.id).status, 'deleted')
})

test('a member who is removed: the own notebook goes, and nothing else', async t => {
  const {world, adapter, hub, ask, create, rows} = await setup(t)
  await create('The owner’s')
  hub.data.accounts.push({id: member, role: 'member', name: 'Sam'})
  hub.data.devices.push({id: 'm1', name: 'Theirs', platform: 'ios', accountId: member})
  const answer = await ask({op: 'create', text: 'A member’s'}, 'm1')
  assert.deepEqual([answer.noteCount, answer.timers, answer.publicShareV1], [1, [], false])
  assert.equal(rows().length, 1)
  assert.equal(adapter.notebook(hub, member).length, 1)
  // A real hub always has the clip store, which lets go of the member's clips.
  hub.adapters = {...hub.adapters, clipboard: {forget: async () => {}}}

  assert.deepEqual(await hub.manage({op: 'remove', accountId: member}), {ok: true})
  assert.equal(adapter.notebook(hub, member).length, 0)
  assert.equal(world.host.view.rows('notes').length, 1)
  assert.equal(rows().length, 1)
})

test('a draft that was never published is not what Share shows: it shows the last published version', async t => {
  const {ask, create, shared} = await setup(t)
  const first = await create('Published words')
  const drafted = (await ask({op: 'edit', id: first.id, version: first.version, text: 'Draft words', draft: true}))
    .notes[0]
  await ask({op: 'sharePublicNote', id: first.id, version: drafted.version})
  assert.deepEqual(
    shared.map(call => call[2]),
    ['Published words']
  )
  const never = await create('Never published', {draft: true})
  await assert.rejects(ask({op: 'sharePublicNote', id: never.id, version: never.version}), {status: 409})
})

test('state with 1,000 notes makes a projection only for rows that changed', async t => {
  const {world, hub} = await setup(t)
  const first = await world.addNote('n0', 'note 0')
  const changes = Array.from({length: 999}, (_, i) => {
    const id = 'n' + (i + 1)
    return {table: 'notes', id, value: {...first, id, body: {...first.body, text: 'note ' + (i + 1)}}}
  })
  await world.put(...changes)
  const adapter = world.today.notes
  const before = new Map(adapter.notebook(hub, null).map(note => [note.id, note]))
  assert.equal(before.size, 1000)
  const row = world.row('notes', 'n7')
  await world.put({
    table: 'notes',
    id: 'n7',
    value: {...row, revision: 2, body: {...row.body, text: 'changed', blocks: null}}
  })
  const after = adapter.notebook(hub, null)
  assert.deepEqual(
    after.filter(note => before.get(note.id) !== note).map(note => note.id),
    ['n7']
  )
  assert.equal(hub.state(baseId).notes.length, 1000)
})

test('signed out with older notes there: make one note and edit another, by today’s way, through the door as the new page does, and by a run. Signed in again, all are gone from the portal’s feed, heads, open, file and manifest, from phones over the relay, from search and from references. Share: all are back. Keep: they stay hidden after the next sign-out. A new machine ID holds back every note. A crash between row and list hides', async t => {
  const {world, adapter, hub, ask, create} = await setup(t)
  const door = async (surface, entry, input) => {
    const peer = surface === 'portal' ? {id: pairing} : null
    return (await world.door.handle({surface, peer, body: {entry, input}})).value
  }
  for (const [surface, device] of [
    ['portal', pairing],
    ['app', app]
  ]) {
    const {publicKey} = await vault.deviceKeys({extractable: true})
    assert.equal((await door(surface, 'notes.enrol', {device, publicKey})).ok, true)
  }
  const older = [await create('older one'), await create('older two'), await create('older three')]
  const untouched = await create('never touched')
  const feed = cursor => door('portal', 'notes.feed', {device: pairing, cursor, line: 'first', more: null})
  const had = await feed(0)

  hub.data.cloud.signedOut = true
  hub.save()
  const made = await create('made while signed out')
  const [one, two] = older
  const page = world.row('notes', one.id)
  const edit = {
    operation: 'op_page',
    kind: 'note',
    id: one.id,
    base: page.revision,
    change: {op: 'edit', fields: {text: spanOf(page.body.text, 'changed by the page')}},
    on: {text: 'older one', draft: null},
    line: 'first'
  }
  assert.equal((await door('app', 'notes.submit', {device: app, edit, parts: null})).ok, true)
  const run = await world.host.workspace.submitLocal({
    account,
    device: 'coordinator',
    operation: 'op_run',
    kind: 'note',
    id: two.id,
    base: world.row('notes', two.id).revision,
    change: {op: 'edit', fields: {text: 'changed by a run'}},
    on: {text: 'older two', draft: null}
  })
  assert.equal(run.ok, true)
  const bytes = Buffer.from('a file of the signed-out note')
  await ask({
    op: 'attachment',
    action: 'write',
    id: older[2].id,
    version: older[2].version,
    fileId: uuid(900),
    name: 'a.txt',
    mime: 'text/plain',
    offset: 0,
    size: bytes.length,
    bytes: bytes.toString('base64url')
  })
  const held = [made.id, one.id, two.id, older[2].id]
  hub.save()

  delete hub.data.cloud.signedOut
  hub.save()
  await adapter.localWork(hub)
  assert.deepEqual([...hub.data.cloud.localWork.noteIds].sort(), [...held].sort())
  assert.equal(hub.data.cloud.notesFrom, undefined)
  assert.equal(hub.data.cloud.localWork.reviewed, false)

  const heads = async () => (await door('portal', 'notes.heads', {query: ''})).items.map(head => head.id)
  const gone = await feed(had.next)
  // What the portal had is taken back. What is new it never gets.
  for (const id of held.filter(id => id !== made.id)) assert.equal(gone.rows.find(row => row.id === id).box, null)
  for (const id of [made.id, uuid(900)])
    assert.equal(
      gone.rows.some(row => row.id === id && row.box !== null),
      false
    )
  assert.deepEqual(await heads(), [untouched.id])
  assert.equal((await door('portal', 'notes.heads', {query: 'changed by'})).total, 0)
  for (const id of held) {
    await assert.rejects(door('portal', 'notes.open', {note: id}), {code: 'not_found'})
    await assert.rejects(door('portal', 'notes.manifest', {note: id, revision: null}), {code: 'not_found'})
  }
  await assert.rejects(door('portal', 'notes.file', {file: uuid(900), index: 0}), {code: 'not_found'})
  const relayed = await ask({op: 'list'}, pairing)
  assert.deepEqual(
    relayed.notes.map(note => note.id),
    [untouched.id]
  )
  assert.equal((await ask({op: 'list', noteQuery: 'changed'}, pairing)).totalNotes, 0)
  assert.deepEqual(
    visibleNotes(hub, pairing).map(note => note.id),
    [untouched.id]
  )
  assert.equal((await ask({op: 'list'})).noteCount, 5)
  await assert.rejects(readNoteReferences(hub, pairing, [made.version]))

  const share = () => {
    hub.data.cloud.localWork = emptyWork()
    hub.save()
    return adapter.localWork(hub)
  }
  await share()
  assert.equal((await heads()).length, 5)

  // Keep: what was held stays held, also after the next sign-out.
  hub.data.cloud.signedOut = true
  hub.save()
  const later = await create('a second time signed out')
  delete hub.data.cloud.signedOut
  hub.save()
  hub.data.cloud.localWork = {...localInventory(hub, hub.data.cloud.localWork), reviewed: true}
  hub.save()
  hub.data.cloud.signedOut = true
  hub.save()
  delete hub.data.cloud.signedOut
  hub.save()
  await adapter.localWork(hub)
  assert.equal((await heads()).includes(later.id), false)
  assert.equal((await heads()).length, 5)

  // A new machine ID decides again about every note.
  hub.data.cloud.localWork = localInventory(hub)
  hub.save()
  await adapter.localWork(hub)
  assert.deepEqual(await heads(), [])

  // A crash between the row and the list: the row is hidden, and the next start lists it.
  await share()
  await world.addNote('crashed', 'held but not listed', {withheld: true})
  assert.equal((await heads()).includes('crashed'), false)
  assert.equal(
    visibleNotes(hub, pairing).some(note => note.id === 'crashed'),
    false
  )
  const next = notesToday({host: world.host})
  hub.adapters = {notes: next}
  await next.localWork(hub)
  assert.ok(hub.data.cloud.localWork.noteIds.includes('crashed'))
  assert.equal(hub.data.cloud.localWork.reviewed, false)
})

test('a finish through the door with a made-up hub.transcribe gives one job and its transcript in state', async t => {
  const {world, hub, rows, create} = await setup(t)
  const heard = []
  // The server sets it before the first request.
  hub.transcribe = async ({path, language}) => {
    heard.push([readFileSync(path).length, language])
    return {text: ' what was said '}
  }
  const note = await create('With a recording')
  hub.state(baseId)
  const bytes = wav()
  const ask = async (entry, input) =>
    (await world.door.handle({surface: 'app', peer: null, body: {entry, input}})).value
  const upload = {
    upload: 'up_1',
    file: 'take_1',
    note: note.id,
    name: 'take.wav',
    mime: 'audio/wav',
    size: bytes.length,
    raw: await vault.raw(bytes),
    pieces: 1,
    sound: true,
    duration: 2
  }
  const {publicKey} = await vault.deviceKeys({extractable: true})
  assert.equal((await ask('notes.enrol', {device: app, publicKey})).ok, true)
  await ask('notes.begin', {...upload, device: app})
  await ask('notes.piece', {device: app, upload: 'up_1', index: 0, data: bytes.toString('base64')})
  await ask('notes.finish', {device: app, upload: 'up_1'})
  await transcriptsOf(world.host).idle()
  assert.deepEqual(heard, [[bytes.length, null]])
  assert.equal(world.row('media', 'take_1').body.transcript, 'what was said')
  const file = hub.state(baseId).notes.find(row => row.id === note.id).attachments[0]
  assert.equal(file.transcript.size, 'what was said'.length)
  assert.equal(rows()[0].attachments[0].id, 'take_1')
})

test('written of the notes adapter does not count a row of edits of another kind than note and media', () => {
  const row = (n, kind, item, outcome = 'applied') => ({n, kind, item, outcome, account, workspace})
  const edits = [
    row(1, 'note', 'before'),
    row(2, 'note', 'a'),
    row(3, 'automation', 'x'),
    row(4, 'media', 'file'),
    row(5, 'note', 'b', 'held'),
    {...row(6, 'note', 'c'), account: member}
  ]
  const host = {
    inside: {account, workspace, dir: '', record: {}},
    view: {rows: () => edits, row: () => ({body: {note: 'owner-of-file'}})}
  }
  const adapter = notesToday({host})
  assert.deepEqual(adapter.written(1), {n: 5, ids: ['a', 'owner-of-file']})
  assert.deepEqual(adapter.written(null), {n: 5, ids: []})
})

test('no note in state has the field withheld', async t => {
  const {world, hub} = await setup(t)
  await world.addNote('mine', 'held', {withheld: true})
  assert.equal(world.today.notes.notebook(hub, null)[0].withheld, true)
  assert.equal(
    hub.state(baseId).notes.some(note => 'withheld' in note),
    false
  )
})

test('a note that a file makes is in the named Universe, and an unknown one is refused before anything is held', async t => {
  const {world, ask} = await setup(t)
  const work = item('u-work', {
    kind: 'universe',
    account,
    workspace,
    author: {kind: 'owner', id: 'none', label: 'none'}
  })
  await world.put({table: 'universes', id: work.id, value: work})
  const bytes = Buffer.from('a file')
  const write = (draft, universe) =>
    ask({
      op: 'attachment',
      action: 'write',
      draftId: uuid(draft),
      fileId: uuid(draft + 1),
      name: 'a.txt',
      mime: 'text/plain',
      offset: 0,
      size: bytes.length,
      bytes: bytes.toString('base64url'),
      ...(universe && {universe})
    })
  await write(700, 'u-work')
  assert.equal(world.row('notes', uuid(700)).universe, 'u-work')
  await assert.rejects(write(702, 'u-gone'), {code: 'invalid_input'})
  await write(702)
  assert.equal(world.row('notes', uuid(702)).universe, 'none')
})
