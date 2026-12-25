// Contract 6.1 and Contract 5.4: the import of a folder of before v1, straight into the new store. Every folder here
// is made up and holds nothing of a person.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import fsp, {lstat, mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {join} from 'node:path'
import test from 'node:test'
import * as automations from '../../hub/import-automations.js'
import * as chats from '../../hub/import-chats.js'
import * as notes from '../../hub/import-notes.js'
import * as universes from '../../hub/import-universes.js'
import * as workspaceImport from '../../hub/workspace-import.js'
import {chunkSize, importers, kept, readToday} from '../../hub/workspace-import.js'
import {random} from '../support/clock.js'
import {importProof, importStore} from '../support/import-proof.js'
import {tempFolder} from '../support/temp.js'

const data = {
  notes: [],
  profile: {aiProvider: 'openai', aiModel: 'm-1', intelligence: true},
  agentSettings: {enabled: true, provider: 'current'},
  chatRoute: null,
  workerPreferences: {},
  noteWriterPreference: null,
  featureRoutes: {custom: [], enabled: []},
  usage: {owner: {total: {calls: 2}, sessions: []}},
  laterKey: {of: 'a later version'}
}
const hashOf = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const NEW = ['text_choices', 'text_usage']

test('the four classes of 5a import to the same hash as before the two new ones, and the five keys and usage no longer read no_class', async t => {
  const dir = tempFolder(t)
  await writeFile(join(dir, 'luma.json'), JSON.stringify(data))
  const before = await readToday({dir, importers: [notes, chats, automations, universes]})
  const now = await readToday({dir})

  const old = got => [got.rows.filter(row => !NEW.includes(row.id)), got.files]
  assert.equal(hashOf(old(now)), hashOf(old(before)))
  assert.deepEqual(
    now.rows.filter(row => NEW.includes(row.id)).map(row => row.id),
    ['text_usage', 'text_choices']
  )
  const unclassed = got => got.unresolved.filter(row => row.code === 'no_class').map(row => row.place)
  assert.deepEqual(unclassed(before), [
    'agentSettings',
    'chatRoute',
    'workerPreferences',
    'noteWriterPreference',
    'featureRoutes',
    'usage',
    'laterKey'
  ])
  assert.deepEqual(unclassed(now), ['laterKey'])
})

// ---------------------------------------------------------------- a full profile of before v1
const idOf = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const bytesOf = random('workspace-import')
const recording = bytesOf(chunkSize * 2 + 700),
  picture = bytesOf(900),
  clipped = bytesOf(chunkSize + 10),
  graph = Buffer.from(JSON.stringify({version: idOf(77), ciphertext: bytesOf(3000).toString('base64')}))
