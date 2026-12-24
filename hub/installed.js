// What is installed on this computer and what is paired with it, for the ports of the engine: the skills and
// connectors that other programs have (names only), the tools of the local connectors that the owner approved, and
// the queue of the paired machines. A look reads names and grants nothing: a tool is used only under the ID that the
// owner approved, and that ID is made of its description and its form, so a changed one needs a new approval.
import {createHash} from 'node:crypto'
import {callConnector, listConnector} from './agent-connectors.js'
import {sensitive} from './agent-handoffs.js'
import {installedRoutes} from './installed-routes.js'

const kinds = new Set(['skill', 'connector', 'mcp'])
const normalize = value => value.normalize('NFKC').toLowerCase().trim()
const label = value =>
  typeof value === 'string' &&
  value.trim() === value &&
  /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,63}$/u.test(value) &&
  !value.includes('..') &&
  !sensitive(value) &&
  !/\b(?:com|org|net|io|dev)\b$/i.test(value.split('.').length > 1 ? value : '')
const keyOf = ({kind, name, via}) => JSON.stringify([kind, normalize(name), normalize(via)])

/**
 * The rows of a look: kind, name and the program it was seen in, and an ID made of those three. Anything else that
 * a scan hands over is left behind, and a name that looks like a secret or an address is no row. At most 160.
 * @param {any[]} items
 * @returns {{id: string, kind: string, name: string, via: string}[]}
 */
export function discover(items) {
  const seen = new Map()
  for (const {kind, name, via} of (items ?? []).map(item => item ?? {})) {
    if (!kinds.has(kind) || !label(name) || !label(via) || normalize(via) === 'luma') continue
    const id = 'installed-' + createHash('sha256').update(keyOf({kind, name, via})).digest('hex').slice(0, 24)
    seen.set(id, {id, kind, name, via})
    if (seen.size >= 160) break
  }
  return [...seen.values()].sort((a, b) => a.id.localeCompare(b.id))
}

// The one place that still reaches the old runtime. Its queue is the one that the paired machines poll, and its
// scanInstalled is the word of this start on whether the home folder is looked at, which a test start does not.
// s6-old-chats moves the queue and s6-old-agent the word of the start, and then this function goes.
const old = hub => hub?.agent ?? null

/** The queue of the paired machines of today's hub, or null. */
export const paired = hub => old(hub)?.machines ?? null

/**
 * @param {{hub: () => any, scan?: () => Promise<any[]>, fetcher?: typeof fetch}} ports
 * hub() gives today's hub at each use, or null before attach. scan looks at the home folder of this computer, and
 * a test hands in its own.
 */
export function createInstalled({hub, scan = installedRoutes, fetcher}) {
  // null until a look has ended well. One that fails leaves the rows of before.
  let found = null
  return Object.freeze({
    async look() {
      found = discover(await (old(hub())?.scanInstalled ?? scan)())
    },
    detected: () => found,
    /** The server of each tool that the owner has approved now, by the tool's ID. null without a hub. */
    connectors() {
      const data = hub()?.data
      if (!data) return null
      const servers = new Map((data.agentConnectors ?? []).map(entry => [entry.id, entry]))
      const {tools = [], connectors = {}} = data.agentSettings ?? {}
      return Object.fromEntries(
        Object.entries(connectors).flatMap(([tool, server]) =>
          tool.startsWith('mcp.') && tools.includes(tool) && servers.has(server) ? [[tool, servers.get(server)]] : []
        )
      )
    },
    list: entry => listConnector(entry, {fetcher}),
    call: (entry, tool, input, {signal} = {}) => callConnector(entry, tool, input, {signal, fetcher}),
    /** What a paired machine told of its providers, in the form of before, or null. */
    inventory(id) {
      const view = paired(hub())?.chatInventory(id)
      return view ? {providers: view.providers, defaultProvider: view.defaultProvider} : null
    },
    /** One reasoning call on a paired machine. */
    think(machine, input, signal) {
      const queue = paired(hub())
      return queue
        ? queue.think(machine, input, signal)
        : Promise.reject(Object.assign(Error('unavailable'), {code: 'unavailable'}))
    }
  })
}
