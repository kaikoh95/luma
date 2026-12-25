// Contract 5.21, THE DOOR: the keeper beside the host, the way of today's clients to it, the list of the Universes
// and their rows in the index of diagrams. Everything is read from the rows: no graph is opened here.
// No ts-check: hub/universe.js, which this file imports, holds model instructions.
import {decide} from './relations.js'
import {realClock} from './engine-clock.js'
import {universeSources} from './universe.js'
import {createUniverseKeeper, origins} from './universe-keeper.js'

const MOST = 50

const refused = (code, status) => Object.assign(Error(code), {code, status})
const missing = () => refused('not_found', 404)
const invalid = () => refused('invalid_input', 400)
const lowered = value => String(value).normalize('NFKC').toLowerCase()
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// What stands beside a host: its keeper, the name of its machine and, once it names itself, the learner.
const hosts = new WeakMap()
// The view of a host, for the rows of the index, which are asked without a host.
const views = new WeakMap()

export const keeperOf = host => (host && hosts.get(host)?.keeper) || null

export function learnerOf(host, learner) {
  const held = host && hosts.get(host)
  if (held) held.learner = learner
}

// ENGINE.attach of the class knowledge. clock and sources are a test's own, and are the real ones where left out.
export async function universesAttach({host, made, channelOf, clock = realClock(), sources = null, forget = () => {}}) {
  if (!host || !made?.hub || !channelOf) throw new Error('invalid_input')
  const {dir, hub, keychain, fetcher} = made
  const channel = channelOf({via: 'app', handle: null})
  const keeper = createUniverseKeeper({
    journal: host.parts.journal,
    clock,
    account: channel.account.id,
    workspace: channel.workspace,
    machine: host.machine,
    sources: sources ?? universeSources({dir, hub, keychain, ...(fetcher && {fetcher})}),
    forget
  })
  const name = () => {
    try {
      return hub.device('mac')?.name || 'this computer'
    } catch {
      return 'this computer'
    }
  }
  hosts.set(host, {keeper, name, learner: null})
  views.set(host.view, keeper)
  await keeper.start()
  return {
    keeper,
    close() {
      keeper.close()
      hosts.delete(host)
      views.delete(host.view)
    }
  }
}

// ENGINE.today.knowledge: what today's routes tell and ask. With a host in fault nothing is told.
export function knowledgeToday({host}) {
  return {
    changed(origin) {
      keeperOf(host)?.changed(origin)
    },
    async lesson(op, data) {
      if (!host) throw refused('coordinator_offline', 503)
      if (op === 'line-keep' || op === 'line-remove') return decide(host, {op, a: data.a, b: data.b})
      const learner = hosts.get(host)?.learner
      if (!learner) throw missing()
      if (op === 'lesson-choose') return learner.choose({event: data.event, universe: data.universe})
      if (op === 'lesson-undo') return learner.undo({event: data.event})
      if (op === 'proposal-no') return learner.decline({draft: data.draft})
      throw missing()
    }
  }
}

// The owner's app and the owner's own web workspace.
const owners = requester => ['coordinator', 'web'].includes(requester?.kind) && requester.account?.standing === 'owner'

// What the rows show of the Universes of one account: each one that is known, and one for a document whose rows
// are emptied, because its names cannot be read. Local first, then the names, then the ID.
function shown(view, account, stateOf) {
  const rows = view.rows('universes').filter(row => row.kind === 'universe' && row.account === account)
  return origins.flatMap(origin => {
    if (stateOf(origin) === 'none') return []
    const mine = rows.filter(row => row.body.origin === origin).sort((a, b) => order(a.id, b.id))
    const known = mine.filter(row => row.status === 'known')
    const locked = mine.find(row => row.status !== 'known')
    return [...known.map(row => ({row, known: true})), ...(locked ? [{row: locked, known: false}] : [])]
      .map(one => ({...one, origin, name: one.known ? one.row.title : null}))
      .sort((a, b) => order(lowered(a.name ?? ''), lowered(b.name ?? '')) || order(a.row.id, b.row.id))
  })
}

function shortOf(id, ids) {
  for (let length = 8; length < id.length; length++) {
    const short = id.slice(0, length)
    if (!ids.some(other => other !== id && other.startsWith(short))) return short
  }
  return id
}

function list({view, host, channel, requester, input}) {
  const held = hosts.get(host)
  if (!owners(requester) || !held) throw missing()
  if (
    !input ||
    typeof input !== 'object' ||
    Object.keys(input).some(key => !['query', 'cursor', 'limit'].includes(key))
  )
    throw invalid()
  const {query = null, cursor = null, limit = MOST} = input
  if (query !== null && (typeof query !== 'string' || query.length > 200)) throw invalid()
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MOST) throw invalid()
  let from = 0
  if (cursor !== null) {
    const form = typeof cursor === 'string' ? /^p1\.(\d{1,9})$/.exec(cursor) : null
    if (!form) throw invalid()
    from = Number(form[1])
  }

  const {keeper, name} = held
  const states = Object.fromEntries(origins.map(origin => [origin, keeper.state(origin)]))
  const all = shown(view, requester.account.id, origin => states[origin].state)
  const ids = all.map(one => one.row.id)
  const relay = channel.via === 'portal'
  const items = all.map(({row, known, origin, name: title}) => {
    const {state, problems} = states[origin]
    const open = state === 'open' && known
    return {
      id: row.id,
      short: shortOf(row.id, ids),
      name: title,
      origin,
      place: origin === 'linked' ? 'Synced' : (relay ? 'Via ' : 'Local on ') + name(),
      state,
      entries: known ? row.body.entries.length : null,
      version: known ? row.body.version : null,
      problems: known ? problems.filter(problem => problem.universe === row.id).length : 0,
      can: {
        view: open,
        edit: open,
        remove: open,
        disconnect: origin === 'linked' && state !== 'none' && state !== 'paused'
      }
    }
  })
  const words = lowered(query ?? '')
    .split(/\s+/)
    .filter(Boolean)
  const found = items.filter(item =>
    words.every(word => lowered(item.name ?? '').includes(word) || item.id.startsWith(word))
  )
  const to = from + limit
  return {
    items: found.slice(from, to),
    cursor: to < found.length ? 'p1.' + to : null,
    total: found.length,
    linked: {state: states.linked.state, until: states.linked.until}
  }
}

export const universeDoors = () =>
  Object.freeze({
    'knowledge.list': Object.freeze({
      read: true,
      long: false,
      through: null,
      lane: () => null,
      run: async call => list(call)
    })
  })

// The rows of Contract 5.16 for the index of diagrams: what the list shows and no more, for the same two surfaces.
export function universeRows(view, asked) {
  if (!owners(asked.requester)) return []
  const keeper = views.get(view)
  return shown(view, asked.account, origin => (keeper ? keeper.state(origin).state : 'open')).map(({row, name}) => {
    const title = name || 'Linked Universe'
    return {
      kind: 'universe',
      workspace: row.workspace,
      owner: row.id,
      diagram: row.id,
      revision: row.revision,
      title,
      place: title,
      type: 'graph',
      from: null
    }
  })
}
