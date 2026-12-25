// @ts-check
// The one walk: what of the owner's own things goes along with a request. Every message, call, goal, schedule, step
// and task uses it. Pure but for systemFile, and it holds no model instructions.
import {lstatSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {termsOf, wordsOf} from './universe-index.js'

// What the named, the standing and the relevant entries of one request hold together, in bytes of title and text.
export const UNIVERSE_BYTES = 16000
// How many items go along whole.
export const MOST_ITEMS = 8

/** @param {{kind: string, id: string}} reference the reference that the word @System makes */
export const isSystem = ({kind, id}) => kind === 'universe-entry' && id === 'system'

export const sizeOf = row => Buffer.byteLength(row.title ?? '') + Buffer.byteLength(row.body.text ?? '')

// The request without its drawings and its own mentions, which count as named and not by their words.
const plain = request =>
  String(request || '')
    .replace(/^```luma-diagram\r?\n[\s\S]*?^```[ \t]*\r?$/gm, '')
    .replace(/@Universe\[[^\]]*\]/g, '')

// A word is rare in at most three rows, or in under one of twenty.
const rareIn = (found, total) => term => found.get(term) <= Math.max(3, total * 0.05)

// Whether an item goes along whole: its title, a tag or a theme stands in the request, or at least half of the words
// of its title do and one of them is rare, or three rare words of its text do.
function fits({title, tags}, hit, stands, rare) {
  if (stands(title) || tags.some(stands)) return true
  const named = termsOf(title).length
  if (named && hit.title.size * 2 >= named && [...hit.title].some(rare)) return true
  return [...hit.body].filter(rare).length >= 3
}

// By score. Where two are within a tenth of each other, the newer comes first.
function ranked(list) {
  list.sort((a, b) => b.score - a.score || (a.row.id < b.row.id ? -1 : 1))
  const out = []
  for (let i = 0; i < list.length; ) {
    let end = i + 1
    while (end < list.length && list[end].score >= list[i].score * 0.9) end++
    out.push(...list.slice(i, end).sort((a, b) => (b.row.body.at ?? '').localeCompare(a.row.body.at ?? '')))
    i = end
  }
  return out.map(one => one.row)
}

/**
 * What goes along with a request. First what its words name, then what is upstream of the named, the standing and the
 * found ones. A standing instruction is never among the items: it goes along as an instruction.
 * @param {{index: any, view: any, request: string, machine: string | null, references?: any[] | null,
 *   allowed: (row: any) => boolean, standingBytes?: number}} of
 *   allowed judges a row for the readers. standingBytes: what of the standing instructions goes along.
 * @returns {{items: {row: any, how: 'match' | 'arrow'}[], standing: any[], cut: boolean}}
 *   cut: one did not fit
 */
export function walk({index, view, request, machine, references = [], allowed, standingBytes = 0}) {
  index.fresh(view)
  const text = plain(request)
  const {hits, found, total} = index.search(termsOf(text))
  const stands = index.phrases(text)
  const rare = rareIn(found, total)
  const rowOf = id => view.row('universes', id)
  const inScope = row => !row.body.scope?.length || row.body.scope.some(word => wordsOf(word).length && stands(word))
  const readable = row => row?.kind === 'universe-entry' && allowed(row)

  const named = (references ?? [])
    .filter(({kind}) => kind === 'universe-entry')
    .flatMap(({id}) => [rowOf(id)].filter(readable))
  const seen = new Set((references ?? []).map(({id}) => id))
  const standing = index
    .standing()
    .map(({id}) => rowOf(id))
    .filter(row => !seen.has(row.id) && readable(row) && inScope(row))

  const matched = []
  for (const [key, hit] of hits) {
    const form = index.form(key)
    if (form?.table !== 'universes' || seen.has(form.id) || !fits(form, hit, stands, rare)) continue
    const row = rowOf(form.id)
    if (row.body.apply !== 'found' || (row.body.foundOn && !row.body.foundOn.includes(machine))) continue
    if (!readable(row) || !inScope(row)) continue
    matched.push({row, score: hit.score * (row.body.arrow ? 1.25 : 1)})
  }
  /** @type {{row: any, how: 'match' | 'arrow'}[]} */
  const items = ranked(matched).map(row => ({row, how: 'match'}))
  const queue = [...named, ...standing, ...items.map(one => one.row)]
  for (const row of queue) seen.add(row.id)
  // The list grows while it is walked, and an entry stands in it once, so a drawn circle ends.
  for (const row of queue) {
    for (const id of row.body.next ?? []) {
      if (seen.has(id)) continue
      const source = rowOf(id)
      if (!readable(source) || source.body.apply === 'always' || !inScope(source)) continue
      seen.add(id)
      queue.push(source)
      items.push({row: source, how: 'arrow'})
    }
  }

  let used = named.reduce((sum, row) => sum + sizeOf(row), standingBytes),
    count = 0
  const fitting = items.filter(({row}) => {
    if (count >= MOST_ITEMS || used + sizeOf(row) > UNIVERSE_BYTES) return false
    used += sizeOf(row)
    count++
    return true
  })
  return {items: fitting, standing, cut: fitting.length < items.length}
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
