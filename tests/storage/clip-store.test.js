// Contract 5.22, CLIPS and THE HOME OF THE STORE, and put, drop and strays of Contract 4G. All data is made up.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {clipsAttach, clipsOf, createClipStore} from '../../hub/clip-store.js'
import {openJournal} from '../../hub/engine-journal.js'
import {chunkSize, createUploads, maxAccount, maxFile} from '../../hub/workspace-uploads.js'
import {clock as scripted, random} from '../support/clock.js'
import {notesWorld} from '../support/notes-world.js'
import {createStore} from '../support/store.js'
import {tempFolder} from '../support/temp.js'

const ada = 'account-ada',
  ben = 'account-ben',
  workspace = 'workspace-1'
const day = 86_400_000,
  hour = 3_600_000
const key = random('clip-key')(32)
const keys = {current: async () => ({version: 1, key}), at: async () => key}
const iso = ms => Temporal.Instant.fromEpochMilliseconds(ms).toString({smallestUnit: 'millisecond'})
const never = () => false,
  always = () => true

// A journal over the simulated store with the uploads and the clip store of one host. open() again is a restart.
function world(t, {store, folder = tempFolder(t), time = scripted({at: 1_800_000_000_000}), ids = {made: 0}} = {}) {
  store ??= createStore({clock: time})
  const w = {store, folder, time, ids, view: null, journal: null, uploads: null, clips: null}
  w.open = (wrap = uploads => uploads) => {
    w.journal = openJournal({store, clock: time, moves: {}, versions: [1]})
    w.view = w.journal.view
    w.uploads = createUploads({journal: w.journal, clock: time, workspace, account: ada, folder, keys})
    w.clips = createClipStore({
      journal: w.journal,
      uploads: wrap(w.uploads),
      clock: time,
      workspace,
      newId: prefix => prefix + ++ids.made
    })
    return w
  }
  w.close = async () => {
    w.clips.close()
    await w.journal.close()
  }
  w.restart = async wrap => {
    await w.close()
    return w.open(wrap)
  }
  w.put = (...rows) =>
    w.journal.transact(() => ({changes: rows.map(value => ({table: 'clips', id: value.id, value}))}), {flush: true})
  w.dir = file => join(folder, 'chunks', file)
  w.text = (account, text, more = {}) => w.clips.add(account, {device: 'mac', echo: never, kind: 'text', text, ...more})
  w.file = (account, bytes, {name = 'report.pdf', mime = 'application/pdf', kind = 'file', ...more} = {}) =>
    w.clips.add(account, {device: 'mac', echo: never, kind, file: fileOf(bytes, name, mime), ...more})
  t.after(() => w.journal.close())
  return w.open()
}

const fileOf = (bytes, name, mime) => ({
  name,
  mime,
  size: bytes.length,
  fingerprint: createHash('sha256').update(bytes).digest('hex'),
  async *read() {
    yield bytes
  }
})
const row = (id, account, at, more = {}) => ({
  form: 'clip',
  id,
  revision: 1,
  account,
  workspace,
  device: 'mac',
  kind: 'text',
  text: 'clip ' + id,
  name: null,
  mime: null,
  size: null,
  fingerprint: null,
  file: null,
  ...more,
  createdAt: iso(at)
})
const idsOf = clips => clips.map(clip => clip.id)
const shown = (w, account) => w.clips.all(w.view, account)

