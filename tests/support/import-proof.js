// The read-back proof of an import (Contract 5.4, PROOF 1, and Contract 6.1): importWorkspace fills a new store and
// its folder, and then the store is opened once more and compared with a reading of the source that owes nothing to
// the import. Proof 4 stands beside it: every item of the source is a row or is named. Every value is made up.
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {openStore} from '../../hub/engine-store.js'
import {importWorkspace, importers, isObject, kept, readToday} from '../../hub/workspace-import.js'
import {open as openBox} from '../../web/workspace-crypto.js'
import {random} from './clock.js'
import {tempFolder} from './temp.js'

export const to = {
  machine: '00000000-0000-4000-8000-00000000aa01',
  account: '00000000-0000-4000-8000-00000000aa02',
  workspace: '00000000-0000-4000-8000-00000000aa03'
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const named = ({table, id}) => JSON.stringify([table, id])

// A list, or an object that is nothing but lists: one for each member, or several of different kinds.
const listsOf = value =>
  Array.isArray(value)
    ? [['', value]]
    : isObject(value) && Object.values(value).every(Array.isArray)
      ? Object.entries(value)
      : null
// A list whose items have no ID is looked at whole.
const plain = list => list.every(entry => (entry?.id ?? entry?.turnId ?? null) === null)

// Contract 5.4, PROOF 4: each thing of the source is a row or is named in unresolved, and each key that no class
// names and that does not stay stands there once as no_class. ids are the IDs of the rows of each class.
function unnamedOf({data, ids, unresolved}) {
  const places = []
  const named = place => unresolved.some(entry => entry.place === place || entry.place.startsWith(place + '/'))
  for (const importer of importers) {
    const rows = ids.get(importer.name) ?? new Set()
    for (const key of new Set([...importer.keys, ...Object.keys(importer.parts ?? {})])) {
      const value = data[key]
      if (value === undefined) continue
      const miss = id => places.push({class: importer.name, table: key, id, what: 'not_named'})
      const lists = listsOf(value)
      // A value that is no list has no items: the rows of its class are all there is to go by.
      if (!lists) {
        if (!rows.size && !named('luma.json/' + key)) miss(null)
        continue
      }
      for (const [owner, list] of lists)
        if (plain(list)) {
          if (list.length && !named('luma.json/' + key)) miss(null)
        } else
          for (const [i, row] of list.entries()) {
            const place = 'luma.json/' + key + '/' + (owner ? owner + '/' : '') + i
            const id = row?.id ?? row?.turnId ?? null
            if (!rows.has(id) && !unresolved.some(entry => entry.place === place || (id !== null && entry.id === id)))
              miss(id)
          }
    }
  }
  for (const key of Object.keys(data)) {
    if (importers.some(importer => importer.keys.includes(key)) || Object.hasOwn(kept.keys, key)) continue
    if (unresolved.filter(entry => entry.code === 'no_class' && entry.place === key).length !== 1)
      places.push({class: null, table: key, id: null, what: 'not_named'})
  }
  return places
}

/** The store of an import in a folder, with a key and nonces from a seed. */
export const importStore = folder =>
  openStore({
    file: join(folder, 'engine.db'),
    key: random('import-proof store')(32),
    id: '00000000-0000-4000-8000-00000000aa04',
    machine: to.machine,
    program: 'import-proof',
    random: random('import-proof nonce')
  })
export const importKey = () => ({version: 1, key: random('import-proof key')(32)})

/**
 * Imports from into folder and compares what stands there with the source.
 * places = [{class, table, id, what}] names each difference, by ID and never by content. classes counts the rows of
 * each importer. unnamed = [{class, table, id, what:'not_named'}] names each item of the source that is neither a row
 * nor in unresolved (proof 4). A fault of importWorkspace is thrown as it came.
 * @param {import('node:test').TestContext} t
 * @param {{from: string, folder?: string, onStep?: (name: string) => unknown, store?: any}} options
 */
export async function importProof(t, {from, folder = join(tempFolder(t), 'engine'), onStep, store}) {
  const key = importKey()
  const answer = await importWorkspace({from, ...to, store: store ?? importStore(folder), folder, key, onStep})

  const classOf = new Map(),
    ids = new Map(),
    classes = {}
  const watched = importers.map(importer => ({
    ...importer,
    read: async args => {
      const out = await importer.read(args)
      for (const row of out.rows) classOf.set(named(row), importer.name)
      classes[importer.name] = out.rows.length
      ids.set(importer.name, new Set(out.rows.map(row => row.id)))
      return out
    }
  }))
  const source = await readToday({dir: from, ...to, importers: watched})

  // A store of its own over the same file: what a host will find.
  const reader = importStore(folder)
  await reader.open()
  const stored = (await reader.snapshot()).items
  await reader.close()

  const places = []
  const name = (table, id, what) => places.push({class: classOf.get(named({table, id})) ?? null, table, id, what})
  const wanted = new Map(source.rows.map(row => [named(row), row]))
  const counts = {}
  for (const {table, id, text} of stored) {
    counts[table] = (counts[table] ?? 0) + 1
    const row = wanted.get(named({table, id}))
    wanted.delete(named({table, id}))
    if (!row) name(table, id, 'row_added')
    else if (sha(row.text) !== sha(text)) name(table, id, 'row_differs')
    else if ((JSON.parse(text).revision ?? 0) !== row.revision) name(table, id, 'revision_differs')
  }
  for (const row of wanted.values()) name(row.table, row.id, 'row_missing')
  for (const table of new Set([...Object.keys(counts), ...Object.keys(answer.counts)]))
    if (counts[table] !== answer.counts[table]) name(table, null, 'count_differs')

  const files = source.files.filter(file => !file.file.startsWith('unresolved_'))
  for (const {file, size, raw, pieces, got} of files) {
    const whole = createHash('sha256')
    let length = 0,
      same = true
    for (let index = 0; index < pieces && same; index++) {
      const sealed = await readFile(join(folder, 'chunks', file, String(index)))
      const bytes = Buffer.from(
        await openBox(key.key, [to.account, to.workspace, 'chunk', file, index, key.version], sealed.subarray(4))
      )
      same = sealed.readUInt32BE(0) === key.version && sha(bytes) === got[index]
      whole.update(bytes)
      length += bytes.length
    }
    if (!same || length !== size || whole.digest('hex') !== raw)
      places.push({class: null, table: null, id: file, what: 'file_differs'})
  }
  const data = JSON.parse(await readFile(join(from, 'luma.json'), 'utf8'))
  const unnamed = unnamedOf({data, ids, unresolved: source.unresolved})
  return {...answer, places, unnamed, classes, source, files, folder, key}
}
