// @ts-check
// Which entries of the owner's Universe go along with a request by themselves: the rule of selectUniverse, over the
// rows. Pure but for systemFile, and it holds no model instructions.
import {lstatSync, readFileSync} from 'node:fs'
import {join} from 'node:path'

// What the named, the standing and the relevant entries of one request hold together, in bytes of title and text.
export const UNIVERSE_BYTES = 16000

/** @param {{kind: string, id: string}} reference the reference that the word @System makes */
export const isSystem = ({kind, id}) => kind === 'universe-entry' && id === 'system'

const words = value =>
  String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? []
const phrase = (query, sample) =>
  sample.length > 0 && (' ' + query.join(' ') + ' ').includes(' ' + sample.join(' ') + ' ')
// The request without its drawings and its own mentions, which count as named and not by their words.
const plain = request =>
  String(request || '')
    .replace(/^```luma-diagram\r?\n[\s\S]*?^```[ \t]*\r?$/gm, '')
    .replace(/@Universe\[[^\]]*\]/g, '')

export const sizeOf = row => Buffer.byteLength(row.title ?? '') + Buffer.byteLength(row.body.text ?? '')

/**
 * The relevant entries for a request: those that its words name, then those upstream of the named, the standing and
 * the relevant ones. A standing instruction is never among them.
 * @param {{entries: any[], request: string, machine: string | null, explicit?: string[],
 *   allowed: (row: any) => boolean, standingBytes?: number}} of
 *   allowed judges a row for the readers. standingBytes: what of the standing instructions goes along.
 * @returns {{relevant: any[], cut: boolean}} cut: one did not fit in UNIVERSE_BYTES
 */
export function matchUniverse({entries, request, machine, explicit = [], allowed, standingBytes = 0}) {
  const query = words(plain(request))
  const byId = new Map(entries.filter(allowed).map(row => [row.id, row]))
  const inScope = row => !row.body.scope?.length || row.body.scope.some(word => phrase(query, words(word)))
  const named = explicit.flatMap(id => byId.get(id) ?? [])
  const seen = new Set(explicit)
  const free = [...byId.values()].filter(row => !seen.has(row.id) && inScope(row))
  const standing = free.filter(row => row.body.apply === 'always')
  const relevant = free.filter(
    row =>
      row.body.apply === 'found' &&
      (!row.body.foundOn || row.body.foundOn.includes(machine)) &&
      [row.title, ...(row.body.tags ?? []), ...(row.body.themes ?? [])].some(sample => phrase(query, words(sample)))
  )
  const queue = [...named, ...standing, ...relevant]
  for (const row of queue) seen.add(row.id)
  // The list grows while it is walked, and an entry stands in it once, so a drawn circle ends.
  for (const row of queue) {
    for (const id of row.body.next ?? []) {
      const source = byId.get(id)
      if (!source || seen.has(id) || source.body.apply === 'always') continue
      seen.add(id)
      queue.push(source)
      relevant.push(source)
    }
  }
  let used = named.reduce((sum, row) => sum + sizeOf(row), standingBytes)
  const fitting = relevant.filter(row => {
    if (used + sizeOf(row) > UNIVERSE_BYTES) return false
    used += sizeOf(row)
    return true
  })
  return {relevant: fitting, cut: fitting.length < relevant.length}
}

/**
 * What the owner of this computer added to the guide of @System: a private file of theirs beside the data, or null.
 * @param {string} folder
 * @param {(text: string) => boolean} holdsSecret
 */
export function systemFile(folder, holdsSecret) {
  try {
    const path = join(folder, 'universe-system-guidance.txt')
    const found = lstatSync(path)
    const own = !process.getuid || (found.uid === process.getuid() && (found.mode & 0o077) === 0)
    if (!found.isFile() || found.size > 5000 || !own) return null
    const text = readFileSync(path, 'utf8').trim()
    return text && !holdsSecret(text) ? text : null
  } catch {
    return null
  }
}