test('text and file, each limit of today. A second copy of the newest clip by each branch of A SECOND COPY: same and nothing written. An older equal text goes when the new one comes, and an older equal file stays', async t => {
  const w = world(t)
  const appends = () => w.store.counts().appends

  // The limits.
  assert.equal((await w.text(ada, 'a'.repeat(1800))).ok, true)
  assert.deepEqual(await w.text(ada, 'a'.repeat(1801)), {ok: false, code: 'too_large'})
  const tooLarge = {...fileOf(Buffer.from('x'), 'big.bin', 'application/zip'), size: maxFile + 1}
  assert.deepEqual(await w.clips.add(ada, {device: 'mac', echo: never, kind: 'file', file: tooLarge}), {
    ok: false,
    code: 'too_large'
  })
  await w.put(row('heavy', ben, w.time.now(), {kind: 'file', name: 'heavy.bin', size: maxAccount - 10}))
  assert.deepEqual(await w.file(ben, Buffer.alloc(11, 1)), {ok: false, code: 'quota'})
  assert.equal((await w.file(ben, Buffer.alloc(10, 1))).ok, true)

  // A text: the same device, a browser, an echo.
  await w.time.advance(1000)
  const first = await w.text(ada, 'copied')
  assert.equal(first.same, false)
  assert.equal(first.clip.createdAt, iso(w.time.now()))
  const before = appends()
  for (const more of [{}, {device: 'phone', web: true}, {device: 'phone', echo: always}]) {
    const again = await w.text(ada, 'copied', more)
    assert.deepEqual([again.ok, again.same, again.clip.id], [true, true, first.clip.id])
  }
  assert.equal(appends(), before)

  // Another device whose copy is no echo: a new clip, and the older equal text goes with it.
  await w.time.advance(1000)
  const other = await w.text(ada, 'copied', {device: 'phone'})
  assert.equal(other.same, false)
  await w.time.advance(1000)
  await w.text(ada, 'between')
  await w.time.advance(1000)
  const third = await w.text(ada, 'copied')
  assert.equal(third.same, false)
  assert.deepEqual(
    shown(w, ada)
      .filter(clip => clip.text === 'copied')
      .map(clip => clip.id),
    [third.clip.id]
  )

  // A file: the same device and name with an echo, and an image under two names of a watcher from another device.
  await w.time.advance(1000)
  const pdf = Buffer.from('a made up report')
  const kept = await w.file(ada, pdf)
  assert.equal(kept.same, false)
  assert.equal(kept.clip.file.id, kept.clip.id)
  const stood = appends()
  const echoed = await w.file(ada, pdf, {echo: always})
  assert.deepEqual([echoed.same, echoed.clip.id], [true, kept.clip.id])
  assert.equal(appends(), stood)

  // No echo, another device, another name: each is a clip of its own, and the older equal file stays.
  await w.time.advance(1000)
  assert.equal((await w.file(ada, pdf)).same, false)
  await w.time.advance(1000)
  assert.equal((await w.file(ada, pdf, {echo: always, device: 'phone'})).same, false)
  await w.time.advance(1000)
  assert.equal((await w.file(ada, pdf, {echo: always, device: 'phone', name: 'other.pdf'})).same, false)
  assert.equal(shown(w, ada).filter(clip => clip.fingerprint === kept.clip.fingerprint).length, 4)

  await w.time.advance(1000)
  const png = Buffer.from('a made up image')
  const image = {kind: 'image', mime: 'image/png', echo: always}
  const picture = await w.file(ada, png, {...image, name: 'Image 1800000000.png'})
  const writes = appends()
  const twin = await w.file(ada, png, {...image, name: 'Image 2026-12-25 101500.png', device: 'phone'})
  assert.deepEqual([twin.same, twin.clip.id], [true, picture.clip.id])
  assert.equal(appends(), writes)
  assert.equal((await w.file(ada, png, {...image, name: 'holiday.png', device: 'phone'})).same, false)
})

test('at the moment of its end a clip is in no answer although sweep has not run. After sweep its row and its pieces are gone', async t => {
  const w = world(t)
  assert.deepEqual(await w.clips.keep(ada, 7), {ok: true})
  const text = (await w.text(ada, 'short lived')).clip
  const file = (await w.file(ada, Buffer.from('short lived bytes'))).clip

  await w.time.advance(7 * day - 1)
  assert.deepEqual(idsOf(shown(w, ada)).sort(), [text.id, file.id].sort())
  assert.equal((await w.clips.bytes(ada, file.id, 0, 5)).bytes.toString(), 'short')

  await w.time.advance(1)
  assert.equal(w.clips.get(w.view, ada, text.id), null)
  assert.equal(w.clips.get(w.view, ada, file.id), null)
  assert.deepEqual(shown(w, ada), [])
  const page = w.clips.page(w.view, ada, {})
  assert.deepEqual([page.clips, page.total, page.cursor, page.days], [[], 0, null, 7])
  assert.equal(await w.clips.bytes(ada, file.id, 0, 5), null)
  assert.equal(await w.clips.remove(ada, text.id), null)
  // Sweep has not run: the rows and the pieces are still there.
  assert.equal(w.view.rows('clips').filter(each => each.form === 'clip').length, 2)
  assert.equal(existsSync(w.dir(file.id)), true)

  assert.equal(await w.clips.sweep(), 2)
  assert.deepEqual(idsOf(w.view.rows('clips')), ['policy_' + ada])
  assert.equal(existsSync(w.dir(file.id)), false)
  assert.equal(await w.clips.sweep(), 0)
})

