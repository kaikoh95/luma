// No ts-check: hub/universe.js, which this file imports, holds model instructions.
import {hidden, readMark} from './chat-marks.js'
import {freeName} from './automation-rows.js'
import {canonical, sha} from './engine-identity.js'
import {decide} from './relations.js'
import {realClock} from './engine-clock.js'
import {universeSources} from './universe.js'
import {homeOf, homeOfChat, isThere, written} from './universe-home.js'
import {createUniverseKeeper, origins} from './universe-keeper.js'
import {away} from './universe-lists.js'
import {clearlyElsewhere} from './universe-walk.js'

const MOST = 50
// What moves besides a chat, and where its row stands.
const moving = {automation: 'automations', schedule: 'schedules', goal: 'goals'}
// The text that holds the last seq of before chats were marked as seen: nothing that ran by then is unseen.
const unseenFrom = 'unseen_from'
const system = {kind: 'luma', id: 'none', label: 'none'}
const textChange = (id, value) => {
  const text = canonical(value),
    bytes = Buffer.from(text)
  return {table: 'texts', id, value: {id, author: system, text, bytes: bytes.length, sha: sha(bytes)}}
}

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
  const seqs = host.view.chats().map(chat => chat.seq)
  await host.parts.journal.transact(
    view =>
      view.text(unseenFrom)
        ? {value: null}
        : {entries: [], changes: [textChange(unseenFrom, {from: Math.max(0, ...seqs)})], value: null},
    {lane: 'owner'}
  )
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

// ---------------------------------------------------------------- what a Universe holds
// Whether this surface reads the chat: as the history says where one is given.
function seesChat(view, requester, chat, history) {
  if (history) return history.sees(view, requester, chat)
  const row = view.row('chats', chat),
    first = view.chat(chat)?.runs[0]
  const account = row?.account ?? (first ? view.run(first).account : null)
  return account === requester.account.id && !hidden(readMark(view, chat), row)
}

const goes = (view, run) => ['running', 'waiting'].includes(view.run(run).state) || view.waiting({run}).length > 0

// The newest finished turn of a chat, told by the seq at which its run opened, which later entries do not move.
function finished(view, chat) {
  const runs = view.chat(chat)?.runs ?? []
  const own = new Set(runs)
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = view.run(runs[i])
    if (!['turn', 'child', 'workflow'].includes(run.kind) || (run.kind !== 'child' && own.has(run.parent))) continue
    if (['done', 'failed'].includes(run.state)) return run.openedSeq
  }
  return 0
}

// The seq of what the person has not seen in this chat, or 0.
function unseenIn(view, chat) {
  const from = view.text(unseenFrom)?.text
  if (!from) return 0
  const seq = finished(view, chat)
  return seq > Math.max(JSON.parse(from).from, readMark(view, chat).seen ?? 0) ? seq : 0
}

const empty = () => ({
  holds: {notes: 0, chats: 0, goals: 0, schedules: 0, workflows: 0},
  waiting: [],
  unseen: [],
  running: []
})

// -> a Map of home to what this surface sees there.
function tallies({view, host, channel, requester, history}) {
  const found = new Map()
  const of = home => found.get(home) ?? found.set(home, empty()).get(home)
  const here = row =>
    row.account === requester.account.id &&
    row.status !== 'deleted' &&
    !(channel.via === 'portal' && row.withheld !== false)
  const may = row => host.parts.isolation?.mayRead(view, requester, row, [host.machine]) ?? true
  for (const row of view.rows('notes'))
    if (here(row) && row.author?.kind !== 'member') of(homeOf(view, row)).holds.notes++
  for (const [kind, table] of Object.entries(moving)) {
    const count = kind === 'automation' ? 'workflows' : table
    for (const row of view.rows(table)) if (here(row) && may(row) === true) of(homeOf(view, row)).holds[count]++
  }
  const indexed = new Map(view.chats().map(chat => [chat.id, chat]))
  for (const id of new Set([...indexed.keys(), ...view.rows('chats').map(row => row.id)])) {
    if (!seesChat(view, requester, id, history)) continue
    const one = of(homeOfChat(view, id))
    one.holds.chats++
    const {state, at = 0} = indexed.get(id) ?? {}
    if (state === 'waiting') one.waiting.push({id, at})
    if (state === 'running') one.running.push({id, at})
    if (unseenIn(view, id)) one.unseen.push({id, at})
  }
  return found
}

// now: what runs, waits or has finished unseen, and the chat that a tap goes to.
function nowOf({waiting, unseen, running}) {
  const newest = list => [...list].sort((a, b) => b.at - a.at || order(a.id, b.id))[0]
  const oldest = [...waiting].sort((a, b) => a.at - b.at || order(a.id, b.id))[0]
  return {
    running: running.length,
    waiting: waiting.length,
    unseen: unseen.length,
    chat: (oldest ?? newest(unseen) ?? newest(running))?.id ?? null
  }
}

