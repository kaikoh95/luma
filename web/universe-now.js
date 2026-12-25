// @ts-check
// The Universe that a window works in, for one account: SHELL.universe (plan of Universes, section 4). The list is
// knowledge.list of the coordinator. The choice stands in sessionStorage for the window and in localStorage as the
// start of the next one. The last list is kept sealed on the device for when the coordinator does not answer.

const EVERY_MS = 30000
const PAGES = 10
const DATABASE = 'luma.universes'

/** What a turn used, from the sources that the line "Went through" draws. @param {any[]} sources */
export function usedWords(sources) {
  const went = sources.filter(one => one.how)
  if (!went.length) return null
  const kinds = new Set(went.map(one => one.kind))
  const only = kinds.size === 1 ? [...kinds][0] : null
  const [one, many] =
    only === 'note' ? ['note', 'notes'] : only === 'universe-entry' ? ['entry', 'entries'] : ['thing', 'things']
  return went.length + ' ' + (went.length === 1 ? one : many)
}

// ---------------------------------------------------------------- what the pages ask of SHELL.universe

/** Runs run when the Universe that is worked in changes, and not for the other things that SHELL.universe tells.
 * @param {any} shell @param {(id: string | null) => void} run @returns {() => void} */
export function followUniverse(shell, run) {
  let last = shell.universe?.id() ?? null
  return (
    shell.universe?.on(() => {
      const next = shell.universe.id()
      if (next === last) return
      last = next
      run(next)
    }) ?? (() => {})
  )
}

/** Whether a list of this Universe holds the item. One whose Universe is deleted stays, and one that names none.
 * @param {string | null} id @param {any} item */
export const inUniverse = (id, item) => !id || !item.universe || item.universe === id || item.away === true

/** The name of the Universe of an item that stands in a list of another one, else null.
 * @param {any} shell @param {string | null | undefined} universe @param {string | null} [here] */
export function otherName(shell, universe, here = shell.universe?.id() ?? null) {
  if (!here || !universe || universe === here) return null
  const found = shell.universe.all().find(one => one.id === universe)
  return found ? found.name || (found.first ? 'Personal' : 'Universe') : null
}

/** Home's goals and schedules of the chosen Universe. The rows of the shell's state name no Universe, so the
 * coordinator is asked which are in it, again where the rows or the choice have changed and after renew().
 * @param {any} shell @param {() => void} redraw */
export function homeWork(shell, redraw) {
  let held = /** @type {any} */ (null),
    asked = ''
  const ids = async (entry, universe) => {
    const found = new Set()
    let cursor
    do {
      const got = await shell.engine.call(entry, {universe, limit: 50, ...(cursor && {cursor})})
      for (const item of got.items) found.add(item.id)
      cursor = got.next
    } while (cursor)
    return found
  }
  return {
    renew() {
      asked = ''
    },
    /** @param {any} state */
    narrow(state) {
      const universe = shell.universe?.id() ?? null
      if (!universe || !shell.engine) return state
      const goals = state.goals ?? [],
        schedules = state.schedules ?? []
      const key = JSON.stringify([universe, goals.map(one => one.id), schedules.map(one => one.id)])
      if (key !== asked) {
        asked = key
        Promise.all([ids('workflows.goals', universe), ids('workflows.schedules', universe)]).then(
          ([goalIds, scheduleIds]) => {
            if (asked !== key) return
            held = {universe, goals: goalIds, schedules: scheduleIds}
            redraw()
          },
          () => {
            if (asked === key) asked = ''
          }
        )
      }
      if (held?.universe !== universe) return state
      // What another computer of before holds is in no Universe, so it counts with the first.
      const first = shell.universe.all().find(one => one.id === universe)?.first
      return {
        ...state,
        goals: goals.filter(one => held.goals.has(one.id)),
        schedules: schedules.filter(one => held.schedules.has(one.id)),
        linkedWork: first ? state.linkedWork : undefined
      }
    }
  }
}

/** The ID to send with something new: none where the list says that this Universe is not there, and none to a
 * computer that knows no Universes. One just made, which the window works in, is sent before the list holds it.
 * @param {any} shell @param {string | null | undefined} id */
