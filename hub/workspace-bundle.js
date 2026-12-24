// Contract 4F, BUNDLE: a folder that carries a workspace sealed. head.json is neither secret nor trusted.
// records and chunks/<file>/<index> hold boxes, and inventory is the sealed list of what has to be there.
import {createDecipheriv, createHash, randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {lstat, mkdir, open, readFile, readdir, rename, rm} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {canonical, open as openBox, raw, seal, unwrap, wrap} from '../web/workspace-crypto.js'

const format = 'luma.bundle'
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})

const damaged = (...place) => Object.assign(Error('bundle_damaged'), {place})
const toText = bytes => Buffer.from(bytes).toString('base64url')
const fromText = text => new Uint8Array(Buffer.from(String(text), 'base64url'))
const plainName = name => typeof name === 'string' && !!name && name !== '.' && name !== '..' && !/[/\\\0]/.test(name)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

const placesOf = ({account, workspace, keyVersion}) => ({
  row: (table, id, revision) => [account, workspace, table, id, revision, keyVersion],
  piece: (file, index) => [account, workspace, 'chunk', file, index, keyVersion],
  inventory: bundle => [account, workspace, 'inventory', bundle, 0, keyVersion]
})

// A piece: four bytes with the keyVersion, the highest first, then its box. A host's folder holds the same form.
function openPiece(key, head, file, index, bytes) {
  if (bytes.length < 32 || bytes.readUInt32BE(0) !== head.keyVersion) throw damaged(file, index)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16))
    decipher.setAAD(Buffer.from(canonical(['luma.workspace.v1', ...placesOf(head).piece(file, index)])))
    decipher.setAuthTag(bytes.subarray(-16))
    return new Uint8Array(Buffer.concat([decipher.update(bytes.subarray(16, -16)), decipher.final()]))
  } catch {
    throw damaged(file, index)
  }
}

const readPiece = (dir, file, index) => {
  try {
    return readFileSync(join(dir, 'chunks', file, String(index)))
  } catch (error) {
    if (error.code === 'ENOENT') throw damaged(file, index)
    throw error
  }
}