function list({view, host, channel, requester, input, history}) {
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
  const tally = tallies({view, host, channel, requester, history})
  // A locked document is shown once, but each of its Universes that holds something is told, so that nothing of the
  // person's is out of reach. What names one that is not there is gathered in one item.
  const listed = new Set(all.map(one => one.row.id))
  const lost = empty()
  // What each deleted Universe still holds, for the list of the deleted ones.
  const putAway = {}
  let isLost = false
  for (const [home, held] of tally) {
    if (home === 'none' || listed.has(home)) continue
    if (isThere(view, home)) {
      const row = view.row('universes', home)
      all.push({row, known: false, origin: row.body.origin, name: null})
      continue
    }
    isLost = true
    putAway[home] = held.holds
    for (const name of Object.keys(lost.holds)) lost.holds[name] += held.holds[name]
    for (const name of ['waiting', 'unseen', 'running']) lost[name].push(...held[name])
  }
  const chosen = all.find(one => one.row.body.default) ?? all.find(one => one.row.body.first === true)
  const ids = all.map(one => one.row.id)
  const relay = channel.via === 'portal'
  const items = all.map(one => {
    const {row, known, origin, name: title} = one
    const {state, problems} = states[origin]
    const open = state === 'open' && known
    return {
      id: row.id,
      short: shortOf(row.id, ids),
      name: title,
      colour: row.body.colour ?? 'sea',
      first: row.body.first === true,
      default: one === chosen,
      holds: (tally.get(row.id) ?? empty()).holds,
      now: nowOf(tally.get(row.id) ?? empty()),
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
  if (isLost && !words.length)
    found.push({
      id: away,
      short: away,
      name: null,
      colour: 'sea',
      first: false,
      default: false,
      holds: lost.holds,
      of: putAway,
      now: nowOf(lost),
      origin: null,
      place: null,
      state: away,
      entries: null,
      version: null,
      problems: 0,
      can: {view: false, edit: false, remove: false, disconnect: false}
    })
  const to = from + limit
  return {
    items: found.slice(from, to),
    cursor: to < found.length ? 'p1.' + to : null,
    total: found.length,
    linked: {state: states.linked.state, until: states.linked.until}
  }
}

// The page of one Universe as a map, for reading: what the rows hold of each entry, and no source, file or chat.
const PAGE = 200000
function map({view, host, channel, requester, input}) {
  const held = hosts.get(host)
  if (!owners(requester) || !held) throw missing()
  if (!exactly(input, ['universe', 'cursor']) || !isKey(input.universe)) throw invalid()
  const form = input.cursor == null ? null : /^p1\.(\d{1,9})$/.exec(String(input.cursor))
  if (input.cursor != null && !form) throw invalid()
  const from = Number(form?.[1] ?? 0)
  const {keeper} = held
  const found = shown(view, requester.account.id, origin => keeper.state(origin).state).find(
    one => one.row.id === input.universe
  )
  const may = row =>
    row?.account === requester.account.id &&
    row.status === 'known' &&
    row.author?.kind !== 'member' &&
    !(channel.via === 'portal' && row.withheld !== false) &&
    (host.parts.isolation?.mayRead(view, requester, row, [host.machine]) ?? true) === true
  // A locked document has no rows to tell. A closed one tells what is held of it.
  if (!found?.known || !may(found.row)) throw missing()
  const rows = found.row.body.entries.map(id => view.row('universes', id)).filter(may)
  const seen = new Set(rows.map(row => row.id))
  const entries = []
  let size = 0
  for (const {id, title, body} of rows.slice(from)) {
    const next = body.next.filter(one => seen.has(one))
    const one = {id, title, text: body.text, type: body.kind, tags: body.tags, themes: body.themes, next}
    size += JSON.stringify(one).length
    if (entries.length && size > PAGE) break
    entries.push(one)
  }
  const to = from + entries.length
  return {
    id: found.row.id,
    name: found.name,
    colour: found.row.body.colour ?? 'sea',
    entries,
    cursor: to < rows.length ? 'p1.' + to : null
  }
}

const LONGEST = 20000

// The answer is an ID or nothing: no title and no text of another Universe leaves here.
function fitsElsewhere({view, host, channel, requester, input, index}) {
  if (!owners(requester)) throw missing()
  if (!exactly(input, ['text', 'universe']) || !isKey(input.universe)) throw invalid()
  if (typeof input.text !== 'string' || input.text.length > LONGEST) throw invalid()
  if (!index || !isThere(view, input.universe)) return {universe: null}
  const may = row =>
    row.account === requester.account.id &&
    row.status !== 'deleted' &&
    row.author?.kind !== 'member' &&
    !(channel.via === 'portal' && row.withheld !== false) &&
    (host.parts.isolation?.mayRead(view, requester, row, [host.machine]) ?? true) === true
  const found = clearlyElsewhere({
    index,
    view,
    request: input.text,
    here: input.universe,
    home: row => homeOf(view, row),
    may
  })
  return {universe: found && isThere(view, found) ? found : null}
}

const isKey = value => typeof value === 'string' && value.length > 0 && value.length <= 128
const exactly = (input, names) =>
  !!input && typeof input === 'object' && Object.keys(input).every(key => names.includes(key))
const no = code => ({ok: false, code})

// The runs that keep an item where it is while one of them runs or waits.
function runsFor(view, kind, id) {
  if (kind === 'chat') return view.chat(id)?.runs ?? []
  if (kind !== 'automation') return view.runsAbout(kind, id)
  return view
    .chats()
    .flatMap(chat => view.chat(chat.id).runs)
    .filter(run => view.run(run).automation?.id === id)
}

async function move({view: _, host, channel, requester, input, history}) {
  if (!owners(requester)) throw missing()
  if (!exactly(input, ['kind', 'id', 'base', 'universe'])) throw invalid()
  const {kind, id, base = null, universe} = input
  if (!(kind === 'chat' || Object.hasOwn(moving, kind)) || !isKey(id) || !isKey(universe)) throw invalid()
  if (!(base === null || Number.isSafeInteger(base))) throw invalid()
  return host.parts.journal.transact(
    view => {
      const open = host.stamp(channel)
      if (!open.ok) return {value: no(open.code)}
      const there = isThere(view, universe) && view.row('universes', universe).account === requester.account.id
      if (!there) return {value: no('invalid_input')}
      const to = written(view, universe)
      const busy = () => runsFor(view, kind, id).some(run => goes(view, run))
      if (kind === 'chat') {
        if (!seesChat(view, requester, id, history)) return {value: no('not_found')}
        const stays = {value: {ok: true, revision: null}}
        if (written(view, homeOfChat(view, id)) === to) return stays
        if (busy()) return {value: no('busy')}
        // The field is never taken away: without it the chat would be where its first run was.
        const changes = [textChange('chatmark_' + id, {...readMark(view, id), universe: to})]
        return {entries: [], changes, ...stays}
      }
      const row = view.row(moving[kind], id)
      const seen =
        !!row &&
        row.account === requester.account.id &&
        row.status !== 'deleted' &&
        !(channel.via === 'portal' && row.withheld !== false) &&
        host.parts.isolation.mayRead(view, requester, row, [host.machine]) === true
      if (!seen) return {value: no('not_found')}
      if (written(view, homeOf(view, row)) === to) return {value: {ok: true, revision: row.revision}}
      if (busy()) return {value: no('busy')}
      if (base !== row.revision) return {value: no('stale_revision')}
      // A workflow keeps its revision: its schedules and goals are bound to it, and a move changes nothing they run.
      const next =
        kind === 'automation'
          ? {...row, universe: to, title: freeName(view, row, to)}
          : {...row, universe: to, revision: row.revision + 1, operation: null, digest: null}
      const changes = [{table: moving[kind], id, value: next}]
      return {entries: [], changes, value: {ok: true, revision: next.revision}}
    },
    {flush: true, lane: 'owner'}
  )
}

function seen({requester, input, history}) {
  if (!owners(requester)) throw missing()
  if (!exactly(input, ['chat']) || !isKey(input.chat)) throw invalid()
  const {chat} = input
  return {
    write(view) {
      if (!seesChat(view, requester, chat, history)) return no('not_found')
      const seq = unseenIn(view, chat)
      const changes = seq ? [textChange('chatmark_' + chat, {...readMark(view, chat), seen: seq})] : []
      return {ok: true, changes, value: {ok: true}}
    }
  }
}

// history says which chats a surface reads, index is that of what can go along.
export const universeDoors = ({history = null, index = null} = {}) => {
  const entry = (run, {read = false, through = null, lane = () => null} = {}) =>
    Object.freeze({read, long: false, through, lane, run: async call => run({...call, history})})
  return Object.freeze({
    'knowledge.list': entry(list, {read: true}),
    'knowledge.map': entry(map, {read: true}),
    'knowledge.move': entry(move, {through: 'notes', lane: input => input?.kind + ':' + input?.id}),
    'knowledge.seen': entry(seen, {through: 'history', lane: input => 'chat:' + input?.chat}),
    'knowledge.fits': entry(call => fitsElsewhere({...call, index}), {read: true})
  })
}

// The index of diagrams gets what the list shows and no more, for the same two surfaces.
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
