// Contract 5.21, THE KEY IN A MOVE AND A BACKUP, and its changes to Contract 4F: real hosts, records, stores and
// bundles over temporary folders. A profile folder holds local-universe and secrets, and the host lies in its engine.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {inspect} from 'node:util'
import {startHost} from '../../hub/engine-host.js'
import {createPresence} from '../../hub/engine-press.js'
import {openRecord} from '../../hub/engine-record.js'
import {openStore} from '../../hub/engine-store.js'
import {accept, backup, offer, prepareMove, restore} from '../../hub/engine-transfer.js'
import {createUniverseCarry} from '../../hub/universe-carry.js'
import {localUniverse} from '../../hub/universe-local.js'
import {readBundle} from '../../hub/workspace-bundle.js'
import {derived, importWorkspace} from '../../hub/workspace-import.js'
import {newUniverse} from '../../web/universe-client.js'
import {importUniverseKey, openUniverseGraph, sealUniverseGraph} from '../../web/universe-crypto.js'
import {deviceKeys, recoveryKey, recoveryKeys} from '../../web/workspace-crypto.js'
import {clock, random} from '../support/clock.js'
import {portal as simulatedPortal} from '../support/portal.js'
import {tempFolder} from '../support/temp.js'

const account = '11111111-1111-4111-8111-111111111111',
  workspace = '22222222-2222-4222-8222-222222222222',
  program = 'program_1'
const DOCUMENT = derived('local-universe')
const KEY_LINE = 'the local Universe cannot be opened here: its key did not come'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const ORIGINALS = [uuid(701), uuid(702)]

// ---------------------------------------------------------------- a machine: its profile and its host
function machine(root, name) {
  const profile = join(root, name),
    dir = join(profile, 'engine'),
    stored = new Map()
  mkdirSync(dir, {recursive: true})
  const secrets = {
    get: async key => stored.get(key) ?? null,
    set: async (key, value) => void stored.set(key, value)
  }
  return {profile, dir, secrets, carry: createUniverseCarry({dir: profile})}
}

async function start(t, at, portal = null) {
  const host = await startHost({
    dir: at.dir,
    secrets: at.secrets,
    portal,
    fence: false,
    program,
    account,
    workspace,
    ports: {
      clock: clock({at: 1_800_000_000_000}),
      random: random('carry'),
      link: {},
      models: {},
      products: {
        item: () => null,
        precheck: () => ({ok: true}),
        read: () => ({ok: false, code: 'not_found'}),
        change: () => ({ok: false, code: 'not_found'}),
        readBack: () => null,
        find: () => null
      },
      web: {},
      catalogue: {machine: id => ({id, account}), routes: () => []},
      presence: createPresence()
    }
  })
  t.after(() => host.close())
  return host
}

// ---------------------------------------------------------------- the local Universe of a profile
// A graph with entries under a version of its own, and two originals, one longer than a piece.
async function graphIn(profile, {entries = 3, version = uuid(900), originals = true} = {}) {
  const local = await localUniverse(profile).connection()
  const key = await importUniverseKey(local.dataKey)
  const graph = {
    ...newUniverse(),
    entries: Array.from({length: entries}, (_, n) => ({id: uuid(n + 1), title: 'Entry ' + n, text: 'Synthetic.'}))
  }
  local.store.write({
    expected: local.store.read().row.version,
    version,
    ciphertext: await sealUniverseGraph(key, version, graph)
  })
  if (originals) {
    local.store.original('PUT', ORIGINALS[0], random('original one')(400_000))
    local.store.original('PUT', ORIGINALS[1], random('original two')(64))
  }
  return local
}

// What a person finds when the graph of a profile is opened with the key that its machine holds.
async function opened(profile) {
  const local = await localUniverse(profile).connection()
  const {scope, row} = local.store.read()
  const graph = await openUniverseGraph(await importUniverseKey(local.dataKey), row)
  return {
    scope,
    version: row.version,
    ciphertext: sha(row.ciphertext),
    entries: graph.entries.length,
    originals: ORIGINALS.map(id => sha(local.store.original('GET', id)))
  }
}

const graphFile = profile => readFileSync(join(profile, 'local-universe', 'graph.json'))
const fileNames = profile => readdirSync(join(profile, 'local-universe')).sort()
const names = () => [...ORIGINALS.map(id => id + '.box'), 'graph.json'].sort()

