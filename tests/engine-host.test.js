// Contract 4E: one function starts the whole coordinator over a folder. Real parts, a real store, record and portal
// file, and the simulator's ports for what is not real yet. All of it is synthetic and lies in a new temporary folder.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as actions from '../hub/action-registry.js'
import * as contractWords from '../hub/engine-contract.js'
import { hostKeys, verify } from '../hub/engine-fence.js'
import { realClock } from '../hub/engine-clock.js'
import { readiness, startHost } from '../hub/engine-host.js'
import * as identity from '../hub/engine-identity.js'
import * as operations from '../hub/engine-operations.js'
import { openRecord } from '../hub/engine-record.js'
import { openStore } from '../hub/engine-store.js'
import { hostSecrets } from '../hub/host-secrets.js'
import { readBundle, writeBundle } from '../hub/workspace-bundle.js'
import { importWorkspace } from '../hub/workspace-import.js'
import { deviceKeys, open as openBox, raw, seal, unwrap } from '../web/workspace-crypto.js'
import { clock as scriptedClock } from './simulator/clock.js'
import { doubles } from './simulator/doubles.js'
import { fixture } from './simulator/fixture.js'
import { ids as profileIds, makeProfile } from './simulator/profile.js'
import { portal as simulatedPortal } from './simulator/portal.js'
import { products } from './simulator/products.js'
import { app as appSurface } from './simulator/surfaces.js'
import { presence } from './simulator/web.js'
import { answered } from './simulator/world.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const program = '1.0.0'
const account = fixture.accounts[0].id
const workspace = fixture.workspaces[0].id
const pieceSize = 384*1024
const turns = async (n = 20) => { for(let i = 0; i < n; i++) await new Promise(setImmediate) }

function portsFor (clock) {
  const stand = doubles({ lib: { contract: contractWords, identity, operations, registry: actions } })
  return { link: stand.ports.link, catalogue: stand.ports.catalogue, models: stand.ports.models,
    web: stand.ports.web, products: products({ clock }), presence: presence(), clock }
}

// ---------------------------------------------------------------- the child that is ended at a step of its start
if(process.env.LUMA_HOST_CHILD){
  const { folder, portalFile, at, fence } = JSON.parse(process.env.LUMA_HOST_CHILD)
  const clock = scriptedClock({ at: fixture.at })
  await startHost({ dir: folder, secrets: hostSecrets({ dir: folder }),
    portal: portalFile ? simulatedPortal({ workspace, fence, clock, file: portalFile }) : null,
    fence, program, account, workspace, ports: portsFor(clock),
    onStep: async name => { if(name === at) process.kill(process.pid, 'SIGKILL') } })
  process.exit(3)
}

