// The file actions of today, over the new uploads and the rows of a real host in a temporary folder.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {todayNote} from '../../hub/import-notes.js'
import {item} from '../../hub/note-item.js'
import {createNotesFiles} from '../../hub/notes-files.js'
import {createTranscripts} from '../../hub/note-transcripts.js'
import {chunkSize, maxAccount, maxFile, maxFiles} from '../../hub/workspace-uploads.js'
import {random} from '../support/clock.js'
import {account, notesWorld, wav} from '../support/notes-world.js'

const uuid = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const encoded = bytes => bytes.toString('base64url')
const bytesOf = random('note-attachments')

async function setup(t) {
  const world = await notesWorld(t)
  const transcripts = createTranscripts({
    workspace: world.host.workspace,
    view: world.host.view,
    uploads: world.host.uploads,
    engines: null,
    clock: world.clock
  })
  const files = createNotesFiles({
    journal: world.host.parts.journal,
    workspace: world.host.workspace,
    uploads: world.host.uploads,
    view: world.host.view,
    clock: world.clock,
    newId: world.newId,
    transcripts
  })
  // A note as a client of today sees it.
  const seen = id => {
    const row = world.row('notes', id)
    const medias = world.host.view.rows('media')
    return item('notes', todayNote(row, medias, world.host.view.rows('texts')))
  }
  const call = (action, data, options, self = 'mac') =>
    files[action](account, self, {op: 'attachment', action, ...data}, options)
  const of = (note, fileId, more = {}) => ({id: note.id, version: note.version, fileId, ...more})

  let count = 0
  const first = (note, bytes, more = {}) => ({
    ...of(note, uuid(++count)),
    name: 'draft.txt',
    mime: 'text/plain',
    offset: 0,
    bytes: encoded(bytes.subarray(0, chunkSize)),
    size: bytes.length,
    ...more
  })
  // The whole of a file, chunk by chunk, as today's page sends it.
  async function upload(note, bytes, more = {}) {
    const start = first(note, bytes, more)
    let answer = await call('write', start)
    while (answer.offset < bytes.length) {
      const {offset, fileId} = answer
      answer = await call('write', {
        ...of(note, fileId),
        ...(start.draftId ? {id: undefined, version: undefined, draftId: start.draftId} : {}),
        offset,
        bytes: encoded(bytes.subarray(offset, offset + chunkSize))
      })
    }
    return answer
  }
  async function note(id, text, options) {
    await world.addNote(id, text, options)
    return seen(id)
  }
  return {...world, files, transcripts, seen, call, of, first, upload, note}
}

const refusal = (status, words) => error => {
  assert.equal(error.status, status)
  if (words) assert.match(error.message, words)
  return true
}

test('files are attached, read, and removed across chunk boundaries', async t => {
  const {note, first, call, of, row, seen} = await setup(t)
  const saved = await note('n1')
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), bytesOf(chunkSize + 37)])
  const start = first(saved, bytes, {name: 'Private:圖.png'})
  const {fileId, offset} = await call('write', start)
  assert.equal(offset, chunkSize)
  assert.deepEqual(seen('n1'), saved)
  const done = await call('write', {...of(saved, fileId), offset, bytes: encoded(bytes.subarray(offset))})
  assert.deepEqual(done.saved.attachments, [
    {id: fileId, name: 'Private_圖.png', kind: 'image', mime: 'image/png', size: bytes.length, fingerprint: hash(bytes)}
  ])
  assert.notEqual(done.saved.version, saved.version)
  assert.equal(done.saved.text, saved.text)
  assert.deepEqual(done.saved, seen('n1'))
  const whole = []
  for (const at of [0, offset])
    whole.push(Buffer.from((await call('read', of(done.saved, fileId, {offset: at}))).bytes, 'base64url'))
  assert.deepEqual(Buffer.concat(whole), bytes)
  // A read across the border of two pieces.
  const across = await call('read', of(done.saved, fileId, {offset: chunkSize - 3}))
  assert.deepEqual(Buffer.from(across.bytes, 'base64url'), bytes.subarray(chunkSize - 3))
  await assert.rejects(call('remove', of(saved, fileId)), refusal(409))
  const removed = await call('remove', of(done.saved, fileId))
  assert.equal(removed.saved.attachments, undefined)
  await assert.rejects(call('read', of(removed.saved, fileId, {offset: 0})), refusal(404))
  // Nothing is purged.
  assert.ok(row('media', fileId))
})

