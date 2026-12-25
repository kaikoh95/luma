// @ts-check
// Contract 5.13, part 8: the one place that puts the files of chats together. The caller of start() hands kinds to
// createProducts, doors to ENGINE.doors, today to ENGINE.today, names to providerPorts and attach to ENGINE.attach.
// Nothing here is loaded by a hub without the start option.
import {chatDoors} from './chat-doors.js'
import {createHistory} from './chat-history.js'
import {createLocal} from './chat-local.js'
import {createQueue} from './chat-queue.js'
import {createSources} from './chat-sources.js'
import {chatToday} from './chat-today.js'
import {realClock} from './engine-clock.js'
import {levels} from './engine-levels.js'
import {createProducts} from './engine-products.js'
import {chatsKind} from './products-chats.js'

/**
 * ENGINE has one field attach, and more than one part brings one: they run one after another and are closed in the
 * reverse order. Where one fails, those before it are closed again and its error is the one that is told.
 * @param {Array<(given: any) => Promise<{close(): any} | null | undefined>>} attaches
 */
export function attachAll(attaches) {
  return async given => {
    /** @type {Array<{close(): any} | null | undefined>} */
    const made = []
    async function close() {
      let failed = null
      for (const one of made.splice(0).reverse())
        try {
          await one?.close()
        } catch (error) {
          failed ??= error
        }
      if (failed) throw failed
    }
    try {
      for (const attach of attaches) made.push(await attach(given))
    } catch (error) {
      await close().catch(() => {})
      throw error
    }
    return {close}
  }
}

/**
 * @param {{clock?: {now(): number}, hub?: any, words?: Record<string, Record<string, {say: string}>>, kinds?: any[]}}
 *   [options] hub is today's hub where attach gets none in made. kinds are those of the other parts.
 */
export function chatParts({clock = realClock(), hub = null, words = {}, kinds = []} = {}) {
  // What attach made. Nothing of the person's machine is read before.
  /** @type {{host: any, local: ReturnType<typeof createLocal>, queue: ReturnType<typeof createQueue>} | null} */
  let at = null

  // LOCAL. Before attach every chat is held back, so that nothing of one leaves this machine by a guess.
  const local = Object.freeze({
    /** @param {string} chat */
    has: chat => (at ? at.local.has(chat) : true),
    /** @param {string} chat */
    add: chat => at?.local.add(chat),
    signedOut: () => (at ? at.local.signedOut() : false),
    /** @param {{kind: string, id: string}} requester */
    away: requester => (at ? at.local.away(requester) : ['web', 'device'].includes(requester.kind))
  })

  // The reader knows the machine of the coordinator only once the host is there: attach makes it anew.
  /** @param {string | null} machine */
  const readerOf = machine => createHistory(/** @type {any} */ ({local, machine, words}))
  /** @type {any} */
  let history = readerOf(null)
  /** @type {any} */
  const reader = Object.freeze(
    Object.fromEntries(Object.keys(history).map(name => [name, (...args) => history[name](...args)]))
  )

  // The file of the kind file, as a copy: a file is held back with its chat.
  /** @param {any} row */
  const withChat = row => (row?.kind === 'file' ? {...row, withheld: local.has(row.body.chat)} : row)
  const all = [
    ...kinds.map(file =>
      file.kinds.includes('file')
        ? Object.freeze({
            ...file,
            item: (view, ref) => withChat(file.item(view, ref)),
            at: (view, ref) => withChat(file.at(view, ref))
          })
        : file
    ),
    chatsKind({clock, history: reader})
  ]

  const sources = createSources({
    history: reader,
    products: createProducts({kinds: all}),
    isolation: {mayRead: (...args) => (at ? at.host.parts.isolation.mayRead(...args) : 'not_found')}
  })
  const doors = chatDoors({
    history: reader,
    sources,
    local,
    queue: () => at?.queue ?? null,
    now: () => clock.now()
  })

  const names = Object.freeze({
    // The TITLE as the owner's own app reads it, and null for a chat that is not there.
    /** @param {string} id */
    chat(id) {
      if (!at) return null
      const {account} = at.host.inside
      const owner = {
        kind: 'coordinator',
        id: 'none',
        account: {id: account, standing: 'owner'},
        origin: 'none',
        author: {kind: 'owner', id: account, label: 'none'}
      }
      try {
        return history.head(at.host.view, owner, id).title
      } catch (error) {
        if (/** @type {any} */ (error).code === 'not_found') return null
        throw error
      }
    }
  })

  /** @param {{host: any, made?: any, channelOf: (by: {via: string, handle: string | null}) => any}} given */
  async function attach({host, made, channelOf}) {
    const today = made?.hub ?? hub
    history = readerOf(host.machine)
    // The arguments of Contract 5.13, 4. hub/chat-queue.js reads no time and names no clock, so the type is told.
    const parts = {
      journal: host.parts.journal,
      contract: host.contract,
      stamp: host.stamp,
      history: reader,
      levels,
      // The rule by which the relay takes the owner's web workspace at the door (hub/cloud.js).
      linked: handle =>
        Boolean(today.workspaceOwner?.(handle)) && !today.data.cloud?.unverifiedChatLinks?.includes(handle),
      channelOf,
      clock
    }
    const queue = createQueue(/** @type {any} */ (parts))
    at = {host, local: createLocal(today), queue}
    const close = async () => {
      queue.close()
      at = null
    }
    try {
      await queue.start()
    } catch (error) {
      await close()
      throw error
    }
    return {close}
  }

  return Object.freeze({kinds: all, doors, history: reader, today: Object.freeze({chat: chatToday}), names, attach})
}