// ---------------------------------------------------------------- a folder, its portal and its hosts
function setup (t, { fence = true, portal = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-host-'))
  const folder = join(dir, 'host'), portalFile = join(dir, 'portal.json')
  const clock = scriptedClock({ at: fixture.at })
  const hosts = []
  t.after(async () => {
    for(const host of hosts) await host.close()
    rmSync(dir, { recursive: true, force: true })
  })
  // What the owner does at the portal, on an object of its own, so that a cut of the host's one does not stop it.
  const owners = () => simulatedPortal({ workspace, fence, clock, file: portalFile })
  // The portal as the host sees it. While held is set, a read waits for it.
  const gate = { held: null }
  let seen = null
  if(portal){
    const real = owners()
    seen = { ...real, read: async asked => { await gate.held; return real.read(asked) } }
  }
  const setFolder = async () => mkdir(folder, { recursive: true })
  const start = async (more = {}) => {
    await setFolder()
    const host = await startHost({ dir: folder, secrets: hostSecrets({ dir: folder }), portal: seen, fence: portal && fence,
      program, account, workspace, ports: portsFor(clock), ...more })
    hosts.push(host)
    return host
  }
  return { dir, folder, portalFile, clock, owners, gate, seen, start, fence }
}

const press = { passport: true, owner: true }
const headOf = host => ({ epoch: host.epoch(), workspace, account, run: null, step: null, operation: null,
  requester: { kind: 'coordinator', id: host.machine, account, machine: host.machine, grant: 'none', origin: 'none' } })

// What the owner's screen does in step 5: the Connections setting, the hosted switch and a connection.
async function grant (host, ...records) {
  await host.parts.journal.transact(view => {
    const access = host.parts.access
    const answers = [access.set(view, { name: 'connections', value: true, confirmed: press }),
      access.set(view, { name: 'hosted', value: true, confirmed: press }),
      ...records.map(record => access.change(view,
        { op: 'make', id: record.id, record, by: null, reason: null, confirmed: press }))]
    assert.deepEqual(answers.filter(answer => !answer.ok), [])
    return { entries: answers.flatMap(answer => answer.entries).map(entry => ({ ...headOf(host), ...entry })) }
  }, { flush: true, lane: 'owner' })
}

const [atlas, basil] = fixture.connections
const paired = { ...basil, id: randomUUID(), label: 'cedar', reportedName: 'Cedar agent', door: 'paired', device: randomUUID() }
const hosted = { ...basil, id: randomUUID(), label: 'drift', reportedName: 'Drift agent', door: 'hosted', device: 'none' }

const channel = (host, via, more = {}) => ({ via, account: fixture.accounts[0], constellation: fixture.constellation,
  workspace, machine: host.machine, deviceClass: 'hub', shares: 0, label: null, handle: null, capability: null,
  peer: null, insideRun: false, proof: null, ...more })
const doorOf = (host, record) => channel(host, record.door, record.door === 'local' ? { label: record.label }
  : record.door === 'paired' ? { label: record.label, machine: record.device, deviceClass: 'desktop' }
  : { handle: record.id, machine: 'none', deviceClass: 'worker' })

// One tool call of an agent through a door.
function tool (host, record, name, input) {
  const through = doorOf(host, record)
  const who = host.stamp(through)
  if(!who.ok) return Promise.resolve(contractWords.refusal(who.code))
  return host.toolCall({ channel: through, requester: who.requester, tool: name, input,
    signal: new AbortController().signal })
}
const owner = (t, host) => appSurface({ contract: host.contract, stamp: host.stamp, toolCall: host.toolCall,
  clock: t.clock, channel: { machine: host.machine } })

const draftInput = (title, key = randomUUID()) => ({ title, content: title + ' in words.', key })
// A note of the owner's own: its draft is saved without a card.
async function ownNote (t, host, title) {
  const made = await answered(t.clock, owner(t, host).command({ action: 'notes.draft.new',
    input: { title, content: title + ' in words.' } }))
  assert.equal(made.state, 'done', JSON.stringify(made))
  return host.view.rows('notes').find(row => row.title === title)
}
async function save (t, host, handoff) {
  return answered(t.clock, owner(t, host).press({ handoff, decision: 'save' }))
}
const noteTitles = host => host.view.rows('notes').map(row => row.title).sort()
const logOf = host => host.inside.store.snapshot().log.flatMap(row => JSON.parse(row.text))

// ----------------------------------------------------------------
test('a first start, a restart and a start after a crash after each onStep, \'start.2.promoted\' too, give one machine ID, one epoch and one store', async t => {
  const steps = ['start.1', 'start.2.promoted', 'start.2', 'start.3', 'start.4', 'start.5', 'start.6', 'start.7', 'start.8']
  for(const at of steps) await t.test(at, async t => {
    const { folder, portalFile, start, fence } = setup(t)
    await mkdir(folder, { recursive: true })
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { timeout: 60000, encoding: 'utf8',
      env: { ...process.env, LUMA_HOST_CHILD: JSON.stringify({ folder, portalFile, at, fence }) } })
    assert.equal(child.signal, 'SIGKILL', child.stderr)
    const record = () => JSON.parse(readFileSync(join(folder, 'host.json'), 'utf8'))
    const { storeId } = record()
    const machine = Buffer.from(await hostSecrets({ dir: folder }).get('machine'), 'utf8').toString()
    const first = await start()
    assert.deepEqual([first.machine, first.epoch(), first.fault, record().storeId], [machine, 1, null, storeId])
    await first.close()
    const again = await start()
    assert.deepEqual([again.machine, again.epoch(), again.fault, record().storeId], [machine, 1, null, storeId])
    assert.equal(record().made, true)
  })
  // without a portal: a first start and a restart
  const alone = setup(t, { portal: false })
  const first = await alone.start()
  const machine = first.machine
  assert.equal(first.epoch(), 1)
  await first.close()
  const again = await alone.start()
  assert.deepEqual([again.machine, again.epoch(), again.inside.record.statement], [machine, 1, null])
})

test('a store file that was emptied or removed, a wrong key and a newer store refuse the start and change nothing', async t => {
  const spoils = {
    'emptied': folder => truncateSync(join(folder, 'engine.db'), 0),
    'every row gone': folder => {
      const db = new DatabaseSync(join(folder, 'engine.db'))
      db.exec('DELETE FROM log; DELETE FROM item')
      db.close()
    },
    'removed': folder => rmSync(join(folder, 'engine.db')),
    'a wrong key': async folder => hostSecrets({ dir: folder }).set('store', Buffer.alloc(32, 9).toString('base64')),
    'a newer store': folder => {
      const db = new DatabaseSync(join(folder, 'engine.db'))
      db.exec('PRAGMA user_version=2')
      db.close()
    }
  }
  const codes = { 'emptied': 'store_missing', 'every row gone': 'store_missing', 'removed': 'store_missing',
    'a wrong key': 'store_key', 'a newer store': 'store_newer' }
  for(const [name, spoil] of Object.entries(spoils)) await t.test(name, async t => {
    const { folder, start } = setup(t)
    await (await start()).close()
    await spoil(folder)
    const held = () => ['engine.db', 'host.json', 'tombstones'].map(file => existsSync(join(folder, file))
      ? createHash('sha256').update(readFileSync(join(folder, file))).digest('hex') : null)
    const before = held()
    await assert.rejects(start(), { message: codes[name] })
    assert.deepEqual(held(), before)
  })
})