test('read and transcript with published true give the file and the transcript of the published copy, also after the draft lost that file or got another transcript', async t => {
  const {note, upload, call, of} = await setup(t)
  const saved = await note('n1')
  const bytes = wav('published')
  const {saved: withFile, fileId} = await upload(saved, bytes, {
    name: 'take.wav',
    mime: 'audio/wav',
    recording: {sound: true, duration: 2, text: 'as published'}
  })
  const before = withFile.attachments[0].transcript
  const changed = await call('saveTranscript', of(withFile, fileId, {draft: true, text: 'only in the draft'}))
  assert.equal(changed.saved.draft, true)
  assert.equal(changed.saved.hasPublished, true)
  const read = async note =>
    call('transcript', of(note, fileId, {published: true, revision: before})).then(answer => answer.text)
  assert.equal(await read(changed.saved), 'as published')
  const removed = await call('remove', of(changed.saved, fileId, {draft: true}))
  assert.equal(removed.saved.attachments, undefined)
  await assert.rejects(call('read', of(removed.saved, fileId, {offset: 0})), refusal(404))
  const old = await call('read', of(removed.saved, fileId, {published: true, offset: 0}))
  assert.deepEqual(Buffer.from(old.bytes, 'base64url'), bytes)
  assert.equal(await read(removed.saved), 'as published')
})

test('anchored uploads keep the place of the first chunk, and only an offset within the text is taken', async t => {
  const {note, first, call, of, upload} = await setup(t)
  const saved = await note('n1', 'A 🐢\nCaption\nEnd')
  const anchor = saved.text.indexOf('Caption')
  for (const bad of [-1, null, '0', false, 1.25, saved.text.length + 1])
    await assert.rejects(call('write', first(saved, Buffer.from('file'), {anchor: bad})), refusal(400))
  const start = first(saved, Buffer.from('abc'), {size: 6, anchor})
  const {fileId, offset} = await call('write', start)
  const finish = {...of(saved, fileId), offset, bytes: encoded(Buffer.from('def'))}
  await assert.rejects(call('write', {...finish, anchor: 0}), refusal(409))
  const done = await call('write', finish)
  assert.equal(done.saved.attachments[0].anchor, anchor)
  assert.equal(done.saved.attachments[0].fingerprint, hash(Buffer.from('abcdef')))
  const plain = await upload(done.saved, Buffer.from('other'))
  assert.ok(!Object.hasOwn(plain.saved.attachments[1], 'anchor'))
})

test('a note that is hidden, deleted, a member’s or not there gives no access to its files', async t => {
  const {note, upload, call, of, first, row, put, addNote, seen} = await setup(t)
  const saved = await note('n1')
  const {saved: withFile, fileId} = await upload(saved, Buffer.from('secret'))
  const read = of(withFile, fileId, {offset: 0})
  await assert.rejects(call('read', {...read, accountId: 'owner'}), refusal(403))
  await assert.rejects(call('read', {...read, kind: 'timers'}), refusal(403))
  const other = await note('n2')
  await assert.rejects(call('read', {...read, id: other.id}), refusal(404))
  await assert.rejects(call('read', {...read, id: 'nothing'}), refusal(404))

  await addNote('hidden', 'Local work', {withheld: true})
  const hidden = seen('hidden')
  const {fileId: local} = await upload(hidden, Buffer.from('local'))
  const there = of(seen('hidden'), local, {offset: 0})
  await assert.rejects(call('read', there, undefined, 'phone'), refusal(404))
  await assert.rejects(call('write', first(seen('hidden'), Buffer.from('a')), undefined, 'phone'), refusal(404))
  assert.equal((await call('read', there)).id, local)

  await put({
    table: 'notes',
    id: 'n2',
    value: {...row('notes', 'n2'), author: {kind: 'member', id: 'm', label: 'none'}}
  })
  await assert.rejects(call('write', first(other, Buffer.from('a'))), refusal(404))
})