export function sendable(shell, id) {
  if (shell.universe?.old?.()) return null
  const all = shell.universe?.all() ?? []
  return id && (!all.length || all.some(one => one.id === id) || shell.universe.id?.() === id) ? id : null
}

/** The Universe of an open item that names none: the first one, once a list says which that is.
 * @param {any} shell @returns {string | null} */
export const firstOf = shell => shell.universe?.all().find(one => one.first)?.id ?? null

const pause = ms => new Promise(done => setTimeout(done, ms))

/** The hub writes a new Universe a moment after it was made. false where the list does not hold it in the end.
 * @param {any} shell @param {string} id @param {(ms: number) => Promise<any>} [wait] */
export async function listed(shell, id, wait = pause) {
  for (let at = 0; at < 20; at++) {
    await shell.universe.refresh?.()
    if (shell.universe.all().some(one => one.id === id)) return true
    await wait(250)
  }
  return false
}

/** A list of chats of one Universe. What waits for the person in another one stands in it all the same.
 * @param {(input: any) => Promise<any>} call chats.list
 * @param {{filter: string, limit: number, cursor?: string, query?: string}} input @param {string | null} universe */
export async function chatsIn(call, input, universe) {
  const waits = input.filter === 'waiting'
  // Every page of what waits is of all Universes, and only a first page tells counts and takes what waits along.
  if (!universe || input.cursor != null) return call(universe && !waits ? {...input, universe} : input)
  const [found, waiting] = await Promise.all([
    call({...input, universe}),
    call({limit: input.limit, filter: 'waiting', ...(input.query && {query: input.query})}).catch(() => null)
  ])
  if (!waiting) return found
  const counts = found.counts && {...found.counts, waiting: waiting.counts?.waiting ?? found.counts.waiting}
  if (waits) return {...found, items: waiting.items, next: waiting.next, ...(counts && {counts})}
  const elsewhere =
    input.filter === 'open'
      ? waiting.items.filter(one => !one.archived && one.universe && one.universe !== universe)
      : []
  return {...found, items: [...elsewhere, ...found.items], ...(counts && {counts})}
}