test('an agent\'s draft with its card, a finished receipt, its counters and its key are there after a restart: the press works and the same key gives the same receipt', async t => {
  const world = setup(t)
  const first = await world.start()
  await grant(first, atlas)
  const done = draftInput('Saved before'), open = draftInput('Still waiting')
  const one = await answered(world.clock, tool(first, atlas, 'notes_draft', done))
  assert.equal(one.state, 'done', JSON.stringify(one))
  const [card] = await owner(world, first).waiting()
  assert.equal((await save(world, first, card.handoff)).state, 'done')
  const finished = await answered(world.clock, tool(first, atlas, 'notes_draft', done))
  assert.ok(finished.ids.receipt, JSON.stringify(finished))
  await answered(world.clock, tool(first, atlas, 'notes_draft', open))
  const [waiting] = await owner(world, first).waiting()
  const before = first.inside.store.snapshot()
  await first.close()

  const second = await world.start()
  // the log and every row: the counters, the card, the receipt and the keys among them
  assert.deepEqual(second.inside.store.snapshot(), before)
  const repeat = await answered(world.clock, tool(second, atlas, 'notes_draft', done))
  assert.deepEqual([repeat.state, repeat.ids.receipt, repeat.ids.operation],
    [finished.state, finished.ids.receipt, finished.ids.operation])
  const pressed = await save(world, second, waiting.handoff)
  assert.equal(pressed.state, 'done', JSON.stringify(pressed))
  assert.deepEqual(noteTitles(second), ['Saved before', 'Still waiting'])
})

test('receipts and the requester of a new entry name the machine ID and never mac', async t => {
  const world = setup(t)
  const host = await world.start()
  await grant(host, atlas)
  await ownNote(world, host, 'Own')
  await answered(world.clock, tool(host, atlas, 'notes_draft', draftInput('From an agent')))
  world.owners().disconnect(atlas.id)
  await world.clock.advance(5000)
  const log = logOf(host)
  const applied = log.filter(entry => entry.type === 'setting' && entry.name.startsWith('revocation.'))
  // one for the tombstone and one for the portal's row
  assert.equal(applied.length, 2)
  for(const entry of applied) assert.deepEqual(entry.requester,
    { kind: 'coordinator', id: host.machine, account, machine: host.machine, grant: 'none', origin: 'none' })
  assert.deepEqual([...new Set(log.map(entry => entry.requester.machine))], [host.machine])
  const receipts = log.filter(entry => entry.receipt).map(entry => entry.receipt)
  assert.ok(receipts.length)
  for(const receipt of receipts) assert.equal(receipt.executor.machine, host.machine)
  assert.ok(!JSON.stringify(log).includes('"mac"'))
})

test('online(true): a call on each of the three doors waits for the refresh and gets the state after it', async t => {
  const world = setup(t)
  const host = await world.start()
  const records = [atlas, paired, hosted]
  await grant(host, ...records)
  for(const record of records) assert.equal((await tool(host, record, 'luma_status', {})).state, 'done', record.door)
  host.online(false)
  for(const record of records) world.owners().disconnect(record.id)
  let release
  world.gate.held = new Promise(done => { release = done })
  host.online(true)
  const settled = []
  const calls = records.map((record, i) => tool(host, record, 'luma_status', {})
    .then(answer => { settled.push(i); return answer }))
  await turns()
  assert.deepEqual(settled, [])
  // the owner's own surface does not wait
  assert.equal((await owner(world, host).waiting()).length, 0)
  release()
  for(const answer of await Promise.all(calls))
    assert.ok(['ended', 'not_connected'].includes(answer.problem), JSON.stringify(answer))
})

test('a second startHost gets writer_held', async t => {
  const world = setup(t)
  const host = await world.start()
  await assert.rejects(world.start(), { message: 'writer_held' })
  await ownNote(world, host, 'The first one goes on')
})

// An importWorkspace into the folder, before its first start, as Contract 4E says it.
async function imported ({ folder, dir }) {
  const from = join(dir, 'today')
  await makeProfile(from)
  await mkdir(folder, { recursive: true })
  const record = await openRecord({ dir: folder, secrets: hostSecrets({ dir: folder }), program })
  const store = openStore({ file: join(folder, 'engine.db'), key: record.secret('store'), id: record.storeId,
    machine: record.machine, program })
  await importWorkspace({ from, machine: record.machine, account, workspace, store, folder, key: record.keys.current(),
    transport: { publicKey: record.transportKey, privateKey: record.secret('transport') }, scratch: join(dir, 'scratch') })
}