test('a row that an old backup brings back after its end is never shown. One that was deleted after the backup is there again', async t => {
  const w = world(t)
  const old = (await w.text(ada, 'ends before the restore')).clip
  await w.time.advance(60 * day)
  const deleted = (await w.text(ada, 'deleted after the backup')).clip
  const backup = w.store.copy()

  assert.deepEqual(await w.clips.remove(ada, deleted.id), {ok: true})
  assert.equal(w.clips.get(w.view, ada, deleted.id), null)
  await w.time.advance(40 * day)
  assert.equal(await w.clips.sweep(), 1)

  // After sweep and a restart both stay gone.
  await w.restart()
  await w.clips.start()
  assert.deepEqual(shown(w, ada), [])
  await w.close()

  // The restore: the store of the backup, at the time of now.
  const restored = world(t, {store: backup, folder: w.folder, time: w.time, ids: w.ids})
  assert.equal(restored.view.row('clips', old.id).id, old.id)
  assert.equal(restored.clips.get(restored.view, ada, old.id), null)
  assert.deepEqual(idsOf(restored.clips.page(restored.view, ada, {}).clips), [deleted.id])
  assert.deepEqual(idsOf(shown(restored, ada)), [deleted.id])
  await restored.clips.start()
  assert.equal(restored.view.row('clips', old.id), null)
  assert.equal(restored.clips.get(restored.view, ada, deleted.id).text, 'deleted after the backup')
})

test('a search finds the oldest of 5,000 clips with one page of 50 rows in the answer', async t => {
  const w = world(t)
  const at = w.time.now()
  const rows = Array.from({length: 5000}, (_, n) => row('c' + String(n).padStart(4, '0'), ada, at + n))
  rows[0].text = 'The Needle lies at the bottom'
  await w.put(...rows)
  await w.time.advance(day)

  const top = w.clips.page(w.view, ada, {limit: 500})
  assert.equal(top.clips.length, 50)
  assert.deepEqual([top.clips[0].id, top.cursor, top.total, top.days], ['c4999', 'c4950', 5000, 90])
  const next = w.clips.page(w.view, ada, {before: top.cursor, limit: 2})
  assert.deepEqual([idsOf(next.clips), next.cursor], [['c4949', 'c4948'], 'c4948'])

  const found = w.clips.page(w.view, ada, {query: 'needle'})
  assert.deepEqual([idsOf(found.clips), found.total, found.cursor], [['c0000'], 1, null])
  // A file is found by its name.
  await w.put(row('named', ada, at, {kind: 'file', text: null, name: 'Needlework.PDF', size: 4}))
  assert.deepEqual(idsOf(w.clips.page(w.view, ada, {query: 'NEEDLE'}).clips), ['c0000', 'named'])

  assert.deepEqual(w.clips.page(w.view, ada, {before: 'not-there'}), {ok: false, code: 'cursor_gone'})
  const revision = top.revision
  assert.deepEqual(await w.clips.remove(ada, top.cursor), {ok: true})
  assert.deepEqual(w.clips.page(w.view, ada, {before: top.cursor}), {ok: false, code: 'cursor_gone'})
  assert.equal(w.clips.page(w.view, ada, {}).revision, revision + 1)
})

test("another account's clip: null in get, page, bytes and remove", async t => {
  const w = world(t)
  const bytes = random('two pieces')(chunkSize + 100)
  const text = (await w.text(ada, 'only for ada')).clip
  const file = (await w.file(ada, bytes)).clip
  assert.equal(file.file.pieces, 2)

  for (const id of [text.id, file.id]) {
    assert.equal(w.clips.get(w.view, ben, id), null)
    assert.deepEqual(w.clips.page(w.view, ben, {before: id}), {ok: false, code: 'cursor_gone'})
    assert.equal(await w.clips.bytes(ben, id, 0, 10), null)
    assert.equal(await w.clips.remove(ben, id), null)
  }
  const page = w.clips.page(w.view, ben, {query: 'ada'})
  assert.deepEqual([page.clips, page.total], [[], 0])
  assert.deepEqual(shown(w, ben), [])

  // Its owner still reads all of it, over the edge of a piece too.
  assert.deepEqual(idsOf(shown(w, ada)).sort(), [text.id, file.id].sort())
  const across = await w.clips.bytes(ada, file.id, chunkSize - 5, 10)
  assert.deepEqual([across.bytes.equals(bytes.subarray(chunkSize - 5, chunkSize + 5)), across.end], [true, false])
  const tail = await w.clips.bytes(ada, file.id, chunkSize, 1000)
  assert.deepEqual([tail.bytes.equals(bytes.subarray(chunkSize)), tail.end], [true, true])
  assert.equal(await w.clips.bytes(ada, text.id, 0, 10), null)
})

