// Contract 4F, BACKUP, RESTORE, MOVE: real hosts, stores, records and bundles, and the simulated portal. A folder
// stands for the network between the hosts. All of it is synthetic and lies in a new temporary folder.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createPrivateKey, randomBytes, randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { startHost } from '../hub/engine-host.js'
import { openRecord } from '../hub/engine-record.js'
import { openStore } from '../hub/engine-store.js'
import { abortMove, accept, backup, checkBackup, finishMove, offer, prepareMove, restore } from '../hub/engine-transfer.js'
import { hostSecrets } from '../hub/host-secrets.js'
import { readBundle } from '../hub/workspace-bundle.js'
import { importWorkspace } from '../hub/workspace-import.js'
import { deviceKeys, open as openBox, raw, recoveryKey, recoveryKeys, unwrap } from '../web/workspace-crypto.js'
import { clock as scriptedClock } from './simulator/clock.js'
import { fixture } from './simulator/fixture.js'
import { makeProfile } from './simulator/profile.js'
import { portal as simulatedPortal } from './simulator/portal.js'
import { app as appSurface } from './simulator/surfaces.js'
import { account, portsFor, program, workspace } from './simulator/transfer-child.js'
import { answered } from './simulator/world.js'

const childFile = fileURLToPath(new URL('./simulator/transfer-child.js', import.meta.url))
const pieceSize = 384*1024
const press = { passport: true, owner: true }

const record = folder => JSON.parse(readFileSync(join(folder, 'host.json'), 'utf8'))
const phase = folder => existsSync(join(folder, 'host.json')) ? record(folder).phase : null

