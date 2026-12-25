// @ts-check
// What the app's page does for chats where the class chat stands at v1 (Contracts 5.2, 5.13 and 5.14, 9): the two
// pages and their seed, the chat that a route names, the send of Home, the popup of the mascot and the hand-over of
// the browser's list. The app loads this file only where that class stands at v1.

// In the app the outbox has the one scope 'app', and nothing but the person clears it (Contract 5.14, 1).
export const OUTBOX = Object.freeze({scope: 'app', scopes: null})
// The mark of the hand-over has a place of its own, never in today's store (Contract 5.13, 9).
const MARK = 'luma-chat-handover'
// A hand-over that failed or was held back is tried again when a page stands after this time.
const AGAIN_MS = 60000
const STREAMS = ['sending', 'running']

/** The pages 'chat' and 'chats' of class chat. Nothing of them loads before the shell mounts one.
 * @param {() => Promise<any>} [page] */
export function chatPages(page = () => import('./chat-page.js')) {
  const load = () => page().then(made => made.load())
  return {chat: {class: 'chat', load}, chats: {class: 'chat', load}}
}

/** The ID that go hands over for 'chat': '<chat>' or '<chat>/<turn>'.
 * @param {unknown} id @returns {{chat: string, turn: string|null}|null} */
export function chatAt(id) {
  if (typeof id !== 'string') return null
  const [chat, turn] = id.split('/')
  return chat ? {chat, turn: turn || null} : null
}

/**
 * @param {object} given
 * @param {any} given.shell the SHELL of Contract 5.2
 * @param {() => boolean} given.on whether the class chat stands at v1 now
 * @param {(page: string, id?: string) => void} given.navigate today's navigate of the app
 * @param {{getItem(key: string): string|null, setItem(key: string, value: string): void}} given.storage
 * @param {() => any[]} given.list the parsed list of chats of today's store, which is only read
 * @param {{now(): number}} [given.clock]
 * @param {() => Promise<any>} [given.page] @param {() => Promise<any>} [given.popupOf]
 * @param {() => Promise<any>} [given.handoverOf]
 */