test('a start over a store that importWorkspace filled: epoch 1, a statement with the fence, the notes are there and feed opens with the workspace key', async t => {
  const world = setup(t)
  await imported(world)
  const host = await world.start()
  assert.equal(host.epoch(), 1)
  const { statement } = host.inside.record
  assert.ok(verify(statement, world.owners().root))
  assert.deepEqual([statement.epoch, statement.machine], [1, host.machine])
  assert.ok(host.view.rows('notes').some(row => row.id === profileIds.diagram))

  const device = randomUUID(), keys = await deviceKeys({ extractable: false })
  const enrolled = await host.workspace.enrol({ device, publicKey: keys.publicKey, via: 'direct' })
  assert.equal(enrolled.ok, true)
  const opened = await unwrap({ envelope: enrolled.envelope, workspace, publicKey: keys.publicKey,
    privateKey: keys.privateKey })
  assert.deepEqual(Buffer.from(opened), host.inside.record.keys.current().key)
  const feed = await host.workspace.feed({ device, account, workspace }, { cursor: 0, line: null })
  const note = feed.rows.find(row => row.id === profileIds.diagram)
  const bytes = await openBox(opened, [account, workspace, 'notes', note.id, note.revision, feed.keyVersion],
    Buffer.from(note.box, 'base64url'))
  assert.equal(JSON.parse(Buffer.from(bytes)).id, profileIds.diagram)
})

test('readiness: a waiting card and a waiting notes_save block, the card of a finished draft and an open upload do not', async t => {
  const world = setup(t)
  const host = await world.start()
  await grant(host, atlas)
  const asked = () => readiness({ view: host.view, control: host.parts.control, uploads: host.uploads })
  const note = await ownNote(world, host, 'With an upload')

  await answered(world.clock, tool(host, atlas, 'notes_draft', draftInput('A draft')))
  const [card] = await owner(world, host).waiting()
  assert.ok(card, 'the card of the finished draft is open')

  const device = randomUUID(), keys = await deviceKeys({ extractable: false })
  await host.workspace.enrol({ device, publicKey: keys.publicKey, via: 'direct' })
  const bytes = Buffer.alloc(100, 5)
  const begun = await host.uploads.begin({ device, account, workspace }, { upload: 'up-1', file: 'file-1',
    note: note.id, name: 'a.txt', mime: 'text/plain', size: bytes.length, raw: await raw(bytes), pieces: 1, anchor: null })
  assert.equal(begun.state, 'open')
  assert.deepEqual(await asked(), { ready: true, blocks: [] })

  const draft = host.view.rows('drafts')[0].id
  const waits = await answered(world.clock, tool(host, atlas, 'notes_save', { draft, key: randomUUID() }))
  assert.equal(waits.state, 'waiting', JSON.stringify(waits))
  const blocked = await asked()
  assert.equal(blocked.ready, false)
  assert.deepEqual(blocked.blocks, [{ what: 'card', run: waits.ids.run, operation: waits.ids.operation,
    handoff: card.handoff }])

  await answered(world.clock, owner(world, host).command({ action: 'notes.draft.new',
    input: { title: 'Looked at first', content: 'x' }, review: true }))
  assert.deepEqual((await asked()).blocks.map(block => block.what), ['card', 'card'])
})

test('without online(): a disconnect at the portal ends the connection within one beat of the clock. A host whose place another one took admits nothing after one beat', async t => {
  const world = setup(t)
  const host = await world.start()
  await grant(host, atlas)
  const state = () => host.parts.access.stateOf(host.view, atlas.id).state
  world.owners().disconnect(atlas.id)
  assert.equal(world.owners().state(atlas.id), 'not yet reached')
  await world.clock.advance(5000)
  assert.equal(state(), 'ended')
  assert.equal(host.view.connection(atlas.id).base, 'ended')
  assert.equal(world.owners().state(atlas.id), 'applied')

  const destination = { machine: randomUUID(), key: hostKeys().publicKey }
  await world.owners().open({ workspace, transfer: 'away', kind: 'move', from: 1, destination })
  assert.equal((await world.owners().promote({ workspace, transfer: 'away', from: 1, to: 2, destination })).ok, true)
  const through = owner(world, host)
  await world.clock.advance(5000)
  assert.equal(host.fault, 'host_retired')
  assert.equal(host.inside.record.phase, 'retired')
  const after = await through.command({ action: 'notes.draft.new', input: { title: 'No', content: 'x' } })
  assert.equal(after.problem, 'coordinator_offline')
  assert.equal(host.stamp(channel(host, 'app')).code, 'coordinator_offline')
  await host.close()
  await assert.rejects(world.start(), { message: 'host_retired' })
})