async function flushed(path, data) {
  const handle = await open(path, 'w', 0o600)
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
}
// 'r+' because Windows does not flush a handle that may only read.
async function flushAgain(path) {
  const handle = await open(path, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}
async function stands(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
// A system that cannot flush a folder is passed over.
async function flushFolder(path) {
  let handle
  try {
    handle = await open(path, 'r')
    await handle.sync()
  } catch (error) {
    if (!['EISDIR', 'EPERM', 'EINVAL', 'ENOTSUP', 'EACCES'].includes(error.code)) throw error
  } finally {
    await handle?.close()
  }
}

// The size and raw of a file are judged only when it is whole. A missing piece is one that has not arrived.
function wholeness([file, size, digest, pieces, got]) {
  if (!Array.isArray(got) || got.length !== pieces) throw damaged(file, null)
  const hash = createHash('sha256')
  let length = 0
  return {
    add(bytes, index) {
      if (sha(bytes) !== got[index]) throw damaged(file, index)
      hash.update(bytes)
      length += bytes.length
    },
    end() {
      if (!got.includes(null) && (length !== size || hash.digest('hex') !== digest)) throw damaged(file, null)
    }
  }
}

export async function writeBundle({dir, head, rows, files, unresolved, key, recipients, inventory}) {
  dir = resolve(dir)
  if (await stands(dir)) throw Error('bundle_exists')
  // All rows are judged before anything is written: two with one ID could not be read back.
  const given = [],
    ids = new Set()
  for await (const row of rows) {
    const id = JSON.stringify([row.table, row.id])
    if (ids.has(id)) throw Error('invalid_input')
    ids.add(id)
    given.push(row)
  }
  const part = dir + '.part'
  const bundle = head.bundle ?? randomUUID()
  const full = {
    format,
    v: 1,
    bundle,
    workspace: head.workspace,
    account: head.account,
    keyVersion: head.keyVersion,
    madeAt: head.madeAt ?? Date.now(),
    purpose: head.purpose,
    epoch: inventory.epoch,
    keys: []
  }
  for (const recipient of recipients)
    full.keys.push(await wrap({key, keyVersion: full.keyVersion, workspace: full.workspace, recipient}))
  const places = placesOf(full)
  await mkdir(join(part, 'chunks'), {recursive: true, mode: 0o700})

  const counts = {},
    listed = [],
    lines = []
  for (const {table, id, revision, text} of given) {
    const bytes = encoder.encode(text)
    counts[table] = (counts[table] ?? 0) + 1
    listed.push([table, id, revision, await raw(bytes)])
    lines.push(
      JSON.stringify({table, id, revision, box: toText(await seal(key, places.row(table, id, revision), bytes))}) + '\n'
    )
  }

  const carried = [],
    wanted = new Map()
  for await (const {file, size, raw: digest, pieces, got, read} of files) {
    if (!plainName(file) || wanted.has(file)) throw damaged(file, null)
    const entry = [file, size, digest, pieces, got]
    const whole = wholeness(entry)
    const folder = join(part, 'chunks', file)
    await mkdir(folder, {recursive: true, mode: 0o700})
    const names = new Set()
    for (let index = 0; index < pieces; index++) {
      if (got[index] === null) continue
      const path = join(folder, String(index))
      // A piece of an earlier try stays where it opens under this key and has the same raw.
      let bytes
      try {
        bytes = openPiece(key, full, file, index, await readFile(path))
      } catch (error) {
        if (error.code !== 'ENOENT' && error.message !== 'bundle_damaged') throw error
      }
      const kept = bytes && sha(bytes) === got[index]
      if (!kept) bytes = await read(index)
      whole.add(bytes, index)
      // The try that wrote a kept piece may have been killed before its flush.
      if (kept) await flushAgain(path)
      else {
        const version = Buffer.alloc(4)
        version.writeUInt32BE(full.keyVersion)
        await flushed(path, Buffer.concat([version, await seal(key, places.piece(file, index), bytes)]))
      }
      names.add(String(index))
    }
    whole.end()
    wanted.set(file, names)
    carried.push(entry)
  }

  // What an earlier try left and this one does not name goes, by its own path.
  for (const file of await readdir(join(part, 'chunks'))) {
    const folder = join(part, 'chunks', file)
    if (!wanted.has(file)) {
      await rm(folder, {recursive: true, force: true})
      continue
    }
    for (const name of await readdir(folder))
      if (!wanted.get(file).has(name)) await rm(join(folder, name), {force: true})
    await flushFolder(folder)
  }

  const sealed = {
    counts,
    rows: listed,
    files: carried,
    unresolved,
    epoch: inventory.epoch,
    machine: inventory.machine,
    seq: inventory.seq,
    purpose: full.purpose,
    madeAt: full.madeAt
  }
  await flushed(join(part, 'records'), lines.join(''))
  await flushed(
    join(part, 'inventory'),
    toText(await seal(key, places.inventory(bundle), encoder.encode(JSON.stringify(sealed))))
  )
  await flushed(join(part, 'head.json'), JSON.stringify(full))
  await flushFolder(join(part, 'chunks'))
  await flushFolder(part)
  await rename(part, dir)
  await flushFolder(dirname(dir))
  return {bundle, inventory: sealed}
}

async function part(dir, name) {
  try {
    return await readFile(join(dir, name), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') throw damaged(name, null)
    throw error
  }
}
const parsed = (text, ...place) => {
  try {
    return JSON.parse(text)
  } catch {
    throw damaged(...place)
  }
}

// The first envelope for this recipient that opens gives the workspace key.
async function bundleKey(head, publicKey, privateKey) {
  for (const envelope of head.keys) {
    let key
    try {
      key = await unwrap({envelope, workspace: head.workspace, publicKey, privateKey})
    } catch (error) {
      if (error.message === 'box_refused') continue
      throw error
    }
    if (envelope.keyVersion !== head.keyVersion) throw damaged('head', null)
    return key
  }
  throw Error('no_recipient')
}

export async function readBundle({dir, publicKey, privateKey}) {
  const head = parsed(await part(dir, 'head.json'), 'head', null)
  if (head?.format !== format || !Number.isInteger(head.v)) throw damaged('head', null)
  if (head.v > 1) throw Error('bundle_newer')
  if (head.v !== 1 || !Array.isArray(head.keys)) throw damaged('head', null)
  const key = await bundleKey(head, publicKey, privateKey)
  const places = placesOf(head)

  let inventory
  try {
    const box = fromText(await part(dir, 'inventory'))
    inventory = JSON.parse(decoder.decode(await openBox(key, places.inventory(head.bundle), box)))
  } catch (error) {
    if (error.message !== 'box_refused') throw error
    throw damaged('inventory', head.bundle)
  }
  for (const name of ['epoch', 'purpose', 'madeAt']) if (head[name] !== inventory[name]) throw damaged('head', null)

  const named = (table, id) => JSON.stringify([table, id])
  const found = new Map()
  for (const [number, line] of (await part(dir, 'records')).split('\n').entries()) {
    if (!line) continue
    const record = parsed(line, 'records', number)
    if (typeof record?.table !== 'string') throw damaged('records', number)
    if (found.has(named(record.table, record.id))) throw damaged(record.table, record.id)
    found.set(named(record.table, record.id), record)
  }
  const rows = [],
    counts = {}
  for (const [table, id, revision, digest] of inventory.rows) {
    const record = found.get(named(table, id))
    if (!record || record.revision !== revision) throw damaged(table, id)
    found.delete(named(table, id))
    let bytes
    try {
      bytes = await openBox(key, places.row(table, id, revision), fromText(record.box))
    } catch {
      throw damaged(table, id)
    }
    if ((await raw(bytes)) !== digest) throw damaged(table, id)
    rows.push({table, id, revision, text: decoder.decode(bytes)})
    counts[table] = (counts[table] ?? 0) + 1
  }
  for (const record of found.values()) throw damaged(record.table, record.id)
  for (const table of new Set([...Object.keys(counts), ...Object.keys(inventory.counts)]))
    if (counts[table] !== inventory.counts[table]) throw damaged(table, null)

  const files = new Map(inventory.files.map(entry => [entry[0], entry]))
  const opened = (file, index) => openPiece(key, head, file, index, readPiece(dir, file, index))
  for (const entry of inventory.files) {
    const [file, , , pieces, got] = entry
    if (!plainName(file)) throw damaged(file, null)
    const whole = wholeness(entry)
    for (let index = 0; index < pieces; index++) if (got[index] !== null) whole.add(opened(file, index), index)
    whole.end()
  }

  // A piece is read again when it is asked for, so it is judged again.
  const piece = (file, index) => {
    const digest = files.get(file)?.[4][index]
    if (digest == null) return null
    const bytes = opened(file, index)
    if (sha(bytes) !== digest) throw damaged(file, index)
    return bytes
  }
  return {
    head,
    inventory,
    key,
    piece,
    rows: () => rows.map(row => ({...row})),
    // Only a whole file has bytes. One with a missing piece is read piece by piece.
    async file(id) {
      const entry = files.get(id)
      if (!entry) throw damaged(id, null)
      const [, , , pieces, got] = entry
      const missing = got.indexOf(null)
      if (missing >= 0) throw Object.assign(Error('file_incomplete'), {place: [id, missing]})
      return new Uint8Array(Buffer.concat(Array.from({length: pieces}, (_, index) => piece(id, index))))
    }
  }
}