export function appChats({
  shell,
  on,
  navigate,
  storage,
  list,
  clock = {now: () => Date.now()},
  page = () => import('./chat-page.js'),
  popupOf = () => import('./chat-popup.js'),
  handoverOf = () => import('./chat-handover.js')
}) {
  /** @type {{chat: string, turn: string|null}|null} */
  let opened = null
  // The chat of the popup away from a chat of the page: the one that was open last, else a new one.
  /** @type {string|null} */
  let mine = null
  let account = shell.scope()
  /** @type {any} */
  let showing = null
  const held = new Set()
  // What the chat of the page does, as it tells it.
  let standing = 'idle'
  /** @type {Promise<void>|null} */
  let handing = null
  let handed = false,
    after = 0

  // Nothing of one account is shown to the next.
  function sameAccount() {
    if (shell.scope() === account) return
    account = shell.scope()
    opened = mine = null
    closePopup()
  }

  // A closed popup keeps hold of its chat while that chat runs or waits, so the launcher can say so.
  function closePopup() {
    showing?.off?.()
    showing?.mount?.dispose()
    showing?.session?.release()
    showing = null
  }

  /** A card that waits for the person, else a running turn, else nothing. */
  function moodOf(turns) {
    if (turns.some(live => live.turn.state === 'waiting')) return 'waiting'
    return turns.some(live => STREAMS.includes(live.turn.state)) ? 'working' : 'idle'
  }

  async function drawPopup(record, want, changed) {
    const [{chatSession}, {chatPopup, styled}] = await Promise.all([page(), popupOf()])
    await styled?.(record.frame.ownerDocument)
    if (showing !== record) return
    record.session = chatSession(shell, OUTBOX).retain()
    const chat = want ?? (mine = record.session.newChat())
    record.key = chat
    let shown = chat
    record.mount = chatPopup(record.frame, {
      store: record.session.store,
      shell,
      chat,
      create: () => record.session.newChat(),
      // A chat that was chosen in the popup is its chat from now on; that of the page stays the page's.
      switched: next => {
        shown = mine = next
        record.key = opened?.chat ?? next
        read()
      }
    })
    const read = () => {
      const mood = moodOf(record.session.store.chat(shown).turns)
      if (mood === record.mood) return
      record.mood = mood
      if (record.closed && mood === 'idle' && showing === record) closePopup()
      changed()
    }
    record.off = record.session.store.on(read)
    read()
  }

  async function handOver() {
    const [{chatSession}, {handover}] = await Promise.all([page(), handoverOf()])
    const {store} = chatSession(shell, OUTBOX)
    const streams = () =>
      [opened?.chat, mine].some(id => id && store.chat(id).turns.some(live => STREAMS.includes(live.turn.state)))
    // Nothing is sent while a turn streams: each batch waits for the end of it.
    const quiet = () =>
      /** @type {Promise<void>} */ (
        new Promise(resolve => {
          if (!streams()) return resolve()
          const off = store.on(() => {
            if (streams()) return
            off()
            resolve()
          })
        })
      )
    const client = {
      call: async (entry, input, options) => {
        await quiet()
        return shell.engine.call(entry, input, options)
      }
    }
    const read = async () => ({box: null, list: list(), rows: null, mark: JSON.parse(storage.getItem(MARK) ?? 'null')})
    const write = mark => storage.setItem(MARK, JSON.stringify(mark))
    await quiet()
    const report = await handover({client, surface: 'app', read, write, clock}).run()
    handed = report.done || report.waiting
  }

  return {
    on,
    /** The chat that navigate was given, or null to leave it. */
    open(id) {
      sameAccount()
      opened = on() ? chatAt(id) : null
      if (opened) mine = opened.chat
      return opened
    },
    opened: () => (on() ? opened : null),
    /** What history keeps for the chat that is open. */
    route: () => (opened ? {chat: opened.chat, ...(opened.turn && {turn: opened.turn})} : null),
    /** The ID for navigate from what history kept: a link of today holds the chat alone. */
    fromRoute: kept => (typeof kept?.chat === 'string' ? kept.chat + (kept.turn ? '/' + kept.turn : '') : null),
    /** The seed of the pages 'chat' and 'chats' (Contract 5.14, 9). */
    seed(view) {
      if (!on()) return null
      if (view === 'chats') return {chat: null, turn: null, draft: null, outbox: OUTBOX}
      if (view === 'chat' && opened) return {chat: opened.chat, turn: opened.turn, draft: null, outbox: OUTBOX}
      return null
    },
    /**
     * The composer of Home: a new chat with its draft, sent. taken() empties Home before the page changes. With
     * more, Home holds references or files of today's form, which no draft of v1 takes: the text stands in the new
     * chat as its draft, nothing is sent and Home keeps what it holds.
     * @param {{text: string, machine: string|null, more: boolean}} draft @param {() => void} [taken]
     */
    async send({text, machine, more}, taken = () => {}) {
      const {chatSession} = await page()
      const session = chatSession(shell, OUTBOX)
      const id = session.newChat()
      const draft = {text, references: [], files: [], machine: machine ?? null, answer_only: false, local_only: false}
      if (more) {
        await session.store.draft(id, draft)
        navigate('chat', id)
        return {chat: id, sent: false}
      }
      taken()
      navigate('chat', id)
      await session.store.send(id, draft)
      return {chat: id, sent: true}
    },
    /** The voice button of Home: a new chat, and its call begins there. */
    async call() {
      const {chatSession} = await page()
      const session = chatSession(shell, OUTBOX)
      const id = session.newChat()
      session.ring(id)
      navigate('chat', id)
      return id
    },
    /** What popup hid comes back, before today's code of the panel draws. */
    release() {
      for (const element of held) element.hidden = false
      held.clear()
    },
    /**
     * The popup of the mascot: the same chat as the page, from the same store, in frame. Every other part of the
     * panel but keep is hidden while the class stands at v1. It answers whether the frame took the panel.
     * @param {{panel: any, frame: any, keep: any[], open: boolean, changed?: () => void}} given
     */
    popup({panel, frame, keep, open, changed = () => {}}) {
      if (!on()) {
        closePopup()
        if (frame) frame.hidden = true
        return false
      }
      sameAccount()
      for (const element of panel.children)
        if (element !== frame && !keep.includes(element) && !element.hidden) {
          element.hidden = true
          held.add(element)
        }
      frame.hidden = !open
      if (!open) {
        showing?.mount?.dispose()
        if (showing) Object.assign(showing, {mount: null, closed: true})
        if (showing?.mood === 'idle') closePopup()
        return true
      }
      const want = opened?.chat ?? mine
      const key = want ?? 'new'
      if (showing?.key === key && showing.frame === frame && !showing.closed) return true
      closePopup()
      const record = (showing = {key, frame, mount: null, session: null, off: null, mood: 'idle'})
      drawPopup(record, want, changed).catch(error => console.error(error))
      return true
    },
    /** What the chat of the popup does: 'waiting' for the person, 'working' or 'idle'. */
    mood() {
      if (!on() || shell.scope() !== account) return 'idle'
      return showing?.mood && showing.mood !== 'idle' ? showing.mood : standing
    },
    /** @param {string} mood */
    stand(mood) {
      standing = mood
    },
    /** A page of chats stands: the list of today's store goes to the coordinator, once and in the background. */
    stood() {
      if (!on() || handed || handing || clock.now() < after) return
      handing = handOver()
        .catch(error => console.error(error))
        .finally(() => {
          handing = null
          if (!handed) after = clock.now() + AGAIN_MS
        })
    }
  }
}