test('work of a connection that was queued before online(true) starts nothing after a disconnect that was made meanwhile, and an approval by the owner waits for the refresh', async t => {
  const world = setup(t)
  const host = await world.start()
  await grant(host, atlas)
  await answered(world.clock, tool(host, atlas, 'notes_draft', draftInput('Carded')))
  const [card] = await owner(world, host).waiting()
  host.online(false)
  world.owners().disconnect(atlas.id)
  let release
  world.gate.held = new Promise(done => { release = done })
  const settled = []
  const queued = tool(host, atlas, 'notes_draft', draftInput('Queued'))
    .then(answer => { settled.push('queued'); return answer })
  host.online(true)
  const approval = host.contract.answer({ channel: channel(host, 'app', { proof: 'os-prompt' }),
    requester: host.stamp(channel(host, 'app', { proof: 'os-prompt' })).requester,
    input: { handoff: card.handoff, digest: card.digest, decision: 'save', choice: null, text: null,
      shown: card.card.files.map(file => file.sha) }, signal: new AbortController().signal })
    .then(answer => { settled.push('approval'); return answer })
  await turns()
  assert.deepEqual(settled, [])
  release()
  const [work, pressed] = await Promise.all([queued, answered(world.clock, approval)])
  assert.ok(['ended', 'not_connected'].includes(work.problem), JSON.stringify(work))
  // A connection's draft stays the owner's to save after its end (Contract H). The press was taken after the refresh:
  // its entry stands behind the one that applied the end.
  assert.equal(pressed.state, 'done', JSON.stringify(pressed))
  const log = logOf(host)
  const applied = log.findIndex(entry => entry.type === 'setting' && entry.name.startsWith('revocation.'))
  assert.ok(applied >= 0 && applied < log.findIndex(entry => entry.type === 'handoff.answered'))
  assert.deepEqual(noteTitles(host), ['Carded'])
  assert.deepEqual(host.view.rows('drafts'), [])
  // nothing of the queued call was admitted: neither its input nor its operation is in the store
  assert.ok(!JSON.stringify(host.inside.store.snapshot()).includes('Queued'))
})

test('end with the portal cut, then join: the portal names the tombstone after one beat', async t => {
  const world = setup(t)
  const host = await world.start()
  await grant(host, atlas)
  world.seen.cut()
  assert.equal((await host.end(atlas.id)).connection.base, 'ended')
  const named = async () => (await world.owners().read({ workspace })).tombstones
  assert.deepEqual(await named(), [])
  world.seen.join()
  await world.clock.advance(5000)
  assert.deepEqual(await named(), [atlas.id])
})

test('a transfer with side source, phase active: a start changes no connection', async t => {
  const world = setup(t)
  const host = await world.start()
  await grant(host, atlas, paired, hosted)
  host.inside.record.update({ transfer: { id: randomUUID(), kind: 'move', side: 'source', from: 1, to: 2,
    machine: host.machine, destination: { machine: randomUUID(), key: 'k', transport: 't' }, bundle: null,
    backupAt: null, locked: [] } })
  const before = host.view.connections()
  await host.close()
  const again = await world.start()
  assert.deepEqual(again.view.connections(), before)
})

