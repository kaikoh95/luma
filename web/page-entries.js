// @ts-check
// The pages of Universes, Clipboard and Storage in both shells (Contracts 5.21 and 5.22). Each file exports mount
// itself, and a shell mounts an entry only while its class stands at v1, so nothing of them loads before.

// The three files are built by part 5h and may be merged after this one. Each address is cast to a string, so that
// the checker does not look for a file that is not there yet. It stays one quoted address, as the portal stamps it.
export function entryPages() {
  return {
    universes: {class: 'knowledge', load: () => import(/** @type {string} */ ('./universe-list.js'))},
    clipboard: {class: 'clipboard', load: () => import(/** @type {string} */ ('./clip-page.js'))},
    storage: {class: 'storage', load: () => import(/** @type {string} */ ('./storage.js'))}
  }
}

/**
 * What a link or an opener asked the page of Universes to open. One ID is an entry, as today's links have it, and
 * '<universe>/<entry>' names both, with either side left empty. The ID is handed on as it came, full or short.
 * @param {string | null | undefined} id
 * @returns {{universe: string | null, entry: string | null} | null}
 */
export function universeGo(id) {
  if (typeof id !== 'string' || !id) return null
  const cut = id.indexOf('/')
  if (cut < 0) return {universe: null, entry: id}
  const universe = id.slice(0, cut) || null,
    entry = id.slice(cut + 1) || null
  return universe || entry ? {universe, entry} : null
}

/**
 * The takes of this device for Storage, from the journal of Contract 5.12. Null where the surface has no journal:
 * the class media stands at today.
 * @param {{state: () => any, scope: () => string, load?: () => Promise<any>, clock?: {now(): number}, newId?: () => string}} parts
 * @returns {(() => Promise<{id: string, title: string, size: number, at: number, state: string}[]>) | null}
 */
export function deviceTakes({
  state,
  scope,
  load = () => import('./take-journal.js'),
  clock = {now: () => Date.now()},
  newId = () => crypto.randomUUID()
}) {
  if (state()?.engine?.classes?.media !== 'v1') return null
  return async () => {
    const journal = (await load()).createTakeJournal({clock, newId})
    const takes = await journal.list(scope())
    return takes.map(take => ({id: take.id, title: take.name, size: take.bytes, at: take.startedAt, state: take.state}))
  }
}

/**
 * The seed of one of the three pages, and undefined for every other page.
 * @param {string} page
 * The clip page gets files, today's ways of the app to the bytes of a clip's file, and null in the portal, which has none.
 * @param {{go: string | null | undefined, graphs: {open(choice: 'local' | 'linked'): Promise<any>}, takes: (() => Promise<any[]>) | null, files?: {download?(clip: any): Promise<any>, copyImage?(clip: any): Promise<any>, preview?(clip: any, signal: AbortSignal): Promise<Blob>}}} parts
 */
export function entrySeed(page, {go, graphs, takes, files}) {
  if (page === 'universes') return {go: universeGo(go), graphs}
  if (page === 'storage') return {takes}
  if (page === 'clipboard') return files ? {files} : null
  return undefined
}
