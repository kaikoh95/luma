// @ts-check
// Contract 4F, IMPORT, and Contract 6.1: the data folder of before v1 becomes rows and files, which go straight into
// the new store and its folder and are proved by reading them back. No bundle and no second whole copy is written.
// It reads the folder it is given and writes none of it. What it does for a class stands in hub/import-<class>.js
// (Contract 5.4).
// The rows of a folder are held in memory, all at once, and each file piece by piece. The largest import that was
// tried is the made-up profile of tests/storage/workspace-import.test.js: fewer than a hundred rows and files of up to
// three pieces. Nothing larger was tried.
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {lstat, mkdir, open, readFile, readdir, rename, rm, rmdir} from 'node:fs/promises'
import {isAbsolute, join, relative, resolve, sep} from 'node:path'
import * as automations from './import-automations.js'
import * as beam from './import-beam.js'
import * as chats from './import-chats.js'
import * as clips from './import-clips.js'
import * as notes from './import-notes.js'
import * as providers from './import-providers.js'
import * as universes from './import-universes.js'
import * as usage from './import-usage.js'
import {open as openBox, seal} from '../web/workspace-crypto.js'

export const importers = [notes, chats, automations, universes, usage, providers, beam, clips]

// What stays where it is for v1, and why. What no class names and this does not list stands in unresolved.
export const kept = {
  keys: {
    accounts: 'accounts',
    devices: 'devices',
    assistAccounts: 'accounts',
    shares: 'grants',
    destinations: 'grants',
    cloud: 'registration and link records',
    timers: 'timers',
    profile: 'profile',
    pool: 'settings',
    network: 'settings',
    webOrigin: 'settings',
    agentConnectors: 'settings',
    noteWriter: 'settings',
    beams: 'settings',
    beamDefault: 'settings',
    screenLink: 'link records',
    screenLinkTrust: 'link records',
    ownLink: 'link records',
    terminalLink: 'link records',
    linkAttempts: 'link records',
    jobs: 'jobs',
    // THE FIELD of Contract 6.1.
    v1: 'the field of the first start'
  },
  places: {
    'luma.json': 'read by every class',
    'secrets/ai-*': 'provider keys',
    'mac-link.json': 'link to another coordinator',
    'hub.key': 'TLS identity',
    'hub.pem': 'TLS identity',
    '.recording-local': 'recording key',
    'coordinator-move.json': 'move mark',
    '.move-source': 'move mark',
    engine: 'the folder of the host',
    // The places of the first start (Contract 6.1). A launch puts its start marks into .launcher and .launcher-v1.
    'before-v1-*': 'the folder of before',
    'engine.part': 'an import that has not ended',
    'engine-aside-*': 'an engine that was put aside',
    '.launcher*': 'the launch channel and its start marks',
    // Every edit of a graph goes on into this folder, and its key travels by Contract 5.21.
    'local-universe': 'the sealed graph, as it stands',
    'universe-system-guidance.txt': "the owner's own guidance",
    'secrets/universe-*': 'keys of a Universe',
    'secrets/local-universe-*': 'keys of the local Universe'
  }
}

