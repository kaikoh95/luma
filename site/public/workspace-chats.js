// @ts-check
// What the portal's shell does for the chats of v1 (Contracts 5.11, 5.13 and 5.14): the two pages, which chat is
// open in a link, the hand-over of the box that only this browser can read, and what leaves the device at a
// sign-out. Nothing here draws a chat: the shared files of web/ do, and each is asked for only when it is needed.

const ID = /^[A-Za-z0-9_-]{1,128}$/
const KEPT = 'luma-portal-chat'
const MARK = 'luma-chat-handover:'
const DATABASES = ['luma.notes', 'luma-chat-outbox', 'luma.universes']

export const CANNOT_OPEN = 'This browser cannot open the earlier chats of this Constellation.'

const pageFile = () => import('/chat-page.js')
const popupFile = () => import('/chat-popup.js')
const FILES = {
  notes: () => import('/note-link.js'),
  outbox: () => import('/chat-outbox.js'),
  handover: () => import('/chat-handover.js')
}
const timer = {now: () => Date.now(), sleep: ms => new Promise(done => setTimeout(done, ms))}

// The shell mounts an entry only while the class chat stands at v1, so nothing of it loads before.
export function chatPages(load = pageFile) {
  const page = {class: 'chat', load: () => load().then(file => file.load())}
  return {chat: page, chats: page}
}

/** The ID of the page chat: '<chat>' or '<chat>/<turn>' (Contract 5.14, 9). null for anything else. */
export function placeOf(id) {
  const [chat, turn = null, ...more] = String(id).split('/')
  return ID.test(chat) && !more.length && (turn === null || ID.test(turn)) ? {chat, turn} : null
}

function tabStorage() {
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    return null
  }
}

/**
 * Which chat the page chat shows in the link that is open, and the seed of the two pages.
 * @param {object} given
 * @param {any} given.engine what createShell of web/engine-shell.js gave
 * @param {() => {pool:string, pools:string[]}|null} given.link the Constellation whose link is open and those of
 *   every link in the list, or null while the list has not come or none is open
 * @param {any} [given.alerts] agentAlerts of workspace-alerts.js
 * @param {any} [given.storage] of the tab: the open chat of each Constellation, by ID alone
 * @param {() => Promise<any>} [given.load] web/chat-page.js
 * @param {() => Promise<any>} [given.popupOf] web/chat-popup.js
 */
