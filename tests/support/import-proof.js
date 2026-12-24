// The read-back proof of an import (Contract 5.4, PROOF 1, and Contract 6.1): importWorkspace fills a new store and
// its folder, and then the store is opened once more and compared with a reading of the source that owes nothing to
// the import. Every value is made up.
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {openStore} from '../../hub/engine-store.js'
import {importWorkspace, importers, readToday} from '../../hub/workspace-import.js'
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
 * each importer. A fault of importWorkspace is thrown as it came.
 * @param {import('node:test').TestContext} t
 * @param {{from: string, folder?: string, onStep?: (name: string) => unknown, store?: any}} options
 */
export async function importProof(t, {from, folder = join(tempFolder(t), 'engine'), onStep, store}) {
  const key = importKey()
  const answer = await importWorkspace({from, ...to, store: store ?? importStore(folder), folder, key, onStep})

  const classOf = new Map(),
    classes = {}
  const watched = importers.map(importer => ({
    ...importer,
    read: async args => {
      const out = await importer.read(args)
      for (const row of out.rows) classOf.set(named(row), importer.name)
      classes[importer.name] = out.rows.length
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
  return {...answer, places, classes, source, files, folder, key}
}