const attached = (number, bytes, more) => ({
  id: idOf(number),
  name: 'file ' + number,
  kind: 'file',
  mime: 'application/octet-stream',
  size: bytes.length,
  fingerprint: sha(bytes),
  ...more
})
// One note has a file that is not in the folder: it is left behind and named.
const LOST = idOf(13)
const full = {
  notes: [
    {
      id: idOf(1),
      text: '# A made-up note\n\nWith a recording and a picture.',
      createdAt: '2026-11-01T10:00:00.000Z',
      attachments: [attached(11, recording, {kind: 'audio', mime: 'audio/mp4'}), attached(12, picture)]
    },
    {id: idOf(2), text: 'A second note', createdAt: '2026-11-02T10:00:00.000Z', pinned: true},
    {id: idOf(3), text: 'Its file is gone', createdAt: '2026-11-03T10:00:00.000Z', attachments: [attached(13, picture)]}
  ],
  memberNotes: {},
  notePreviews: [],
  retiredNotePreviews: [],
  sharedNoteIds: [],
  chatRuns: [],
  chatArchives: {},
  retiredTurns: [],
  goals: [],
  schedules: [],
  workflows: [],
  beamWorkflows: {},
  clips: [
    {
      id: idOf(21),
      name: 'file 21',
      text: 'file 21',
      from: 'device_phone',
      accountId: 'owner',
      kind: 'file',
      mime: 'application/pdf',
      size: clipped.length,
      fingerprint: sha(clipped),
      createdAt: '2026-11-05T10:00:00.000Z'
    },
    {id: idOf(22), from: 'mac', accountId: 'owner', kind: 'text', text: 'words', createdAt: '2026-11-06T10:00:00.000Z'}
  ],
  clipRetention: {owner: 0},
  clipRevisions: {owner: 2},
  usage: {owner: {total: {calls: 2}, sessions: []}},
  agentSettings: {enabled: true, provider: 'current'},
  chatRoute: null,
  workerPreferences: {},
  noteWriterPreference: null,
  featureRoutes: {custom: [], enabled: []},
  // What stays in luma.json.
  accounts: [{id: 'owner'}],
  devices: [{id: 'device_phone', clipSync: true}],
  assistAccounts: [],
  shares: [],
  destinations: [],
  cloud: {localWork: {noteIds: []}},
  timers: [],
  profile: {name: 'A made-up name', aiProvider: 'openai', aiModel: 'm-1', intelligence: true},
  pool: null,
  network: null,
  webOrigin: null,
  agentConnectors: [],
  noteWriter: null,
  beams: [],
  beamDefault: null,
  screenLink: null,
  screenLinkTrust: [],
  terminalLink: null,
  ownLink: null,
  linkAttempts: [],
  jobs: [{id: idOf(31), action: 'made-up', status: 'done'}],
  v1: {workspace: idOf(41), account: idOf(42), state: 'imported', folder: 'before-v1-2026-12-25'},
  // What a later version of before v1 added: no class knows it.
  laterKey: {of: 'a later version'}
}
// Every file of the profile, by its place. Those of the first list belong to a class or stay, the others are listed.
const known = {
  'attachments/notes/': [idOf(11), recording, idOf(12), picture],
  'attachments/': [idOf(21), clipped],
  'local-universe/': ['graph.json', graph],
  'agent-workspaces/': [],
  'web-workspaces/': [],
  'secrets/': ['ai-openai', 'made-up', 'universe-device', 'made-up', 'local-universe-key', 'made-up'],
  '': [
    ...['hub.key', 'hub.pem', 'mac-link.json', '.recording-local', 'coordinator-move.json', '.move-source'],
    'universe-system-guidance.txt'
  ].flatMap(name => [name, 'made-up']),
  '.launcher/': [idOf(51) + '.open', ''],
  '.launcher-v1/': [idOf(52) + '.open', ''],
  'before-v1-2026-12-25/': ['keys.json', '{}'],
  'before-v1-2026-12-25/attachments/notes/': [idOf(11), recording],
  'engine.part/': ['engine.db', 'made-up'],
  'engine-aside-2026-12-25/': ['engine.db', 'made-up'],
  'engine/': ['engine.db', 'made-up']
}
const later = {'secrets/': ['later-secret', 'made-up'], '': ['later.txt', 'made-up'], 'later-folder/': ['a', 'made-up']}

async function profile(t, luma = full) {
  const root = tempFolder(t),
    from = join(root, 'today')
  for (const [below, list] of [...Object.entries(known), ...Object.entries(later)]) {
    await mkdir(join(from, below), {recursive: true})
    for (let at = 0; at < list.length; at += 2) await writeFile(join(from, below, list[at]), list[at + 1])
  }
  await writeFile(join(from, 'luma.json'), JSON.stringify(luma))
  return {root, from, folder: join(root, 'engine')}
}

// Every file below a folder: its place, size, hash and time.
async function tree(dir, below = '') {
  const found = {}
  for (const entry of await readdir(join(dir, below), {withFileTypes: true})) {
    const place = below ? below + '/' + entry.name : entry.name
    if (entry.isDirectory()) Object.assign(found, await tree(dir, place))
    else {
      const bytes = await readFile(join(dir, place))
      found[place] = [bytes.length, sha(bytes), (await lstat(join(dir, place))).mtimeMs]
    }
  }
  return found
}

