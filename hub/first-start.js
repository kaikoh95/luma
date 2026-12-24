// @ts-check
// Contract 6.1: the first start of v1 over a folder. It is the only code that converts a person's data, and it runs
// before anything else opens the folder. What it converts is kept first, in one dated folder of before, as it stood.
//
// NOT COVERED: a folder on a disk that gives no atomic rename, such as a network drive. Every step here ends in a
// rename, and a stop in the middle of one that is not atomic can leave neither name.
//
// ONE CALL IN A PROCESS for a folder: hostSecrets keeps one port for a real path and holds its rows in memory
// (Contract 4B), so a second import into the same <dir>/engine.part in one process would meet the rows of the first.
//
// The folder of before:
//   keys.json            {v:1, keys:{<key>:<value>}, parts:{<key>:{<field>:<value>}}}, as they stood in luma.json
//   <folders>            those that the importers name: local-universe copied, every other one moved at the end
//   report.json          {v:1, at, counts, left, waiting, bytes}
//   later-<date>.json    the form of keys.json, for keys that stood in luma.json again after cleaned
//   replaced-<date>/     what putBack found in the place of a copied folder, where it differed
// onStep hears first.1 to first.6, and between them first.5.report, first.5.filled, first.6.mark, first.6.keys and
// first.6.folders.
import {createHash, randomBytes} from 'node:crypto'
import {constants, createReadStream, existsSync, realpathSync} from 'node:fs'
import {chmod, copyFile, cp, lstat, mkdir, open, readFile, readdir, rename, rm, statfs} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {openRecord} from './engine-record.js'
import {openStore} from './engine-store.js'
import {flushFolder} from './engine-tombstones.js'
import {hostSecrets} from './host-secrets.js'
import {importWorkspace, importers as classes, readToday} from './workspace-import.js'
import {releaseTag} from '../web/release.js'

const reserve = 512 * 1024 * 1024
// The version, the nonce and the tag that a sealed piece has beside its bytes (Contract 4F).
const sealedMore = 32
// v1 goes on reading and writing these, so they are copied. Every other folder that an importer names is moved.
const copied = ['local-universe', 'web-workspaces']
const moveMark = '{"v1":true}'
const beforeForm = /^before-v1-\d{4}-\d{2}-\d{2}(-\d+)?$/
const states = ['filled', 'imported', 'cleaned']
// Only some classes name parts of a key.
/** @type {any[]} */
const importers = classes

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const hashOf = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const day = clock => new Date(clock.now()).toISOString().slice(0, 10)
const fault = (code, more = {}) => Object.assign(new Error(code), more)

function named() {
  const parts = {}
  for (const importer of importers)
    for (const [key, fields] of Object.entries(importer.parts ?? {})) (parts[key] ??= []).push(...fields)
  return {
    keys: importers.flatMap(importer => importer.keys.map(key => [key, importer.name])),
    parts: Object.entries(parts),
    partClass: key => importers.find(importer => importer.parts?.[key])?.name,
    folders: importers.flatMap(importer => importer.folders)
  }
}

// Each key, and each named part of a key, that an importer names and that stands in data.
function taken(data) {
  const names = named(),
    keys = {},
    parts = {}
  for (const [key] of names.keys) if (Object.hasOwn(data, key)) keys[key] = data[key]
  for (const [key, fields] of names.parts)
    for (const field of fields)
      if (isObject(data[key]) && Object.hasOwn(data[key], field)) (parts[key] ??= {})[field] = data[key][field]
  return {v: 1, keys, parts}
}
const holdsAny = kept => Object.keys(kept.keys).length + Object.keys(kept.parts).length > 0