test('ended after the pieces and before the row: the next start drops them. Ended after the row went, also for a clip that an import brought: the pieces go at the next start. Pieces of a note, of an upload and of a graph are never named by strays', async t => {
  const w = world(t)
  await w.clips.start()

  // Cut after the pieces and before the row.
  w.store.fault({holds: 'clips', when: 'before'})
  assert.deepEqual(await w.file(ada, Buffer.from('never a clip')), {ok: false, code: 'coordinator_offline'})
  const cut = 'clip_' + w.ids.made
  assert.equal(existsSync(join(w.dir(cut), '0')), true)
  assert.equal(w.view.row('clips', cut), null)
  await w.restart()
  assert.deepEqual(await w.uploads.strays(), [cut])
  await w.clips.start()
  assert.equal(existsSync(w.dir(cut)), false)

  // Cut after the row went: the removal ends before its pieces go.
  const cutDrop = uploads => ({
    ...uploads,
    drop: async () => {
      throw new Error('cut')
    }
  })
  const own = (await w.file(ada, Buffer.from('removed and cut'))).clip
  // One that an import brought: its pieces and its row, and no mark.
  const brought = await w.uploads.put({file: 'brought', name: 'old.pdf', size: 3, read: () => [Buffer.from('old')]})
  rmSync(join(w.dir('brought'), 'clip'))
  await w.put(
    row('brought', ada, w.time.now(), {
      kind: 'file',
      text: null,
      name: 'old.pdf',
      mime: 'application/pdf',
      size: 3,
      fingerprint: brought.raw,
      file: brought
    })
  )
  await w.restart(cutDrop)
  await w.clips.start()
  assert.equal(existsSync(join(w.dir('brought'), 'clip')), true)
  assert.equal((await w.clips.bytes(ada, 'brought', 0, 3)).bytes.toString(), 'old')
  for (const id of [own.id, 'brought']) {
    await assert.rejects(w.clips.remove(ada, id), /cut/)
    assert.equal(w.view.row('clips', id), null)
    assert.equal(existsSync(join(w.dir(id), '0')), true)
  }
  await w.restart()
  assert.deepEqual((await w.uploads.strays()).sort(), ['brought', own.id].sort())
  await w.clips.start()
  assert.equal(existsSync(w.dir(own.id)), false)
  assert.equal(existsSync(w.dir('brought')), false)

  // Pieces of the other classes: a file of a note, an upload that still goes on, and a file of a graph.
  const owner = {kind: 'owner', id: 'none', label: 'none'}
  const note = {
    kind: 'note',
    id: 'note-1',
    revision: 1,
    title: 'A note',
    account: ada,
    workspace,
    author: owner,
    draftedBy: null,
    withheld: false,
    restrictedTo: 'none',
    draftOf: 'none',
    ownerOfChat: 'none',
    universe: 'none',
    status: 'known',
    operation: null,
    digest: null,
    body: {text: 'A note', diagrams: [], published: null, files: []}
  }
  await w.journal.transact(() => ({changes: [{table: 'notes', id: note.id, value: note}]}), {flush: true})
  const channel = {device: 'mac', account: ada, workspace, local: true}
  const words = Buffer.from('plain words')
  const send = async (upload, file) => {
    const begun = await w.uploads.begin(channel, {
      upload,
      file,
      note: note.id,
      name: 'words.txt',
      mime: 'text/plain',
      size: words.length,
      raw: createHash('sha256').update(words).digest('hex'),
      pieces: 1
    })
    assert.equal(begun.ok, true)
    assert.equal((await w.uploads.piece(channel, {upload, index: 0, bytes: words})).ok, true)
  }
  await send('up-1', 'file-of-note')
  assert.equal((await w.uploads.finish(channel, {upload: 'up-1'})).ok, true)
  await send('up-2', 'file-of-upload')
  mkdirSync(w.dir('file-of-graph'), {recursive: true})
  writeFileSync(join(w.dir('file-of-graph'), '0'), 'sealed')

  const others = ['file-of-note', 'file-of-upload', 'file-of-graph']
  assert.deepEqual(await w.uploads.strays(), [])
  await w.restart()
  await w.clips.start()
  assert.deepEqual(
    others.map(file => existsSync(join(w.dir(file), '0'))),
    [true, true, true]
  )
  assert.deepEqual(
    others.map(file => existsSync(join(w.dir(file), 'clip'))),
    [false, false, false]
  )
})

