// @ts-check
// Contract 5.4, IMPORT of the local Universe. The way back comes with part 5h.
// It stays sealed: its ciphertext is carried and its key is not read.
import {join} from 'node:path'
import {addItem, bundleFile, derived, isId, names} from './workspace-import.js'

export const name = 'universes'
export const keys = []
export const folders = ['local-universe']
export const write = null
export const change = null

export async function read({dir, take, account, workspace}) {
  const rows = [],
    files = [],
    carried = []
  for (const file of await names(join(dir, 'local-universe'))) {
    if (file !== 'graph.json' && !(file.endsWith('.box') && isId(file.slice(0, -4)))) continue
    const bytes = await take(join('local-universe', file))
    if (!bytes) continue
    const entry = bundleFile(derived('local-universe', file), bytes, join(dir, 'local-universe', file))
    files.push(entry)
    // A later backup proves the ciphertext whole by these: no other row of a host holds them.
    carried.push({id: entry.file, name: file, size: entry.size, raw: entry.raw, pieces: entry.pieces})
  }
  if (carried.length)
    addItem(
      rows,
      {workspace, account},
      'universes',
      'universe',
      derived('local-universe'),
      'Local Universe',
      account,
      {entries: [], links: [], guidance: null, files: carried},
      {status: 'locked'}
    )
  return {rows, files, unresolved: []}
}