// The scripted file system: every call that can make, change or take away a file is noted and then done.
function scripted(t) {
  const calls = []
  const paths = ['mkdir', 'writeFile', 'appendFile', 'rm', 'rmdir', 'unlink', 'truncate', 'utimes', 'chmod']
  const pairs = ['rename', 'copyFile', 'cp', 'link', 'symlink']
  for (const op of [...paths, ...pairs, 'open']) {
    const real = fsp[op]
    t.mock.method(fsp, op, (...args) => {
      if (op !== 'open' || (args[1] ?? 'r') !== 'r')
        calls.push({op, path: String(args[0]), to: pairs.includes(op) ? String(args[1]) : null})
      return real.apply(fsp, args)
    })
  }
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  return calls
}
const carried = source => source.files.filter(file => !file.file.startsWith('unresolved_'))
// One byte of a sealed piece is changed once the pieces are written.
const changePiece = (folder, file, index) => name => {
  if (name !== 'import.pieces') return
  const path = join(folder, 'chunks', file, String(index)),
    bytes = readFileSync(path)
  bytes[bytes.length - 1] ^= 1
  writeFileSync(path, bytes)
}

test('a full made-up profile: every key and every folder is imported, kept or listed, and jobs are kept', async t => {
  const {from, folder} = await profile(t)
  const got = await importProof(t, {from, folder})

  // The profile is full: it has every key and folder that a class names and every key that stays.
  const classed = importers.flatMap(importer => importer.keys)
  assert.deepEqual(
    [...classed, ...Object.keys(kept.keys)].filter(key => !Object.hasOwn(full, key)),
    []
  )
  for (const place of importers.flatMap(importer => importer.folders)) assert.ok(existsSync(join(from, place)), place)

  const listed = got.unresolved.filter(row => row.code === 'no_class')
  assert.deepEqual(
    Object.keys(full).filter(key => !classed.includes(key) && !Object.hasOwn(kept.keys, key)),
    ['laterKey']
  )
  assert.deepEqual(listed, [
    ...['laterKey', 'later-folder', 'later.txt', 'secrets/later-secret'].map(place => ({
      table: 'luma',
      id: null,
      place,
      code: 'no_class'
    }))
  ])
  // What a class could not take in is left behind, with its class.
  assert.deepEqual(
    got.unresolved.filter(row => row.code !== 'no_class'),
    [{table: 'media', id: LOST, place: 'luma.json/notes/2', code: 'not_found'}]
  )
  assert.deepEqual(got.left, [{class: 'notes', id: LOST, place: 'luma.json/notes/2', code: 'not_found'}])

  assert.equal(kept.keys.jobs, 'jobs')
  assert.equal(
    got.unresolved.some(row => row.place === 'jobs'),
    false
  )
  assert.deepEqual(JSON.parse(await readFile(join(from, 'luma.json'), 'utf8')).jobs, full.jobs)
  // The way into today's form is gone.
  assert.equal('writeToday' in workspaceImport, false)
})

test('each class has the same count, IDs, revisions and hashes in the store as in the folder, and one changed byte gives import_differs with its place', async t => {
  const {root, from, folder} = await profile(t)
  const got = await importProof(t, {from, folder})
  assert.deepEqual(got.places, [])
  const tally = {}
  for (const row of got.source.rows) tally[row.table] = (tally[row.table] ?? 0) + 1
  assert.deepEqual(got.counts, tally)
  for (const name of ['notes', 'clips', 'universes', 'usage', 'providers']) assert.ok(got.classes[name] > 0, name)
  assert.deepEqual(got.files.map(file => file.pieces).sort(), [1, 1, 2, 3])

  // One byte of the second piece of the recording.
  const second = join(root, 'second')
  await assert.rejects(importProof(t, {from, folder: second, onStep: changePiece(second, idOf(11), 1)}), {
    message: 'import_differs',
    places: [
      [idOf(11), 1],
      [idOf(11), null]
    ]
  })

  // One byte of a row, as the store gives it back.
  const third = join(root, 'third'),
    store = importStore(third)
  const snapshot = async () => {
    const {items, ...rest} = await store.snapshot()
    const changed = items.map(row =>
      row.table === 'notes' && row.id === idOf(2) ? {...row, text: row.text + ' '} : row
    )
    return {...rest, items: changed}
  }
  await assert.rejects(importProof(t, {from, folder: third, store: {...store, snapshot}}), {
    message: 'import_differs',
    places: [['notes', idOf(2)]]
  })
})