// Today's folder with this profile's local Universe, brought into the store of the host before its first start.
async function imported(root, at) {
  const today = join(root, 'today')
  mkdirSync(today)
  writeFileSync(join(today, 'luma.json'), JSON.stringify({notes: []}))
  cpSync(join(at.profile, 'local-universe'), join(today, 'local-universe'), {recursive: true})
  const made = await openRecord({dir: at.dir, secrets: at.secrets, program})
  const store = openStore({
    file: join(at.dir, 'engine.db'),
    key: made.secret('store'),
    id: made.storeId,
    machine: made.machine,
    program
  })
  await importWorkspace({
    from: today,
    machine: made.machine,
    account,
    workspace,
    store,
    folder: at.dir,
    key: made.keys.current(),
    transport: {publicKey: made.transportKey, privateKey: made.secret('transport')},
    scratch: join(root, 'scratch')
  })
}

const readBackup = async (dir, recovery) =>
  readBundle({dir, publicKey: recovery.publicKey, privateKey: await recoveryKey(recovery)})
const restored = (at, from, recovery, more = {}) =>
  restore({
    dir: at.dir,
    from,
    recovery,
    secrets: at.secrets,
    portal: null,
    fence: false,
    program,
    universe: at.carry,
    ...more
  })
const documentOf = bundle => {
  const row = bundle.rows().find(row => row.table === 'universes' && row.id === DOCUMENT)
  return row ? JSON.parse(row.text) : null
}

// Every file below a folder.
const filesBelow = dir =>
  readdirSync(dir, {recursive: true})
    .map(name => join(dir, String(name)))
    .filter(path => statSync(path).isFile())

// The key in clear, in base64 of both alphabets and in hex.
function keyForms(dataKey) {
  const key = Buffer.from(dataKey, 'base64url')
  assert.equal(key.length, 32)
  return [
    key,
    Buffer.from(key.toString('base64').replace(/=+$/, '')),
    Buffer.from(key.toString('base64url')),
    Buffer.from(key.toString('hex')),
    Buffer.from(key.toString('hex').toUpperCase())
  ]
}
const holds = (bytes, forms) => forms.some(form => bytes.includes(form))

// ---------------------------------------------------------------- the tests
test('move and accept to a blank folder: the graph opens there, with the version, the hash of the ciphertext, the number of entries and the hash of each original as before', async t => {
  const root = tempFolder(t)
  const portal = simulatedPortal({workspace})
  const source = machine(root, 'source'),
    to = machine(root, 'destination')
  const host = await start(t, source, portal)
  await graphIn(source.profile)
  const before = await opened(source.profile)
  assert.deepEqual([before.version, before.entries], [uuid(900), 3])

  const destination = await offer({dir: to.dir, secrets: to.secrets, program})
  const out = join(root, 'bundle')
  const moved = await prepareMove({host, destination, out, universe: source.carry})
  assert.deepEqual(moved.transfer.locked, [])
  assert.equal(existsSync(join(to.profile, 'local-universe')), false)
  assert.deepEqual(
    await accept({dir: to.dir, secrets: to.secrets, from: out, transfer: moved.transfer, portal, universe: to.carry}),
    {epoch: 2}
  )

  assert.deepEqual(await opened(to.profile), before)
  assert.deepEqual(fileNames(to.profile), names())
})

test('a backup with an envelope for the recovery key opens after a restore. One without names the graph in locked, keeps its files and makes no key', async t => {
  const root = tempFolder(t)
  const source = machine(root, 'source')
  await graphIn(source.profile)
  await imported(root, source)
  const host = await start(t, source)
  const before = await opened(source.profile)
  const recovery = await recoveryKeys()
  const withKey = join(root, 'with'),
    without = join(root, 'without')
  await backup({host, out: withKey, recipients: [recovery.publicKey], universe: source.carry})
  await backup({host, out: without, recipients: [recovery.publicKey]})

  const first = machine(root, 'first')
  const answer = await restored(first, withKey, recovery)
  assert.deepEqual(answer.locked, [])
  assert.equal(answer.lost.includes(KEY_LINE), false)
  assert.deepEqual(await opened(first.profile), before)

  const second = machine(root, 'second')
  const locked = await restored(second, without, recovery)
  assert.deepEqual(locked.locked, [DOCUMENT])
  assert.equal(locked.lost.includes(KEY_LINE), true)
  const {files} = documentOf(await readBackup(without, recovery)).body
  assert.deepEqual(files.map(file => file.name).sort(), names())
  for (const file of files) assert.equal(existsSync(join(second.dir, 'chunks', file.id, '0')), true, file.name)
  assert.deepEqual(readdirSync(second.profile), ['engine'])
})