/** The last list of each account, sealed under a key of this device that cannot be exported. */
export function keptLists({indexedDB = globalThis.indexedDB, crypto = globalThis.crypto} = {}) {
  const done = request =>
    new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  async function use(work) {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('kept')
    const db = /** @type {any} */ (await done(request))
    db.onversionchange = () => db.close()
    try {
      return await work((mode, run) => done(run(db.transaction(['kept'], mode).objectStore('kept'))))
    } finally {
      db.close()
    }
  }
  const sealed = (name, iv) => ({name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(name)})
  return {
    /** @param {string} name @returns {Promise<any[] | null>} */
    async read(name) {
      try {
        return await use(async on => {
          const key = await on('readonly', table => table.get('key'))
          const held = /** @type {any} */ (await on('readonly', table => table.get('list:' + name)))
          if (!key || !held) return null
          const bytes = await crypto.subtle.decrypt(sealed(name, held.iv), /** @type {any} */ (key), held.box)
          return JSON.parse(new TextDecoder().decode(bytes))
        })
      } catch {
        return null
      }
    },
    /** @param {string} name @param {any[]} list */
    async write(name, list) {
      try {
        await use(async on => {
          let key = /** @type {any} */ (await on('readonly', table => table.get('key')))
          if (!key) {
            key = await crypto.subtle.generateKey({name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt'])
            await on('readwrite', table => table.put(key, 'key'))
          }
          const iv = crypto.getRandomValues(new Uint8Array(12))
          const bytes = new TextEncoder().encode(JSON.stringify(list))
          const box = await crypto.subtle.encrypt(sealed(name, iv), key, bytes)
          await on('readwrite', table => table.put({iv, box}, 'list:' + name))
        })
      } catch {
        // Nothing is lost: the list is read again from the coordinator.
      }
    }
  }
}

/** Takes every kept list and every chosen ID from this device, at a sign-out. */
export function clearKept(
  /** @type {{indexedDB?: any, local?: any, session?: any}} */ {indexedDB = globalThis.indexedDB, local, session} = {}
) {
  try {
    indexedDB?.deleteDatabase?.(DATABASE)
  } catch {}
  for (const storage of [local ?? storageOf('localStorage'), session ?? storageOf('sessionStorage')]) {
    try {
      for (let at = storage.length - 1; at >= 0; at--) {
        const name = storage.key(at)
        if (name?.startsWith('luma-universe:')) storage.removeItem(name)
      }
    } catch {}
  }
}

const storageOf = name => {
  try {
    return /** @type {any} */ (globalThis)[name] ?? null
  } catch {
    return null
  }
}

const UNWRITTEN = Object.freeze({id: '', name: 'Personal', state: 'open', colour: 'sea', first: true, default: true})

/**
 * @param {object} given
 * @param {(entry: string, input: object) => Promise<any>} given.call
 * @param {() => boolean} given.ready whether there is an engine to ask
 * @param {() => boolean} given.member a member has no Universes
 * @param {() => string | null} given.key names the account; null while nobody is known
 * @param {() => boolean} [given.online]
 * @param {any} [given.document]
 * @param {{now(): number, sleep(ms: number, signal?: AbortSignal): Promise<any>}} given.clock
 * @param {any} [given.session] @param {any} [given.local] @param {any} [given.kept]
 */
export function createUniverseNow({
  call,
  ready,
  member,
  key,
  online = () => true,
  document = globalThis.document,
  clock,
  session = storageOf('sessionStorage'),
  local = storageOf('localStorage'),
  kept = keptLists()
}) {
  const listeners = new Set()
  let items = /** @type {any[]} */ ([]),
    known = false,
    old = false,
    made = /** @type {any} */ (null),
    live = false,
    shown = /** @type {string | null} */ (null),
    used = /** @type {string | null} */ (null),
    started = false,
    disposed = false,
    generation = 0,
    attempted = /** @type {number | null} */ (null),
    wasOnline = true,
    page = /** @type {string | null} */ (null),
    told = '',
    written = '',
    reading = /** @type {Promise<void> | null} */ (null),
    again = false,
    timer = /** @type {AbortController | null} */ (null)

  const slot = () => {
    const name = key()
    return name == null ? null : 'luma-universe:' + name
  }
  const get = storage => {
    const at = slot()
    try {
      return at ? (storage?.getItem(at) ?? null) : null
    } catch {
      return null
    }
  }
  const put = (storage, value) => {
    const at = slot()
    try {
      if (at) storage?.setItem(at, value)
    } catch {}
  }

  // The list, and one that was just made and that it does not hold yet.
  const rows = () =>
    made && !items.some(one => one.id === made.id)
      ? [...items, {name: null, colour: 'sea', ...made, state: 'open', first: false, default: false}]
      : items

  // A choice that is not there gives way to the default one. It is not forgotten: its Universe may come back.
  function id() {
    if (!known || member()) return null
    const chosen = get(session) ?? get(local)
    const list = rows()
    const found =
      list.find(one => one.id === chosen) ?? list.find(one => one.default) ?? list.find(one => one.first) ?? list[0]
    return found?.id ?? null
  }

  // The first Universe is written when it is first opened. Until then everything is in it, and it is named all the
  // same. It has no ID yet, so nothing sends one.
  const unwritten = () => known && !member() && !rows().length
  const state = () => ({
    member: member(),
    known: known && !member(),
    items: unwritten() ? [structuredClone(UNWRITTEN)] : known && !member() ? rows() : [],
    chosen: unwritten() ? UNWRITTEN.id : id(),
    shown,
    used
  })

  function emit() {
    const next = JSON.stringify(state())
    if (next === told) return
    told = next
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        console.error(error)
      }
    }
  }

  function rest() {
    timer?.abort()
    timer = null
  }
  function wait() {
    rest()
    if (document?.hidden || !items.some(one => one.now?.running > 0)) return
    const mine = (timer = new AbortController())
    clock.sleep(EVERY_MS, mine.signal).then(() => {
      if (!mine.signal.aborted && !document?.hidden) void refresh()
    })
  }

  async function fetched() {
    const found = []
    let cursor = null
    for (let at = 0; at < PAGES; at++) {
      const answer = await call('knowledge.list', cursor ? {cursor} : {})
      found.push(...answer.items)
      cursor = answer.cursor
      if (!cursor) break
    }
    // What names a deleted Universe is no Universe to work in.
    return found.filter(one => one.state !== 'away')
  }

  // A computer of before lists Universes without saying which is the first. An empty list may be either's.
  const knows = one => typeof one.first === 'boolean'

  async function read() {
    const mine = generation,
      name = slot()
    attempted = clock.now()
    // The kept list stands until the computer answers, so that a page knows its choice at once.
    if (!known && !old && name) {
      const held = await kept.read(name)
      if (mine !== generation) return
      if (held?.some(knows)) {
        items = held
        known = true
        emit()
      }
    }
    try {
      const found = await fetched()
      if (mine !== generation) return
      old = found.length > 0 && !found.some(knows)
      items = old ? [] : found
      known = !old
      live = true
      if (made && items.some(one => one.id === made.id)) made = null
      const chosen = id()
      if (chosen && !get(session)) put(session, chosen)
      const short = items.map(({id, name, colour, first, default: home}) => ({id, name, colour, first, default: home}))
      const text = JSON.stringify(short)
      if (name && items.some(knows) && text !== written) {
        written = text
        void kept.write(name, short)
      }
      wait()
    } catch {
      if (mine !== generation) return
      // A computer that is starting again may answer not_found for a moment: a known list stays.
      live = false
      wait()
    }
    emit()
  }

  // One read at a time, and one more after it where something asked meanwhile.
  function refresh() {
    if (disposed || !started || member() || !ready()) return Promise.resolve()
    if (reading) {
      again = true
      return reading
    }
    reading = (async () => {
      do {
        again = false
        await read()
      } while (again && !disposed)
    })().finally(() => {
      reading = null
    })
    return reading
  }

  const seen = () => {
    if (document?.hidden) rest()
    else if (items.some(one => one.now?.running > 0)) void refresh()
  }
  document?.addEventListener?.('visibilitychange', seen)

  const api = {
    old: () => old,
    /** One just made: chosen and named at once, and waited for. @param {{id: string, name?: string, colour?: string}} one
     * @param {(ms: number) => Promise<any>} [pauses] */
    async enter(one, pauses) {
      made = one
      api.choose(one.id)
      const found = await listed({universe: api}, one.id, pauses)
      if (made === one) {
        made = null
        emit()
      }
      return found
    },
    id,
    all: () => structuredClone(known && !member() ? items : []),
    /** @param {string} next */
    choose(next) {
      if (typeof next !== 'string' || !next || next === 'away') return
      put(session, next)
      put(local, next)
      emit()
    },
    /** @param {string | null} next */
    show(next) {
      shown = next ?? null
      emit()
    },
    /** @param {string | null} text */
    used(text) {
      used = text ?? null
      emit()
    },
    /** @param {() => void} run @returns {() => void} */
    on(run) {
      listeners.add(run)
      return () => listeners.delete(run)
    },
    refresh
  }

  return {
    /** SHELL.universe. */
    api: Object.freeze(api),
    state,
    start() {
      started = true
      return refresh()
    },
    /** A state of the shell has come. */
    update() {
      const back = online() && !wasOnline
      wasOnline = online()
      if (started && (back || attempted === null || (!live && clock.now() - attempted >= EVERY_MS))) void refresh()
      emit()
    },
    /** @param {string} name the page that stands now */
    page(name) {
      if (name === page) return
      page = name
      void refresh()
    },
    /** Another account: nothing of the one before stays. */
    reset() {
      generation++
      rest()
      items = []
      known = live = old = false
      made = null
      shown = used = null
      attempted = null
      written = ''
      emit()
    },
    dispose() {
      this.reset()
      disposed = true
      listeners.clear()
      document?.removeEventListener?.('visibilitychange', seen)
    }
  }
}