test('no bundle and no second copy of a file is written, counted by a scripted file system', async t => {
  const {root, from, folder} = await profile(t)
  const calls = scripted(t)
  const got = await importProof(t, {from, folder})
  const files = carried(got.source),
    pieces = files.flatMap(({file, pieces}) => Array.from({length: pieces}, (_, index) => `chunks/${file}/${index}`))

  // Each piece is opened for writing once, under its own name, and renamed once. Nothing else is written.
  const opened = calls.filter(call => call.op === 'open').map(call => call.path)
  assert.deepEqual(opened.sort(), pieces.map(piece => join(folder, piece) + '.part').sort())
  assert.deepEqual(
    calls.filter(call => call.op === 'rename').map(call => [call.path, call.to]),
    pieces.map(piece => [join(folder, piece) + '.part', join(folder, piece)])
  )
  assert.deepEqual([...new Set(calls.map(call => call.op))].sort(), ['mkdir', 'open', 'rename'])
  assert.deepEqual(
    calls.filter(call => !call.path.startsWith(folder) || call.path.includes('bundle')),
    []
  )

  // What stands beside the source afterwards: the store and one sealed piece for each piece of a file.
  const stands = await tree(root)
  const outside = Object.keys(stands).filter(
    place => !place.startsWith('today/') && !place.startsWith('engine/engine.db')
  )
  assert.deepEqual(outside.sort(), pieces.map(piece => 'engine/' + piece).sort())
  const sealed = outside.reduce((sum, place) => sum + stands[place][0], 0)
  // Four bytes of the key version, twelve of the nonce and sixteen of the tag stand around each piece.
  assert.equal(sealed, files.reduce((sum, file) => sum + file.size, 0) + 32 * pieces.length)
})

test('a second reading of a folder names neither the folder of before nor engine.part', async t => {
  const {from, folder} = await profile(t)
  await importProof(t, {from, folder})
  const places = (await readToday({dir: from})).unresolved.map(row => row.place)
  for (const name of ['before-v1', 'engine', '.launcher', 'v1', 'jobs', 'coordinator-move.json'])
    assert.deepEqual(
      places.filter(place => place === name || place.startsWith(name)),
      [],
      name
    )
  assert.deepEqual(places, ['luma.json/notes/2', 'laterKey', 'later-folder', 'later.txt', 'secrets/later-secret'])
})

test('the importer writes nothing into the folder that it reads', async t => {
  const {from, folder} = await profile(t)
  const before = await tree(from),
    calls = scripted(t)
  await importProof(t, {from, folder})
  assert.deepEqual(
    calls.filter(call => call.path.startsWith(from) || call.to?.startsWith(from)),
    []
  )
  assert.deepEqual(await tree(from), before)

  // Nor where it fails.
  const second = join(from, '..', 'second')
  await assert.rejects(importProof(t, {from, folder: second, onStep: changePiece(second, idOf(11), 0)}), {
    message: 'import_differs'
  })
  assert.deepEqual(await tree(from), before)
})

test('an import that fails removes only what it made', async t => {
  const {root, from, folder} = await profile(t)
  // The folder holds a record and a piece of somebody else already.
  await mkdir(join(folder, 'chunks', 'stays'), {recursive: true})
  await writeFile(join(folder, 'host.json'), 'made-up')
  await writeFile(join(folder, 'chunks', 'stays', '0'), 'made-up')
  const before = await tree(folder)
  await assert.rejects(importProof(t, {from, folder, onStep: changePiece(folder, idOf(21), 0)}), {
    message: 'import_differs'
  })
  assert.deepEqual(await tree(folder), before)

  // A folder that the import made is gone whole, and nothing else is.
  const second = join(root, 'second')
  await assert.rejects(importProof(t, {from, folder: second, onStep: changePiece(second, idOf(21), 0)}), {
    message: 'import_differs'
  })
  assert.equal(existsSync(second), false)
  assert.deepEqual(
    Object.keys(await tree(root))
      .filter(place => !place.startsWith('today/'))
      .sort(),
    Object.keys(before)
      .map(place => 'engine/' + place)
      .sort()
  )
})
