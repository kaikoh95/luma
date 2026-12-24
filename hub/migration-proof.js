// Contract 5.4, THE WAY BACK and PROOF: whether a class can move into the new store and back, and what cannot.
// The source folder is only read. `today` loads and saves a folder with the code of main, so no check here
// is judged by a reader that this checkout has changed.
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {cp, lstat, mkdir, open, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {isAbsolute, join} from 'node:path'
import {openStore} from './engine-store.js'
import {item} from './note-item.js'
import {readBundle, writeBundle} from './workspace-bundle.js'
import {isObject, kept, readToday, sha} from './workspace-import.js'
import {canonical, deviceKeys, newKey} from '../web/workspace-crypto.js'

const refused = () => Error('invalid_input')

// Every entry below a folder, as paths with '/'. A link is an entry and is never followed.
async function entries(dir, below = '') {
  let list
  try {
    list = await readdir(join(dir, below), {withFileTypes: true})
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const found = []
  for (const entry of list) {
    const path = below ? below + '/' + entry.name : entry.name
    if (entry.isDirectory()) found.push(...(await entries(dir, path)))
    else found.push({path, link: entry.isSymbolicLink()})
  }
  return found
}

// Whether a path stands below dir without going over a link.
async function overLink(dir, path) {
  let at = dir
  for (const part of path.split('/')) {
    at = join(at, part)
    try {
      if ((await lstat(at)).isSymbolicLink()) return true
    } catch (error) {
      if (error.code === 'ENOENT') return false
      throw error
    }
  }
  return false
}

const inside = (folders, path) =>
  typeof path === 'string' &&
  !path.includes('\\') &&
  !isAbsolute(path) &&
  !path.split('/').some(part => part === '' || part === '.' || part === '..') &&
  folders.some(folder => path.startsWith(folder + '/'))

// Of a key in parts the named fields alone are set or taken away. A key in asis is left as it stands.
function replace(data, importer, out) {
  const asis = new Set(out.asis ?? [])
  for (const key of importer.keys) {
    if (asis.has(key) || !Object.hasOwn(out.data, key)) continue
    if (out.data[key] === undefined) delete data[key]
    else data[key] = out.data[key]
  }
  for (const [key, fields] of Object.entries(importer.parts ?? {})) {
    if (asis.has(key)) continue
    for (const field of fields) {
      const value = out.data[key]?.[field]
      if (value === undefined) {
        if (isObject(data[key])) delete data[key][field]
      } else {
        if (!isObject(data[key])) data[key] = {}
        data[key][field] = value
      }
    }
  }
}

export async function writeFolder({from, to, rows, files, importers}) {
  const writes = []
  for (const importer of importers)
    if (importer.write) writes.push({importer, out: await importer.write({rows, files})})
  // Everything is refused before the first byte is written.
  for (const {importer, out} of writes) {
    if (out.files.some(file => !inside(importer.folders, file.path))) throw refused()
    for (const folder of importer.folders) if (await overLink(from, folder)) throw refused()
  }

  await cp(from, to, {recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false})
  if (writes.length) {
    const path = join(to, 'luma.json')
    const data = JSON.parse(await readFile(path, 'utf8'))
    for (const {importer, out} of writes) replace(data, importer, out)
    await rm(path)
    await writeFile(path, JSON.stringify(data), {mode: 0o600, flag: 'wx', flush: true})
  }
  for (const {importer, out} of writes) {
    const written = new Set(out.files.map(file => file.path)),
      unread = new Set(out.unresolved.map(entry => entry.id))
    for (const folder of importer.folders)
      for (const {path} of await entries(to, folder))
        if (!written.has(path) && !unread.has(path.split('/').at(-1))) await rm(join(to, path))
    for (const file of out.files) {
      const target = join(to, file.path)
      await mkdir(join(target, '..'), {recursive: true, mode: 0o700})
      // A link in the copy could lead into the source.
      if (await overLink(to, file.path.split('/').slice(0, -1).join('/'))) throw refused()
      await rm(target, {force: true})
      const handle = await open(target, 'wx', 0o600)
      try {
        for (let index = 0; index < file.pieces; index++) await handle.writeFile(await file.read(index))
        await handle.sync()
      } finally {
        await handle.close()
      }
    }
  }
  return {unresolved: writes.flatMap(write => write.out.unresolved)}
}

// A list, or an object that is nothing but lists: one for each member, or several of different kinds.
const listsOf = value =>
  Array.isArray(value)
    ? [['', value]]
    : isObject(value) && Object.values(value).every(Array.isArray)
      ? Object.entries(value)
      : null
const hasIds = list => list.every(row => isObject(row) && typeof row.id === 'string')

// The keys whose items are rows of today's form with an ID. A list of plain values beside them holds no item.
function itemsOf(value) {
  if (value === undefined) return new Map()
  const lists = listsOf(value)
  if (!lists?.every(([, list]) => hasIds(list) || plain(list))) return null
  // Of two rows under one ID the first stands, which is the one that read takes: a later entry of a Map wins.
  return new Map(
    lists
      .filter(([, list]) => hasIds(list))
      .flatMap(([owner, list]) => list.map((row, i) => [row.id, {row, owner, i}]))
      .reverse()
  )
}

// A list whose items have no ID is compared whole: whether is holds every value of was as often as it stands there.
const plain = value => Array.isArray(value) && value.every(entry => (entry?.id ?? entry?.turnId ?? null) === null)
function holdsAll(was, is) {
  const left = is.map(canonical)
  return was.every(value => {
    const at = left.indexOf(canonical(value))
    if (at < 0) return false
    left.splice(at, 1)
    return true
  })
}
const names = (unresolved, place) =>
  unresolved.some(entry => entry.place === place || entry.place.startsWith(place + '/'))

// What makes an item of today's form the same: for a note the version that today gives it.
function version(key, {row, owner}) {
  if (key !== 'notes' && key !== 'memberNotes') return canonical([owner, row])
  const of = note => (typeof note?.text === 'string' ? item('notes', note).version : canonical(note ?? null))
  return canonical([owner, of(row), row.published ? of(row.published) : null])
}

async function snapshot(dir) {
  const files = new Map()
  for (const {path, link} of await entries(dir)) if (!link) files.set(path, sha(await readFile(join(dir, path))))
  return {data: JSON.parse(await readFile(join(dir, 'luma.json'), 'utf8')), files}
}

const claims = (importer, key) => importer.keys.includes(key) || Object.hasOwn(importer.parts ?? {}, key)

// Every difference between two folders that the same start of today has loaded and saved.
function differences({
  control,
  back,
  source,
  importers,
  unresolved,
  items = new Set(),
  keys = new Set(),
  gone = () => false
}) {
  const places = []
  const classOfKey = key => importers.find(importer => claims(importer, key))?.name ?? null
  const excused = (id, place) => unresolved.some(entry => (entry.id === null ? entry.place === place : entry.id === id))

  for (const key of new Set([...Object.keys(control.data), ...Object.keys(back.data)])) {
    const was = itemsOf(control.data[key]),
      is = itemsOf(back.data[key]),
      of = classOfKey(key)
    const name = (id, what) => places.push({class: of, table: key, id, what})
    const before = control.data[key],
      after = back.data[key] ?? []
    if (plain(before) && plain(after)) {
      const same = before.length === after.length && holdsAll(before, after)
      if (!same && !keys.has(key) && !names(unresolved, 'luma.json/' + key)) name(null, 'key_differs')
      continue
    }
    if (!was || !is) {
      if (!keys.has(key) && canonical(control.data[key] ?? null) !== canonical(back.data[key] ?? null))
        name(null, 'key_differs')
      continue
    }
    // The plain lists of an object are compared whole, each on its own.
    for (const owner of new Set([...Object.keys(before ?? {}), ...Object.keys(after)])) {
      const one = before?.[owner] ?? [],
        other = after[owner] ?? []
      if (!plain(one) || !plain(other) || (one.length === other.length && holdsAll(one, other))) continue
      if (!keys.has(key) && !names(unresolved, 'luma.json/' + key)) name(null, 'key_differs')
    }
    for (const [id, entry] of was) {
      if (items.has(id)) continue
      const other = is.get(id)
      const place = 'luma.json/' + key + '/' + (entry.owner ? entry.owner + '/' : '') + entry.i
      // Where the edit can show by the key alone, a row of it may differ. None may be lost or added.
      if (other && (keys.has(key) || version(key, entry) === version(key, other))) continue
      if (!excused(id, place)) name(id, other ? 'item_differs' : 'item_lost')
    }
    for (const id of is.keys()) if (!was.has(id) && !items.has(id)) name(id, 'item_added')
  }

  const folders = importers.flatMap(importer => importer.folders)
  const paths = new Set([
    ...source.files.keys(),
    ...[...control.files.keys(), ...back.files.keys()].filter(path => inside(folders, path))
  ])
  paths.delete('luma.json')
  for (const path of paths) {
    const was = control.files.get(path),
      is = back.files.get(path),
      id = path.split('/').at(-1)
    if (was === is || excused(id, path) || (!is && gone(id))) continue
    places.push({
      class: importers.find(importer => inside(importer.folders, path))?.name ?? null,
      table: null,
      id,
      what: !is ? 'file_lost' : !was ? 'file_added' : 'file_differs'
    })
  }
  return places
}

// The goals and schedules that a start of today removes by itself (hub/agent-goals.js).
function removedAtStart(source, control, importers) {
  return ['goals', 'schedules'].flatMap(table => {
    const is = itemsOf(control.data[table])
    return [...(itemsOf(source.data[table]) ?? []).keys()]
      .filter(id => !is?.has(id))
      .map(id => ({
        class: importers.find(importer => claims(importer, table))?.name ?? null,
        table,
        id,
        what: 'removed_at_start'
      }))
  })
}

// Each thing of the source is a row, is named in unresolved, or has come back, which only what write gave can do.
// A key in asis was left in today's folder, which says nothing of the new store.
function unnamed({source, back, importers, got, gave, unresolved}) {
  const places = []
  for (const importer of importers) {
    const rows = new Set(got.get(importer.name).rows.map(row => row.id))
    const {data = new Set(), asis = new Set()} = gave.get(importer.name) ?? {}
    for (const key of new Set([...importer.keys, ...Object.keys(importer.parts ?? {})])) {
      const value = source.data[key]
      if (value === undefined) continue
      const named = place => names(unresolved, place)
      const miss = id => places.push({class: importer.name, table: key, id, what: 'not_named'})
      const lists = listsOf(value)
      const returned =
        data.has(key) || (Object.hasOwn(importer.parts ?? {}, key) && !asis.has(key)) ? back.data[key] : undefined
      if (!lists) {
        const same = importer.parts?.[key]
          ? returned !== undefined &&
            importer.parts[key].every(
              field => canonical(value?.[field] ?? null) === canonical(returned?.[field] ?? null)
            )
          : returned !== undefined && canonical(value) === canonical(returned)
        // A class with no way back gives nothing: its rows are all there is to go by.
        if (!same && !named('luma.json/' + key) && !(!importer.write && rows.size)) miss(null)
        continue
      }
      for (const [owner, list] of lists)
        if (plain(list)) {
          const given = owner ? returned?.[owner] : returned
          if (!holdsAll(list, Array.isArray(given) ? given : []) && !named('luma.json/' + key)) miss(null)
        } else
          for (const [i, row] of list.entries()) {
            const given = owner ? returned?.[owner] : returned
            const place = 'luma.json/' + key + '/' + (owner ? owner + '/' : '') + i
            const id = row?.id ?? row?.turnId ?? null
            if (
              rows.has(id) ||
              (Array.isArray(given) && given.some(other => other?.id === id)) ||
              unresolved.some(entry => entry.place === place || (id !== null && entry.id === id))
            )
              continue
            miss(id)
          }
    }
  }
  for (const key of Object.keys(source.data)) {
    if (importers.some(importer => importer.keys.includes(key)) || Object.hasOwn(kept.keys, key)) continue
    if (unresolved.filter(entry => entry.code === 'no_class' && entry.place === key).length !== 1)
      places.push({class: null, table: key, id: null, what: 'not_named'})
  }
  return places
}

const to = {
  machine: '00000000-0000-4000-8000-00000000aa01',
  account: '00000000-0000-4000-8000-00000000aa02',
  workspace: '00000000-0000-4000-8000-00000000aa03'
}

// Import into a sealed bundle and a store, close, open: what stands there is what was read.
async function readBack({scratch, source, classOfRow}) {
  const places = [],
    {publicKey, privateKey} = await deviceKeys(),
    key = await newKey()
  const dir = join(scratch, 'bundle')
  await writeBundle({
    dir,
    head: {workspace: to.workspace, account: to.account, keyVersion: 1, purpose: 'import'},
    rows: source.rows,
    files: source.files,
    unresolved: source.unresolved,
    key,
    recipients: [publicKey],
    inventory: {epoch: null, machine: to.machine, seq: 0}
  })
  const bundle = await readBundle({dir, publicKey, privateKey})

  await mkdir(join(scratch, 'store'), {recursive: true, mode: 0o700})
  const store = openStore({
    file: join(scratch, 'store', 'engine.db'),
    key: randomBytes(32),
    id: randomUUID(),
    machine: to.machine,
    program: 'migration-proof'
  })
  await store.open()
  await store.fill({log: [], items: bundle.rows().map(({table, id, text}) => ({table, id, text}))})
  await store.close()
  await store.open()

  const named = (table, id) => JSON.stringify([table, id])
  const name = (table, id, what) => places.push({class: classOfRow.get(named(table, id)) ?? null, table, id, what})
  const wanted = new Map(source.rows.map(row => [named(row.table, row.id), row]))
  const stored = (await store.snapshot()).items
  for (const {table, id, text} of stored) {
    const row = wanted.get(named(table, id))
    wanted.delete(named(table, id))
    if (!row) name(table, id, 'row_added')
    else if (sha(row.text) !== sha(text)) name(table, id, 'row_differs')
    else if ((JSON.parse(text).revision ?? 0) !== (row.revision ?? 0)) name(table, id, 'revision_differs')
  }
  for (const row of wanted.values()) name(row.table, row.id, 'row_missing')

  const counts = bundle.inventory.counts
  for (const table of new Set([...source.rows.map(row => row.table), ...Object.keys(counts)]))
    if (source.rows.filter(row => row.table === table).length !== (counts[table] ?? 0))
      name(table, null, 'count_differs')

  const held = new Map(
    bundle.inventory.files.map(([file, size, raw, pieces, got]) => [file, {file, size, raw, pieces, got}])
  )
  for (const file of source.files) {
    const is = held.get(file.file)
    let same = !!is && is.size === file.size && is.raw === file.raw && is.pieces === file.pieces
    if (same) {
      const whole = createHash('sha256')
      for (let index = 0; index < is.pieces; index++) whole.update(bundle.piece(file.file, index))
      same = whole.digest('hex') === file.raw
    }
    if (!same) places.push({class: null, table: null, id: file.file, what: 'file_differs'})
  }
  const files = [...held.values()].map(file => ({...file, read: async index => bundle.piece(file.file, index)}))
  return {places, store, files, counts}
}

export async function proveMigration({importers, from, scratch, today}) {
  // A link could lead a start of today, which prunes, back into the source.
  if ((await entries(from)).some(entry => entry.link)) throw refused()
  await mkdir(scratch, {recursive: true, mode: 0o700})

  const got = new Map(),
    classOf = new Map()
  const watched = importers.map(importer => ({
    ...importer,
    read: async args => {
      const out = await importer.read(args)
      got.set(importer.name, out)
      for (const entry of out.unresolved) classOf.set(entry, importer.name)
      return out
    }
  }))
  const read = await readToday({dir: from, ...to, importers: watched})
  const classOfRow = new Map(
    importers.flatMap(importer =>
      got.get(importer.name).rows.map(row => [JSON.stringify([row.table, row.id]), importer.name])
    )
  )
  const source = await snapshot(from)

  const {places: first, store, files, counts} = await readBack({scratch, source: read, classOfRow})
  try {
    const started = async (name, rows, classes) => {
      const dir = join(scratch, name)
      const {unresolved} = await writeFolder({from, to: dir, rows, files, importers: classes})
      await (await today(dir)).prune()
      return {unresolved, ...(await snapshot(dir))}
    }
    const noWayBack = missing =>
      importers.filter(missing).map(importer => ({class: importer.name, table: null, id: null, what: 'no_way_back'}))
    // What the way back of each class could not write is that class's.
    const lost = [],
      gave = new Map()
    const writers = importers.map(
      importer =>
        (importer.write && {
          ...importer,
          write: async args => {
            const out = await importer.write(args)
            lost.push(...out.unresolved.map(entry => ({class: importer.name, ...entry})))
            const asis = new Set(out.asis ?? [])
            gave.set(importer.name, {asis, data: new Set(Object.keys(out.data).filter(key => !asis.has(key)))})
            return out
          }
        }) ||
        importer
    )

    const control = await started('control', [], [])
    const back = await started('back', (await store.snapshot()).items, writers)
    const readUnresolved = read.unresolved.map(entry => ({class: classOf.get(entry) ?? null, ...entry}))
    // Only what read could not take in may be missing: it never left today's form. That is what it made no row of,
    // a second row under one ID, and a file that the source lacks or holds damaged. What write names besides is lost.
    // A second row is excused by its place alone, so it goes without its ID: the first one was taken in.
    const taken = new Set(read.rows.map(row => row.id))
    const holds = new Set([...source.files.keys()].map(path => path.split('/').at(-1)))
    const excused = readUnresolved
      .filter(
        ({id, code}) =>
          !taken.has(id) ||
          code === 'key_reused' ||
          (code === 'invalid_input' && holds.has(id)) ||
          (code === 'not_found' && !holds.has(id))
      )
      .map(entry => (entry.code === 'key_reused' && taken.has(entry.id) ? {...entry, id: null} : entry))
    const second = [
      ...noWayBack(importer => !importer.write),
      ...differences({control, back, source, importers, unresolved: excused})
    ]
    const told = new Set([...excused, ...second].map(entry => entry.id))
    second.push(
      ...lost
        .filter(entry => !told.has(entry.id))
        .map(({class: of, table, id}) => ({class: of, table, id, what: 'not_written'}))
    )
    const unresolved = [...new Map([...readUnresolved, ...lost].map(entry => [JSON.stringify(entry), entry])).values()]

    const changed = []
    for (const importer of importers) {
      if (!importer.write || !importer.change) continue
      const change = await importer.change({rows: got.get(importer.name).rows})
      if (change.changes.length) await store.append({entries: [], changes: change.changes, flush: true})
      changed.push({importer, ...change})
    }
    const after = await started('after', (await store.snapshot()).items, importers)
    // What one change touched is not compared with the source, but has to show in today's form.
    const items = new Set(),
      keys = new Set(),
      third = []
    const find = (folder, id) => {
      for (const [key, value] of Object.entries(folder.data)) {
        const entry = itemsOf(value)?.get(id)
        if (entry) return {key, entry}
      }
      return null
    }
    let removedText = ''
    // Items are counted only for a key of which the class made rows.
    const holdsItems = (folder, list, rows) =>
      list.some(key => [...(itemsOf(folder.data[key])?.keys() ?? [])].some(id => rows.has(id)))
    for (const {importer, edited, added, removed} of changed) {
      const own = [...importer.keys, ...Object.keys(importer.parts ?? {})]
      const moved = own.filter(key => canonical(control.data[key] ?? null) !== canonical(after.data[key] ?? null))
      const miss = (id, what) => third.push({class: importer.name, table: null, id, what})
      // Only a class with no item of today's form may show a change by its keys alone.
      const rows = new Set(got.get(importer.name).rows.map(row => row.id))
      const byKeys = moved.length && !holdsItems(control, own, rows) && !holdsItems(after, own, rows)
      for (const [id, what] of [
        [edited, 'edit_lost'],
        [added, 'added_lost']
      ]) {
        if (id === null) continue
        const was = find(control, id),
          is = find(after, id)
        items.add(id)
        // A new item has to be there. An edited one may be no item of today's form, and then its keys show it.
        if (what === 'added_lost') {
          if (!is) miss(id, what)
        } else if (was || is) {
          if (!is || (was && version(was.key, was.entry) === version(is.key, is.entry))) miss(id, what)
        } else if (byKeys) moved.forEach(key => keys.add(key))
        else miss(id, what)
      }
      if (removed !== null) {
        items.add(removed)
        const was = find(control, removed)
        if (find(after, removed)) miss(removed, 'deleted_came_back')
        else if (was) removedText += canonical(was.entry.row)
        else if (byKeys) moved.forEach(key => keys.add(key))
        else miss(removed, 'delete_lost')
      }
    }
    // A file that the deleted item alone had goes with it.
    const remaining = canonical(after.data)
    third.push(
      ...noWayBack(importer => !importer.write || !importer.change),
      ...differences({
        control,
        back: after,
        source,
        importers,
        items,
        keys,
        unresolved: excused,
        gone: id => removedText.includes(id) && !remaining.includes(id)
      })
    )

    const removed = removedAtStart(source, control, importers)
    const fourth = unnamed({source, back, importers, got, gave, unresolved: read.unresolved})
    const proofs = [
      {name: 'read-back', ok: !first.length, places: first},
      {name: 'way-back', ok: !second.length, places: [...second, ...removed]},
      {name: 'after-writes', ok: !third.length, places: third},
      {name: 'unresolved', ok: !fourth.length, places: fourth}
    ]
    return {ok: proofs.every(proof => proof.ok), proofs, unresolved, counts}
  } finally {
    await store.close()
  }
}