export function portalChats({engine, link, alerts, storage = tabStorage(), load = pageFile, popupOf = popupFile}) {
  /** @type {{chat:string, turn:string|null, fresh?:boolean}|null} */
  let open = null,
    /** @type {any} */ session = null,
    off = () => {},
    /** @type {any} */ showing = null,
    disposed = false
  // What the popup hid of today's panel.
  const held = new Set()
  function closePopup() {
    showing?.mount?.dispose()
    showing = null
  }
  function release() {
    for (const element of held) element.hidden = false
    held.clear()
  }

  // The outbox is made only once its scope is known (Contract 5.14, 1).
  const outbox = () => {
    const now = link()
    return now ? {scope: now.pool, scopes: now.pools} : null
  }
  const kept = () => {
    try {
      return JSON.parse(storage?.getItem(KEPT) ?? 'null') ?? {}
    } catch {
      return {}
    }
  }
  function keep() {
    if (!session || !open) return
    try {
      const all = kept()
      all[session.scope] = {chat: open.chat, ...(open.fresh && {fresh: true})}
      storage?.setItem(KEPT, JSON.stringify(all))
    } catch {}
  }
  function drop() {
    off()
    session?.release()
    session = null
  }

  // The store that the page and the popup of this shell read, held as long as this link stands.
  async function sessionNow() {
    const box = outbox()
    if (!box || disposed) return null
    const {chatSession} = await load()
    if (disposed) return null
    // With alerts on, the read of a turn goes on while the tab is hidden.
    const next = chatSession(engine.shell, box, alerts && {hidden: alerts.hidden})
    if (next === session) return session
    drop()
    session = next.retain()
    const unwatch = alerts?.watch(next.store)
    // A new chat has nothing but its ID. Once something of it stands, a reload opens it as any other.
    const unkeep = next.store.on(id => {
      if (!open?.fresh || (id !== null && id !== open.chat)) return
      const now = next.store.chat(open.chat)
      if (!now.head && !now.turns.length && !now.sending.length) return
      open = {chat: open.chat, turn: open.turn}
      keep()
    })
    off = () => {
      unkeep()
      unwatch?.()
    }
    return session
  }

  return {
    on: () => engine.on('chat'),
    open: () => open,
    // With no ID it is a new chat, whose composer is that of the welcome page. A text stands there, not sent.
    async show(id, text, machine) {
      const place = id == null ? null : placeOf(id)
      if (id != null && !place) return false
      const now = await sessionNow()
      if (!now) return false
      const next = place ?? {chat: now.newChat(), turn: null, fresh: true}
      if (!place && (text || machine))
        await now.store.draft(next.chat, {
          text: text ?? '',
          references: [],
          files: [],
          machine: machine ?? null,
          answer_only: false,
          local_only: false
        })
      open = next
      keep()
      return true
    },
    // After a load of the page: the chat that stood in this Constellation, else a new one.
    async restore() {
      if (!engine.on('chat')) return
      const now = await sessionNow()
      if (!now) return
      const was = kept()[now.scope]
      const place = was && placeOf(was.chat)
      // Of a new chat that was never sent only a draft can be left.
      const begun =
        place &&
        (!was.fresh ||
          (await Promise.resolve()
            .then(() => now.store.draft(place.chat))
            .catch(() => null)))
      if (disposed) return
      open = begun ? {...place, ...(was.fresh && {fresh: true})} : {chat: now.newChat(), turn: null, fresh: true}
      keep()
    },
    /** The seed of the pages chat and chats, null for every other page. */
    seed(page) {
      if (page !== 'chat' && page !== 'chats') return null
      const box = outbox()
      const shown = page === 'chat' ? open : null
      return {chat: shown?.chat ?? null, turn: shown?.turn ?? null, draft: null, ...(box && {outbox: box})}
    },
    /** What popup hid comes back, before today's code of the panel draws. */
    release,
    /**
     * The popup of the conductor (Contract 5.14, 9, chatFrame): the chat of the page, from the same store, in frame.
     * Every other part of the panel but keep is hidden. It answers whether the frame took the panel.
     * @param {{panel: any, frame: any, keep: any[], open: boolean}} given
     */
    popup({panel, frame, keep: stay, open: shown}) {
      if (!engine.on('chat') || !session || !open) {
        closePopup()
        if (frame) frame.hidden = true
        return false
      }
      for (const element of panel.children)
        if (element !== frame && !stay.includes(element) && !element.hidden) {
          element.hidden = true
          held.add(element)
        }
      frame.hidden = !shown
      if (!shown) {
        closePopup()
        return true
      }
      const chat = open.chat
      if (showing?.key === chat && showing.frame === frame) return true
      closePopup()
      const record = (showing = {key: chat, frame, mount: null}),
        {store} = session
      popupOf()
        .then(async ({chatPopup, styled}) => {
          await styled?.(frame.ownerDocument)
          if (showing !== record) return
          record.mount = chatPopup(frame, {
            store,
            shell: engine.shell,
            chat,
            create: () => session.newChat(),
            // A chat that was chosen in the popup is the open one from now on.
            switched: next => {
              open = {chat: next, turn: null}
              record.key = next
              keep()
            }
          })
        })
        .catch(error => console.error(error))
      return true
    },
    dispose() {
      disposed = true
      closePopup()
      release()
      drop()
    }
  }
}

// ---------------------------------------------------------------- a computer without v1 (Contract 6.9)
// The pages of the owner that a member's menu does not have (Contract 6.5).
export const MEMBER_HIDDEN = Object.freeze([
  'universes',
  'storage',
  'workflows',
  'desktops',
  'advanced'
])

/**
 * The one sentence of a computer that the portal cannot draw, or null where the pages of v1 are drawn.
 * @param {object} given
 * @param {any} given.state the last state of the computer, or null
 * @param {any} [given.error] what a read of the computer failed with
 * @param {string} given.release releaseTag of web/release.js
 * @param {boolean} [given.kept] this browser holds chats that nothing else can read
 * @returns {{text: string, download: boolean} | null}
 */
export function computerNotice({state, error, release, kept = false}) {
  const said = (text, download = false) => ({
    text: kept ? text + ' Chats that only this browser holds are kept.' : text,
    download
  })
  if (error?.code === 'preparing') return said('Luma is getting ready on your computer.')
  if (!state) return null
  if (state.engine) return state.engine.fault ? said('Luma on your computer needs you. Open it there.') : null
  return Number(release.replace(/^v/, '').split('.')[0]) >= 1
    ? said('Update Luma on your computer', true)
    : said('The new version for your computer is on its way. Your data is safe on your computer.')
}

// ---------------------------------------------------------------- the hand-over of the box (Contract 5.13, 9)
async function hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** The file name of the box of a link, as the coordinator names it: by the ID of the pairing. */
export const boxName = async self => (await hex(self)) + '.json'

/**
 * The rows of today's box, or null where this browser cannot open it. It is read and never written.
 * @param {{pool:string, key:CryptoKey|null|undefined, revision:number, box:string|null}} given
 */
export async function openBox({pool, key, revision, box}) {
  if (revision === 0 && box === null) return []
  try {
    const packet = Uint8Array.from(atob(String(box).replaceAll('-', '+').replaceAll('_', '/')), sign =>
      sign.charCodeAt(0)
    )
    const cipher = {
      name: 'AES-GCM',
      iv: packet.subarray(0, 12),
      tagLength: 128,
      additionalData: new TextEncoder().encode('luma.workspace.chat.v1:' + pool + ':' + revision)
    }
    const plain = await crypto.subtle.decrypt(cipher, /** @type {CryptoKey} */ (key), packet.subarray(12))
    const {rows} = JSON.parse(new TextDecoder().decode(plain))
    return Array.isArray(rows) ? rows : null
  } catch {
    return null
  }
}