// A piece of a file (Contract 4G).
export const chunkSize = 384 * 1024
export const sha = bytes => createHash('sha256').update(bytes).digest('hex')
// The sha of Contract I for a text: of its UTF-8 bytes.
export const textSha = text => 'sha256:' + sha(Buffer.from(text))
const uuidForm = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
export const isId = value => typeof value === 'string' && uuidForm.test(value)
// An ID that is the same at every reading, for what has none of its own today.
export const derived = (...parts) => {
  const h = sha(JSON.stringify(parts))
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}
export const titled = text =>
  (
    String(text ?? '')
      .split(/\r\n?|\n/)
      .map(line => line.replace(/^[\s#>*-]+/, '').trim())
      .find(Boolean) ?? ''
  )
    .slice(0, 80)
    .toWellFormed()

// The one reader of files: a path inside dir that goes over no link. What is not there, or is no plain file, is null.
async function takeFrom(dir, path) {
  const inside = relative(resolve(dir), resolve(dir, path))
  if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) return null
  let at = resolve(dir),
    stat
  try {
    for (const part of inside.split(sep)) {
      at = join(at, part)
      stat = await lstat(at)
      if (stat.isSymbolicLink()) return null
    }
    return stat.isFile() ? await readFile(at) : null
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null
    throw error
  }
}
export async function names(dir) {
  try {
    return (await readdir(dir)).sort()
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

const cut = (bytes, index) => bytes.subarray(index * chunkSize, (index + 1) * chunkSize)
// One file of a bundle. With a path the pieces are read again when they are asked for, so no file is held in memory.
export function bundleFile(file, bytes, path) {
  const pieces = Math.ceil(bytes.length / chunkSize)
  const got = Array.from({length: pieces}, (_, index) => sha(cut(bytes, index)))
  const read = !path
    ? async index => cut(bytes, index)
    : async index => {
        const handle = await open(path, 'r')
        try {
          const piece = Buffer.alloc(Math.min(chunkSize, bytes.length - index * chunkSize))
          await handle.read(piece, 0, piece.length, index * chunkSize)
          return piece
        } finally {
          await handle.close()
        }
      }
  return {file, size: bytes.length, raw: sha(bytes), pieces, got, read}
}

export const addRow = (rows, table, value) =>
  rows.push({table, id: value.id, revision: value.revision ?? 0, text: JSON.stringify(value)})
export const addItem = (rows, {workspace, account}, table, kind, id, title, of, body, more = {}) =>
  addRow(rows, table, {
    kind,
    id,
    revision: 1,
    title,
    account: of,
    workspace,
    author: {kind: of === account ? 'owner' : 'member', id: of, label: 'none'},
    draftedBy: null,
    withheld: false,
    restrictedTo: 'none',
    draftOf: 'none',
    ownerOfChat: 'none',
    universe: 'none',
    status: 'known',
    operation: null,
    digest: null,
    body,
    ...more
  })

// What cannot be a row is named. Its bytes, where it has some, are the file 'unresolved_<its number>'.
export function unread() {
  const files = [],
    unresolved = []
  const name = (table, id, place, code, bytes) => {
    if (bytes) files.push(bundleFile('unresolved_' + unresolved.length, bytes))
    unresolved.push({table, id: typeof id === 'string' ? id : null, place, code})
  }
  const nameRow = (table, id, place, code, row) =>
    name(table, id, place, code, Buffer.from(JSON.stringify(row) ?? 'null'))
  return {files, unresolved, name, nameRow}
}

const machineFields = [
  'self',
  'target',
  'requestedTarget',
  'host',
  'owner',
  'machine',
  'machineId',
  'selected',
  'currentTarget'
]
// A row of today, whole, with the machine that today calls mac under its own ID.
export function renamed(row, machine) {
  let found = false
  const walk = value =>
    Array.isArray(value)
      ? value.map(walk)
      : !isObject(value)
        ? value
        : Object.fromEntries(
            Object.entries(value).map(([name, inner]) => {
              if (inner !== 'mac' || machine === 'mac' || !machineFields.includes(name)) return [name, walk(inner)]
              found = true
              return [name, machine]
            })
          )
  const body = walk(row)
  return found ? {...body, from: 'mac'} : body
}

// Whether a folder, however deep, holds anything but folders.
async function holds(path) {
  for (const entry of await readdir(path, {withFileTypes: true}))
    if (!entry.isDirectory() || (await holds(join(path, entry.name)))) return true
  return false
}

// Each file of secrets, each file at the top and each folder with a file that no class names and that is not kept.
async function unnamed(dir, folders) {
  const stays = place =>
    Object.keys(kept.places).some(kind => (kind.endsWith('*') ? place.startsWith(kind.slice(0, -1)) : place === kind))
  const found = []
  async function walk(below) {
    const entries = await readdir(join(dir, below), {withFileTypes: true})
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const place = below ? below + '/' + entry.name : entry.name
      if (stays(place)) continue
      if (!entry.isDirectory()) found.push(place)
      else if (place === 'secrets') await walk(place)
      else if (folders.includes(place)) continue
      // A folder that holds a folder of a class is judged by what else it holds.
      else if (folders.some(folder => folder.startsWith(place + '/'))) {
        const rest = await readdir(join(dir, place), {withFileTypes: true})
        for (const other of rest) {
          const inner = place + '/' + other.name
          if (folders.includes(inner) && other.isDirectory()) continue
          if (!other.isDirectory() || (await holds(join(dir, inner)))) {
            found.push(place)
            break
          }
        }
      } else if (await holds(join(dir, place))) found.push(place)
    }
  }
  await walk('')
  return found
}

// A key or a folder has one class. A folder names the files that lie directly in it, so a deeper folder that another
// importer names is that one's: attachments of the clips and attachments/notes of the notes stand beside each other.
function claimed(list, field) {
  const all = list.flatMap(importer => importer[field])
  if (new Set(all).size !== all.length) throw Error('class_taken')
  return all
}

// Two importers may name different fields of one key. No field has two, and no other importer takes that key whole.
function claimedParts(list) {
  const named = list.flatMap(importer =>
    Object.entries(importer.parts ?? {}).flatMap(([key, fields]) => fields.map(field => ({importer, key, field})))
  )
  const twice = new Set(named.map(({key, field}) => JSON.stringify([key, field]))).size !== named.length
  if (twice || named.some(({importer, key}) => list.some(other => other !== importer && other.keys.includes(key))))
    throw Error('class_taken')
}

// left names what a class could not take in, with its class. What no class names is not converted and is not in it.
async function reading({dir, machine, account, workspace, importers: list}) {
  const keys = claimed(list, 'keys'),
    folders = claimed(list, 'folders')
  claimedParts(list)
  const data = JSON.parse(await readFile(join(dir, 'luma.json'), 'utf8'))
  const take = path => takeFrom(dir, path)
  const rows = [],
    files = [],
    unresolved = [],
    left = []
  for (const importer of list) {
    const got = await importer.read({dir, data, machine, take, account, workspace})
    // A class numbers its own unresolved from 0.
    const before = unresolved.length
    rows.push(...got.rows)
    files.push(
      ...got.files.map(file =>
        file.file.startsWith('unresolved_')
          ? {...file, file: 'unresolved_' + (before + Number(file.file.slice(11)))}
          : file
      )
    )
    unresolved.push(...got.unresolved)
    left.push(...got.unresolved.map(({id, place, code}) => ({class: importer.name, id, place, code})))
  }
  // Named and never read: no value stands in the row.
  const none = [
    ...Object.keys(data).filter(key => !keys.includes(key) && !Object.hasOwn(kept.keys, key)),
    ...(await unnamed(dir, folders))
  ]
  unresolved.push(...none.map(place => ({table: 'luma', id: null, place, code: 'no_class'})))
  return {rows, files, unresolved, left}
}

export async function readToday({
  dir,
  machine = 'mac',
  account = 'owner',
  workspace = 'none',
  importers: list = importers
}) {
  const {rows, files, unresolved} = await reading({dir, machine, account, workspace, importers: list})
  return {rows, files, unresolved}
}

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

const differs = places => Object.assign(Error('import_differs'), {places})
const storeFiles = ['engine.db', 'engine.db-wal', 'engine.db-shm', 'engine.db-open', 'engine.db-journal']

/**
 * @param {{from: string, machine: string, account: string, workspace: string, store: any, folder: string,
 *   key: {version: number, key: Uint8Array}, onStep?: (name: string) => unknown}} options
 */
export async function importWorkspace({from, machine, account, workspace, store, folder, key, onStep = () => {}}) {
  const chunks = join(folder, 'chunks')
  // Only what was not there before is removed after a miss.
  const stood = new Set(
    [folder, chunks, ...storeFiles.map(file => join(folder, file))].filter(path => existsSync(path))
  )
  /** @type {{files: string[], folders: string[]}} */
  const made = {files: [], folders: []}
  let opened = false
  const place = (file, index) => [account, workspace, 'chunk', file, index, key.version]
  const named = ({table, id}) => JSON.stringify([table, id])
  try {
    const source = await reading({dir: from, machine, account, workspace, importers})
    // A store has one row under a table and an ID, so nothing is written where the reading has two.
    if (new Set(source.rows.map(named)).size !== source.rows.length) throw Error('invalid_input')
    await onStep('import.read')

    await mkdir(chunks, {recursive: true, mode: 0o700})
    await store.open()
    opened = true
    await store.fill({log: [], items: source.rows.map(({table, id, text}) => ({table, id, text}))})
    await onStep('import.fill')

    // What a class could not take in stays where it is, in the folder of before: its bytes go nowhere.
    const carried = source.files.filter(entry => !entry.file.startsWith('unresolved_'))
    const version = Buffer.alloc(4)
    version.writeUInt32BE(key.version)
    for (const {file, pieces, read} of carried) {
      const dir = join(chunks, file)
      await mkdir(dir, {recursive: true, mode: 0o700})
      made.folders.push(dir)
      for (let index = 0; index < pieces; index++) {
        const path = join(dir, String(index))
        const box = await seal(key.key, place(file, index), await read(index))
        made.files.push(path + '.part', path)
        const handle = await open(path + '.part', 'w', 0o600)
        try {
          await handle.writeFile(Buffer.concat([version, box]))
          await handle.sync()
        } finally {
          await handle.close()
        }
        await rename(path + '.part', path)
      }
      await flushFolder(dir)
    }
    await flushFolder(chunks)
    await onStep('import.pieces')

    // What the host will find is what counts, so the store is opened again.
    await store.close()
    opened = false
    await store.open()
    opened = true
    const {items} = await store.snapshot()
    const wanted = new Map(source.rows.map(row => [named(row), row]))
    const misses = [],
      counts = {}
    for (const row of items) {
      counts[row.table] = (counts[row.table] ?? 0) + 1
      if (wanted.get(named(row))?.text !== row.text) misses.push([row.table, row.id])
      wanted.delete(named(row))
    }
    for (const row of wanted.values()) misses.push([row.table, row.id])
    for (const {file, pieces, got, size, raw} of carried) {
      const whole = createHash('sha256')
      let length = 0
      for (let index = 0; index < pieces; index++) {
        let bytes
        try {
          const sealed = await readFile(join(chunks, file, String(index)))
          bytes = await openBox(key.key, place(file, index), sealed.subarray(4))
        } catch {
          bytes = null
        }
        if (!bytes || sha(bytes) !== got[index]) {
          misses.push([file, index])
          continue
        }
        whole.update(bytes)
        length += bytes.length
      }
      if (length !== size || whole.digest('hex') !== raw) misses.push([file, null])
    }
    if (misses.length) throw differs(misses)

    await store.close()
    opened = false
    await onStep('import.compare')
    return {counts, unresolved: source.unresolved, left: source.left}
  } catch (error) {
    // The first error is the one that is thrown, and the clean-up runs where the store cannot be closed.
    if (opened)
      try {
        await store.close()
      } catch {}
    for (const path of made.files) await rm(path, {force: true})
    // A folder that holds something else stays.
    const empty = path =>
      rmdir(path).catch(cause => {
        if (!['ENOENT', 'ENOTEMPTY'].includes(cause.code)) throw cause
      })
    for (const path of made.folders) await empty(path)
    for (const file of storeFiles) if (!stood.has(join(folder, file))) await rm(join(folder, file), {force: true})
    if (!stood.has(chunks)) await empty(chunks)
    if (!stood.has(folder)) await empty(folder)
    throw error
  }
}
