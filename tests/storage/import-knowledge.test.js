// Contracts 5.4 and 5.22 for the local Universe and the clipboard on the way in. The folder is made up and holds
// nothing of a person. Both classes come in and never go out.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import test from 'node:test'
import {createClipStore} from '../../hub/clip-store.js'
import {openJournal} from '../../hub/engine-journal.js'
import * as clips from '../../hub/import-clips.js'
import * as notes from '../../hub/import-notes.js'
import * as universes from '../../hub/import-universes.js'
import {proveMigration} from '../../hub/migration-proof.js'
import {chunkSize, kept, readToday} from '../../hub/workspace-import.js'
import {clock as scripted, random} from '../support/clock.js'
import {createStore} from '../support/store.js'
import {tempFolder} from '../support/temp.js'

const idOf = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const bytesOf = random('import-knowledge')
const owner = idOf(901),
  workspace = idOf(902),
  ben = 'account_ben',
  cy = 'account_cy'

// The clips of today, newest first. The owner keeps clips without an end, Ben for 7 days and Cy for the 90 of no choice.
const image = bytesOf(chunkSize + 1000),
  report = bytesOf(2000),
  old = bytesOf(300)
const fileClip = (id, bytes, more) => ({
  id,
  name: 'file ' + id.slice(-2),
  text: 'file ' + id.slice(-2),
  from: 'device_phone',
  accountId: 'owner',
  kind: 'file',
  mime: 'application/pdf',
  size: bytes.length,
  fingerprint: sha(bytes),
  createdAt: '2026-11-05T10:00:00.000Z',
  ...more
})
const textClip = (id, text, createdAt, more) => ({
  id,
  from: 'mac',
  accountId: 'owner',
  kind: 'text',
  text,
  createdAt,
  ...more
})
const live = [
  textClip(idOf(1), 'newest words', '2026-11-06T10:00:00.000Z'),
  fileClip(idOf(2), image, {kind: 'image', mime: 'image/png', name: 'Image 1790000000.png'}),
  textClip(idOf(4), 'older words', '2026-11-04T10:00:00.000Z', {from: 'device_tablet'}),
  fileClip(idOf(5), report, {createdAt: '2026-11-03T10:00:00.000Z'})
]
const missing = fileClip(idOf(3), report, {createdAt: '2026-11-04T12:00:00.000Z'})
const ended = [
  fileClip(idOf(6), old, {accountId: ben, createdAt: '2001-01-01T00:00:00.000Z'}),
  textClip(idOf(7), 'ended words', '2001-01-02T00:00:00.000Z', {accountId: cy})
]
const data = {
  accounts: [{id: 'owner'}, {id: ben}, {id: cy}],
  devices: [{id: 'device_phone', clipSync: true}],
  clips: [live[0], live[1], missing, live[2], live[3], ...ended],
  clipRetention: {owner: 0, [ben]: 7},
  clipRevisions: {owner: 7, [ben]: 3, [cy]: 2}
}

// The sealed graph and its originals, as ciphertext that nobody here can open.
const version = idOf(77)
const graph = Buffer.from(JSON.stringify({version, ciphertext: bytesOf(chunkSize + 500).toString('base64')}))
const originals = {[idOf(81) + '.box']: bytesOf(5000), [idOf(82) + '.box']: bytesOf(chunkSize * 2)}
const sealed = {'graph.json': graph, ...originals}

async function folder(t, luma = data) {
  const dir = tempFolder(t)
  await writeFile(join(dir, 'luma.json'), JSON.stringify(luma))
  await mkdir(join(dir, 'attachments', 'notes'), {recursive: true})
  for (const [id, bytes] of [
    [idOf(2), image],
    [idOf(5), report],
    [idOf(6), old]
  ])
    await writeFile(join(dir, 'attachments', id), bytes)
  await mkdir(join(dir, 'local-universe'))
  for (const [name, bytes] of Object.entries(sealed)) await writeFile(join(dir, 'local-universe', name), bytes)
  await mkdir(join(dir, 'secrets'))
  await writeFile(join(dir, 'secrets', 'local-universe-key'), 'made-up')
  await writeFile(join(dir, 'secrets', 'universe-device'), 'made-up')
  await writeFile(join(dir, 'universe-system-guidance.txt'), 'made-up guidance')
  return dir
}
const read = (dir, importers) => readToday({dir, account: owner, workspace, importers})
const parsed = got => got.rows.map(row => JSON.parse(row.text))
const whole = async file => {
  const pieces = []
  for (let index = 0; index < file.pieces; index++) pieces.push(await file.read(index))
  return Buffer.concat(pieces)
}
const named = got => got.unresolved.map(({table, id, place, code}) => [table, id, place, code])