test('every one of the nine files of the durable host in step 4\'s allowance in tests/engine-parts.test.js that exists, but hub/engine-transfer.js, is reached from hub/engine-host.js, so none of the eight is dead. hub/engine-transfer.js works on a host from outside, and it and hub/connector-carried.js stand apart and are not reached', () => {
  const nine = ['store', 'record', 'tombstones', 'fence', 'authority', 'continuity', 'transfer', 'host', 'clock']
    .map(name => 'hub/engine-' + name + '.js')
  const seen = new Set()
  const walk = file => {
    if(seen.has(file) || !existsSync(file)) return
    seen.add(file)
    for(const [, name] of readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.[^'"]+)['"]/g))
      walk(resolve(dirname(file), name))
  }
  walk(join(root, 'hub/engine-host.js'))
  const reached = new Set([...seen].map(file => relative(root, file)))
  const apart = 'hub/engine-transfer.js'
  assert.deepEqual(nine.filter(file => file !== apart && existsSync(join(root, file)) && !reached.has(file)), [])
  assert.deepEqual([apart, 'hub/connector-carried.js'].filter(file => reached.has(file)), [])
})

// backup() and restore() are piece s4-transfer's. Here the bundle is put together from what a host gives and what the
// uploads and the bundle answer.
test('uploads.pieces of a host leaves out a damaged stored piece of an open upload, a bundle made from it has null there, and a host started over the restored store takes the same bytes anew', async t => {
  const world = setup(t, { portal: false })
  const host = await world.start()
  const note = await ownNote(world, host, 'With a recording')
  const device = randomUUID(), keys = await deviceKeys({ extractable: false })
  const from = { device, account, workspace }
  await host.workspace.enrol({ device, publicKey: keys.publicKey, via: 'direct' })
  const bytes = Buffer.alloc(pieceSize + 100, 7)
  const pieces = [bytes.subarray(0, pieceSize), bytes.subarray(pieceSize)]
  await host.uploads.begin(from, { upload: 'up-1', file: 'file-1', note: note.id, name: 'a.txt', mime: 'text/plain',
    size: bytes.length, raw: await raw(bytes), pieces: 2, anchor: null })
  for(const [index, piece] of pieces.entries())
    assert.equal((await host.uploads.piece(from, { upload: 'up-1', index, bytes: piece })).ok, true)
  const stored = join(world.folder, 'chunks', 'file-1', '0')
  const box = readFileSync(stored)
  box[100] ^= 1
  writeFileSync(stored, box)

  const { log, items } = host.inside.store.snapshot()
  const row = JSON.parse(items.find(item => item.table === 'uploads').text)
  const held = await host.uploads.pieces('file-1')
  const got = row.got.map((digest, index) => held.got[index] === null ? null : digest)
  const { key, version } = host.inside.record.keys.current()
  const transport = await deviceKeys({ extractable: false })
  const out = join(world.dir, 'bundle')
  await writeBundle({ dir: out, head: { workspace, account, keyVersion: version, purpose: 'backup' },
    rows: items.map(({ table, id, text }) => ({ table, id, revision: JSON.parse(text).revision ?? 0, text })),
    files: [{ ...held, got }], unresolved: [], key, recipients: [transport.publicKey],
    inventory: { epoch: 1, machine: host.machine, seq: 0 } })
  const bundle = await readBundle({ dir: out, publicKey: transport.publicKey, privateKey: transport.privateKey })
  assert.equal(bundle.piece('file-1', 0), null)
  const operation = host.inside.record.secret('operation')
  await host.close()

  const to = join(world.dir, 'restored')
  await mkdir(join(to, 'chunks', 'file-1'), { recursive: true })
  const secrets = hostSecrets({ dir: to })
  const record = await openRecord({ dir: to, secrets, program, incoming: true })
  await record.keep('workspace.1', Buffer.from(bundle.key))
  await record.keep('operation', operation)
  const store = openStore({ file: join(to, 'engine.db'), key: record.secret('store'), id: record.storeId,
    machine: record.machine, program })
  await store.open()
  store.fill({ log, items: bundle.rows().map(({ table, id, text }) => ({ table, id, text })) })
  store.close()
  const last = Buffer.alloc(4)
  last.writeUInt32BE(1)
  writeFileSync(join(to, 'chunks', 'file-1', '1'), Buffer.concat([last,
    await seal(bundle.key, [account, workspace, 'chunk', 'file-1', 1, 1], bundle.piece('file-1', 1))]))
  record.update({ epoch: 2, workspace, account, made: true, phase: 'active', transfer: { id: 'restore_1',
    kind: 'restore', side: 'destination', from: 1, to: 2, machine: null,
    destination: { machine: record.machine, key: record.hostKey, transport: record.transportKey },
    bundle: bundle.head.bundle, backupAt: bundle.inventory.madeAt, locked: [] } })

  const restored = await world.start({ dir: to, secrets })
  // step 6 of the start left behind what a restore leaves behind
  assert.equal(restored.view.setting('restored').line, 'restore_1')
  assert.equal(restored.view.row('replicas', device).state, 'removed')
  assert.equal(restored.inside.record.transfer, null)
  await restored.workspace.enrol({ device, publicKey: keys.publicKey, via: 'direct' })
  assert.deepEqual((await restored.uploads.status(from, { upload: 'up-1' })).got, [null, await raw(pieces[1])])
  const sent = await restored.uploads.piece(from, { upload: 'up-1', index: 0, bytes: pieces[0] })
  assert.deepEqual(sent.got, [await raw(pieces[0]), await raw(pieces[1])])
})

const entriesMade = host => logOf(host).filter(entry => entry.type === 'setting' && entry.name === 'host.made')

test('a host that nobody has used starts a second time over the same store, and its store holds the one entry host.made', async t => {
  const world = setup(t)
  const first = await world.start()
  const { storeId } = first.inside.record
  await first.close()
  const again = await world.start()
  assert.equal(again.inside.record.storeId, storeId)
  const log = logOf(again)
  assert.equal(log.length, 1)
  const [entry] = entriesMade(again)
  assert.deepEqual([entry.value, entry.requester], [true,
    { kind: 'coordinator', id: again.machine, account, machine: again.machine, grant: 'none', origin: 'none' }])
})

test('a store that an import filled gets no entry host.made', async t => {
  const world = setup(t)
  await imported(world)
  const host = await world.start()
  assert.deepEqual(entriesMade(host), [])
})

// Another machine takes this one's place at the portal.
async function replace (world) {
  const destination = { machine: randomUUID(), key: hostKeys().publicKey }
  await world.owners().open({ workspace, transfer: 'away', kind: 'move', from: 1, destination })
  assert.equal((await world.owners().promote({ workspace, transfer: 'away', from: 1, to: 2, destination })).ok, true)
}

test('after one beat a host that another one replaced answers coordinator_offline to a device\'s submit and to a call of its uploads, and writes nothing', async t => {
  const world = setup(t)
  const host = await world.start()
  const note = await ownNote(world, host, 'Before')
  const device = randomUUID(), keys = await deviceKeys({ extractable: false })
  const from = { device, account, workspace }
  await host.workspace.enrol({ device, publicKey: keys.publicKey, via: 'direct' })
  const bytes = Buffer.alloc(100, 5)
  const upload = async (id, file) => ({ upload: id, file, note: note.id, name: 'a.txt', mime: 'text/plain',
    size: bytes.length, raw: await raw(bytes), pieces: 1, anchor: null })
  assert.equal((await host.uploads.begin(from, await upload('up-1', 'file-1'))).state, 'open')
  await replace(world)
  await world.clock.advance(5000)
  assert.equal(host.fault, 'host_retired')
  const stored = () => ['engine.db', 'engine.db-wal'].map(file => existsSync(join(world.folder, file))
    ? createHash('sha256').update(readFileSync(join(world.folder, file))).digest('hex') : null)
  // the journal is closed, so nothing of this process holds the store that is read here
  const before = stored()
  const offline = { ok: false, code: 'coordinator_offline' }
  assert.deepEqual(await host.workspace.submit(from, { operation: 'op-1', kind: 'note', id: note.id, base: null,
    change: { op: 'edit', fields: { title: 'After' } }, on: { title: note.title }, line: 'first' }), offline)
  assert.deepEqual(await host.uploads.begin(from, await upload('up-2', 'file-2')), offline)
  assert.deepEqual(await host.uploads.piece(from, { upload: 'up-1', index: 0, bytes }), offline)
  assert.deepEqual(stored(), before)
  assert.ok(!existsSync(join(world.folder, 'chunks', 'file-1')), 'no piece was written')
  assert.deepEqual(noteTitles(host), ['Before'])
})

test('drain right behind an admitted call waits until that call has written its run and answers with its card among the blocks, and a call that waits on a card does not keep drain waiting', async t => {
  const world = setup(t, { portal: false })
  const host = await world.start()
  await grant(host, atlas)
  const blocked = async (drained, cards) => {
    const found = await drained
    assert.equal(found.ready, false, JSON.stringify(found))
    assert.deepEqual(found.blocks.map(block => block.what), Array(cards).fill('card'))
  }
  // A command of the owner's own surface, over contract. Its first write opens the run, and its card is raised by a
  // later one: it blocks as the one or the other.
  const command = owner(world, host).command({ action: 'notes.draft.new', input: { title: 'Looked at', content: 'x' },
    review: true })
  const found = await host.drain()
  assert.deepEqual([found.ready, found.blocks.length], [false, 1], JSON.stringify(found))
  const first = await answered(world.clock, command)
  assert.equal(first.state, 'waiting', JSON.stringify(first))
  // a tool call of an agent, over toolCall: its run waits on the card from its first write
  await answered(world.clock, tool(host, atlas, 'notes_draft', draftInput('A draft')))
  const draft = host.view.rows('drafts').find(row => row.title === 'A draft').id
  const save = tool(host, atlas, 'notes_save', { draft, key: randomUUID() })
  await blocked(host.drain(), 2)
  const waiting = await answered(world.clock, save)
  // a call that waits on a card: the clock does not move, so it cannot end before drain does
  let ended = false
  const check = tool(host, atlas, 'luma_check', { operation: waiting.ids.operation, wait: 25 })
    .finally(() => { ended = true })
  await blocked(host.drain(), 2)
  assert.equal(ended, false)
  // it was let in, and it waited to its end
  const checked = await answered(world.clock, check)
  assert.equal(checked.state, 'waiting', JSON.stringify(checked))
})

test('a start of another program is as \'upgrade\': the Connections setting is off, nothing else changes, and the record names the new program', async t => {
  const world = setup(t)
  const first = await world.start()
  await grant(first, atlas, paired)
  const before = first.view.connections()
  await first.close()
  const again = await world.start({ program: '1.1.0' })
  assert.equal(again.view.setting('connections'), false)
  assert.deepEqual(again.view.connections(), before)
  assert.equal(again.inside.record.program, '1.1.0')
})

test('a destination start of a move with the fence suspends the local connection that names the old machine and the hosted one, and leaves the paired one active', async t => {
  const world = setup(t)
  const host = await world.start()
  const from = randomUUID()
  await grant(host, { ...atlas, device: from }, paired, hosted)
  host.inside.record.update({ transfer: { id: randomUUID(), kind: 'move', side: 'destination', from: 1, to: 1,
    machine: from, destination: { machine: host.machine, key: 'k', transport: 't' }, bundle: null,
    backupAt: null, locked: [] } })
  await host.close()
  const moved = await world.start()
  assert.deepEqual([atlas, paired, hosted].map(record => moved.parts.access.stateOf(moved.view, record.id).state),
    ['suspended', 'active', 'suspended'])
  assert.equal(moved.view.setting('connections'), true)
  assert.equal(moved.inside.record.transfer, null)
})

// A request in words of a connection, which waits on a card of its own. The card of a draft is another matter: a
// disconnect leaves that one, because it is the owner's one place to save or discard (Contract H).
async function waitingAsk (world, host, record) {
  const asked = await answered(world.clock, tool(host, record, 'luma_ask', { text: 'What is next?', key: randomUUID() }))
  assert.equal(asked.state, 'waiting', JSON.stringify(asked))
  const [block] = readiness({ view: host.view, control: host.parts.control }).blocks
    .filter(block => block.run === asked.ids.run)
  assert.equal(block.what, 'card')
  return { run: asked.ids.run, handoff: block.handoff }
}
async function closed (world, host, { run, handoff }) {
  const open = (await owner(world, host).waiting()).map(card => card.handoff)
  assert.ok(!open.includes(handoff), 'the card is closed')
  assert.equal(host.view.run(run).state, 'blocked')
  const named = readiness({ view: host.view, control: host.parts.control }).blocks
  assert.deepEqual(named.filter(block => block.run === run), [])
}

test('a disconnect at the portal closes the waiting card of the connection within one beat, its run is blocked, and readiness no longer names it', async t => {
  const world = setup(t)
  const host = await world.start()
  await grant(host, atlas)
  const save = await waitingAsk(world, host, atlas)
  world.owners().disconnect(atlas.id)
  await world.clock.advance(5000)
  await closed(world, host, save)
  assert.equal(host.fault, null)
})

test('a disconnect that was made while the host was down closes the card at the next start, before the doors open', async t => {
  const world = setup(t)
  const first = await world.start()
  await grant(first, atlas)
  const save = await waitingAsk(world, first, atlas)
  await first.close()
  world.owners().disconnect(atlas.id)
  // the clock does not move: no beat has run when the start answers
  await closed(world, await world.start(), save)
})

test('end and remove close the waiting cards of the connections that they end', async t => {
  const world = setup(t)
  const host = await world.start()
  await grant(host, atlas, paired)
  const local = await waitingAsk(world, host, atlas)
  const carried = await waitingAsk(world, host, paired)
  assert.equal((await host.end(atlas.id)).connection.base, 'ended')
  await closed(world, host, local)
  assert.deepEqual(await host.remove(paired.device), { ended: [paired.id] })
  await closed(world, host, carried)
})

test('moved false for notes: notes.search answers not_migrated to a connection, and the revision and the list of the registry are byte for byte those without it', async t => {
  const listed = host => Buffer.from(JSON.stringify([host.parts.registry.revision, host.parts.registry.actions]))
  const plain = await setup(t, { portal: false }).start()
  const world = setup(t, { portal: false })
  const moved = row => !row.id.startsWith('notes.')
  const host = await world.start({ ports: { ...portsFor(world.clock), moved } })
  await grant(host, atlas)
  const answer = await answered(world.clock, tool(host, atlas, 'notes_search', { text: 'words' }))
  assert.equal(answer.problem, 'not_migrated', JSON.stringify(answer))
  assert.deepEqual(listed(host), listed(plain))
  assert.equal(host.parts.registry.action('notes.search').migrated, false)
  assert.deepEqual(host.parts.registry.action('luma.ask'), plain.parts.registry.action('luma.ask'))
})

// ---------------------------------------------------------------- beyond the listed titles
test('a beat that close cuts off is no fault', async t => {
  const world = setup(t)
  const host = await world.start()
  await grant(host, atlas)
  host.online(false)
  world.owners().disconnect(atlas.id)
  let release
  world.gate.held = new Promise(done => { release = done })
  const beat = host.online(true)
  const closing = host.close()
  release()
  await Promise.all([beat, closing])
  assert.equal(host.fault, null)
})

test('drain, resume and close shut and open the doors', async t => {
  const world = setup(t, { portal: false })
  const host = await world.start()
  const surface = owner(world, host)
  const other = join(world.dir, 'other')
  await mkdir(other)
  await assert.rejects(world.start({ fence: true, dir: other, secrets: hostSecrets({ dir: other }) }),
    { message: 'fence_needs_portal' })
  assert.equal(host.prove({ nonce: 'n', to: 'x' }), null)
  assert.deepEqual(await host.drain(), { ready: true })
  assert.equal((await surface.command({ action: 'notes.draft.new', input: { title: 'a', content: 'x' } })).problem,
    'coordinator_offline')
  host.resume()
  await ownNote(world, host, 'After resume')
  await answered(world.clock, surface.command({ action: 'notes.draft.new', input: { title: 'b', content: 'x' },
    review: true }))
  const drained = await host.drain()
  assert.deepEqual([drained.ready, drained.blocks.length], [false, 1])
  assert.equal((await surface.waiting()).length, 1, 'the doors are open again')
  await host.close()
  await host.close()
  host.resume()
  assert.equal(host.stamp(channel(host, 'app')).code, 'coordinator_offline')
})

test('the host makes the access with machineId = record.machine, so a regrant of a local connection names this machine', async t => {
  const world = setup(t, { portal: false })
  const host = await world.start()
  await grant(host, atlas)
  assert.equal(host.view.connection(atlas.id).device, 'none')
  assert.deepEqual(await host.regrant({ id: atlas.id, record: null, confirmed: press }), { ok: true })
  assert.equal(host.view.connection(atlas.id).device, host.machine)
})

test('with the fence, prove gives what checkProof takes, and the real clock sleeps and beats', async t => {
  const world = setup(t)
  const host = await world.start()
  const { proof, statement } = host.prove({ nonce: 'n', to: 'x' })
  const { checkProof } = await import('../hub/engine-fence.js')
  assert.ok(checkProof({ nonce: 'n', to: 'x', proof, statement, root: world.owners().root, workspace, atLeast: 1 }))

  const clock = realClock()
  await clock.sleep(1)
  const stop = new AbortController()
  const long = clock.sleep(60000, stop.signal)
  stop.abort()
  await long
  let beats = 0
  await new Promise(done => { const end = clock.every(1, () => { if(++beats === 2){ end(); done() } }) })
  assert.ok(clock.skew(1000).now() >= clock.now() + 999)
})
