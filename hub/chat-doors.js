// @ts-check
// The entries of chats at the door (Contract 5.13, part 5). The door of Contract 5.1 has made the channel and stamped
// it: what is left here is the form of each input, what goes by which way, and the two reads of sources. An entry of
// the way 'history' gives {write, after}: write is pure and the door appends what it answers.
import {isDeepStrictEqual} from 'node:util'
import {checkedAttachments} from './agent-tools.js'
import {join, todayTurn} from './chat-join.js'
import * as marks from './chat-marks.js'
import {inputReferences} from './chat-queue.js'
import {baseId} from './coordinator.js'
import {fromConnection} from './engine-contract.js'
import {canonical, sha} from './engine-identity.js'
import {notebookOf} from './notes-door.js'
import {homeOfChat} from './universe-home.js'
import {askedUniverse, named, ownsUniverses, takes} from './universe-lists.js'

const refused = (code, status) => Object.assign(Error(code), {code, status})
const invalid = () => refused('invalid_input', 400)
const missing = () => refused('not_found', 404)

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isChat = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const isUuid = value =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
const isString = value => typeof value === 'string' && value.length > 0
const isStringOrNull = value => value === null || typeof value === 'string'
const isCount = value => Number.isSafeInteger(value) && value >= 0

// The named fields and no other. Those behind ? may be left out.
function fields(input, names) {
  if (!isObject(input)) throw invalid()
  const known = names.map(name => name.replace('?', ''))
  if (Object.keys(input).some(name => !known.includes(name))) throw invalid()
  if (names.some(name => !name.startsWith('?') && !Object.hasOwn(input, name))) throw invalid()
  return input
}
const need = (...checks) => {
  if (!checks.every(Boolean)) throw invalid()
}

// The owner's two surfaces: the app as the coordinator, the portal as the web. With member, the web workspace of a
// member too (Contract 6.5, THE CLOSED LIST). Every row is then judged by its account, as for the owner.
const owned = (run, member) => given => {
  const {kind, account} = given.requester
  const owner = ['coordinator', 'web'].includes(kind) && account.standing === 'owner'
  if (!owner && !(member && kind === 'web' && account.standing === 'member')) throw refused('not_owner', 403)
  return run(given)
}
const OWNER = false,
  MEMBER = true

const laneOfChat = chat => (chat ? 'chat:' + chat : 'engine')
// A member's files are sealed for the member, so the member's own store reads and drops them.
const uploadsOf = (host, {account}) =>
  account.standing === 'member' ? notebookOf(host, account.id).uploads : host.uploads
const reading = (run, member = OWNER) =>
  Object.freeze({
    read: true,
    long: false,
    through: null,
    lane: () => null,
    run: owned(async given => run(given), member)
  })
const writing = (through, lane, run, {long = false, member = OWNER} = {}) =>
  Object.freeze({read: false, long, through, lane, run: owned(async given => run(given), member)})

// A chat that somebody knows: a row, a run or a mark.
const known = (view, chat) =>
  Boolean(view.row('chats', chat) || view.chat(chat)?.runs.length || view.text('chatmark_' + chat))

const openerOf = (view, chat) => {
  const row = view.row('chats', chat)
  if (row && row.ownerOfChat !== 'none') return row.ownerOfChat
  const first = view.chat(chat)?.runs[0]
  return first ? view.run(first).requester : null
}

const system = {kind: 'luma', id: 'none', label: 'none'}
const textChange = (id, value) => {
  const text = canonical(value),
    bytes = Buffer.from(text)
  return {table: 'texts', id, value: {id, author: system, text, bytes: bytes.length, sha: sha(bytes)}}
}
const textOf = (view, id) => {
  const text = view.text(id)?.text
  return text ? JSON.parse(text) : null
}
const rowsOf = (view, prefix) => view.rows('texts').filter(row => row.id.startsWith(prefix) && row.text)