// ---------------------------------------------------------------- a folder, its portal and its hosts
function setup (t, { fence = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-transfer-'))
  const clock = scriptedClock({ at: fixture.at })
  const hosts = []
  t.after(async () => {
    for(const host of hosts) await host.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const world = { dir, clock, fence, folder: join(dir, 'source'), portalFile: join(dir, 'portal.json') }
  // A portal object of its own for each caller, so that a cut of one does not stop another.
  world.portal = (file = world.portalFile) => simulatedPortal({ workspace, fence, clock, file })
  world.portal()
  world.start = async ({ folder = world.folder, portal = world.portal() } = {}) => {
    mkdirSync(folder, { recursive: true })
    const host = await startHost({ dir: folder, secrets: hostSecrets({ dir: folder }), portal, fence,
      program, account, workspace, ports: portsFor(clock) })
    hosts.push(host)
    return host
  }
  world.offered = async (name = 'destination') => {
    const folder = join(dir, name)
    const secrets = hostSecrets({ dir: folder })
    mkdirSync(folder, { recursive: true })
    return { folder, secrets, destination: await offer({ dir: folder, secrets, program }) }
  }
  world.accept = (to, from, transfer, more = {}) => accept({ dir: to.folder, secrets: hostSecrets({ dir: to.folder }),
    from, transfer, portal: world.portal(), fence, ...more })
  world.restore = (folder, from, recovery, more = {}) => restore({ dir: folder, from,
    recovery: { publicKey: recovery.publicKey, secret: recovery.secret }, secrets: hostSecrets({ dir: folder }),
    portal: world.portal(), fence, program, ...more })
  // Today's synthetic profile brought into the source before its first start: notes, media and the local Universe.
  world.import = async () => {
    const from = join(dir, 'today')
    await makeProfile(from)
    mkdirSync(world.folder, { recursive: true })
    const made = await openRecord({ dir: world.folder, secrets: hostSecrets({ dir: world.folder }), program })
    const store = openStore({ file: join(world.folder, 'engine.db'), key: made.secret('store'), id: made.storeId,
      machine: made.machine, program })
    await importWorkspace({ from, machine: made.machine, account, workspace, store, folder: world.folder,
      key: made.keys.current(), transport: { publicKey: made.transportKey, privateKey: made.secret('transport') },
      scratch: join(dir, 'scratch') })
  }
  return world
}

const owner = (world, host) => appSurface({ contract: host.contract, stamp: host.stamp, toolCall: host.toolCall,
  clock: world.clock, channel: { machine: host.machine } })
async function ownNote (world, host, title) {
  const made = await answered(world.clock, owner(world, host).command({ action: 'notes.draft.new',
    input: { title, content: title + ' in words.' } }))
  assert.equal(made.state, 'done', JSON.stringify(made))
  return host.view.rows('notes').find(row => row.title === title)
}

async function device (host) {
  const id = randomUUID(), keys = await deviceKeys({ extractable: false })
  assert.equal((await host.workspace.enrol({ device: id, publicKey: keys.publicKey, via: 'direct' })).ok, true)
  return { id, keys, channel: { device: id, account, workspace } }
}
const recording = () => {
  const bytes = randomBytes(2*pieceSize + 100)
  return { bytes, pieces: [bytes.subarray(0, pieceSize), bytes.subarray(pieceSize, 2*pieceSize), bytes.subarray(2*pieceSize)] }
}
// An open upload with the pieces of the given indices sent.
async function upload (host, from, note, send, id = 'up-1', file = 'file-1') {
  const { bytes, pieces } = recording()
  const begun = await host.uploads.begin(from.channel, { upload: id, file, note: note.id, name: 'a.txt',
    mime: 'text/plain', size: bytes.length, raw: await raw(bytes), pieces: pieces.length, anchor: null })
  assert.equal(begun.state, 'open', JSON.stringify(begun))
  for(const index of send)
    assert.equal((await host.uploads.piece(from.channel, { upload: id, index, bytes: pieces[index] })).ok, true)
  return { bytes, pieces, digests: await Promise.all(pieces.map(raw)) }
}

async function opened (bundleDir, publicKey, privateKey) {
  return readBundle({ dir: bundleDir, publicKey, privateKey })
}
const openedByRecovery = async (bundleDir, recovery) =>
  opened(bundleDir, recovery.publicKey, await recoveryKey({ publicKey: recovery.publicKey, secret: recovery.secret }))

// Every file of the lists of the universes rows of a host has the raw that its row names.
async function universeFiles (host) {
  const files = host.view.rows('universes').flatMap(row => row.body.files ?? [])
  assert.ok(files.length, 'the profile has a local Universe with files')
  for(const file of files){
    const held = await host.uploads.pieces(file.id)
    const bytes = Buffer.concat(await Promise.all(Array.from({ length: held.pieces }, (_, index) => held.read(index))))
    assert.equal(await raw(bytes), file.raw, file.name)
  }
}

// ---------------------------------------------------------------- the tests
test('prepareMove over a real host: with a waiting card it answers the blocks and the doors are open again, with the portal cut its code, phase active and open doors', async t => {
  await t.test('a waiting card', async t => {
    const world = setup(t)
    const host = await world.start()
    const to = await world.offered()
    await answered(world.clock, owner(world, host).command({ action: 'notes.draft.new',
      input: { title: 'Looked at', content: 'x' }, review: true }))
    const out = join(world.dir, 'bundle')
    const answer = await prepareMove({ host, destination: to.destination, out })
    assert.deepEqual([answer.blocks.map(block => block.what), answer.transfer], [['card'], undefined])
    assert.deepEqual([phase(world.folder), record(world.folder).transfer, existsSync(out)], ['active', null, false])
    await ownNote(world, host, 'The doors are open')
  })
  await t.test('the portal cut', async t => {
    const world = setup(t)
    const portal = world.portal()
    const host = await world.start({ portal })
    const to = await world.offered()
    portal.cut()
    const out = join(world.dir, 'bundle')
    assert.deepEqual(await prepareMove({ host, destination: to.destination, out }), { ok: false, code: 'portal_offline' })
    assert.deepEqual([phase(world.folder), record(world.folder).transfer, existsSync(out)], ['active', null, false])
    await ownNote(world, host, 'The doors are open')
  })
  await t.test('no portal record', async t => {
    const world = setup(t, { fence: false })
    const host = await world.start({ portal: null })
    const to = await world.offered()
    assert.deepEqual(await prepareMove({ host, destination: to.destination, out: join(world.dir, 'bundle') }),
      { ok: false, code: 'move_needs_portal' })
    await ownNote(world, host, 'The doors are open')
  })
})

test('a child is ended by its process ID after each onStep of restore, move and accept, and right after the portal took the promotion. Called again it ends the same, and at no moment do both folders have phase active', async t => {
  // One source with its bundles, made once. Each run works over a copy of the folders and of the portal's file.
  const world = setup(t)
  const host = await world.start()
  await ownNote(world, host, 'Carried')
  const recovery = await recoveryKeys()
  const backed = join(world.dir, 'backup')
  await backup({ host, out: backed, recipients: [recovery.publicKey] })
  await host.close()

  const copies = name => {
    const at = join(world.dir, name)
    mkdirSync(at)
    cpSync(world.folder, join(at, 'source'), { recursive: true })
    cpSync(world.portalFile, join(at, 'portal.json'))
    return { at, source: join(at, 'source'), portalFile: join(at, 'portal.json') }
  }
  const child = more => {
    const run = spawnSync(process.execPath, [childFile], { timeout: 90000, encoding: 'utf8',
      env: { ...process.env, LUMA_TRANSFER_CHILD: JSON.stringify({ fence: true, ...more }) } })
    assert.equal(run.signal, 'SIGKILL', run.stderr || 'exit ' + run.status)
  }
  const oneActive = (...folders) => assert.ok(folders.filter(folder => phase(folder) === 'active').length <= 1,
    'two folders are active: ' + folders.map(phase).join(', '))
  const carried = async (folder, portal) => {
    const host = await world.start({ folder, portal })
    assert.deepEqual([host.epoch(), host.fault, host.view.rows('notes').map(row => row.title)], [2, null, ['Carried']])
    await host.close()
  }

  for(const at of ['restore.1', 'restore.2', 'restore.3', 'restore.4', 'restore.5', 'promoted', 'restore.6', 'restore.7'])
    await t.test(at, async () => {
      const { at: dir, source, portalFile } = copies('r-' + at)
      const to = join(dir, 'destination')
      mkdirSync(to)
      child({ run: 'restore', at, portalFile, dir: to, from: backed,
        recovery: { publicKey: recovery.publicKey, secret: recovery.secret } })
      assert.equal(phase(to) === 'active', at === 'restore.7')
      const done = await world.restore(to, backed, recovery, { portal: world.portal(portalFile) })
      assert.deepEqual([done.epoch, phase(to), world.portal(portalFile) && JSON.parse(readFileSync(portalFile)).epoch],
        [2, 'active', 2])
      await carried(to, world.portal(portalFile))
      await assert.rejects(world.start({ folder: source, portal: world.portal(portalFile) }), { message: 'host_retired' })
    })

  for(const at of ['move.drain', 'move.moving', 'move.open', 'move.bundle']) await t.test(at, async () => {
    const { at: dir, source, portalFile } = copies('m-' + at)
    const to = await world.offered(join('m-' + at, 'destination'))
    const out = join(dir, 'bundle')
    child({ run: 'move', at, portalFile, dir: source, destination: to.destination, out })
    oneActive(source, to.folder)
    assert.equal(phase(source), at === 'move.drain' ? 'active' : 'moving')
    const portal = world.portal(portalFile)
    // Before the source said that it moves there is nothing to take up again: the owner asks as at first.
    const again = at === 'move.drain'
      ? await prepareMove({ host: await world.start({ folder: source, portal }), destination: to.destination, out })
      : await prepareMove({ dir: source, secrets: hostSecrets({ dir: source }), portal, out })
    oneActive(source, to.folder)
    assert.equal(phase(source), 'moving')
    assert.deepEqual(await world.accept(to, out, again.transfer, { portal }), { epoch: 2 })
    oneActive(source, to.folder)
    assert.deepEqual(await finishMove({ dir: source, secrets: hostSecrets({ dir: source }), portal,
      accepted: again.transfer.locked }), { ok: true })
    assert.deepEqual([phase(source), phase(to.folder)], ['retired', 'active'])
    await carried(to.folder, portal)
  })

  // One move, prepared once, for the runs of accept.
  const moving = copies('moved')
  const to = await world.offered(join('moved', 'destination'))
  const out = join(moving.at, 'bundle')
  const source = await world.start({ folder: moving.source, portal: world.portal(moving.portalFile) })
  const { transfer } = await prepareMove({ host: source, destination: to.destination, out })

  for(const at of ['accept.read', 'accept.fill', 'accept.promote', 'promoted', 'accept.record']) await t.test(at, async () => {
    const dir = join(world.dir, 'a-' + at)
    cpSync(moving.at, dir, { recursive: true })
    const from = join(dir, 'source'), there = join(dir, 'destination'), portalFile = join(dir, 'portal.json')
    child({ run: 'accept', at, portalFile, dir: there, from: join(dir, 'bundle'), transfer })
    oneActive(from, there)
    assert.equal(phase(there) === 'active', at === 'accept.record')
    const portal = world.portal(portalFile)
    assert.deepEqual(await world.accept({ folder: there }, join(dir, 'bundle'), transfer, { portal }), { epoch: 2 })
    oneActive(from, there)
    assert.deepEqual([phase(from), phase(there)], ['moving', 'active'])
    await carried(there, portal)
    await assert.rejects(world.start({ folder: from, portal }), { message: 'host_moving' })
  })
})

test('one bundle at two destinations: the second promotion is refused', async t => {
  const world = setup(t)
  const host = await world.start()
  await ownNote(world, host, 'Once')
  const first = await world.offered('first'), second = await world.offered('second'), third = await world.offered('third')
  // The second holds the transport key of the first, so the bundle opens there too.
  await second.secrets.set('transport', await first.secrets.get('transport'))
  const out = join(world.dir, 'bundle')
  const { transfer } = await prepareMove({ host, destination: first.destination, out })

  await assert.rejects(world.accept(third, out, transfer), { message: 'no_recipient' })
  assert.deepEqual(await world.accept(first, out, transfer), { epoch: 2 })
  await assert.rejects(world.accept(second, out, transfer), { message: 'transfer_used' })
  assert.deepEqual([phase(first.folder), phase(second.folder), phase(third.folder)], ['active', 'incoming', 'incoming'])
})

test('a workspace with an open upload whose middle piece is missing moves and is backed up, and the new host names the same missing piece. abort before promotion unlocks the source, and after it is refused', async t => {
  const world = setup(t)
  const host = await world.start()
  const note = await ownNote(world, host, 'With a recording')
  const from = await device(host)
  const { digests } = await upload(host, from, note, [0, 2])
  const named = [digests[0], null, digests[2]]

  const recovery = await recoveryKeys()
  const backed = join(world.dir, 'backup')
  await backup({ host, out: backed, recipients: [recovery.publicKey] })
  assert.deepEqual((await openedByRecovery(backed, recovery)).inventory.files.find(([file]) => file === 'file-1')[4], named)

  // abort before promotion: the source is unlocked, and what was prepared for it can never be promoted
  const first = await world.offered('first')
  const out = join(world.dir, 'bundle')
  const prepared = await prepareMove({ host, destination: first.destination, out })
  assert.deepEqual(await abortMove({ dir: world.folder, secrets: hostSecrets({ dir: world.folder }),
    portal: world.portal() }), { ok: true })
  assert.deepEqual([phase(world.folder), record(world.folder).transfer], ['active', null])
  await assert.rejects(world.accept(first, out, prepared.transfer), { message: 'transfer_aborted' })

  const again = await world.start()
  const second = await world.offered('second')
  const moving = join(world.dir, 'second-bundle')
  const { transfer } = await prepareMove({ host: again, destination: second.destination, out: moving })
  await world.accept(second, moving, transfer)
  assert.deepEqual(await abortMove({ dir: world.folder, secrets: hostSecrets({ dir: world.folder }),
    portal: world.portal() }), { ok: false, code: 'transfer_promoted' })
  assert.equal(phase(world.folder), 'moving')

  const moved = await world.start({ folder: second.folder })
  assert.deepEqual((await moved.uploads.status(from.channel, { upload: 'up-1' })).got, named)
  await moved.close()

  // the same from the backup, over a copy of the portal as it stood before the move is not needed: restore takes
  // the portal's epoch as it is now
  const restored = join(world.dir, 'restored')
  mkdirSync(restored)
  await world.restore(restored, backed, recovery)
  const back = await world.start({ folder: restored })
  await back.workspace.enrol({ device: from.id, publicKey: from.keys.publicKey, via: 'direct' })
  assert.deepEqual((await back.uploads.status(from.channel, { upload: 'up-1' })).got, named)
})

test('a damaged piece leaves the destination unused', async t => {
  const world = setup(t)
  const host = await world.start()
  const note = await ownNote(world, host, 'With a recording')
  await upload(host, await device(host), note, [0, 1])
  const recovery = await recoveryKeys()
  const backed = join(world.dir, 'backup')
  await backup({ host, out: backed, recipients: [recovery.publicKey] })
  const to = await world.offered()
  const out = join(world.dir, 'bundle')
  const { transfer } = await prepareMove({ host, destination: to.destination, out })
  for(const bundle of [backed, out]){
    const path = join(bundle, 'chunks', 'file-1', '1')
    const bytes = readFileSync(path)
    bytes[100] ^= 1
    writeFileSync(path, bytes)
  }
  const restored = join(world.dir, 'restored')
  mkdirSync(restored)
  await assert.rejects(world.restore(restored, backed, recovery), { message: 'bundle_damaged' })
  assert.deepEqual(readdirSync(restored), [])
  await assert.rejects(world.accept(to, out, transfer), { message: 'bundle_damaged' })
  assert.deepEqual([phase(to.folder), existsSync(join(to.folder, 'engine.db')), existsSync(join(to.folder, 'chunks'))],
    ['incoming', false, false])
  assert.equal(JSON.parse(readFileSync(world.portalFile)).epoch, 1)
})

test('restore over a folder with host.json or engine.db is refused, over one with the tombstones file alone it goes on and keeps its lines, and with the portal cut nothing is promoted', async t => {
  const world = setup(t)
  const host = await world.start()
  await ownNote(world, host, 'Kept')
  const recovery = await recoveryKeys()
  const backed = join(world.dir, 'backup')
  await backup({ host, out: backed, recipients: [recovery.publicKey] })
  await host.close()

  await assert.rejects(world.restore(world.folder, backed, recovery), { message: 'not_blank' })
  const store = join(world.dir, 'store-only')
  mkdirSync(store)
  cpSync(join(world.folder, 'engine.db'), join(store, 'engine.db'))
  await assert.rejects(world.restore(store, backed, recovery), { message: 'not_blank' })
  assert.deepEqual(readdirSync(store), ['engine.db'])

  const to = join(world.dir, 'restored')
  mkdirSync(to)
  const line = JSON.stringify({ connection: 'ended-at-the-lost-host' }) + '\n'
  writeFileSync(join(to, 'tombstones'), line)
  const cut = world.portal()
  cut.cut()
  await assert.rejects(world.restore(to, backed, recovery, { portal: cut }), { message: 'portal_offline' })
  assert.equal(phase(to), 'incoming')
  assert.equal(JSON.parse(readFileSync(world.portalFile)).epoch, 1)

  world.portal().disconnect('ended-at-the-portal')
  const done = await world.restore(to, backed, recovery)
  assert.equal(done.epoch, 2)
  assert.ok(done.lost.length)
  const lines = readFileSync(join(to, 'tombstones'), 'utf8')
  assert.ok(lines.startsWith(line), lines)
  assert.ok(lines.includes('ended-at-the-portal'), lines)
})

const every = folder => readdirSync(folder, { recursive: true }).map(name => join(folder, name))
  .filter(path => statSync(path).isFile())
// The clear bytes and their spellings.
const spellings = bytes => [bytes, ...['base64', 'base64url', 'hex'].map(form =>
  Buffer.from(bytes.toString(form).replace(/=+$/, '')))]
// All of a bundle: the files as they lie, and everything in it that opens.
async function contents (bundleDir, bundle) {
  const parts = every(bundleDir).map(path => readFileSync(path))
  parts.push(Buffer.from(JSON.stringify(bundle.head)), Buffer.from(JSON.stringify(bundle.inventory)))
  for(const row of bundle.rows()) parts.push(Buffer.from(row.table + row.id + row.text))
  for(const [file, , , pieces] of bundle.inventory.files)
    for(let index = 0; index < pieces; index++) parts.push(Buffer.from(bundle.piece(file, index) ?? []))
  return parts
}

test('planted values of each kind that a bundle must not hold are searched in every file of it, sealed and opened, in clear, base64 and hex. With fence true and false', async t => {
  for(const fence of [true, false]) await t.test('fence ' + fence, async t => {
    const world = setup(t, { fence })
    const host = await world.start()
    await ownNote(world, host, 'Ordinary')
    const inside = host.inside
    const planted = new Map()
    const mine = ['host', 'transport', 'store', 'workspace.1']
    for(const name of mine) planted.set(name + ' key', Buffer.from(inside.record.secret(name)))
    // the raw private parts too, which is how a JWK would spell them
    for(const name of ['host', 'transport']) planted.set(name + ' key, raw', Buffer.from(createPrivateKey(
      { key: inside.record.secret(name), format: 'der', type: 'pkcs8' }).export({ format: 'jwk' }).d, 'base64url'))
    // What today's hub and a connection keep, laid where a host could keep it. None of it is a row of the store.
    for(const kind of ['bearer', 'dashboard code', 'link key', 'native proof', 'relay key', 'device token',
      'TLS key', 'bridge capability', 'provider credential', 'hosted token']){
      const value = randomBytes(32)
      planted.set(kind, value)
      planted.set('hash of the ' + kind, Buffer.from(await raw(value), 'hex'))
      writeFileSync(join(world.folder, kind.replaceAll(' ', '-')), value.toString('base64'))
      await inside.secrets.set(kind.replaceAll(' ', '-'), value.toString('base64'))
    }
    const pending = 'planted-' + randomUUID()
    inside.record.update({ pending: [{ id: pending, connection: pending, to: 'suspended', reason: pending, at: 1 }] })
    planted.set('pending row of the portal', Buffer.from(pending))

    const recovery = await recoveryKeys()
    const backed = join(world.dir, 'backup')
    await backup({ host, out: backed, recipients: [recovery.publicKey] })
    const to = await world.offered()
    const out = join(world.dir, 'bundle')
    await prepareMove({ host, destination: to.destination, out })
    const transportKey = await to.secrets.get('transport')

    const bundles = [[backed, await openedByRecovery(backed, recovery)],
      [out, await opened(out, to.destination.transport, Buffer.from(transportKey, 'base64'))]]
    for(const [folder, bundle] of bundles){
      const parts = await contents(folder, bundle)
      // the search finds what is there
      assert.ok(parts.some(part => part.includes('Ordinary')))
      for(const [kind, value] of planted) for(const form of spellings(value))
        assert.ok(!parts.some(part => part.includes(form)), kind + ' is in ' + folder)
    }
  })
})

test('the operation secret is in the row host/operation and nowhere else', async t => {
  const world = setup(t)
  const host = await world.start()
  await ownNote(world, host, 'Ordinary')
  const secret = Buffer.from(host.inside.record.secret('operation'))
  const recovery = await recoveryKeys()
  const backed = join(world.dir, 'backup')
  await backup({ host, out: backed, recipients: [recovery.publicKey] })
  const to = await world.offered()
  const out = join(world.dir, 'bundle')
  await prepareMove({ host, destination: to.destination, out })
  const bundles = [[backed, await openedByRecovery(backed, recovery)],
    [out, await opened(out, to.destination.transport, Buffer.from(await to.secrets.get('transport'), 'base64'))]]
  for(const [folder, bundle] of bundles){
    const rows = bundle.rows()
    const holds = text => spellings(secret).some(form => Buffer.from(text).includes(form))
    assert.deepEqual(rows.filter(row => holds(row.text)).map(row => [row.table, row.id]), [['host', 'operation']])
    for(const path of every(folder)) assert.ok(!holds(readFileSync(path)), path)
    assert.ok(!holds(JSON.stringify([bundle.head, bundle.inventory])))
  }
})

test('finishMove names the local Universe that cannot be opened at the new host and leaves the source locked until it is accepted', async t => {
  const world = setup(t)
  await world.import()
  const host = await world.start()
  const universe = host.view.rows('universes')[0].id
  const to = await world.offered()
  const out = join(world.dir, 'bundle')
  const { transfer } = await prepareMove({ host, destination: to.destination, out })
  assert.deepEqual(transfer.locked, [universe])
  const finish = accepted => finishMove({ dir: world.folder, secrets: hostSecrets({ dir: world.folder }),
    portal: world.portal(), accepted })
  const refused = { ok: false, code: 'not_confirmed', locked: [universe] }
  assert.deepEqual(await finish([]), refused)
  // accepted before anything was promoted: the portal names no other host, and the source stays locked
  assert.equal((await finish([universe])).code, 'not_confirmed')
  assert.equal(phase(world.folder), 'moving')
  await world.accept(to, out, transfer)
  assert.deepEqual(await finish(['another']), refused)
  assert.equal(phase(world.folder), 'moving')
  await assert.rejects(world.start(), { message: 'host_moving' })
  assert.deepEqual(await finish([universe]), { ok: true })
  assert.deepEqual([phase(world.folder), record(world.folder).transfer], ['retired', null])
})

// The feed of a device that enrols at this host opens with the current key, and each row in it too.
async function feedOpens (host) {
  const from = await device(host)
  const feed = await host.workspace.feed(from.channel, { cursor: 0, line: null })
  const key = await unwrap({ envelope: feed.envelope, workspace, publicKey: from.keys.publicKey, privateKey: from.keys.privateKey })
  const notes = feed.rows.filter(row => row.table === 'notes')
  assert.ok(notes.length)
  for(const row of notes){
    const bytes = await openBox(key, [account, workspace, 'notes', row.id, row.revision, feed.keyVersion],
      Buffer.from(row.box, 'base64url'))
    assert.equal(JSON.parse(Buffer.from(bytes)).id, row.id)
  }
}
async function readable (host) {
  const ids = [...host.view.rows('media').map(row => row.id),
    ...host.view.rows('universes').flatMap(row => (row.body.files ?? []).map(file => file.id))]
  assert.ok(ids.length)
  for(const id of ids){
    const held = await host.uploads.pieces(id)
    for(let index = 0; index < held.pieces; index++) assert.equal(await raw(await held.read(index)), held.got[index])
  }
}

test('after a move and after a restore feed opens at the new host with the key that came, and every piece can be read', async t => {
  const world = setup(t)
  await world.import()
  const host = await world.start()
  // one key more, so that the one that comes is not the first
  await host.inside.record.keys.next()
  const { key, version } = host.inside.record.keys.current()
  const recovery = await recoveryKeys()
  const backed = join(world.dir, 'backup')
  await backup({ host, out: backed, recipients: [recovery.publicKey] })
  const to = await world.offered()
  const out = join(world.dir, 'bundle')
  const { transfer } = await prepareMove({ host, destination: to.destination, out })
  await world.accept(to, out, transfer)
  const moved = await world.start({ folder: to.folder })
  assert.deepEqual(moved.inside.record.keys.current(), { version, key })
  await feedOpens(moved)
  await readable(moved)
  await moved.close()

  const restored = join(world.dir, 'restored')
  mkdirSync(restored)
  await world.restore(restored, backed, recovery)
  const back = await world.start({ folder: restored })
  // a restore leaves every device behind, so it takes the next key
  assert.deepEqual(back.inside.record.keys.at(version), key)
  assert.equal(back.inside.record.keys.current().version, version + 1)
  await feedOpens(back)
  await readable(back)
})

test('the files that a universes row lists go into a backup and into a move, and at the new host each has the raw that the row names', async t => {
  const world = setup(t)
  await world.import()
  const host = await world.start()
  const listed = host.view.rows('universes').flatMap(row => row.body.files.map(file => file.id))
  const recovery = await recoveryKeys()
  const backed = join(world.dir, 'backup')
  await backup({ host, out: backed, recipients: [recovery.publicKey] })
  const carries = bundle => listed.filter(id => !bundle.inventory.files.some(([file]) => file === id))
  assert.deepEqual(carries(await openedByRecovery(backed, recovery)), [])
  const to = await world.offered()
  const out = join(world.dir, 'bundle')
  const { transfer } = await prepareMove({ host, destination: to.destination, out })
  assert.deepEqual(carries(await opened(out, to.destination.transport,
    Buffer.from(await to.secrets.get('transport'), 'base64'))), [])
  await world.accept(to, out, transfer)
  const moved = await world.start({ folder: to.folder })
  await universeFiles(moved)
  await moved.close()
  const restored = join(world.dir, 'restored')
  mkdirSync(restored)
  const done = await world.restore(restored, backed, recovery)
  assert.deepEqual(done.locked, transfer.locked)
  await universeFiles(await world.start({ folder: restored }))
})

test('a piece that arrives between the snapshot and the pieces of a backup: got in the bundle is that of its uploads row, and the bundle reads whole', async t => {
  const world = setup(t)
  const host = await world.start()
  const note = await ownNote(world, host, 'With a recording')
  const from = await device(host)
  const { pieces, digests } = await upload(host, from, note, [0])
  let sent = false
  const meanwhile = { inside: host.inside, uploads: { pieces: async file => {
    if(!sent){
      sent = true
      assert.equal((await host.uploads.piece(from.channel, { upload: 'up-1', index: 1, bytes: pieces[1] })).ok, true)
    }
    return host.uploads.pieces(file)
  } } }
  const recovery = await recoveryKeys()
  const out = join(world.dir, 'backup')
  await backup({ host: meanwhile, out, recipients: [recovery.publicKey] })
  assert.equal(sent, true)
  const bundle = await openedByRecovery(out, recovery)
  const row = JSON.parse(bundle.rows().find(row => row.table === 'uploads').text)
  assert.deepEqual(row.got, [digests[0], null, null])
  assert.deepEqual(bundle.inventory.files.find(([file]) => file === 'file-1')[4], row.got)
  assert.deepEqual(await checkBackup({ dir: out, publicKey: recovery.publicKey, secret: recovery.secret,
    record: host.inside.record }), { ok: true, at: bundle.inventory.madeAt })
  const [kept] = host.inside.record.backups
  assert.deepEqual([kept.bundle, kept.at, typeof kept.checked], [bundle.head.bundle, bundle.inventory.madeAt, 'number'])
})

test('a backup of an open upload with one damaged stored piece is made by backup(), with null for that piece, and after restore() the same bytes write it anew', async t => {
  const world = setup(t)
  const host = await world.start()
  const note = await ownNote(world, host, 'With a recording')
  const from = await device(host)
  const { pieces, digests } = await upload(host, from, note, [0, 1])
  const stored = join(world.folder, 'chunks', 'file-1', '0')
  const box = readFileSync(stored)
  box[100] ^= 1
  writeFileSync(stored, box)
  const recovery = await recoveryKeys()
  const out = join(world.dir, 'backup')
  await backup({ host, out, recipients: [recovery.publicKey] })
  const bundle = await openedByRecovery(out, recovery)
  assert.deepEqual(bundle.inventory.files.find(([file]) => file === 'file-1')[4], [null, digests[1], null])
  await host.close()

  const restored = join(world.dir, 'restored')
  mkdirSync(restored)
  await world.restore(restored, out, recovery)
  const back = await world.start({ folder: restored })
  await back.workspace.enrol({ device: from.id, publicKey: from.keys.publicKey, via: 'direct' })
  assert.deepEqual((await back.uploads.status(from.channel, { upload: 'up-1' })).got, [null, digests[1], null])
  const sent = await back.uploads.piece(from.channel, { upload: 'up-1', index: 0, bytes: pieces[0] })
  assert.deepEqual(sent.got, [digests[0], digests[1], null])
})

test('an upload that is discarded between the snapshot and its pieces makes the backup begin again with a new snapshot', async t => {
  const world = setup(t)
  const host = await world.start()
  const note = await ownNote(world, host, 'With a recording')
  const from = await device(host)
  await upload(host, from, note, [0])
  let asked = 0
  const meanwhile = { inside: host.inside, uploads: { pieces: async file => {
    if(!asked++) await host.uploads.choose(from.channel, { upload: 'up-1', choice: 'discard' })
    return host.uploads.pieces(file)
  } } }
  const recovery = await recoveryKeys()
  const out = join(world.dir, 'backup')
  await backup({ host: meanwhile, out, recipients: [recovery.publicKey] })
  const bundle = await openedByRecovery(out, recovery)
  assert.deepEqual(bundle.inventory.files, [])
  assert.equal(JSON.parse(bundle.rows().find(row => row.table === 'uploads').text).state, 'discarded')
})

// A backup of a workspace whose host is closed, and a blank folder to restore it into. The portal stands at 1.
async function lost (t) {
  const world = setup(t)
  const host = await world.start()
  const recovery = await recoveryKeys()
  const backed = join(world.dir, 'backup')
  await backup({ host, out: backed, recipients: [recovery.publicKey] })
  await host.close()
  const to = join(world.dir, 'restored')
  mkdirSync(to)
  return { world, to, restore: portal => world.restore(to, backed, recovery, { portal }) }
}

test('a restore that begins with no transfer standing and finds the epoch moved writes a new transfer with the next count', async t => {
  const { world, to, restore } = await lost(t)
  // Another host is promoted right before the first and the second promotion.
  let left = 2
  const real = world.portal()
  const done = await restore({ ...real, promote: async values => {
    if(left-- > 0) await promoteAnother(world)
    return real.promote(values)
  } })
  assert.deepEqual([done.epoch, phase(to), record(to).transfer.id.endsWith('_3')], [4, 'active', true])
})

test('a restore taken up after a cut that another host overtakes between its read and its promotion ends with host_retired', async t => {
  const { world, to, restore } = await lost(t)
  await assert.rejects(restore({ ...world.portal(), promote: async () => ends('promote') }), { message: 'ended at promote' })
  const real = world.portal()
  let other = null
  await assert.rejects(restore({ ...real, promote: async values => {
    if(!other){
      await promoteAnother(world)
      const { epoch, host } = await real.read({ workspace })
      other = [epoch, host]
    }
    return real.promote(values)
  } }), { message: 'host_retired' })
  const { epoch, host } = await real.read({ workspace })
  assert.deepEqual([[epoch, host], epoch, phase(to)], [other, 2, 'incoming'])
})

test('a prepareMove that takes up a crash after its bundle was written stays at moving where the portal cannot be reached, and unlocks where no bundle was written yet', async t => {
  // at is the step after which the first call ends
  for(const [at, stays] of [['move.bundle', 'moving'], ['move.moving', 'active']]) await t.test(at, async t => {
    const world = setup(t)
    const host = await world.start()
    const to = await world.offered()
    const out = join(world.dir, 'bundle')
    await assert.rejects(prepareMove({ host, destination: to.destination, out,
      onStep: name => { if(name === at) throw new Error('ended here') } }), { message: 'ended here' })
    await host.close()
    assert.deepEqual([phase(world.folder), existsSync(out)], ['moving', at === 'move.bundle'])
    const cut = world.portal()
    cut.cut()
    assert.deepEqual(await prepareMove({ dir: world.folder, secrets: hostSecrets({ dir: world.folder }), portal: cut, out }),
      { ok: false, code: 'portal_offline' })
    assert.deepEqual([phase(world.folder), record(world.folder).transfer === null], [stays, stays === 'active'])
  })
})

test('accept in a second folder that holds the same transfer is refused with transfer_used, and one host alone is active', async t => {
  const world = setup(t)
  const host = await world.start()
  const first = await world.offered('first'), second = await world.offered('second')
  // so that the bundle opens in the second folder too
  await second.secrets.set('transport', await first.secrets.get('transport'))
  const out = join(world.dir, 'bundle')
  const { transfer } = await prepareMove({ host, destination: first.destination, out })
  await world.accept(first, out, transfer)
  await assert.rejects(world.accept(second, out, transfer), { message: 'transfer_used' })
  assert.equal(record(second.folder).transfer.id, record(first.folder).transfer.id)
  assert.deepEqual([world.folder, first.folder, second.folder].map(phase), ['moving', 'active', 'incoming'])
})

// Another host takes the newest place at the portal.
async function promoteAnother (world) {
  const real = world.portal()
  const { epoch } = await real.read({ workspace })
  const destination = { machine: randomUUID(), key: 'other' }, transfer = randomUUID()
  await real.open({ workspace, transfer, kind: 'move', from: epoch, destination })
  assert.equal((await real.promote({ workspace, transfer, from: epoch, to: epoch + 1, destination })).ok, true)
}
const portalEpoch = world => JSON.parse(readFileSync(world.portalFile)).epoch

// A source whose move meets this at portal.open: the real open where it passes, another host promoted, one beat of
// the clock, and then the answer or the failure.
async function retiredDuringOpen (t, passes) {
  const world = setup(t)
  const real = world.portal()
  let host
  const portal = { ...real, open: async values => {
    // a first start opens one too
    if(values.kind !== 'move') return real.open(values)
    const said = passes ? await real.open(values) : null
    await promoteAnother(world)
    await world.clock.advance(5000)
    assert.deepEqual([host.fault, phase(world.folder)], ['host_retired', 'retired'])
    if(!passes) throw new Error('portal_offline')
    return said
  } }
  host = await world.start({ portal })
  const to = await world.offered()
  const out = join(world.dir, 'bundle')
  assert.deepEqual(await prepareMove({ host, destination: to.destination, out }), { ok: false, code: 'host_retired' })
  assert.deepEqual([phase(world.folder), existsSync(out)], ['retired', false])
  const refused = await owner(world, host).command({ action: 'notes.draft.new', input: { title: 'a', content: 'x' } })
  assert.equal(refused.problem, 'coordinator_offline')
  await host.close()
  const cut = world.portal()
  cut.cut()
  await assert.rejects(world.start({ portal: cut }), { message: 'host_retired' })
}

test('a source that its beat retired while portal.open of a move was awaited stays retired when the open fails, and the answer is host_retired',
  t => retiredDuringOpen(t, false))

test('a source that its beat retired while an open that passed was awaited makes no bundle and answers host_retired',
  t => retiredDuringOpen(t, true))

test('restore with fence true and no portal is refused with fence_needs_portal before anything is written', async t => {
  const world = setup(t)
  const host = await world.start()
  const recovery = await recoveryKeys()
  const backed = join(world.dir, 'backup')
  await backup({ host, out: backed, recipients: [recovery.publicKey] })
  const to = join(world.dir, 'restored')
  mkdirSync(to)
  const steps = []
  await assert.rejects(world.restore(to, backed, recovery, { portal: null, onStep: name => { steps.push(name) } }),
    { message: 'fence_needs_portal' })
  assert.deepEqual([readdirSync(to), steps], [[], []])
})

const written = folder => ['host.json', 'tombstones'].map(name => readFileSync(join(folder, name), 'utf8'))
const ends = name => { throw new Error('ended at ' + name) }

test('a restore taken up after a cut, whose transfer the portal has passed, ends with host_retired and its folder is not active', async t => {
  // cut right before the portal was asked to promote, and right after it took the promotion
  for(const taken of [false, true]) await t.test(taken ? 'after the promotion' : 'before the promotion', async t => {
    const world = setup(t)
    const host = await world.start()
    const recovery = await recoveryKeys()
    const backed = join(world.dir, 'backup')
    await backup({ host, out: backed, recipients: [recovery.publicKey] })
    await host.close()
    const to = join(world.dir, 'restored')
    mkdirSync(to)
    const real = world.portal()
    const portal = { ...real, promote: async values => {
      if(taken) await real.promote(values)
      ends('promote')
    } }
    await assert.rejects(world.restore(to, backed, recovery, { portal }), { message: 'ended at promote' })
    await promoteAnother(world)
    if(!taken) await promoteAnother(world)
    world.portal().disconnect('ended-meanwhile')
    const before = written(to), epoch = portalEpoch(world)
    await assert.rejects(world.restore(to, backed, recovery), { message: 'host_retired' })
    assert.deepEqual([phase(to), written(to), portalEpoch(world)], ['incoming', before, epoch])
    await assert.rejects(world.start({ folder: to }), { message: 'host_incoming' })
  })
})

test('accept called again after another host was promoted above its transfer ends with host_retired and its folder is not active', async t => {
  for(const taken of [false, true]) await t.test(taken ? 'after the promotion' : 'before the promotion', async t => {
    const world = setup(t)
    const host = await world.start()
    const to = await world.offered()
    const out = join(world.dir, 'bundle')
    const { transfer } = await prepareMove({ host, destination: to.destination, out })
    const at = taken ? 'accept.promote' : 'accept.fill'
    await assert.rejects(world.accept(to, out, transfer, { onStep: name => { if(name === at) ends(name) } }),
      { message: 'ended at ' + at })
    await promoteAnother(world)
    if(!taken) await promoteAnother(world)
    const before = written(to.folder), epoch = portalEpoch(world)
    await assert.rejects(world.accept(to, out, transfer), { message: 'host_retired' })
    assert.deepEqual([phase(to.folder), written(to.folder), portalEpoch(world)], ['incoming', before, epoch])
    await assert.rejects(world.start({ folder: to.folder }), { message: 'host_incoming' })
  })
})

test('offer refuses a folder that an earlier move has filled with not_blank', async t => {
  const world = setup(t)
  const host = await world.start()
  const to = await world.offered()
  const again = () => offer({ dir: to.folder, secrets: hostSecrets({ dir: to.folder }), program })
  // offered twice with nothing in between, it is still blank
  assert.deepEqual(await again(), to.destination)
  const out = join(world.dir, 'bundle')
  const { transfer } = await prepareMove({ host, destination: to.destination, out })
  await abortMove({ dir: world.folder, secrets: hostSecrets({ dir: world.folder }), portal: world.portal() })
  await assert.rejects(world.accept(to, out, transfer), { message: 'transfer_aborted' })
  assert.ok(existsSync(join(to.folder, 'engine.db')))
  await assert.rejects(again(), { message: 'not_blank' })
  // the record's transfer alone says so too
  rmSync(join(to.folder, 'engine.db'))
  await assert.rejects(again(), { message: 'not_blank' })
})

test('a restore taken up after a cut does not push aside a host that took exactly its epoch meanwhile: host_retired, and one promotion stands at the portal', async t => {
  const world = setup(t)
  const host = await world.start()
  const recovery = await recoveryKeys()
  const backed = join(world.dir, 'backup')
  await backup({ host, out: backed, recipients: [recovery.publicKey] })
  await host.close()
  const to = join(world.dir, 'restored')
  mkdirSync(to)
  const portal = { ...world.portal(), promote: async () => ends('promote') }
  await assert.rejects(world.restore(to, backed, recovery, { portal }), { message: 'ended at promote' })
  await promoteAnother(world)
  assert.equal(portalEpoch(world), record(to).transfer.to)
  const stands = () => world.portal().read({ workspace }).then(({ epoch, host }) => [epoch, host])
  const other = await stands(), before = written(to)
  await assert.rejects(world.restore(to, backed, recovery), { message: 'host_retired' })
  assert.deepEqual([await stands(), phase(to), written(to)], [other, 'incoming', before])
})