/**
 * The chats of this link's box go to the coordinator, by the page that has the key.
 * @param {object} given
 * @param {any} given.client the engine's client
 * @param {string} given.self the ID of the pairing
 * @param {string} given.pool
 * @param {CryptoKey|null|undefined} given.key
 * @param {() => Promise<{revision:number, box:string|null}>} given.load the box as it stands
 * @param {any} [given.storage] where the mark of the hand-over is kept, apart from today's store
 * @param {{now: () => number}} [given.clock]
 * @param {() => Promise<any>} [given.file] web/chat-handover.js
 */
export function boxHandover({
  client,
  self,
  pool,
  key,
  load,
  storage = globalThis.localStorage,
  clock = timer,
  file = FILES.handover
}) {
  const read = async () => {
    const stood = await load()
    let mark = null
    try {
      mark = JSON.parse(storage.getItem(MARK + pool) ?? 'null')
    } catch {}
    return {box: await boxName(self), rows: await openBox({pool, key, ...stood}), mark}
  }
  const write = mark => {
    try {
      storage.setItem(MARK + pool, JSON.stringify(mark))
    } catch {}
  }
  return {
    read,
    write,
    run: async () => (await file()).handover({client, surface: 'portal', read, write, clock}).run()
  }
}

// ---------------------------------------------------------------- what leaves the device (Contracts 5.11, 6 and 5.14, 1)
// A browser that never held a copy or an outbox is asked for no file. One that cannot say is taken to hold them.
async function holds(indexedDB) {
  if (!indexedDB) return false
  try {
    return (await indexedDB.databases()).some(({name}) => DATABASES.includes(name))
  } catch {
    return true
  }
}

function forgetUniverses(indexedDB, stores = ['localStorage', 'sessionStorage']) {
  try {
    indexedDB?.deleteDatabase?.('luma.universes')
  } catch {}
  for (const store of stores) {
    try {
      const storage = typeof store === 'string' ? globalThis[store] : store
      for (let at = storage.length - 1; at >= 0; at--) {
        const name = storage.key(at)
        if (name?.startsWith('luma-universe:')) storage.removeItem(name)
      }
    } catch {}
  }
}

/**
 * A sign-out, with nothing: the notes and the outbox of every scope. A link that the owner removes in this browser,
 * with {pool, notes}: the outbox of that Constellation, and the notes of that scope of the shell where the page
 * has one. It ends after the limit at the latest and never rejects: what fails is a code in the log.
 * @param {{pool:string, notes:string|null}|null} [removed]
 * @param {any} [parts] for a test
 */
export async function clearDevice(
  removed = null,
  {files = FILES, clock = timer, indexedDB = globalThis.indexedDB, log = console.error, limit = 2000, stores} = {}
) {
  const work = (async () => {
    const kept = await holds(indexedDB)
    // The kept names of the Universes and the chosen IDs go at every sign-out and unpairing.
    forgetUniverses(indexedDB, stores)
    if (!kept) return
    const [{clearNotes}, {clearOutbox}] = await Promise.all([files.notes(), files.outbox()])
    await Promise.all([
      removed === null ? clearNotes() : removed.notes === null ? null : clearNotes({scope: removed.notes}),
      Promise.resolve()
        .then(() => clearOutbox(removed === null ? {} : {scope: removed.pool}))
        .catch(() => log('outbox_clear_failed'))
    ])
  })().catch(() => log('clear_failed'))
  await Promise.race([work, clock.sleep(limit)])
}

export const unsentText = count =>
  count === 1
    ? '1 edit to a note was not sent. It stays on this device after you sign out.'
    : count > 1
      ? `${count} edits to notes were not sent. They stay on this device after you sign out.`
      : ''

/**
 * The sentence beside the button of the sign-out (Contract 5.11, 6, WHERE THE OWNER SIGNS OUT).
 * @param {any} button @param {any} [parts] scope: the element that says what else the sign-out ends
 */
export function unsentNote(button, {scope = null, files = FILES, indexedDB = globalThis.indexedDB, log = console.error} = {}) {
  const note = button.ownerDocument.createElement('small')
  note.id = 'unsent-notes'
  note.hidden = true
  button.before(note)
  let asked = 0
  // The button names every sentence that shows beside it.
  function describe() {
    const names = [scope, note].filter(element => element && !element.hidden).map(element => element.id)
    if (names.length) button.setAttribute('aria-describedby', names.join(' '))
    else button.removeAttribute('aria-describedby')
  }
  return {
    describe,
    // Asked each time that the place is opened. Nothing waits for it.
    async ask() {
      const round = ++asked
      let count = 0
      try {
        if (await holds(indexedDB)) count = await (await files.notes()).unsentNotes()
      } catch {
        log('unsent_notes_failed')
      }
      if (round !== asked) return
      note.textContent = unsentText(count)
      note.hidden = !count
      describe()
    }
  }
}