// The row of the queue that has this ID, in whichever chat it stands.
const queued = (view, id) =>
  rowsOf(view, 'chatqueue_')
    .map(row => JSON.parse(row.text))
    .find(item => item.id === id) ?? null

// ---------------------------------------------------------------- the hand-over of a browser
const STATES = ['done', 'failed', 'stopped', 'unknown']
const oldFields = {
  turn: isChat,
  at: value => Number.isFinite(value) && value >= 0,
  source: value => ['coordinator', 'app', 'portal'].includes(value),
  self: isStringOrNull,
  ask: value => value === null || said(value),
  answer: value => value === null || said(value),
  other: value => Array.isArray(value) && value.every(other => said(other) && ['ask', 'answer'].includes(other.side)),
  state: value => STATES.includes(value),
  detail: value => typeof value === 'string',
  machine: isStringOrNull,
  parent: value => value === null || (isObject(value) && isChat(value.chat) && isString(value.turn)),
  delegates: value => Array.isArray(value) && value.every(isObject),
  usage: value => value === null || isObject(value),
  execution: value => value === null || isObject(value),
  was: value => value === null || isObject(value)
}
const said = value => isObject(value) && typeof value.text === 'string' && typeof value.cut === 'boolean'
const emptyTurn = {
  self: null,
  other: [],
  detail: '',
  machine: null,
  parent: null,
  delegates: [],
  usage: null,
  execution: null,
  was: null
}
function oldTurn(turn, source) {
  need(
    isObject(turn),
    Object.keys(turn ?? {}).every(name => Object.hasOwn(oldFields, name))
  )
  const full = {...emptyTurn, source, ...turn}
  need(...Object.entries(oldFields).map(([name, holds]) => holds(full[name])))
  return full
}
function batchOf(batch, source) {
  fields(batch, ['source', 'chat', 'title', 'archived', 'turns'])
  need(batch.source === source, isChat(batch.chat), isStringOrNull(batch.title))
  need(batch.archived === null || typeof batch.archived === 'boolean')
  need(Array.isArray(batch.turns), batch.turns?.length <= 20)
  return {...batch, turns: batch.turns.map(turn => oldTurn(turn, source))}
}

// The box of a pairing, as hub/workspace-store.js names its file.
const boxOf = handle => sha(Buffer.from(handle)).slice(7) + '.json'

// What the history adds and leaves out for this reader: nothing for one that has no Universes.
function ofUniverses(view, requester, /** @type {string | null} */ universe = null) {
  if (!ownsUniverses(requester)) return {}
  return {
    tell: chat => named(homeOfChat(view, chat)),
    ...(universe !== null && {within: chat => takes(view, universe, homeOfChat(view, chat))})
  }
}