test('a file that is given while signed out is kept as local work', async t => {
  const {note, upload, row} = await setup(t)
  const saved = await note('n1')
  const start = await upload(saved, Buffer.from('mine'))
  assert.equal(row('media', start.fileId).withheld, false)
  const next = await upload(start.saved, Buffer.from('more'), {})
  const signedOut = await setup(t)
  const other = await signedOut.note('n1')
  const bytes = Buffer.from('local')
  const made = await signedOut.call('write', signedOut.first(other, bytes), {withheld: true})
  assert.equal(signedOut.row('notes', 'n1').withheld, true)
  assert.equal(signedOut.row('media', made.fileId).withheld, true)
  assert.ok(next.saved)
})

test('safe file names, bounded chunks, cancelled uploads and stale edits leave no file', async t => {
  const {note, first, call, of, host, seen, newId} = await setup(t)
  const saved = await note('n1')
  const bytes = Buffer.from('Hello')
  const write = more => call('write', first(saved, bytes, more))
  for (const name of ['../x', 'path/to/file', 'file\u0000name', 'a'.repeat(241)])
    await assert.rejects(write({name}), refusal(400))
  await assert.rejects(write({size: 0}), refusal(413))
  await assert.rejects(write({bytes: 'YQ=='}), refusal(400))
  await assert.rejects(write({bytes: '!'}), refusal(400))
  await assert.rejects(write({bytes: encoded(bytesOf(chunkSize + 1))}), refusal(400))
  await assert.rejects(write({fileId: '../x'}), refusal(400))
  await assert.rejects(write({draft: 'yes'}), refusal(400))
  const start = first(saved, bytes, {size: bytes.length * 2})
  const {fileId} = await call('write', start)
  await assert.rejects(call('cancel', of(saved, fileId), undefined, 'phone'), refusal(404))
  await assert.rejects(call('write', {...start, offset: 2}), refusal(409))
  assert.deepEqual(await call('uploadStatus', of(saved, fileId)), {fileId, offset: bytes.length})
  assert.deepEqual(await call('cancel', of(saved, fileId)), {ok: true})
  assert.deepEqual(await call('uploadStatus', of(saved, fileId)), {fileId, offset: 0})
  await call('write', start)
  // Another writer changes the text while the file is on its way.
  await host.workspace.submitLocal({
    account,
    device: 'phone',
    operation: newId('op_'),
    kind: 'note',
    id: 'n1',
    base: 1,
    change: {op: 'edit', fields: {text: 'Latest edits'}},
    on: {text: saved.text}
  })
  await assert.rejects(call('write', {...start, offset: bytes.length}), refusal(409))
  assert.equal(seen('n1').attachments, undefined)
  assert.equal(host.view.rows('uploads').length, 0)
})

test('at most four files are on their way, and one that is left alone expires', async t => {
  const {note, first, call, of, clock} = await setup(t)
  const saved = await note('n1')
  const starts = []
  for (let i = 0; i < 4; i++) {
    starts.push(first(saved, Buffer.from('ab'), {size: 4}))
    await call('write', starts[i])
  }
  await assert.rejects(call('write', first(saved, Buffer.from('ab'), {size: 4})), refusal(429))
  await clock.advance(15 * 60 * 1000 + 1)
  assert.deepEqual(await call('uploadStatus', of(saved, starts[0].fileId)), {fileId: starts[0].fileId, offset: 0})
  await call('write', first(saved, Buffer.from('ab'), {size: 4}))
})

test('ten files, 32 MiB and 256 MiB as today, with today’s errors', async t => {
  const {note, first, call, upload, row, put} = await setup(t)
  let saved = await note('n1')
  await assert.rejects(call('write', first(saved, Buffer.from('a'), {size: maxFile + 1})), refusal(413, /32 MiB/))
  let last
  for (let i = 0; i < maxFiles; i++) {
    last = await upload(saved, Buffer.from('file ' + i), {mime: 'text/html'})
    saved = last.saved
  }
  assert.ok(saved.attachments.every(file => file.mime === 'application/octet-stream'))
  await assert.rejects(call('write', first(saved, Buffer.from('a'))), refusal(413, /10 files/))

  const media = row('media', last.fileId)
  await put({
    table: 'media',
    id: 'large',
    value: {...media, id: 'large', body: {...media.body, size: maxAccount - 1000}}
  })
  const other = await note('n2')
  await assert.rejects(call('write', first(other, Buffer.from('a'), {size: 2000})), refusal(413, /256 MiB/))
})