test('the key is searched in clear, base64 and hex in every file of the bundle and in every error: not found', async t => {
  const root = tempFolder(t)
  const portal = simulatedPortal({workspace})
  const source = machine(root, 'source'),
    to = machine(root, 'destination'),
    taken = machine(root, 'taken')
  const host = await start(t, source, portal)
  const local = await graphIn(source.profile)
  const forms = keyForms(local.dataKey)
  // The search finds a key where one lies.
  assert.equal(holds(Buffer.from('x' + local.dataKey + 'x'), forms), true)

  const recovery = await recoveryKeys()
  const saved = join(root, 'backup'),
    out = join(root, 'move')
  await backup({host, out: saved, recipients: [recovery.publicKey], universe: source.carry})
  const destination = await offer({dir: to.dir, secrets: to.secrets, program})
  await prepareMove({host, destination, out, universe: source.carry})
  const files = [...filesBelow(saved), ...filesBelow(out)]
  assert.ok(files.length > 8)
  for (const file of files) assert.equal(holds(readFileSync(file), forms), false, file)

  // A profile that holds another graph takes none, from a restore and from unpack alone.
  await graphIn(taken.profile, {version: uuid(901)})
  const errors = []
  await restored(taken, saved, recovery).catch(error => errors.push(error))
  const keys = await deviceKeys()
  const pack = await source.carry.pack({workspace, recipients: [keys.publicKey]})
  await taken.carry.unpack({pack, workspace, ...keys}).catch(error => errors.push(error))
  const cut = {...pack, read: async () => Promise.reject(new Error('cut'))}
  await machine(root, 'cut')
    .carry.unpack({pack: cut, workspace, ...keys})
    .catch(error => errors.push(error))
  assert.deepEqual(
    errors.map(error => error.message),
    ['not_blank', 'not_blank', 'cut']
  )
  for (const error of errors)
    assert.equal(holds(Buffer.from(inspect(error, {depth: 9}) + JSON.stringify(error) + error.stack), forms), false)
  assert.equal(holds(Buffer.from(inspect(pack, {depth: 9})), forms), false)
})

test('an edit between the backup and an earlier import: the bundle has the present graph and not the imported one', async t => {
  const root = tempFolder(t)
  const source = machine(root, 'source')
  await graphIn(source.profile)
  await imported(root, source)
  const host = await start(t, source)
  const before = host.view.row('universes', DOCUMENT)
  const was = before.body.files.find(file => file.name === 'graph.json')
  assert.equal(was.raw, sha(graphFile(source.profile)))

  await graphIn(source.profile, {entries: 5, version: uuid(901), originals: false})
  const recovery = await recoveryKeys()
  await backup({host, out: join(root, 'backup'), recipients: [recovery.publicKey], universe: source.carry})

  const bundle = await readBackup(join(root, 'backup'), recovery)
  const {body} = documentOf(bundle)
  const now = body.files.find(file => file.name === 'graph.json')
  assert.deepEqual([body.version, now.raw, now.id], [uuid(901), sha(graphFile(source.profile)), was.id])
  assert.notEqual(now.raw, was.raw)
  assert.deepEqual(Buffer.from(await bundle.file(now.id)), graphFile(source.profile))
  // The row of the store is as the import left it.
  assert.deepEqual(host.view.row('universes', DOCUMENT), before)
})

test('a cut after each file of unpack goes on and ends the same', async t => {
  const root = tempFolder(t)
  const source = machine(root, 'source')
  await graphIn(source.profile)
  const before = await opened(source.profile)
  const keys = await deviceKeys()
  const pack = await source.carry.pack({workspace, recipients: [keys.publicKey]})
  assert.deepEqual(pack.files.map(file => file.name).sort(), names())

  for (const [n, file] of pack.files.entries()) {
    const to = machine(root, 'cut-' + n)
    // The run ends where it asks for the first piece of the next file.
    const next = pack.files[n + 1]?.id ?? null
    const cut = {
      ...pack,
      read: async (id, index) => (id === next ? Promise.reject(new Error('cut')) : pack.read(id, index))
    }
    const asked = {workspace, publicKey: keys.publicKey, privateKey: keys.privateKey}
    if (next) await assert.rejects(to.carry.unpack({pack: cut, ...asked}), {message: 'cut'})
    else assert.deepEqual(await to.carry.unpack({pack: cut, ...asked}), {ok: true})
    assert.deepEqual(await to.carry.unpack({pack, ...asked}), {ok: true}, file.name)
    assert.deepEqual(fileNames(to.profile), names())
    assert.deepEqual(await opened(to.profile), before)
  }
})