test('proveMigration over both importers is ok in proofs 1 and 4', async t => {
  const dir = await folder(t)
  const got = await proveMigration({
    importers: [universes, clips],
    from: dir,
    scratch: join(tempFolder(t), 'scratch'),
    // Neither class goes back, so no code of another version loads the folders of the proof.
    today: async () => ({prune: async () => {}})
  })
  const proof = name => got.proofs.find(each => each.name === name)
  assert.deepEqual(proof('read-back'), {name: 'read-back', ok: true, places: []})
  assert.deepEqual(proof('unresolved'), {name: 'unresolved', ok: true, places: []})
  // Four clips and three choices of days, and the one row of the sealed document.
  assert.deepEqual(got.counts, {universes: 1, clips: 7})
  const none = of => ({class: of, table: null, id: null, what: 'no_way_back'})
  for (const name of ['way-back', 'after-writes'])
    assert.deepEqual(proof(name).places, [none('universes'), none('clips')])
  assert.equal(universes.write ?? universes.change ?? clips.write ?? clips.change, null)
})

test('the sealed graph and each original have the same bytes, version, number of entries and hash there', async t => {
  const dir = await folder(t)
  const got = await read(dir, [universes, clips])
  const documents = parsed(got).filter(each => each.kind === 'universe')
  const [row] = documents
  assert.equal(documents.length, 1)
  assert.equal(row.status, 'locked')
  assert.equal(
    got.unresolved.some(entry => entry.code === 'no_class'),
    false
  )
  assert.equal(row.body.files.length, Object.keys(sealed).length)
  for (const [name, bytes] of Object.entries(sealed)) {
    const listed = row.body.files.find(file => file.name === name)
    const carried = got.files.find(file => file.file === listed.id)
    assert.deepEqual(await whole(carried), bytes)
    assert.deepEqual(
      [listed.size, listed.raw, listed.pieces, carried.raw],
      [bytes.length, sha(bytes), Math.ceil(bytes.length / chunkSize), sha(bytes)]
    )
  }
  const carriedGraph = got.files.find(file => file.file === row.body.files.find(each => each.name === 'graph.json').id)
  assert.equal(JSON.parse(String(await whole(carriedGraph))).version, version)
  // The folder is only read.
  assert.deepEqual((await readdir(join(dir, 'local-universe'))).sort(), Object.keys(sealed).sort())
  assert.deepEqual(await readFile(join(dir, 'local-universe', 'graph.json')), graph)
})

