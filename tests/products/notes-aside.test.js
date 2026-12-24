// Contract 5.11, 4 and 7: previews and references of notes over an ADAPTER.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {handleNotePreviews} from '../../hub/note-previews.js'
import {readNoteReferences} from '../../hub/note-references.js'
import {noteWriter} from '../../hub/note-writing.js'
import {item} from '../../hub/note-item.js'
import {universeRuntime} from '../../hub/universe.js'
import {baseId} from '../../hub/coordinator.js'
import {localInventory, markWritten, visibleNotes} from '../../hub/local-work.js'
import {adapter, fakeHub, note} from '../support/notes-hub.js'
import {tempFolder} from '../support/temp.js'

const metrics = {track: (self, id, label, run) => run()}
const project = row => item('notes', row)
const versionOf = row => project(row).version
const request = '33333333-3333-4333-8333-333333333333'

// The route of the writer and its consent revision, as the picker would hand them over.
const writer = hub => ({provider: 'current', revision: noteWriter(hub, baseId).providers[0].revision})
const settled = async () => {
  for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate)
}
const startData = (hub, row, more = {}) => ({
  op: 'previewStart',
  id: row.id,
  version: versionOf(row),
  requestId: request,
  text: row.text,
  mode: 'brief',
  consent: true,
  ...writer(hub),
  ...more
})

test("without an adapter: today's checks of local work, previews and references pass unchanged", async t => {
  const row = note('n1', 'Plan the week')
  const hub = fakeHub(tempFolder(t), {notes: [row]})
  assert.deepEqual(visibleNotes(hub, baseId), [row])
  assert.deepEqual(localInventory(hub).noteIds, ['n1'])
  markWritten(hub)
  assert.equal('notesFrom' in hub.data.cloud, false)
  assert.deepEqual(handleNotePreviews(hub, baseId, {op: 'previewHistory', id: 'n1'}, metrics, project), {
    previews: []
  })
  const [reference] = await readNoteReferences(hub, baseId, [versionOf(row)])
  assert.equal(reference.text, 'Plan the week')
})

const sound = {id: 'sound', name: 'take.webm', kind: 'audio', mime: 'audio/webm', size: 4, transcript: {id: 'heard'}}
const image = {id: 'image', name: 'view.png', kind: 'image', mime: 'image/png', size: 3}
const file = {id: 'file', name: 'list.txt', kind: 'file', mime: 'text/plain', size: 5}
const files = {sound: 'noise', heard: 'What was said', image: 'png', file: 'eggs!'}

test("a message that names a long note with a transcript and a file gets its text and transcript from retrieve of hub/universe.js and no file (row 14), and a stale version is today's 409", async t => {
  const long = 'A long note. '.repeat(4000)
  const row = note('n1', long, {attachments: [{...sound, size: 5}, image, file]})
  const hub = fakeHub(tempFolder(t))
  hub.adapters = {notes: adapter([row], {files})}
  const universe = universeRuntime(hub, {signedIn: false})

  const [found] = await universe.retrieve(baseId, `Read @Note[Long;v=${versionOf(row)}]`)
  assert.ok(found.text.includes(long))
  assert.ok(found.text.includes('What was said'))
  // A picture, a recording or a file goes only when it is ticked: none goes with the whole note.
  assert.ok(!found.text.includes('eggs!'))
  assert.equal(found.media, undefined)

  await assert.rejects(universe.retrieve(baseId, `@Note[Long;v=${'x'.repeat(43)}]`), {status: 409})
})

test('a preview is started, read, deleted and retired in rows of texts. The same request again gives the same preview. One that ran when the hub ended is interrupted. hub.data.notePreviews is not written', async t => {
  const row = note('n1', 'Plan the week')
  const hub = fakeHub(tempFolder(t))
  const notes = adapter([row])
  hub.adapters = {notes}
  const call = data => handleNotePreviews(hub, baseId, data, metrics, project)

  const started = await call(startData(hub, row))
  assert.equal(started.preview.state, 'running')
  assert.deepEqual(await call(startData(hub, row)).then(answer => answer.preview.requestId), request)
  await settled()
  const read = await call({op: 'previewRead', id: 'n1', requestId: request})
  assert.equal(read.preview.text, 'A summary')
  assert.equal(JSON.parse(notes.texts.get('previews_n1')).length, 1)

  await call({op: 'previewDelete', id: 'n1', requestId: request})
  assert.deepEqual(await call({op: 'previewHistory', id: 'n1'}), {previews: []})
  assert.deepEqual(JSON.parse(notes.texts.get('previews_retired')), [request])
  await assert.rejects(call(startData(hub, row)), {status: 409})

  const left = {id: 'n1', requestId: '44444444-4444-4444-8444-444444444444', state: 'running'}
  notes.texts.set('previews_n1', JSON.stringify([left]))
  const [after] = (await call({op: 'previewHistory', id: 'n1'})).previews
  assert.equal(after.state, 'interrupted')
  assert.equal(JSON.parse(notes.texts.get('previews_n1'))[0].state, 'interrupted')
  assert.equal(hub.data.notePreviews, undefined)
  assert.equal(hub.saves, 0)
})

test('hub.adapters with notes null: a preview and a reference to a note are refused with 503 coordinator_offline, the list of local work stays as it is, markWritten changes nothing, and no old note is read', async t => {
  const row = note('n1', 'Old note')
  const hub = fakeHub(tempFolder(t), {notes: [row]})
  hub.adapters = {notes: null}
  hub.data.cloud.signedOut = true
  hub.data.cloud.localWork = {noteIds: ['n1']}
  const offline = {status: 503, message: 'coordinator_offline'}

  await assert.rejects(
    async () => handleNotePreviews(hub, baseId, {op: 'previewHistory', id: 'n1'}, metrics, project),
    offline
  )
  await assert.rejects(readNoteReferences(hub, baseId, [versionOf(row)]), offline)
  assert.deepEqual(visibleNotes(hub, baseId), [])
  assert.deepEqual(localInventory(hub, hub.data.cloud.localWork).noteIds, ['n1'])
  const before = structuredClone(hub.data.cloud)
  markWritten(hub)
  assert.deepEqual(hub.data.cloud, before)
})