function uuid(random) {
  const bytes = Buffer.from(random(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

// A new file, flushed, renamed, the folder flushed.
async function write(path, text) {
  const handle = await open(path + '.next', 'w', 0o600)
  try {
    await handle.writeFile(text)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await rename(path + '.next', path)
  flushFolder(dirname(path))
}

async function readData(dir) {
  let text
  try {
    text = await readFile(join(dir, 'luma.json'), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw fault('old_data_unreadable')
  }
  try {
    const data = JSON.parse(text)
    if (isObject(data)) return data
  } catch {}
  throw fault('old_data_unreadable')
}

async function hashFile(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

// Every plain file below a folder: its place, size and hash. A folder that is not there is null.
async function filesOf(root, hashed = true) {
  const found = new Map()
  async function walk(below) {
    for (const entry of await readdir(join(root, below), {withFileTypes: true})) {
      const place = below ? below + '/' + entry.name : entry.name
      if (entry.isDirectory()) await walk(place)
      else if (entry.isFile()) {
        const {size} = await lstat(join(root, place))
        found.set(place, size + (hashed ? ' ' + (await hashFile(join(root, place))) : ''))
      }
    }
  }
  try {
    await walk('')
  } catch (error) {
    if (error.code === 'ENOENT' && !existsSync(root)) return null
    throw error
  }
  return found
}
const bytesOf = async root =>
  [...((await filesOf(root, false)) ?? new Map()).values()].reduce((sum, size) => sum + Number(size), 0)
async function sameTree(a, b) {
  const [one, other] = [await filesOf(a), await filesOf(b)]
  if (!one || !other) return one === other
  return one.size === other.size && [...one].every(([place, mark]) => other.get(place) === mark)
}

async function flushed(path) {
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

// The plain files of a folder, by clone where the disk can. The first no of clone asks for the room of the bytes.
async function copyTree(from, to, disk, room) {
  let cloning = true
  async function walk(below) {
    await mkdir(join(to, below), {mode: 0o700})
    for (const entry of await readdir(join(from, below), {withFileTypes: true})) {
      const place = join(below, entry.name)
      if (entry.isDirectory()) await walk(place)
      else if (entry.isFile()) {
        if (cloning && !(await disk.clone(join(from, place), join(to, place)))) {
          cloning = false
          await room()
        }
        if (!cloning) await copyFile(join(from, place), join(to, place))
        await flushed(join(to, place))
      }
    }
    flushFolder(join(to, below))
  }
  await walk('')
}

function realDisk(dir) {
  return {
    async free() {
      const {bavail, bsize} = await statfs(dir)
      return bavail * bsize
    },
    async clone(from, to) {
      try {
        await copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE)
        return true
      } catch {
        return false
      }
    }
  }
}

// Step 3. A folder of before that a cut try left whole, with nothing in it but what this step writes and equal to
// what stands now, is taken as it is: so a stop makes no second one, and no folder of before is ever deleted.
async function keep({dir, data, clock, disk, needed}) {
  const text = JSON.stringify(taken(data))
  const folders = copied.filter(folder => named().folders.includes(folder))
  const mine = ['keys.json', 'report.json', ...folders]
  const same = async path =>
    (await readdir(path)).every(name => mine.includes(name)) &&
    (await readFile(join(path, 'keys.json'), 'utf8').catch(() => null)) === text &&
    (await Promise.all(folders.map(folder => sameTree(join(dir, folder), join(path, folder))))).every(Boolean)
  for (const name of (await readdir(dir)).filter(name => beforeForm.test(name)).sort())
    if (await same(join(dir, name))) return name

  let name = 'before-v1-' + day(clock)
  for (let count = 2; existsSync(join(dir, name)); count++) name = 'before-v1-' + day(clock) + '-' + count
  const part = join(dir, name + '.part')
  await rm(part, {recursive: true, force: true})
  try {
    await mkdir(part, {mode: 0o700})
    await chmod(part, 0o700)
    await write(join(part, 'keys.json'), text)
    for (const folder of folders) {
      if (!existsSync(join(dir, folder))) continue
      const room = async () => {
        const more = needed + (await bytesOf(join(dir, folder))),
          free = await disk.free()
        if (free < more) throw fault('space', {needed: more, free})
      }
      await copyTree(join(dir, folder), join(part, folder), disk, room)
    }
    if (!(await same(part))) throw fault('copy')
    await rename(part, join(dir, name))
    flushFolder(dir)
  } catch (error) {
    await rm(part, {recursive: true, force: true})
    throw error.message === 'space' ? error : fault('copy', {cause: error})
  }
  return name
}

// Steps 2 to 5, up to the field at filled.
async function bring({dir, data, clock, random, wrapKey, importer, disk, onStep, program, step}) {
  const today = await readToday({dir})
  const needed =
    today.files.reduce((sum, file) => sum + file.size + file.pieces * sealedMore, 0) +
    2 * today.rows.reduce((sum, row) => sum + Buffer.byteLength(row.text), 0) +
    reserve
  const free = await disk.free()
  if (free < needed) throw fault('space', {needed, free})
  await step('first.2')

  const name = await keep({dir, data, clock, disk, needed})
  await step('first.3')

  const part = join(dir, 'engine.part')
  await mkdir(part, {mode: 0o700})
  const workspace = uuid(random),
    account = uuid(random)
  const record = await openRecord({dir: part, secrets: hostSecrets({dir: part, wrapKey}), program})
  const store = openStore({
    file: join(part, 'engine.db'),
    key: record.secret('store'),
    id: record.storeId,
    machine: record.machine,
    program
  })
  const got = await importer({
    from: dir,
    machine: record.machine,
    account,
    workspace,
    store,
    folder: part,
    key: record.keys.current(),
    onStep
  })
  // So that an engine/ whose field is gone still says whose it is.
  record.update({workspace, account})
  flushFolder(part)
  await step('first.4')

  const before = join(dir, name)
  // What the folder of before keeps: the keys and every folder, copied or still to move. Never a report of a cut try.
  let bytes = (await lstat(join(before, 'keys.json'))).size
  for (const folder of named().folders) bytes += await bytesOf(join(copied.includes(folder) ? before : dir, folder))
  const report = {
    v: 1,
    at: new Date(clock.now()).toISOString(),
    counts: got.counts,
    left: got.left ?? [],
    waiting: got.waiting ?? [],
    bytes
  }
  await write(join(before, 'report.json'), JSON.stringify(report))
  await step('first.5.report')
  return {workspace, account, state: 'filled', folder: name}
}

// Step 6. Each part is done only where it is still to do, so a stop in the middle is taken up.
async function clean({dir, data, field, step}) {
  const before = join(dir, field.folder)
  if ((await readFile(join(dir, 'coordinator-move.json'), 'utf8').catch(() => null)) !== moveMark)
    await write(join(dir, 'coordinator-move.json'), moveMark)
  await step('first.6.mark')

  const kept = JSON.parse(await readFile(join(before, 'keys.json'), 'utf8'))
  const next = {...data}
  for (const [key, value] of Object.entries(kept.keys))
    if (Object.hasOwn(next, key) && hashOf(next[key]) === hashOf(value)) delete next[key]
  for (const [key, fields] of Object.entries(kept.parts)) {
    if (!isObject(next[key])) continue
    next[key] = {...next[key]}
    for (const [name, value] of Object.entries(fields))
      if (Object.hasOwn(next[key], name) && hashOf(next[key][name]) === hashOf(value)) delete next[key][name]
  }
  // The tools that the owner approved of a server stand with it from now on. agentSettings goes with the keys above.
  const {tools, connectors} = kept.keys.agentSettings ?? {}
  if (Array.isArray(tools) && Array.isArray(next.agentConnectors))
    next.agentConnectors = next.agentConnectors.map(entry => {
      const mine = tools.filter(tool => connectors?.[tool] === entry?.id)
      return mine.length ? {...entry, tools: mine} : entry
    })
  await write(join(dir, 'luma.json'), JSON.stringify(next))
  await step('first.6.keys')

  for (const folder of named().folders) {
    const from = join(dir, folder),
      to = join(before, folder)
    // A folder that stands there already is not overwritten.
    if (copied.includes(folder) || !existsSync(from) || existsSync(to)) continue
    await mkdir(dirname(to), {recursive: true, mode: 0o700})
    await rename(from, to)
    flushFolder(dirname(to))
    flushFolder(dirname(from))
  }
  await step('first.6.folders')
  return next
}

// AFTER cleaned: a key that stands in luma.json again stays. One dated copy goes into the folder of before.
async function later({dir, data, field, clock}) {
  const before = join(dir, field.folder)
  const again = taken(data)
  if (!holdsAny(again)) return
  const text = JSON.stringify(again)
  const copies = (await readdir(before)).filter(name => /^later-.*\.json$/.test(name))
  for (const name of copies) if ((await readFile(join(before, name), 'utf8')) === text) return
  let name = 'later-' + day(clock) + '.json'
  for (let count = 2; existsSync(join(before, name)); count++) name = 'later-' + day(clock) + '-' + count + '.json'
  await write(join(before, name), text)
  const names = named()
  const report = JSON.parse(await readFile(join(before, 'report.json'), 'utf8'))
  const row = (kind, place) => ({class: kind, id: null, place: name + '/' + place, code: 'written_later'})
  report.left.push(
    ...names.keys.filter(([key]) => Object.hasOwn(again.keys, key)).map(([key, kind]) => row(kind, key)),
    ...Object.entries(again.parts).flatMap(([key, fields]) =>
      Object.keys(fields).map(field => row(names.partClass(key), key + '/' + field))
    )
  )
  await write(join(before, 'report.json'), JSON.stringify(report))
}

// v1 passes over its own mark. Every other one is a move of the earlier version.
async function passMark(dir) {
  if (existsSync(join(dir, '.move-source'))) throw fault('moved')
  let text
  try {
    text = await readFile(join(dir, 'coordinator-move.json'), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw fault('moved')
  }
  if (text !== moveMark) throw fault('moved')
}

const validField = field =>
  isObject(field) &&
  typeof field.workspace === 'string' &&
  typeof field.account === 'string' &&
  states.includes(field.state) &&
  (field.folder === null || (typeof field.folder === 'string' && beforeForm.test(field.folder)))

/**
 * @param {{dir: string, clock?: {now(): number}, random?: (bytes: number) => Uint8Array, wrapKey?: string|null,
 *   importer?: Function, disk?: {free(): Promise<number>|number, clone(from: string, to: string): Promise<boolean>|boolean},
 *   onStep?: (name: string) => unknown, program?: string}} options
 */
export async function firstStart({
  dir,
  clock = {now: Date.now},
  random = randomBytes,
  wrapKey = null,
  importer = importWorkspace,
  disk = realDisk(dir),
  onStep,
  program = releaseTag.slice(1)
}) {
  const at = name => join(dir, name)
  const step = async name => {
    await onStep?.(name)
  }
  await passMark(dir)
  let data = await readData(dir)
  /** @type {any} */
  let field = data?.v1 ?? null
  if (field !== null && !validField(field)) throw fault('store_damaged')
  const save = async next => {
    data = {...data, v1: next}
    field = next
    await write(at('luma.json'), JSON.stringify(data))
  }
  const answer = async state => {
    // engine.part/ and engine/ are two folders for hostSecrets, so the key is handed in for each (Contract 6.2).
    if (existsSync(at('engine'))) hostSecrets({dir: at('engine'), wrapKey: /** @type {any} */ (wrapKey)})
    const report = field.folder ? JSON.parse(await readFile(join(at(field.folder), 'report.json'), 'utf8')) : null
    const {workspace, account} = field
    return {state, workspace, account, folder: field.folder ? at(field.folder) : null, report}
  }

  if (!field) {
    if (existsSync(at('engine'))) {
      // engine/ without a field is never deleted. Its record says whose it is, or nothing is touched.
      /** @type {any} */
      let record = null
      try {
        record = JSON.parse(await readFile(join(at('engine'), 'host.json'), 'utf8'))
      } catch {}
      if (typeof record?.workspace !== 'string' || typeof record.account !== 'string') throw fault('store_damaged')
      await save({workspace: record.workspace, account: record.account, state: 'cleaned', folder: null})
      return answer('open')
    }
    if (!data || !holdsAny(taken(data))) {
      // The record stands in engine/ before the field is written. So a stop before the rename starts as new again,
      // and one after it is taken up by engine/ without a field: a new Luma never answers store_missing.
      await mkdir(dir, {recursive: true, mode: 0o700})
      const part = at('engine.part')
      await rm(part, {recursive: true, force: true})
      await mkdir(part, {mode: 0o700})
      const workspace = uuid(random),
        account = uuid(random)
      const record = await openRecord({
        dir: part,
        secrets: hostSecrets({dir: part, wrapKey: /** @type {any} */ (wrapKey)}),
        program
      })
      record.update({workspace, account})
      flushFolder(part)
      await rename(part, at('engine'))
      flushFolder(dir)
      await save({workspace, account, state: 'cleaned', folder: null})
      return answer('new')
    }
    await step('first.1')
    // What a cut try left. Nothing but engine.part/ and a folder of before with .part is ever removed.
    await rm(at('engine.part'), {recursive: true, force: true})
    await save(await bring({dir, data, clock, random, wrapKey, importer, disk, onStep, program, step}))
    await step('first.5.filled')
  }

  const was = field.state
  if (field.state === 'filled') {
    if (existsSync(at('engine.part'))) {
      if (existsSync(at('engine'))) throw fault('store_damaged')
      await rename(at('engine.part'), at('engine'))
      flushFolder(dir)
    } else if (!existsSync(at('engine'))) throw fault('store_missing')
    await save({...field, state: 'imported'})
    await step('first.5')
  }
  // A field without engine/: never a new Luma and never a second import.
  if (!existsSync(at('engine'))) throw fault('store_missing')
  if (field.state === 'imported') {
    data = await clean({dir, data, field, step})
    await save({...field, state: 'cleaned'})
    await step('first.6')
    return answer('imported')
  }
  if (field.folder) await later({dir, data, field, clock})
  return answer(was === 'cleaned' ? 'open' : 'imported')
}

/**
 * A repair of v1's own import, and no way back to an earlier app. No Luma may hold the folder.
 * A key that stands in luma.json already keeps its value: it is the newer one.
 * @param {{dir: string, folder: string, clock?: {now(): number}}} options
 */
export async function putBack({dir, folder, clock = {now: Date.now}}) {
  const data = (await readData(dir)) ?? {}
  const kept = JSON.parse(await readFile(join(folder, 'keys.json'), 'utf8'))
  /** @type {string|null} */
  let aside = null
  if (existsSync(join(dir, 'engine'))) {
    aside = join(dir, 'engine-aside-' + day(clock))
    for (let count = 2; existsSync(aside); count++) aside = join(dir, 'engine-aside-' + day(clock) + '-' + count)
    await rename(join(dir, 'engine'), aside)
    flushFolder(dir)
  }

  for (const name of named().folders) {
    const from = join(folder, name),
      to = join(dir, name)
    if (!existsSync(from)) continue
    if (!copied.includes(name)) {
      if (!existsSync(to)) {
        await mkdir(dirname(to), {recursive: true, mode: 0o700})
        await rename(from, to)
      } else {
        // What stands there is the newer one. Each saved file whose name is not there comes back.
        for (const place of ((await filesOf(from, false)) ?? new Map()).keys()) {
          const target = join(to, place)
          if (existsSync(target)) continue
          await mkdir(dirname(target), {recursive: true, mode: 0o700})
          await rename(join(from, place), target)
          flushFolder(dirname(target))
        }
      }
    } else if (!(await sameTree(from, to))) {
      // What v1 wrote there since is kept beside the copy, and the copy goes back into its place.
      if (existsSync(to)) {
        let spare = join(folder, 'replaced-' + day(clock))
        for (let count = 2; existsSync(join(spare, name)); count++)
          spare = join(folder, 'replaced-' + day(clock) + '-' + count)
        await mkdir(spare, {recursive: true, mode: 0o700})
        await rename(to, join(spare, name))
      }
      await cp(from, to, {recursive: true})
      for (const place of ((await filesOf(to, false)) ?? new Map()).keys()) await flushed(join(to, place))
    }
    flushFolder(dirname(to))
  }

  const next = {...data}
  for (const [key, value] of Object.entries(kept.keys)) if (!Object.hasOwn(next, key)) next[key] = value
  for (const [key, fields] of Object.entries(kept.parts)) {
    if (Object.hasOwn(next, key) && !isObject(next[key])) continue
    next[key] = {...next[key]}
    for (const [name, value] of Object.entries(fields)) if (!Object.hasOwn(next[key], name)) next[key][name] = value
  }
  delete next.v1
  await write(join(dir, 'luma.json'), JSON.stringify(next))
  return {aside}
}

// node hub/first-start.js --put-back <folder of before>
const started = process.argv[1] && existsSync(process.argv[1]) ? realpathSync(process.argv[1]) : null
if (started && pathToFileURL(started).href === import.meta.url && process.argv[2] === '--put-back') {
  const folder = resolve(process.argv[3])
  await putBack({dir: dirname(folder), folder})
}
