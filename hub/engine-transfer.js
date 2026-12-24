// Contract 4F, BACKUP, RESTORE, MOVE: a workspace goes to another host or comes back on an empty one. Nothing is
// promoted before the destination holds all of it, and the portal's one conditional update lets one host through.
// A run that was cut off uses the values that stand in the record, so the same calls give the same answers.
import {randomUUID} from 'node:crypto'
import {existsSync, readFileSync} from 'node:fs'
import {mkdir, open, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises'
import {basename, isAbsolute, join, resolve} from 'node:path'
import {canonical, open as openBox, raw, recoveryKey, seal} from '../web/workspace-crypto.js'
import {realClock} from './engine-clock.js'
import {contractVersion, moves} from './engine-contract.js'
import {engineParts} from './engine-parts.js'
import {openRecord} from './engine-record.js'
import {openStore} from './engine-store.js'
import {flushFolder, openTombstones} from './engine-tombstones.js'
import {readBundle, writeBundle} from './workspace-bundle.js'
import {addItem, derived} from './workspace-import.js'
import {createUploads} from './workspace-uploads.js'

const tries = 3
const no = code => ({ok: false, code})
const listed = row => row.body?.files ?? []

// ---------------------------------------------------------------- what a bundle of a host holds

// The row of the document of the local Universe, by the ID that the import gives it (Contract 5.21, IDS).
const documentId = derived('local-universe')
const hostRow = (id, value) => ({table: 'host', id, revision: 0, text: JSON.stringify(value)})

const rowsOf = ({log, items}, secret, tombstones, pack, household) => [
  ...log.map(({seq, text}) => ({table: 'log', id: String(seq), revision: 0, text})),
  ...items.map(({table, id, text}) => ({table, id, revision: JSON.parse(text).revision ?? 0, text})),
  hostRow('operation', secret.toString('base64')),
  ...(pack ? [hostRow('universe', pack.envelopes)] : []),
  ...(tombstones ? [hostRow('tombstones', tombstones)] : []),
  // Contract 6.6, HOUSEHOLD: what hub/portable.js householdOf names, and nothing of WHAT IT NEVER HOLDS.
  ...(household ? [hostRow('household', household)] : [])
]

// The IDs of the rows of universes that come from a linked graph: its Universes and their entries.
function linkedOf(rows) {
  const linked = new Set(rows.filter(row => row.body?.origin === 'linked').map(row => row.id))
  for (const row of rows) if (linked.has(row.universe)) linked.add(row.id)
  return linked
}

// LINKED ROWS NEVER GO INTO A BUNDLE: neither they nor the uprev texts of their entries.
function withoutLinked(items) {
  const linked = linkedOf(items.filter(item => item.table === 'universes').map(item => JSON.parse(item.text)))
  if (!linked.size) return items
  const uprev = id => /^uprev_(.+)_\d+$/.exec(id)?.[1]
  return items.filter(
    ({table, id}) => !(table === 'universes' ? linked.has(id) : table === 'texts' && linked.has(uprev(id)))
  )
}

// The document row lists the files of the PACK, with scope and version. Where the store has none, one is made for
// the bundle alone, in the form of the import.
function withPack(items, pack, {workspace, account}) {
  const carried = {files: pack.files, scope: pack.scope, version: pack.version}
  const mine = item => item.table === 'universes' && item.id === documentId
  if (items.some(mine))
    return items.map(item => {
      if (!mine(item)) return item
      const row = JSON.parse(item.text)
      return {...item, text: JSON.stringify({...row, body: {...row.body, ...carried}})}
    })
  const made = []
  addItem(
    made,
    {workspace, account},
    'universes',
    'universe',
    documentId,
    'Local Universe',
    account,
    {entries: [], links: [], guidance: null, ...carried},
    {status: 'locked'}
  )
  return [...items, {table: 'universes', id: documentId, text: made[0].text}]
}

// Each file that has pieces to carry, with its uploads row where the upload may still go on. The files of a PACK
// come from the profile and not from the folder of the host.
function filesOf({items}, pack) {
  const rows = table => items.filter(item => item.table === table).map(item => JSON.parse(item.text))
  const files = new Map()
  for (const row of rows('media')) if (row.body?.pieces) files.set(row.id, null)
  for (const row of rows('universes'))
    if (!pack || row.id !== documentId) for (const file of listed(row)) files.set(file.id, null)
  // A clip lists one file (Contract 5.22).
  for (const row of rows('clips')) if (row.file) files.set(row.file.id, null)
  for (const row of rows('uploads')) if (row.state === 'open' || row.state === 'paused') files.set(row.file, row)
  return files
}

// What was read of an upload can be gone meanwhile, because it was discarded: then the snapshot is old.
const stale = cause => Object.assign(new Error('snapshot_stale'), {cause})

async function* piecesOf(files, uploads, pack) {
  // A box of the local Universe that went since the PACK was made: the PACK is old, as a snapshot can be.
  for (const {id, size, raw: digest, pieces} of pack?.files ?? []) {
    const read = index =>
      pack.read(id, index).catch(error => {
        throw stale(error)
      })
    const got = []
    for (let index = 0; index < pieces; index++) got.push(await raw(await read(index)))
    yield {file: id, size, raw: digest, pieces, got, read}
  }
  for (const [file, upload] of files) {
    const held = await uploads.pieces(file)
    if (!held) throw upload ? stale(new Error('not_found')) : new Error('not_found')
    if (!upload) {
      yield held
      continue
    }
    // got is that of the snapshot, because more pieces can have come since. One whose stored bytes no longer have
    // their raw is not there.
    const got = upload.got.map((digest, index) => (digest === null || held.got[index] === null ? null : digest))
    const read = index =>
      held.read(index).catch(error => {
        throw stale(error)
      })
    yield {file, size: upload.size, raw: upload.raw, pieces: upload.pieces, got, read}
  }
}

// One snapshot and the pieces that it names, sealed under the key that the record holds now.
async function write({out, bundle, purpose, record, snapshot, uploads, recipients, tombstones, universe, household}) {
  const {version, key} = record.keys.current()
  const last = snapshot.log.at(-1)
  const pack = (await universe?.pack({workspace: record.workspace, recipients})) ?? null
  const kept = withoutLinked(snapshot.items)
  const carried = {log: snapshot.log, items: pack ? withPack(kept, pack, record) : kept}
  return writeBundle({
    dir: out,
    head: {bundle, workspace: record.workspace, account: record.account, keyVersion: version, purpose},
    rows: rowsOf(carried, record.secret('operation'), tombstones, pack, household),
    files: piecesOf(filesOf(carried, pack), uploads, pack),
    unresolved: [],
    key,
    recipients,
    inventory: {epoch: record.epoch, machine: record.machine, seq: last ? JSON.parse(last.text).at(-1).seq : 0}
  })
}

// household is the HOUSEHOLD of Contract 6.6. A host that the assembly made gives its own.
export async function backup({host, out, recipients, universe = null, household = host.household?.() ?? null}) {
  const {record, store} = host.inside
  if (existsSync(out)) throw new Error('bundle_exists')
  for (let count = 1; ; count++) {
    try {
      const made = await write({
        out,
        purpose: 'backup',
        record,
        snapshot: store.snapshot(),
        uploads: host.uploads,
        recipients,
        universe,
        household
      })
      const at = made.inventory.madeAt
      record.update({backups: [...record.backups, {bundle: made.bundle, at, checked: null}]})
      return {bundle: made.bundle, at}
    } catch (error) {
      if (error.message === 'snapshot_stale' && count < tries) continue
      await rm(resolve(out) + '.part', {recursive: true, force: true})
      throw error.cause ?? error
    }
  }
}

// Reading a bundle needs a recipient, so this is apart from backup().
export async function checkBackup({dir, publicKey, secret, record = null}) {
  let bundle
  try {
    bundle = await readBundle({dir, publicKey, privateKey: await recoveryKey({publicKey, secret})})
  } catch (error) {
    if (error.message === 'bundle_damaged') return {ok: false, at: null}
    throw error
  }
  record?.update({
    backups: record.backups.map(each => (each.bundle === bundle.head.bundle ? {...each, checked: Date.now()} : each))
  })
  return {ok: true, at: bundle.inventory.madeAt}
}

// ---------------------------------------------------------------- what a destination does with a bundle

async function keepKeys(record, bundle) {
  const version = bundle.head.keyVersion
  await record.keep('workspace.' + version, Buffer.from(bundle.key))
  const operation = bundle.rows().find(row => row.table === 'host' && row.id === 'operation')
  await record.keep('operation', Buffer.from(JSON.parse(operation.text), 'base64'))
  record.update({keyVersion: version})
}

// The HOUSEHOLD of a bundle waits in the folder of the new host as household.json, flushed, until the next start of
// Luma takes it into luma.json (hub/portable.js, takeOver). It holds no key and no credential.
async function keepHousehold(dir, bundle) {
  const row = bundle.rows().find(row => row.table === 'host' && row.id === 'household')
  if (!row) return
  const path = join(dir, 'household.json')
  const handle = await open(path + '.part', 'w', 0o600)
  try {
    await handle.writeFile(row.text)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(path + '.part', path)
  flushFolder(dir)
}

// The pieces in the form of a host's folder, then the store's rows and the pieces are read back and compared. A
// store that a cut run has filled is only compared.
async function fill({dir, record, program, bundle}) {
  const {workspace, account, keyVersion} = bundle.head
  const key = bundle.key
  const place = (file, index) => [account, workspace, 'chunk', file, index, keyVersion]
  const version = Buffer.alloc(4)
  version.writeUInt32BE(keyVersion)
  const chunks = join(dir, 'chunks')
  for (const [file, , , pieces, got] of bundle.inventory.files) {
    const folder = join(chunks, file)
    await mkdir(folder, {recursive: true, mode: 0o700})
    for (let index = 0; index < pieces; index++) {
      if (got[index] === null) continue
      const path = join(folder, String(index))
      const handle = await open(path + '.part', 'w', 0o600)
      try {
        await handle.writeFile(Buffer.concat([version, await seal(key, place(file, index), bundle.piece(file, index))]))
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(path + '.part', path)
    }
    flushFolder(folder)
  }
  if (bundle.inventory.files.length) {
    flushFolder(chunks)
    flushFolder(dir)
  }

  const rows = bundle.rows().filter(row => row.table !== 'host')
  const log = rows
    .filter(row => row.table === 'log')
    .map(({id, text}) => ({seq: Number(id), text}))
    .sort((a, b) => a.seq - b.seq)
  const items = rows.filter(row => row.table !== 'log').map(({table, id, text}) => ({table, id, text}))
  const store = openStore({
    file: join(dir, 'engine.db'),
    key: record.secret('store'),
    id: record.storeId,
    machine: record.machine,
    program
  })
  const misses = []
  await store.open()
  try {
    let found = store.snapshot()
    if (!found.log.length && !found.items.length) {
      store.fill({log, items})
      found = store.snapshot()
    }
    const named = row => canonical(row.seq === undefined ? [row.table, row.id] : ['log', String(row.seq)])
    const wanted = new Map([...log, ...items].map(row => [named(row), row.text]))
    for (const row of [...found.log, ...found.items]) {
      if (wanted.get(named(row)) !== row.text) misses.push(JSON.parse(named(row)))
      wanted.delete(named(row))
    }
    for (const name of wanted.keys()) misses.push(JSON.parse(name))
  } finally {
    store.close()
  }

  for (const [file, , , pieces, got] of bundle.inventory.files) {
    for (let index = 0; index < pieces; index++) {
      if (got[index] === null) continue
      let bytes = null
      try {
        const stored = await readFile(join(chunks, file, String(index)))
        bytes = await openBox(key, place(file, index), stored.subarray(4))
      } catch (error) {
        if (error.message !== 'box_refused' && error.code !== 'ENOENT') throw error
      }
      if (!bytes || (await raw(bytes)) !== got[index]) misses.push([file, index])
    }
  }
  if (misses.length) throw Object.assign(new Error('import_differs'), {places: misses})
}

const lockedOf = bundle =>
  bundle
    .rows()
    .filter(row => row.table === 'universes')
    .map(row => row.id)

// The PACK of a bundle (Contract 5.21), or null where its host handed in no CARRY or had no local Universe.
function packOf(bundle) {
  const rows = bundle.rows()
  const envelopes = rows.find(row => row.table === 'host' && row.id === 'universe')
  const document = rows.find(row => row.table === 'universes' && row.id === documentId)
  if (!envelopes || !document) return null
  const {scope, version, files} = JSON.parse(document.text).body
  return {
    scope,
    version,
    files,
    envelopes: JSON.parse(envelopes.text),
    read: async (file, index) => bundle.piece(file, index)
  }
}
const keyCame = (pack, recipient) => !!pack?.envelopes.some(envelope => envelope.recipient === recipient)

function lostBy(backupAt, locked) {
  return [
    'work after the backup of ' + new Date(backupAt).toISOString(),
    'deletions after the backup: what was deleted or undone since is there again, such as a clip that was deleted and a lesson that was undone',
    'device pairings: each device is enrolled again',
    'provider sign-ins',
    'system permissions',
    ...(locked.length ? ['the local Universe cannot be opened here: its key did not come'] : [])
  ]
}

// ---------------------------------------------------------------- restore

// A folder is blank, or holds what a restore of this same bundle left when it was cut off.
function judgeBlank(dir, bundle) {
  const path = join(dir, 'host.json'),
    store = existsSync(join(dir, 'engine.db'))
  if (!existsSync(path)) {
    if (store) throw new Error('not_blank')
    return
  }
  const {phase, transfer} = JSON.parse(readFileSync(path, 'utf8'))
  const mine = transfer?.kind === 'restore' && transfer.bundle === bundle
  // Cut off before anything of a bundle was recorded: keys alone were made.
  const early = phase === 'incoming' && !transfer && !store
  if (!early && !(mine && (phase === 'incoming' || phase === 'active'))) throw new Error('not_blank')
}

export async function restore({dir, from, recovery, secrets, portal = null, fence, program, onStep, universe = null}) {
  const step = number => onStep?.('restore.' + number)
  if (fence && !portal) throw new Error('fence_needs_portal')
  const stands = existsSync(join(dir, 'host.json')) || existsSync(join(dir, 'engine.db'))
  const read = async () =>
    readBundle({dir: from, publicKey: recovery.publicKey, privateKey: await recoveryKey(recovery)})

  // 1. A folder that is not blank is judged by the bundle's name, which only a bundle that reads whole gives.
  let bundle = stands ? await read() : null
  if (stands) judgeBlank(dir, bundle.head.bundle)
  await step(1)
  // 2
  bundle ??= await read()
  await step(2)
  // With a CARRY and an envelope for this recipient the key of the local Universe comes.
  const pack = universe ? packOf(bundle) : null
  let locked = keyCame(pack, recovery.publicKey) ? [] : lockedOf(bundle)
  const backupAt = bundle.inventory.madeAt
  const answer = epoch => ({epoch, backupAt, lost: lostBy(backupAt, locked), locked})

  // 3
  await mkdir(dir, {recursive: true, mode: 0o700})
  const record = await openRecord({dir, secrets, program, incoming: true})
  if (record.phase === 'active') return answer(record.epoch)
  await keepKeys(record, bundle)
  await step(3)

  const {workspace, account} = bundle.head
  const bundled = bundle.inventory.epoch ?? 0
  const destination = {machine: record.machine, key: record.hostKey}
  const prefix = 'restore_' + bundle.head.bundle + '_' + record.machine + '_'
  let transfer = record.transfer,
    epoch,
    statement
  const standing = transfer
  for (let count = transfer ? Number(transfer.id.slice(prefix.length)) : 1, attempt = 1; ; count++, attempt++) {
    // 4: what was ended since the backup stays ended. The tombstones first.
    let there = null
    if (portal) {
      there = await portal.read({workspace})
      // A call that began with a transfer standing ends here once a later promotion has overtaken that transfer, also
      // one made while this call runs: the folder stays incoming. A cut-off promotion of this machine names this
      // machine, and goes on.
      if (
        standing &&
        (there.epoch > standing.to || (there.epoch === standing.to && there.host.machine !== record.machine))
      )
        throw new Error('host_retired')
      const tombstones = openTombstones({file: join(dir, 'tombstones')})
      tombstones.add([
        ...there.tombstones,
        ...there.pending.filter(row => row.to === 'ended').map(row => row.connection)
      ])
      tombstones.close()
      record.update({pending: there.pending, portalRead: Date.now()})
    }
    await step(4)

    // 5: the transfer is written before the portal is asked.
    if (!transfer) {
      const from = portal ? there.epoch : bundled
      transfer = {
        id: prefix + count,
        kind: 'restore',
        side: 'destination',
        from,
        to: Math.max(from, bundled) + 1,
        machine: bundle.inventory.machine,
        destination: {...destination, transport: record.transportKey},
        bundle: bundle.head.bundle,
        backupAt,
        locked
      }
      record.update({transfer})
    }
    if (!portal) {
      epoch = transfer.to
      statement = null
      break
    }
    const asked = {workspace, transfer: transfer.id, from: transfer.from, destination}
    let said = await portal.open({...asked, kind: 'restore'})
    if (said.ok) said = await portal.promote({...asked, to: transfer.to})
    if (said.ok) {
      ;({epoch, statement} = said)
      break
    }
    // Another host was promoted in between: a new transfer with the next count.
    if (said.code !== 'epoch_moved' || attempt >= tries) throw new Error(said.code)
    transfer = null
  }
  await step(5)

  // 6
  await fill({dir, record, program, bundle})
  await keepHousehold(dir, bundle)
  if (pack) {
    const unpacked = await universe.unpack({
      pack,
      workspace,
      publicKey: recovery.publicKey,
      privateKey: await recoveryKey(recovery)
    })
    if (!unpacked.ok) locked = lockedOf(bundle)
  }
  await step(6)

  // 7: the next start leaves behind what a restore leaves behind, before any door opens.
  record.update({epoch, statement, workspace, account, made: true, phase: 'active', transfer})
  await step(7)
  return answer(epoch)
}

// ---------------------------------------------------------------- move

export async function offer({dir, secrets, program}) {
  await mkdir(dir, {recursive: true, mode: 0o700})
  // A folder that an earlier move has filled takes no second one, and says so before a source is locked.
  if (existsSync(join(dir, 'engine.db'))) throw new Error('not_blank')
  const record = await openRecord({dir, secrets, program, incoming: true})
  if (record.phase !== 'incoming' || record.transfer) throw new Error('not_blank')
  return {machine: record.machine, key: record.hostKey, transport: record.transportKey}
}

async function sourceRecord(dir, secrets) {
  if (!existsSync(join(dir, 'host.json'))) throw new Error('not_found')
  return openRecord({dir, secrets})
}
const moving = record => record.phase === 'moving' && record.transfer?.side === 'source'
// What is not readable at the new host. With a CARRY the local Universe goes along, and the linked rows are left.
function lockedAt(rows, universe) {
  const linked = universe ? linkedOf(rows) : null
  return rows.filter(row => !linked || linked.has(row.id)).map(row => row.id)
}

// The bundle bears the ID of its transfer, so that one which stands already is known to be of this move.
async function moveBundle({dir, record, out, universe, household}) {
  const {transfer} = record
  const head = join(out, 'head.json')
  if (existsSync(head) && JSON.parse(readFileSync(head, 'utf8')).bundle === transfer.id) return
  const store = openStore({
    file: join(dir, 'engine.db'),
    key: record.secret('store'),
    id: record.storeId,
    machine: record.machine,
    program: record.program
  })
  const journal = engineParts.journal({
    store,
    clock: realClock(),
    moves,
    versions: [contractVersion, contractVersion - 1]
  })
  try {
    const uploads = createUploads({
      journal,
      clock: realClock(),
      workspace: record.workspace,
      account: record.account,
      folder: dir,
      keys: record.keys
    })
    const tombstones = openTombstones({file: join(dir, 'tombstones')})
    const ended = tombstones.list()
    tombstones.close()
    for (let count = 1; ; count++) {
      try {
        await write({
          out,
          bundle: transfer.id,
          purpose: 'move',
          record,
          snapshot: store.snapshot(),
          uploads,
          recipients: [transfer.destination.transport],
          tombstones: ended,
          universe,
          household
        })
        break
      } catch (error) {
        // Only a PACK goes stale here: the host is closed.
        if (!universe || error.message !== 'snapshot_stale' || count >= tries) throw error
      }
    }
  } finally {
    await journal.close()
  }
}

// Asks the portal to open the transfer of the record. Where it is refused or cannot be reached, the answer is its
// code, and the source is unlocked where nothing can have been promoted: no call has answered with this transfer
// yet, or it was aborted. The host's beat goes on while the portal is asked, so the record is looked at again: one
// that was retired meanwhile stays so.
async function openMove({record, portal}) {
  const {id, from, destination} = record.transfer
  let said
  try {
    said = await portal.open({
      workspace: record.workspace,
      transfer: id,
      kind: 'move',
      from,
      destination: {machine: destination.machine, key: destination.key}
    })
  } catch (error) {
    if (error.message !== 'portal_offline') throw error
    said = no('portal_offline')
  }
  if (record.phase === 'retired') return no('host_retired')
  if (said.ok) return null
  if (
    moving(record) &&
    record.transfer.id === id &&
    (record.transfer.bundle === null || said.code === 'transfer_aborted')
  )
    record.update({phase: 'active', transfer: null})
  return no(said.code)
}

async function finishBundle({dir, record, out, step, universe, household}) {
  // A beat may have retired the source until its host was closed: then it makes no bundle.
  if (record.phase === 'retired') return no('host_retired')
  await moveBundle({dir, record, out, universe, household})
  const transfer = {...record.transfer, bundle: record.transfer.id}
  record.update({transfer})
  await step('bundle')
  return {transfer}
}

export async function prepareMove({
  host,
  destination,
  dir,
  secrets,
  portal,
  out,
  onStep,
  universe = null,
  household = host?.household?.() ?? null
}) {
  const step = name => onStep?.('move.' + name)
  // A crash after moving: every value is that of the record.
  if (!host) {
    if (!portal) return no('move_needs_portal')
    const record = await sourceRecord(dir, secrets)
    if (!moving(record)) return no(record.phase === 'retired' ? 'host_retired' : 'not_moving')
    const refused = await openMove({record, portal})
    if (refused) return refused
    await step('open')
    return finishBundle({dir, record, out, step, universe, household})
  }

  const {inside} = host
  const {record} = inside
  if (!inside.portal) return no('move_needs_portal')
  if (existsSync(out)) throw new Error('bundle_exists')
  const drained = await host.drain()
  if (!drained.ready) return {blocks: drained.blocks}
  await step('drain')
  if (record.phase !== 'active') {
    host.resume()
    return no('host_' + record.phase)
  }
  record.update({
    phase: 'moving',
    transfer: {
      id: randomUUID(),
      kind: 'move',
      side: 'source',
      from: record.epoch,
      to: record.epoch + 1,
      machine: record.machine,
      destination: {machine: destination.machine, key: destination.key, transport: destination.transport},
      bundle: null,
      backupAt: null,
      locked: lockedAt(host.view.rows('universes'), universe)
    }
  })
  await step('moving')
  const refused = await openMove({record, portal: inside.portal})
  if (refused) {
    if (record.phase === 'active') host.resume()
    return refused
  }
  await step('open')
  await host.close()
  return finishBundle({dir: inside.dir, record, out, step, universe, household})
}

export async function accept({dir, secrets, from, transfer, portal, onStep, universe = null}) {
  const step = name => onStep?.('accept.' + name)
  if (!existsSync(join(dir, 'host.json'))) throw new Error('not_found')
  const record = await openRecord({dir, secrets, incoming: true})
  if (record.phase === 'active' && record.transfer?.id === transfer.id) return {epoch: record.epoch}
  if (record.phase !== 'incoming') throw new Error('not_blank')
  const mine = {...transfer, side: 'destination'}
  // It goes into the own record first.
  record.update({transfer: mine})

  const bundle = await readBundle({dir: from, publicKey: record.transportKey, privateKey: record.secret('transport')})
  // A bundle of another move, such as one that was aborted, holds an older state.
  if (bundle.head.bundle !== transfer.bundle || bundle.inventory.epoch !== transfer.from)
    throw Object.assign(new Error('bundle_damaged'), {place: ['head', null]})
  await keepKeys(record, bundle)
  await step('read')

  const {program} = record
  await fill({dir, record, program, bundle})
  await keepHousehold(dir, bundle)
  const ended = bundle.rows().find(row => row.table === 'host' && row.id === 'tombstones')
  const tombstones = openTombstones({file: join(dir, 'tombstones')})
  tombstones.add(ended ? JSON.parse(ended.text) : [])
  tombstones.close()
  // The key of the local Universe, after the pieces and before the promotion.
  const pack = universe ? packOf(bundle) : null
  if (pack)
    await universe.unpack({
      pack,
      workspace: bundle.head.workspace,
      publicKey: record.transportKey,
      privateKey: record.secret('transport')
    })
  await step('fill')

  // Only now, with all of it here. A later promotion that has passed this transfer has overtaken the move. The
  // destination that is named is this host's own, so that a second one that was handed the same transfer is refused
  // by the portal.
  const {workspace, account} = bundle.head
  if ((await portal.read({workspace})).epoch > transfer.to) throw new Error('host_retired')
  const said = await portal.promote({
    workspace,
    transfer: transfer.id,
    from: transfer.from,
    to: transfer.to,
    destination: {machine: record.machine, key: record.hostKey}
  })
  if (!said.ok) throw new Error(said.code)
  await step('promote')

  record.update({
    epoch: said.epoch,
    statement: said.statement,
    workspace,
    account,
    made: true,
    phase: 'active',
    transfer: mine
  })
  await step('record')
  return {epoch: said.epoch}
}

export async function abortMove({dir, secrets, portal}) {
  const record = await sourceRecord(dir, secrets)
  if (record.phase === 'retired') return no('transfer_promoted')
  if (!moving(record)) return {ok: true}
  // The abort is recorded before the source unlocks.
  const said = await portal.abort({workspace: record.workspace, transfer: record.transfer.id})
  if (!said.ok) return no(said.code)
  record.update({phase: 'active', transfer: null})
  return {ok: true}
}

export async function finishMove({dir, secrets, portal, accepted}) {
  const record = await sourceRecord(dir, secrets)
  if (record.phase === 'retired') return {ok: true}
  const locked = record.transfer?.locked ?? []
  const refused = {ok: false, code: 'not_confirmed', locked}
  // Data that was readable here is not readable at the new host until the owner has accepted that.
  if (!moving(record) || locked.some(id => !accepted.includes(id))) return refused
  const there = await portal.read({workspace: record.workspace})
  if (there.host?.machine === record.machine || there.epoch <= record.epoch) return refused
  record.update({phase: 'retired', transfer: null})
  return {ok: true}
}

// ---------------------------------------------------------------- Change coordinator, as the owner's app calls it

const refusedBy = (code, status = 400) => Object.assign(Error(code), {code, status})
const word = value => typeof value === 'string' && value.length > 0 && value.length <= 2048

// The code that the new computer shows and the old one takes: its machine ID and public keys, no secret.
export const offerCode = destination => Buffer.from(JSON.stringify(destination)).toString('base64url')
function destinationOf(code) {
  try {
    const {machine, key, transport} = JSON.parse(Buffer.from(code, 'base64url').toString())
    if (word(machine) && word(key) && word(transport)) return {machine, key, transport}
  } catch {}
  throw refusedBy('invalid_input')
}

// A Luma that holds nothing of its own yet. Only such a one takes a move or a backup.
function blankLuma(view) {
  const own = ['notes', 'chats', 'workflows', 'goals', 'schedules'].some(table => view.rows(table).length)
  return !own && view.rows('universes').every(row => row.body?.origin === 'linked')
}

// The folder that the old computer wrote: the one named, or the newest one in it.
async function movedTo(folder) {
  if (existsSync(join(folder, 'transfer.json'))) return folder
  const names = await readdir(folder).catch(() => [])
  const newest = names
    .filter(name => name.startsWith('luma-move-') && existsSync(join(folder, name, 'transfer.json')))
    .sort()
    .at(-1)
  if (!newest) throw refusedBy('no_move', 404)
  return join(folder, newest)
}

/**
 * The doors of a move (Contract 6.6, MOVE), for the owner in the app alone. incoming is the folder beside the engine
 * that runs, which the next start puts in its place. portal answers null where there is no portal account. backups
 * are those of hub/backup-doors.js, and open is its openBackup.
 */
export function createMoveDoors({
  host,
  dir,
  incoming,
  secrets,
  portal,
  backups,
  open,
  devices = null,
  carry = null,
  clock = realClock()
}) {
  const program = host.inside.program
  const came = () => secrets(incoming)

  async function offerHere({view}) {
    if (!blankLuma(view)) throw refusedBy('not_blank', 409)
    return {ok: true, code: offerCode(await offer({dir: incoming, secrets: came(), program}))}
  }

  async function prepare({input: {code, folder}}) {
    const destination = destinationOf(code)
    if (!word(folder) || !isAbsolute(folder) || !existsSync(folder)) throw refusedBy('folder_missing')
    if (!portal()) return no('move_needs_portal')
    // Backups that are on: one is made first.
    if (backups.on()) await backups.now()
    const out = join(folder, 'luma-move-' + new Date(clock.now()).toISOString().replace(/[^0-9]/g, ''))
    await mkdir(out, {mode: 0o700})
    const made = await prepareMove({host, destination, out: join(out, 'bundle'), universe: carry})
    if (made.blocks || made.ok === false) {
      await rm(out, {recursive: true, force: true})
      return made.blocks ? {ok: false, code: 'blocked', blocks: made.blocks} : made
    }
    await writeFile(join(out, 'transfer.json'), JSON.stringify(made.transfer), {mode: 0o600, flush: true})
    return {ok: true, name: basename(out)}
  }

  async function acceptHere({view, input: {folder}}) {
    if (!blankLuma(view)) throw refusedBy('not_blank', 409)
    if (!word(folder) || !isAbsolute(folder)) throw refusedBy('folder_missing')
    const way = portal()
    if (!way) return no('move_needs_portal')
    const from = await movedTo(folder)
    const transfer = JSON.parse(await readFile(join(from, 'transfer.json'), 'utf8'))
    await accept({dir: incoming, secrets: came(), from: join(from, 'bundle'), transfer, portal: way, universe: carry})
    return {ok: true}
  }

  async function openHere({view, input: {from, secret}}) {
    if (!blankLuma(view)) throw refusedBy('not_blank', 409)
    if (!word(from) || !isAbsolute(from)) throw refusedBy('folder_missing')
    const way = portal()
    return open({dir: incoming, from, secret, secrets: came(), program, carry, portal: way, fence: !!way})
  }

  // Without a portal account: the last backup is made with nothing running, then this computer writes no more. The
  // mark makes the next start ask which computer stays.
  async function retire() {
    if (!backups.on()) return no('not_chosen')
    const drained = await host.drain()
    if (!drained.ready) return {ok: false, code: 'blocked', blocks: drained.blocks}
    try {
      await backups.now()
      await writeFile(join(dir, 'coordinator-move.json'), JSON.stringify({retired: clock.now()}), {
        mode: 0o600,
        flush: true
      })
    } catch (error) {
      host.resume()
      throw error
    }
    await host.close()
    return {ok: true}
  }

  // Devices of the earlier computer that wait for the owner to say which paired one each is. devices is that of the
  // assembly, over today's hub: list() and match({device, was}).
  const waiting = () => ({ok: true, ...(devices?.list() ?? {waiting: [], devices: []})})
  function matched({input}) {
    if (!word(input.device) || !word(input.was) || !devices?.match(input)) throw refusedBy('invalid_input')
    return waiting()
  }

  const entry = (fields, run) =>
    Object.freeze({
      read: true,
      long: true,
      through: null,
      lane: () => null,
      run: async call => {
        const {requester, channel, input} = call
        if (channel?.via !== 'app' || requester?.account?.standing !== 'owner') throw refusedBy('not_owner', 403)
        if (!input || Object.keys(input).sort().join() !== fields) throw refusedBy('invalid_input')
        return run(call)
      }
    })

  return Object.freeze({
    'move.offer': entry('', offerHere),
    'move.prepare': entry('code,folder', prepare),
    'move.accept': entry('folder', acceptHere),
    'move.retire': entry('', retire),
    'move.waiting': entry('', waiting),
    'move.match': entry('device,was', matched),
    'backup.open': entry('from,secret', openHere)
  })
}
