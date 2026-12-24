// Contract 6.6, BACKUP: the entries of the Storage page over a real host in a temporary folder, and a backup that is
// opened on an empty one. The day's backup takes its time from the scripted clock.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {createBackups, openBackup} from '../../hub/backup-doors.js'
import {actor} from '../../hub/engine-contract.js'
import {startHost} from '../../hub/engine-host.js'
import {createPresence} from '../../hub/engine-press.js'
import {openRecord} from '../../hub/engine-record.js'
import {openStore} from '../../hub/engine-store.js'
import {createUniverseCarry} from '../../hub/universe-carry.js'
import {localUniverse} from '../../hub/universe-local.js'
import {derived} from '../../hub/workspace-import.js'
import {newUniverse} from '../../web/universe-client.js'
import {importUniverseKey, openUniverseGraph, sealUniverseGraph} from '../../web/universe-crypto.js'
import {recoveryKeys} from '../../web/workspace-crypto.js'
import {clock, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const account = '11111111-1111-4111-8111-111111111111',
  workspace = '22222222-2222-4222-8222-222222222222',
  program = 'program_1'
const START = 1_900_000_000_000,
  DAY = 86_400_000
const DOCUMENT = derived('local-universe')
const VERSION = '00000000-0000-4000-8000-000000000900'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

// A machine: its profile, and its host in the folder engine.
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

async function start(t, at) {
  const host = await startHost({
    dir: at.dir,
    secrets: at.secrets,
    portal: null,
    fence: false,
    program,
    account,
    workspace,
    ports: {
      clock: clock({at: START}),
      random: random('backup'),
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

// The door's part: the channel of the app, the stamp, and for a choice the one append in the owner's lane.
async function call(host, {doors}, name, input = {}, via = 'app') {
  const channel = {
    via: 'app',
    account: {id: account, standing: 'owner'},
    constellation: 'constellation_1',
    workspace,
    machine: host.machine,
    deviceClass: 'hub',
    shares: 0,
    label: null,
    handle: null,
    capability: null,
    peer: null,
    insideRun: null,
    proof: null
  }
  const who = host.stamp(channel)
  assert.equal(who.ok, true)
  const ran = await doors[name].run({
    view: host.view,
    host,
    channel: {...channel, via},
    requester: who.requester,
    input
  })
  if (doors[name].through !== 'setting') return ran
  const head = {
    epoch: host.epoch(),
    workspace,
    account,
    run: null,
    step: null,
    operation: null,
    requester: actor(who.requester)
  }
  return host.parts.journal.transact(
    view => {
      const found = ran.write(view)
      return {entries: found.entries.map(entry => ({...entry, ...head})), changes: found.changes, value: found.value}
    },
    {flush: true, lane: 'owner'}
  )
}

const filesBelow = dir =>
  readdirSync(dir, {recursive: true})
    .map(name => join(dir, String(name)))
    .filter(path => statSync(path).isFile())

// The local Universe of a profile, with one original.
async function graphIn(profile) {
  const local = await localUniverse(profile).connection()
  const key = await importUniverseKey(local.dataKey)
  const graph = {...newUniverse(), entries: [{id: VERSION.replace('900', '001'), title: 'Entry', text: 'Synthetic.'}]}
  local.store.write({
    expected: local.store.read().row.version,
    version: VERSION,
    ciphertext: await sealUniverseGraph(key, VERSION, graph)
  })
}
async function opened(profile) {
  const local = await localUniverse(profile).connection()
  const {scope, row} = local.store.read()
  const graph = await openUniverseGraph(await importUniverseKey(local.dataKey), row)
  return {scope, version: row.version, ciphertext: sha(row.ciphertext), entries: graph.entries.length}
}

// Each row of a store by table, ID and the hash of its text.
const hashes = items => items.map(({table, id, text}) => [table, id, sha(text)].join(' ')).sort()

test('off until the owner switches it on, and the recovery key is shown once and stands in no file of Luma', async t => {
  const root = tempFolder(t)
  const at = machine(root, 'source'),
    folder = join(root, 'drive')
  mkdirSync(folder)
  const host = await start(t, at)
  const backups = createBackups({host, clock: clock({at: START}), keyIn: 'keychain'})
  t.after(() => backups.close())

  assert.deepEqual(await call(host, backups, 'backup.state'), {
    on: false,
    folder: null,
    last: null,
    keyIn: 'keychain',
    fault: null
  })
  await backups.start()
  assert.deepEqual(readdirSync(folder), [])

  // Only the owner in the app.
  await assert.rejects(call(host, backups, 'backup.choose', {folder}, 'portal'), {code: 'not_owner'})

  const chosen = await call(host, backups, 'backup.choose', {folder})
  assert.match(chosen.key, /^[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(chosen.state, {on: true, folder: 'drive', last: null, keyIn: 'keychain', fault: null})
  // No second answer holds it.
  assert.equal((await call(host, backups, 'backup.choose', {folder})).key, null)

  const made = await call(host, backups, 'backup.now')
  assert.equal(made.ok, true)
  const state = await call(host, backups, 'backup.state')
  assert.deepEqual(state.last, {at: made.at, checked: null})
  assert.equal(JSON.stringify(state).includes(chosen.key), false)
  for (const file of filesBelow(root)) assert.equal(readFileSync(file).includes(chosen.key), false, file)

  // The key that the owner kept opens the backup as a check, and another one does not.
  const other = await recoveryKeys()
  assert.equal((await call(host, backups, 'backup.check', {secret: other.secret})).code, 'key_refused')
  const checked = await call(host, backups, 'backup.check', {secret: chosen.key})
  assert.equal(checked.ok, true)
  assert.equal(typeof checked.state.last.checked, 'number')

  assert.equal((await call(host, backups, 'backup.off')).state.on, false)
})

test('a backup opens on an empty folder with the same IDs and hashes, the local Universe with its key among them', async t => {
  const root = tempFolder(t)
  const source = machine(root, 'source'),
    to = machine(root, 'destination'),
    refused = machine(root, 'refused'),
    folder = join(root, 'drive')
  mkdirSync(folder)
  await graphIn(source.profile)
  const before = await opened(source.profile)
  const host = await start(t, source)
  const backups = createBackups({host, clock: clock({at: START}), carry: source.carry})
  const {key} = await call(host, backups, 'backup.choose', {folder})
  assert.equal((await call(host, backups, 'backup.now')).ok, true)
  const rows = hashes(host.inside.store.snapshot().items)

  // Another key opens nothing and writes nothing.
  const other = await recoveryKeys()
  await assert.rejects(
    openBackup({dir: refused.dir, from: folder, secret: other.secret, secrets: refused.secrets, program}),
    {code: 'key_refused'}
  )
  assert.deepEqual(readdirSync(refused.dir), [])

  const answer = await openBackup({
    dir: to.dir,
    from: folder,
    secret: key,
    secrets: to.secrets,
    program,
    carry: to.carry
  })
  assert.deepEqual(answer.locked, [])
  assert.ok(answer.lost.some(line => line.startsWith('device pairings')))
  assert.deepEqual(await opened(to.profile), before)

  const record = await openRecord({dir: to.dir, secrets: to.secrets})
  const store = openStore({
    file: join(to.dir, 'engine.db'),
    key: record.secret('store'),
    id: record.storeId,
    machine: record.machine,
    program
  })
  await store.open()
  const found = store.snapshot().items
  store.close()
  // The document of the local Universe is a row of the bundle alone, where the store had none.
  assert.deepEqual(hashes(found.filter(item => item.id !== DOCUMENT)), rows)
  assert.notEqual(record.machine, host.machine)
})

test('a day that was missed makes one backup, not several, and only the files Luma itself made there are removed', async t => {
  const root = tempFolder(t)
  const at = machine(root, 'source'),
    folder = join(root, 'drive')
  mkdirSync(folder)
  const host = await start(t, at)
  const time = clock({at: START})
  const backups = createBackups({host, clock: time})
  t.after(() => backups.close())
  await call(host, backups, 'backup.choose', {folder})

  // What is not Luma's own: a file, and a folder with the name of a backup that this host did not make.
  const foreign = join(folder, 'luma-backup-20200101-000000')
  mkdirSync(foreign)
  writeFileSync(join(foreign, 'head.json'), JSON.stringify({purpose: 'backup', bundle: 'another'}))
  writeFileSync(join(folder, 'photo.jpg'), 'mine')

  await backups.tick()
  const mine = () => host.inside.record.backups.length
  assert.equal(mine(), 1)
  // Three days in which the computer slept, then two looks.
  await time.advance(3 * DAY)
  await backups.tick()
  await backups.tick()
  assert.equal(mine(), 2)
  for (let day = 0; day < 8; day++) {
    await time.advance(DAY)
    await backups.tick()
  }

  assert.equal(mine(), 7)
  const names = readdirSync(folder).sort()
  assert.equal(names.length, 9)
  assert.equal(existsSync(join(foreign, 'head.json')), true)
  assert.equal(readFileSync(join(folder, 'photo.jpg'), 'utf8'), 'mine')
})

test('a full or missing folder is named and stops nothing else', async t => {
  const root = tempFolder(t)
  const at = machine(root, 'source'),
    folder = join(root, 'drive')
  mkdirSync(folder)
  const host = await start(t, at)
  const backups = createBackups({host, clock: clock({at: START})})
  await call(host, backups, 'backup.choose', {folder})
  rmSync(folder, {recursive: true})

  const failed = await call(host, backups, 'backup.now')
  assert.deepEqual([failed.ok, failed.code, failed.state.fault], [false, 'folder_missing', 'folder_missing'])
  // The host answers and writes as before.
  assert.equal((await call(host, backups, 'backup.off')).state.on, false)

  mkdirSync(folder)
  const made = await call(host, backups, 'backup.now')
  assert.deepEqual([made.ok, made.state.fault], [true, null])
})