test('drop of a file that a row names is refused', async t => {
  const w = world(t)
  const clip = (await w.file(ada, Buffer.from('still named'))).clip
  await assert.rejects(
    w.uploads.drop(clip.id),
    error => error.message === 'file_in_use' && error.code === 'file_in_use'
  )
  assert.equal(existsSync(join(w.dir(clip.id), '0')), true)
  assert.equal(existsSync(join(w.dir(clip.id), 'clip')), true)
  assert.equal((await w.clips.bytes(ada, clip.id, 0, 5)).bytes.toString(), 'still')
  // The ID of a file that stands is taken for a second put.
  await assert.rejects(
    w.uploads.put({file: clip.id, name: 'again.pdf', size: 1, read: () => [Buffer.from('x')]}),
    /key_reused/
  )

  assert.deepEqual(await w.clips.remove(ada, clip.id), {ok: true})
  assert.equal(existsSync(w.dir(clip.id)), false)
})

test('clear takes the clips of one account and keeps its days', async t => {
  const w = world(t)
  await w.clips.keep(ada, 30)
  await w.text(ada, 'one')
  const file = (await w.file(ada, Buffer.from('two'))).clip
  const other = (await w.text(ben, 'of ben')).clip
  const revision = w.clips.page(w.view, ada, {}).revision

  const appends = w.store.counts().appends
  assert.deepEqual(await w.clips.clear(ada), {ok: true})
  assert.equal(w.store.counts().appends, appends + 1)
  const page = w.clips.page(w.view, ada, {})
  assert.deepEqual([page.clips, page.total, page.days, page.revision], [[], 0, 30, revision + 1])
  assert.equal(w.view.row('clips', 'policy_' + ada).days, 30)
  assert.equal(existsSync(w.dir(file.id)), false)
  assert.deepEqual(idsOf(shown(w, ben)), [other.id])
  assert.deepEqual(await w.clips.keep(ada, 14), {ok: false, code: 'invalid_input'})
})

test('clipsAttach: one store for a host, found by clipsOf, swept each hour of the scripted clock, and no timer after close', async t => {
  const w = await notesWorld(t)
  const {host, clock} = w
  assert.equal(clipsOf(host), null)
  const attached = await clipsAttach({host, made: {}, clock, newId: w.newId})
  const store = clipsOf(host)
  assert.equal(typeof store.add, 'function')
  assert.equal(clipsOf(host), store)

  const account = host.inside.account
  await store.keep(account, 7)
  const {clip} = await store.add(account, {device: 'mac', echo: never, kind: 'text', text: 'for a week'})
  assert.equal(clip.workspace, host.inside.workspace)
  await clock.advance(7 * day - hour)
  assert.equal(host.view.row('clips', clip.id).id, clip.id)
  // Nobody calls sweep: the hour of the clock does.
  await clock.advance(hour)
  assert.equal(host.view.row('clips', clip.id), null)

  attached.close()
  assert.equal(clipsOf(host), null)
  const late = {...clip, id: 'late', createdAt: iso(clock.now())}
  await w.put({table: 'clips', id: late.id, value: late})
  await clock.advance(8 * day)
  assert.equal(host.view.row('clips', 'late').id, 'late')
})

test('the store of a host gives a new clip an ID in the form of a UUID', async t => {
  const w = await notesWorld(t)
  const attached = await clipsAttach({host: w.host, made: {}, clock: w.clock})
  t.after(() => attached.close())
  const {clip} = await clipsOf(w.host).add(w.host.inside.account, {device: 'mac', echo: never, kind: 'text', text: 'x'})
  assert.match(clip.id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
})