// ---------------------------------------------------------------- the entries
export function chatDoors({history, sources, local, queue, now = Date.now}) {
  // While signed out what the app does in a chat keeps it on this machine, before anything of it is written.
  const keep = (channel, chat) => {
    if (channel.via === 'app' && local.signedOut()) local.add(chat)
  }
  // A chat that somebody knows and this surface does not see is as one that is not there. An unknown ID opens a chat,
  // but for one that is held back from this surface.
  const sendable = (view, requester, chat) =>
    known(view, chat) ? history.sees(view, requester, chat) : !(local.has(chat) && local.away(requester))
  // A chat of a connection takes no words of the owner.
  const takesWords = (view, chat) => {
    const opener = openerOf(view, chat)
    if (opener && opener !== 'none' && fromConnection(opener)) throw refused('unsupported', 400)
  }
  const driver = () => {
    const made = queue()
    if (!made) throw refused('coordinator_offline', 503)
    return made
  }
  const seeing = (view, requester, chat) =>
    history.sees(view, requester, chat) ? null : {ok: false, code: 'not_found'}

  const mark = (names, apply) =>
    writing(
      'history',
      input => laneOfChat(input.chat),
      ({input, requester}) => {
        fields(input, ['chat', ...names])
        need(isChat(input.chat))
        return {write: view => seeing(view, requester, input.chat) ?? apply(view, input)}
      },
      {member: MEMBER}
    )

  // A delete whose answer was lost is sent again, and gets the same good answer.
  function removal(view, requester, chat) {
    const {deleted} = marks.readMark(view, chat)
    if (!deleted) return seeing(view, requester, chat) ?? marks.remove(view, {chat, now: now()})
    const account = view.row('chats', chat)?.account ?? view.run(view.chat(chat)?.runs[0])?.account
    const held = local.has(chat) && local.away(requester)
    if (account !== requester.account.id || held) return {ok: false, code: 'not_found'}
    return {ok: true, changes: [], value: {chat, turns: deleted.turns}}
  }

  function boxes(view) {
    return rowsOf(view, 'chatbox_').map(row => {
      const {box, state} = JSON.parse(row.text)
      return {box, state}
    })
  }
  // Chats of a removed device are kept and counted, and nobody sees them. The count is of the asker's account alone.
  function gone(view, account) {
    const counts = new Map()
    for (const row of rowsOf(view, 'chatmark_')) {
      const {gone, deleted} = JSON.parse(row.text)
      const chat = row.id.slice('chatmark_'.length)
      const of = view.row('chats', chat)?.account ?? view.run(view.chat(chat)?.runs[0])?.account
      if (gone && !deleted && of === account) counts.set(gone.device, (counts.get(gone.device) ?? 0) + 1)
    }
    return [...counts].map(([device, chats]) => ({device, chats}))
  }

  // ------------------------------------------------------------------ send, files and the queue
  async function send({view, host, channel, requester, input, signal}) {
    fields(input, ['chat', 'key', 'text', 'references', 'machine', 'answer_only', 'local_only', '?universe'])
    const {chat, key, text, references, machine, answer_only, local_only} = input
    const universe = askedUniverse(requester, input.universe)
    need(isChat(chat), isString(key), isString(text), Array.isArray(references), isStringOrNull(machine))
    need(typeof answer_only === 'boolean', typeof local_only === 'boolean')
    // The early answer. The one that holds is the gate's (Contract W, 5a).
    if (!sendable(view, requester, chat)) throw missing()
    takesWords(view, chat)
    keep(channel, chat)
    const taken = inputReferences(view, references)
    const words = {text, references: taken, chat, ...(machine && {machine}), answer_only, local_only}
    const start = {action: 'luma.ask', input: words, key, separateFrom: null, wait: 0, base: null}
    const rest = {deadline: null, minted: false, review: false, tell: 'chat'}
    const given = {...start, ...rest, ...(universe !== null && {universe})}
    const result = await host.contract.start({channel, requester, input: given, signal})
    const run = result.ids.run && host.view.run(result.ids.run)
    return {result, chat, turn: run ? marks.turnIdOf(run) : null}
  }

  function files({view, channel, requester, input}) {
    fields(input, ['chat', 'items'])
    const {chat, items} = input
    need(isChat(chat), Array.isArray(items))
    for (const item of items) {
      fields(item, ['id', 'name', 'text'])
      need(/^file_[A-Za-z0-9_-]{32}$/.test(item.id), typeof item.text === 'string')
    }
    let checked
    try {
      checked = checkedAttachments(items.map(({name, text}) => ({name, text, sha256: sha(Buffer.from(text)).slice(7)})))
    } catch (error) {
      throw error.status === 413 ? refused('too_large', 413) : invalid()
    }
    const given = checked.map(({name, text}, at) => ({id: items[at].id, name, text}))
    if (!sendable(view, requester, chat)) throw missing()
    takesWords(view, chat)
    keep(channel, chat)
    return {
      write(at) {
        if (!sendable(at, requester, chat)) return {ok: false, code: 'not_found'}
        return marks.files(at, {chat, items: given, now: now(), requester})
      }
    }
  }

  const PUT = ['id', 'chat', 'bound', 'text', 'references', 'input', 'mode']
  function put({view, channel, requester, input}) {
    const made = driver()
    const {item} = fields(input, ['op', 'item'])
    fields(item, PUT)
    fields(item.input, ['machine', 'answer_only', 'local_only'])
    need(isUuid(item.id), isChat(item.chat), isString(item.bound), isString(item.text))
    need(Array.isArray(item.references), ['next', 'steer'].includes(item.mode))
    need(isStringOrNull(item.input.machine))
    need(typeof item.input.answer_only === 'boolean', typeof item.input.local_only === 'boolean')
    const {chat} = item
    if (!history.sees(view, requester, chat)) throw missing()
    takesWords(view, chat)
    keep(channel, chat)
    const write = at => {
      const unseen = seeing(at, requester, chat)
      if (unseen) return unseen
      const run = at.operation(item.bound)?.run
      if (!at.chat(chat).runs.includes(run) || at.run(run).operation !== item.bound)
        return {ok: false, code: 'invalid_input'}
      const standing = textOf(at, 'chatqueue_' + chat)
      if (standing) {
        if (standing.id !== item.id) return {ok: false, code: 'busy'}
        const same = isDeepStrictEqual(Object.fromEntries(PUT.map(name => [name, standing[name]])), item)
        return same ? {ok: true, changes: [], value: {item: standing}} : {ok: false, code: 'key_reused'}
      }
      const row = {
        v: 1,
        ...item,
        by: {via: channel.via, handle: channel.handle},
        scope: made.scopeOf(at, {chat, machine: item.input.machine}),
        released: false,
        state: 'waiting',
        reason: null,
        operation: null,
        at: now()
      }
      const found = marks.queue(at, row, chat)
      return found.ok ? {...found, value: {item: row}} : found
    }
    return {write, after: () => made.wake(chat)}
  }

  // An item that the requester may not see is answered as one that is not there.
  function take({requester, input}) {
    const {id} = fields(input, ['op', 'id'])
    need(isString(id))
    return {
      write(at) {
        const row = queued(at, id)
        if (!row || row.state === 'sent' || seeing(at, requester, row.chat))
          return {ok: true, changes: [], value: {taken: false, operation: null}}
        const found = marks.queue(at, null, row.chat)
        return found.ok ? {...found, value: {taken: true, item: row}} : found
      }
    }
  }

  // The person lets one go: with the scope of now, whatever held it. The driver sends it, and nobody else.
  const released = (made, at, row, more) => {
    const scope = made.scopeOf(at, {chat: row.chat, machine: row.input.machine})
    const next = {...row, ...more, scope, state: 'waiting', reason: null, released: true}
    const found = marks.queue(at, next, row.chat)
    return found.ok ? {...found, value: {item: next}} : found
  }
  function release({view, channel, requester, input}) {
    const made = driver()
    const {id} = fields(input, ['op', 'id'])
    need(isString(id))
    const chat = queued(view, id)?.chat
    if (!chat || !history.sees(view, requester, chat)) throw missing()
    takesWords(view, chat)
    keep(channel, chat)
    const write = at => {
      const row = queued(at, id)
      if (!row) return {ok: false, code: 'not_found'}
      const unseen = seeing(at, requester, chat)
      if (unseen) return unseen
      if (row.state === 'sent') return {ok: true, changes: [], value: {item: row}}
      return released(made, at, row)
    }
    return {write, after: () => made.wake(chat)}
  }

  // Send as steering: the queued words go to the run that is under way.
  function steer({view, channel, requester, input}) {
    const made = driver()
    const {chat, id} = fields(input, ['chat', 'id'])
    need(isChat(chat), isString(id))
    if (!history.sees(view, requester, chat)) throw missing()
    takesWords(view, chat)
    keep(channel, chat)
    const write = at => {
      const unseen = seeing(at, requester, chat)
      if (unseen) return unseen
      const row = textOf(at, 'chatqueue_' + chat)
      if (row?.id !== id) return {ok: false, code: 'not_found'}
      if (row.state === 'sent') return {ok: false, code: 'busy'}
      const run = at.run(at.operation(row.bound)?.run)
      if (!['running', 'waiting'].includes(run?.state)) return {ok: false, code: 'stale_card'}
      return released(made, at, row, {mode: 'steer'})
    }
    return {write, after: () => made.wake(chat)}
  }

  // ------------------------------------------------------------------ the hand-over
  function handover({channel, requester, input}) {
    const {source, box, batch: raw, last} = fields(input, ['source', 'box', 'batch', 'last'])
    // A batch comes from the surface that its source names, and for the portal only for the box of its own link.
    need(source === channel.via, isStringOrNull(box), typeof last === 'boolean')
    if (source === 'portal' && box !== null && box !== boxOf(channel.handle)) throw missing()
    const batch = batchOf(raw, source)
    const {chat} = batch
    const {kind, id, account, machine, grant, origin} = requester
    const refOf = turn => {
      if (source === 'portal') return {kind, id, account: account.id, machine, grant, origin}
      if (turn.self === null || turn.self === baseId) return 'none'
      return {kind: 'device', id: turn.self, account: account.id, machine, grant: 'none', origin: 'none'}
    }
    // Each batch adds its numbers to those of its box, and the last one ends it.
    const boxChange = (at, report) => {
      const held = box === null ? null : rowsOf(at, 'chatbox_').find(found => JSON.parse(found.text).box === box)
      if (!held) return []
      const boxRow = JSON.parse(held.text)
      const counts = Object.fromEntries(
        ['added', 'joined', 'longer'].map(name => [name, (boxRow.counts?.[name] ?? 0) + report[name]])
      )
      return [textChange(held.id, {...boxRow, state: last ? 'done' : boxRow.state, counts})]
    }
    return {
      write(at) {
        // The end of a box with no row: no chat is looked at and none is made, whatever ID the batch carries.
        if (!batch.turns.length && last) {
          const report = {added: 0, joined: 0, longer: 0, refused: []}
          return {ok: true, changes: boxChange(at, report), value: report}
        }
        const row = at.row('chats', chat)
        if (row && row.account !== account.id) return {ok: false, code: 'not_found'}
        const runs = at.chat(chat)?.runs ?? []
        if (runs.some(run => at.waiting({run}).length)) return {ok: false, code: 'busy'}
        // A turn that the engine ran stands as its run, and is not taken a second time as an earlier turn.
        const ran = new Set(runs.map(run => todayTurn(at, at.run(run))))
        const twice = batch.turns.filter(turn => ran.has(turn.turn)).map(({turn}) => ({turn, code: 'key_reused'}))
        // Today's retired list also names turns that were only pushed out of the coordinator's window, so it filters
        // no list of a browser: a chat that was deleted there left that list. A chat deleted here has its mark.
        const fresh = {...batch, turns: batch.turns.filter(turn => !ran.has(turn.turn))}
        const of = {
          account: account.id,
          workspace: requester.workspace,
          author: requester.author,
          withheld: local.has(chat),
          refOf
        }
        const before = marks.readMark(at, chat)
        const joined = join(row, before, fresh, /** @type {any} */ (of))
        const report = {...joined.report, refused: [...joined.report.refused, ...twice]}
        const changes = []
        if (joined.row && joined.row !== row) changes.push({table: 'chats', id: chat, value: joined.row})
        if (joined.mark !== before) changes.push(textChange('chatmark_' + chat, joined.mark))
        changes.push(...boxChange(at, report))
        return {ok: true, changes, value: report}
      }
    }
  }

  // The files of a chat that came in pieces, as this surface may see them.
  function attachedTo(view, requester, chat) {
    if (!sendable(view, requester, chat)) throw missing()
    return view
      .rows('media')
      .filter(row => row.body.chat === chat && row.account === requester.account.id && row.status !== 'deleted')
  }

  async function piece({view, host, requester, input}) {
    const {chat, file, index} = fields(input, ['chat', 'file', 'index'])
    need(isChat(chat), isString(file), isCount(index))
    if (!attachedTo(view, requester, chat).some(row => row.id === file)) throw missing()
    const found = await uploadsOf(host, requester).pieces(file)
    if (!found || index >= found.pieces) throw missing()
    const bytes = await found.read(index)
    return {index, pieces: found.pieces, raw: found.raw, data: Buffer.from(bytes).toString('base64')}
  }

  const ops = {put, take, send: release}

  return Object.freeze({
    'chats.list': reading(({view, requester, input}) => {
      fields(input, ['?cursor', '?limit', '?query', '?filter', '?universe'])
      const {universe: chosen, ...asked} = input
      const universe = askedUniverse(requester, chosen)
      const found = history.list(view, requester, asked, ofUniverses(view, requester, universe))
      // The boxes and the chats of removed devices are told to the owner alone.
      const first = (input.cursor === undefined || input.cursor === null) && requester.account.standing === 'owner'
      return first ? {...found, boxes: boxes(view), gone: gone(view, requester.account.id)} : found
    }, MEMBER),
    'chats.page': reading(({view, requester, input}) => {
      fields(input, ['chat', '?before', '?after', '?around', '?limit'])
      need(isChat(input.chat))
      return history.page(view, requester, input, ofUniverses(view, requester))
    }, MEMBER),
    'chats.text': reading(
      ({view, requester, input}) => history.text(view, requester, fields(input, ['id', '?from', '?to'])),
      MEMBER
    ),
    'chats.head': reading(({view, requester, input}) => {
      fields(input, ['chat'])
      need(isChat(input.chat))
      return history.head(view, requester, input.chat, ofUniverses(view, requester))
    }, MEMBER),
    'chats.source': reading(({view, host, requester, input}) =>
      sources.source(view, requester, sourceInput(input), [host.machine])
    ),
    'chats.artefact': reading(({view, host, requester, input}) =>
      sources.artefact(view, requester, sourceInput(input), [host.machine])
    ),
    'chats.attached': reading(({view, requester, input}) => {
      const {chat} = fields(input, ['chat'])
      need(isChat(chat))
      return {
        items: attachedTo(view, requester, chat).map(({id, body}) => ({
          id,
          name: body.name,
          size: body.size,
          type: body.type
        }))
      }
    }, MEMBER),
    'chats.file': reading(piece, MEMBER),
    'chats.send': writing('contract', input => laneOfChat(input.chat), send, {long: true}),
    'chats.steer': writing('history', input => laneOfChat(input.chat), steer),
    'chats.files': writing('history', input => laneOfChat(input.chat), files, {long: true, member: MEMBER}),
    'chats.rename': mark(['title'], (view, input) => marks.rename(view, input)),
    'chats.archive': mark(['archived'], (view, input) => marks.archive(view, input)),
    'chats.remove': writing(
      'history',
      input => laneOfChat(input.chat),
      ({host, input, requester}) => {
        fields(input, ['chat'])
        need(isChat(input.chat))
        return {
          write: view => removal(view, requester, input.chat),
          after: () => uploadsOf(host, requester).forget()
        }
      },
      {member: MEMBER}
    ),
    'chats.queue': writing(
      'history',
      input => (input.op === 'put' ? laneOfChat(input.item?.chat) : null),
      given => {
        const {op} = given.input
        if (!Object.hasOwn(ops, op)) throw invalid()
        return ops[op](given)
      },
      {member: MEMBER}
    ),
    'chats.handover': writing('history', input => laneOfChat(input.batch?.chat), handover, {long: true})
  })

  function sourceInput(input) {
    fields(input, ['chat', 'turn', 'id', '?from', '?to'])
    need(isChat(input.chat), isString(input.turn), isString(input.id))
    need([input.from, input.to].every(place => place === undefined || place === null || isCount(place)))
    return input
  }
}