test('a row of a linked Universe, its entries and uprev texts are in no bundle', async t => {
  const root = tempFolder(t)
  const source = machine(root, 'source')
  const host = await start(t, source)
  const item = (kind, id, body, universe = 'none') => ({
    kind,
    id,
    revision: 1,
    title: 'Synthetic',
    account,
    workspace,
    author: {kind: 'owner', id: account, label: 'none'},
    draftedBy: null,
    withheld: false,
    restrictedTo: 'none',
    draftOf: 'none',
    ownerOfChat: 'none',
    universe,
    status: 'known',
    operation: null,
    digest: null,
    body
  })
  const text = id => ({
    id,
    author: {kind: 'system', id: 'system', label: 'none'},
    text: 'Before.',
    bytes: 7,
    sha: 'none'
  })
  const [own, linked, mine, theirs] = [uuid(11), uuid(12), uuid(21), uuid(22)]
  const rows = [
    ['universes', item('universe', own, {entries: [mine], origin: 'local'})],
    ['universes', item('universe-entry', mine, {text: 'Mine.'}, own)],
    ['universes', item('universe', linked, {entries: [theirs], origin: 'linked'})],
    ['universes', item('universe-entry', theirs, {text: 'Theirs.'}, linked)],
    ['texts', text(`uprev_${mine}_1`)],
    ['texts', text(`uprev_${theirs}_1`)]
  ]
  await host.parts.journal.transact(
    () => ({changes: rows.map(([table, value]) => ({table, id: value.id, value})), value: true}),
    {lane: 'owner', flush: true}
  )
  assert.equal(host.view.rows('universes').length, 4)

  const recovery = await recoveryKeys()
  await backup({host, out: join(root, 'backup'), recipients: [recovery.publicKey], universe: source.carry})
  const bundle = await readBackup(join(root, 'backup'), recovery)
  const carried = bundle
    .rows()
    .filter(row => ['universes', 'texts'].includes(row.table))
    .map(row => row.id)
  assert.deepEqual(carried.sort(), [own, mine, `uprev_${mine}_1`].sort())
  assert.deepEqual([bundle.inventory.counts.universes, bundle.inventory.counts.texts], [2, 1])
  for (const file of filesBelow(join(root, 'backup'))) assert.equal(readFileSync(file).includes('Theirs.'), false)
})

test('a graph that was made after the start of a host that imported nothing is in the bundle and opens at the new host, in local-universe of its profile', async t => {
  const root = tempFolder(t)
  const source = machine(root, 'source'),
    to = machine(root, 'destination')
  const host = await start(t, source)
  await graphIn(source.profile)
  const before = await opened(source.profile)
  const recovery = await recoveryKeys()
  await backup({host, out: join(root, 'backup'), recipients: [recovery.publicKey], universe: source.carry})

  // The store has no document row: the one of the bundle is made for it alone, in the form of the import.
  assert.equal(host.view.row('universes', DOCUMENT), null)
  const row = documentOf(await readBackup(join(root, 'backup'), recovery))
  assert.deepEqual(
    [row.kind, row.status, row.title, row.revision, row.body.scope, row.body.version],
    ['universe', 'locked', 'Local Universe', 1, before.scope, before.version]
  )
  assert.deepEqual(row.body.files.map(file => file.name).sort(), names())

  assert.deepEqual((await restored(to, join(root, 'backup'), recovery)).locked, [])
  assert.deepEqual(fileNames(to.profile), names())
  assert.deepEqual(await opened(to.profile), before)
})

test('lost names what was deleted after the backup in words', async t => {
  const root = tempFolder(t)
  const source = machine(root, 'source'),
    to = machine(root, 'destination')
  const host = await start(t, source)
  const recovery = await recoveryKeys()
  await backup({host, out: join(root, 'backup'), recipients: [recovery.publicKey]})
  const {lost} = await restored(to, join(root, 'backup'), recovery)
  const line = lost.find(text => text.includes('deleted'))
  assert.match(line, /after the backup/)
  assert.match(line, /clip/)
  assert.match(line, /lesson/)
  assert.equal(lost.includes(KEY_LINE), false)
})