test('a new file-only note appears once its first file is whole, with no title in its text', async t => {
  const {call, upload, seen, row, note} = await setup(t)
  const draftId = uuid(900)
  const start = {
    draftId,
    fileId: uuid(901),
    name: 'draft.txt',
    mime: 'text/plain',
    offset: 0,
    bytes: encoded(Buffer.from('abc')),
    size: 6,
    anchor: 0
  }
  await call('write', start)
  assert.equal(row('notes', draftId), null)
  await call('cancel', {draftId, fileId: start.fileId})
  await assert.rejects(call('write', {...start, id: 'n1'}), refusal(400))
  await assert.rejects(call('write', {...start, draftId: 'not-an-id'}), refusal(400))
  await call('write', start)
  const last = {...start, offset: 3, bytes: encoded(Buffer.from('def'))}
  await assert.rejects(call('write', {...last, draftId: uuid(902)}), refusal(404))
  const done = await call('write', last)
  assert.equal(done.saved.id, draftId)
  assert.equal(done.saved.text, '')
  assert.equal(done.saved.attachments[0].anchor, 0)
  assert.deepEqual(done.saved, seen(draftId))
  assert.equal((await call('uploadStatus', {draftId, fileId: start.fileId})).offset, 6)
  await assert.rejects(call('write', last), refusal(409))

  const private_ = await upload({id: undefined}, Buffer.from('xyz'), {draftId: uuid(903), draft: true})
  assert.equal(private_.saved.draft, true)
  assert.equal(private_.saved.hasPublished, false)
  assert.ok(await note('n1'))
})

test('recordings keep their sound, duration and separate transcripts, and today’s speech actions work over them', async t => {
  const {note, first, call, of, upload, transcripts, seen} = await setup(t)
  const saved = await note('n1')
  const recording = {sound: true, duration: 9, text: 'first transcript'}
  const start = first(saved, wav('one'), {name: 'one.wav', mime: 'audio/wav', anchor: 1, draft: true, recording})
  const one = await call('write', start)
  const a = one.saved
  assert.equal(a.attachments[0].sound, true)
  assert.equal(a.attachments[0].duration, 9)
  const revision = a.attachments[0].transcript
  assert.ok(revision)
  assert.equal((await call('transcript', of(a, one.fileId, {revision}))).text, 'first transcript')
  await assert.rejects(call('transcript', of(a, one.fileId, {revision: 'stale'})), refusal(409))

  // Without an engine that can hear, nothing is started.
  transcripts.engines([])
  const two = await upload(a, wav('two'), {
    name: 'two.wav',
    mime: 'audio/wav',
    anchor: 8,
    draft: true,
    recording: {sound: true, duration: 11}
  })
  await assert.rejects(call('transcribe', of(two.saved, two.fileId, {language: 'en-US'})), refusal(409))
  let heard = 0
  transcripts.engines([
    {
      id: 'mac',
      version: '1',
      local: true,
      available: () => true,
      run: async () => ({segments: [{from: 0, to: 1, text: 'second transcript'}], none: !++heard})
    }
  ])
  await transcripts.idle()
  const b = seen('n1')
  await assert.rejects(call('transcribe', of(b, two.fileId, {language: '!'})), refusal(400))
  const {jobId} = await call('transcribe', of(b, two.fileId, {language: 'en-US'}))
  await transcripts.idle()
  const result = await call('speechStatus', of(b, two.fileId, {jobId}))
  assert.equal(result.done, true)
  assert.equal(result.text, 'second transcript')
  await assert.rejects(call('speechStatus', of(b, one.fileId, {jobId})), refusal(404))
  // The version that the client had when it asked still saves: only the engine wrote in between.
  const c = await call('saveTranscript', of(b, two.fileId, {draft: true, text: result.text}))
  assert.deepEqual(
    c.saved.attachments.map(file => file.anchor),
    [1, 8]
  )
  assert.equal(JSON.stringify(c.saved).includes('second transcript'), false)
  const mine = {revision: c.saved.attachments[1].transcript}
  assert.equal((await call('transcript', of(c.saved, two.fileId, mine))).text, 'second transcript')
  await assert.rejects(call('saveTranscript', of(a, two.fileId, {draft: true, text: 'stale'})), refusal(409))
  await assert.rejects(
    call('saveTranscript', of(c.saved, two.fileId, {draft: true, text: 'x'.repeat(96_001)})),
    refusal(413)
  )
  assert.equal((await call('cancelSpeech', of(c.saved, two.fileId, {jobId}))).done, false)
})