test('clips keep ID, order, device, days, revision of the account and the hash of each file', async t => {
  const got = await read(await folder(t), [clips])
  const rows = parsed(got)
  const brought = rows.filter(row => row.form === 'clip')
  assert.deepEqual(
    brought.map(row => [row.id, row.account, row.device, row.kind, row.text, row.name, row.createdAt]),
    live.map(clip => [
      clip.id,
      owner,
      clip.from,
      clip.kind,
      clip.kind === 'text' ? clip.text : null,
      clip.kind === 'text' ? null : clip.name,
      clip.createdAt
    ])
  )
  for (const [clip, bytes] of [
    [live[1], image],
    [live[3], report]
  ]) {
    const row = brought.find(each => each.id === clip.id)
    assert.deepEqual(row.file, {
      id: clip.id,
      name: clip.name,
      size: bytes.length,
      raw: sha(bytes),
      pieces: Math.ceil(bytes.length / chunkSize)
    })
    assert.deepEqual([row.mime, row.size, row.fingerprint], [clip.mime, clip.size, clip.fingerprint])
    assert.deepEqual(await whole(got.files.find(file => file.file === clip.id)), bytes)
  }
  assert.deepEqual(
    rows.filter(row => row.form === 'policy'),
    [
      {form: 'policy', id: 'policy_' + owner, revision: 7, account: owner, workspace, days: 0},
      {form: 'policy', id: 'policy_' + ben, revision: 3, account: ben, workspace, days: 7},
      {form: 'policy', id: 'policy_' + cy, revision: 2, account: cy, workspace, days: 90}
    ]
  )

  // The store of clips takes the rows as they are and shows them in today's order.
  const time = scripted({at: Temporal.Instant.from('2026-12-01T00:00:00Z').epochMilliseconds})
  const journal = openJournal({store: createStore({clock: time}), clock: time, moves: {}, versions: [1]})
  t.after(() => journal.close())
  await journal.transact(() => ({changes: rows.map(value => ({table: 'clips', id: value.id, value}))}), {flush: true})
  const store = createClipStore({journal, uploads: null, clock: time, workspace, newId: prefix => prefix + 'new'})
  const page = store.page(journal.view, owner, {})
  assert.deepEqual(
    page.clips.map(clip => clip.id),
    live.map(clip => clip.id)
  )
  assert.equal(page.days, 0)
})

test('a clip that ended is not brought in', async t => {
  const got = await read(await folder(t), [clips])
  const ids = ended.map(clip => clip.id)
  assert.deepEqual(
    parsed(got).filter(row => ids.includes(row.id)),
    []
  )
  // Its file is on disk and is not carried, and neither are its words.
  assert.equal(
    got.files.some(file => ids.includes(file.file)),
    false
  )
  assert.deepEqual(
    got.files.map(file => file.file),
    [idOf(2), idOf(5), 'unresolved_0']
  )
  assert.deepEqual(
    named(got).filter(entry => ids.includes(entry[1])),
    [
      ['clips', idOf(6), 'luma.json/clips/5', 'deleted'],
      ['clips', idOf(7), 'luma.json/clips/6', 'deleted']
    ]
  )
})

test('a clip whose file is missing stands in unresolved with its ID, and the others go on', async t => {
  const got = await read(await folder(t), [clips])
  assert.deepEqual(named(got)[0], ['clips', missing.id, 'luma.json/clips/2', 'not_found'])
  assert.deepEqual(
    parsed(got)
      .filter(row => row.form === 'clip')
      .map(row => row.id),
    live.map(clip => clip.id)
  )
})

test('attachments and attachments/notes stand beside each other, and a second importer for one of them is class_taken', async t => {
  const dir = await folder(t, {...data, notes: []})
  await writeFile(join(dir, 'attachments', 'notes', idOf(50)), bytesOf(100))
  const got = await read(dir, [notes, clips, universes])
  assert.deepEqual(
    got.unresolved.filter(entry => entry.code === 'no_class'),
    []
  )
  // The file of the notes is not a clip's.
  assert.deepEqual(
    got.files.map(file => file.file).filter(file => !file.startsWith('unresolved_')).length,
    2 + Object.keys(sealed).length
  )
  const twin = of => ({...of, name: of.name + '-again', keys: []})
  await assert.rejects(read(dir, [notes, clips, twin(clips)]), {message: 'class_taken'})
  await assert.rejects(read(dir, [notes, clips, twin(notes)]), {message: 'class_taken'})
})

test('the folder of the local Universe, the guidance file and the Universe files of secrets are named in kept', async t => {
  for (const place of [
    'local-universe',
    'universe-system-guidance.txt',
    'secrets/universe-*',
    'secrets/local-universe-*'
  ])
    assert.equal(typeof kept.places[place], 'string')
  // Without an importer for it nothing of a Universe is reported as lost.
  const got = await read(await folder(t), [clips])
  assert.deepEqual(
    got.unresolved.filter(entry => entry.code === 'no_class'),
    []
  )
})
