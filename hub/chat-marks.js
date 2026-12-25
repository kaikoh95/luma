// What a person says about a chat (Contract 5.13, part 3): its title, archive, delete, its queued follow-up and its
// files. Pure: each function reads the view and answers the entries and rows of one append, which its caller makes.
// Nothing here goes by time or by number: no chat is dropped to make room.
import {fromConnection} from './engine-contract.js'
import {canonical, sha} from './engine-identity.js'
import {tableNames} from './engine-journal.js'
import {homeOfChat, written} from './universe-home.js'

const system = {kind: 'luma', id: 'none', label: 'none'}
const refuse = code => ({ok: false, code})
const done = (changes, value) => ({ok: true, entries: [], changes, value})

const markId = chat => 'chatmark_' + chat
const queueId = chat => 'chatqueue_' + chat
export const turnIdOf = run => run.turn ?? run.id

export function readMark(view, chat) {
  const text = view.text(markId(chat))?.text
  return text ? JSON.parse(text) : {v: 1, title: null, archived: false, deleted: null, gone: null}
}

// A chat that was deleted, or whose device was removed, is there for nobody.
export const hidden = (mark, row) => Boolean(mark.deleted || mark.gone || row?.status === 'deleted')

// The chat that a change may be made to, or null. gone takes a chat too that the removal of its device has hidden.
function standing(view, chat, gone = false) {
  const held = view.chat(chat)
  if (!held) return null
  const read = readMark(view, chat),
    mark = gone ? {...read, gone: null} : read,
    row = view.row('chats', chat)
  return hidden(mark, row) ? null : {mark, row, runs: held.runs}
}

const textChange = (id, text) => {
  const bytes = Buffer.from(text)
  return {table: 'texts', id, value: {id, author: system, text, bytes: bytes.length, sha: sha(bytes)}}
}
const marked = (chat, mark) => done([textChange(markId(chat), canonical(mark))], mark)

export function rename(view, {chat, title}) {
  if (typeof title !== 'string' || !title || title.length > 120 || /[\n\r\u2028\u2029]/.test(title))
    return refuse('invalid_input')
  const found = standing(view, chat)
  return found ? marked(chat, {...found.mark, title}) : refuse('not_found')
}

// Archive closes nothing and stops nothing, and ownership stays.
export function archive(view, {chat, archived}) {
  if (typeof archived !== 'boolean') return refuse('invalid_input')
  const found = standing(view, chat)
  return found ? marked(chat, {...found.mark, archived}) : refuse('not_found')
}

// Every text that an entry of this run names.
function textsOf(view, run) {
  const record = view.run(run),
    ids = []
  for (const operation of record.operations) ids.push(view.operation(operation)?.input)
  for (const steer of record.steers) ids.push(steer.text)
  for (const call of record.calls) ids.push(view.call(call)?.settled?.reply)
  for (const receipt of view.receipts(run)) ids.push(receipt.evidence?.ref)
  for (const key of record.handoffs) {
    const {card, candidates, text} = view.handoff(key)
    ids.push(card, candidates, text)
  }
  for (const key of record.launches) {
    const {launch, settled} = view.launch(key)
    ids.push(
      launch.goal,
      launch.continuity,
      launch.guidance,
      ...launch.inputs.map(input => input.text),
      settled?.report
    )
  }
  for (const step of view.steps(run)) ids.push(step.data)
  ids.push(record.automation?.steps)
  return ids.filter(Boolean)
}

const strings = (value, into) => {
  if (typeof value === 'string') into.add(value)
  else if (value && typeof value === 'object') for (const item of Object.values(value)) strings(item, into)
  return into
}
// What something else than this chat names: a run of another chat, or a row of another table.
function namedElsewhere(view, chat) {
  const named = new Set()
  for (const {id} of view.chats()) {
    if (id !== chat) for (const run of view.chat(id).runs) for (const text of textsOf(view, run)) named.add(text)
  }
  for (const table of tableNames) {
    if (table === 'texts') continue
    for (const row of view.rows(table)) {
      const own = (table === 'chats' && row.id === chat) || (table === 'files' && row.body.chat === chat)
      if (!own) strings(row, named)
    }
  }
  return named
}

export function remove(view, {chat, now, gone = false}) {
  const found = standing(view, chat, gone)
  if (!found) return refuse('not_found')
  const {mark, row} = found
  const runs = found.runs.map(id => view.run(id))
  // An unknown run does not hold the chat: nothing will end it.
  if (runs.some(run => ['running', 'waiting'].includes(run.state) || view.waiting({run: run.id}).length))
    return refuse('busy')

  const turns = [...(row?.body.turns ?? []).map(old => old.turn), ...runs.map(turnIdOf)]
  const changes = [textChange(markId(chat), canonical({...mark, title: null, deleted: {at: now, turns}}))]
  if (row)
    changes.push({
      table: 'chats',
      id: chat,
      value: {
        ...row,
        revision: row.revision + 1,
        status: 'deleted',
        title: null,
        body: {rows: [], turns: [], files: []}
      }
    })
  for (const file of view.rows('files')) {
    if (file.body.chat !== chat || file.status === 'deleted') continue
    changes.push({
      table: 'files',
      id: file.id,
      value: {...file, revision: file.revision + 1, status: 'deleted', body: {...file.body, text: '', sha: sha('')}}
    })
  }
  // The files that came in pieces: the row stays as the mark of its ID, and the caller drops the pieces.
  for (const file of view.rows('media')) {
    if (file.body.chat !== chat || file.status === 'deleted') continue
    const value = {...file, revision: file.revision + 1, status: 'deleted', body: {...file.body, pieces: 0}}
    changes.push({table: 'media', id: file.id, value})
  }
  for (const upload of view.rows('uploads')) {
    if (upload.chat !== chat || upload.state === 'discarded') continue
    changes.push({table: 'uploads', id: upload.id, value: {...upload, state: 'discarded', reason: null}})
  }
  if (view.text(queueId(chat))) changes.push({table: 'texts', id: queueId(chat), value: null})

  const shared = namedElsewhere(view, chat)
  for (const id of new Set(runs.flatMap(run => textsOf(view, run.id)))) {
    const held = view.text(id)
    if (!held || shared.has(id) || (held.text === null && !held.span)) continue
    changes.push({table: 'texts', id, value: {...held, text: null, ...(held.span && {span: null})}})
  }
  return done(changes, {chat, turns})
}

export function queue(view, item, chat) {
  const id = queueId(chat)
  if (item === null) return done(view.text(id) ? [{table: 'texts', id, value: null}] : [], null)
  if (hidden(readMark(view, chat), view.row('chats', chat))) return refuse('not_found')
  return done([textChange(id, canonical(item))], item)
}

// Names, kinds, number and sizes are those of checkedAttachments of hub/agent-tools.js, which the caller runs first.
export function files(view, {chat, items, now, requester}) {
  const held = view.chat(chat),
    row = view.row('chats', chat)
  if (hidden(readMark(view, chat), row)) return refuse('not_found')
  const first = held?.runs.length ? view.run(held.runs[0]) : null
  const account = row?.account ?? first?.account
  if (account && account !== requester.account.id) return refuse('not_found')

  const {kind, id, machine, grant, origin} = requester
  const opener = row
    ? row.ownerOfChat
    : first
      ? first.requester
      : {kind, id, account: requester.account.id, machine, grant, origin}
  if (opener !== 'none' && fromConnection(opener)) return refuse('unsupported')
  const ownerOfChat = opener === 'none' || opener.kind === 'coordinator' ? 'none' : opener

  const changes = [],
    references = [],
    given = new Map()
  for (const item of items) {
    const body = {chat, name: item.name, text: item.text, sha: sha(Buffer.from(item.text))}
    const existing = given.get(item.id) ?? view.row('files', item.id)
    if (existing) {
      const same =
        existing.status !== 'deleted' && ['chat', 'name', 'text'].every(field => existing.body[field] === body[field])
      if (!same) return refuse('key_reused')
    }
    const file = existing ?? {
      kind: 'file',
      id: item.id,
      revision: 1,
      title: item.name,
      account: requester.account.id,
      workspace: requester.workspace,
      author: requester.author,
      draftedBy: null,
      withheld: false,
      restrictedTo: 'none',
      draftOf: 'none',
      ownerOfChat,
      universe: written(view, homeOfChat(view, chat)),
      status: 'known',
      operation: null,
      digest: null,
      body
    }
    if (!existing) changes.push({table: 'files', id: item.id, value: file})
    given.set(item.id, file)
    references.push({
      v: 1,
      kind: 'file',
      workspace: file.workspace,
      id: file.id,
      universe: null,
      revision: file.revision,
      sub: null,
      label: item.name
    })
  }
  return done(changes, {references})
}

// The model's name as a person reads it: what the run said, else what was chosen. null where nobody named one.
export function modelName(said, chosen = null) {
  const name = said ?? chosen
  if (!name || name === 'undisclosed' || name === 'unknown') return null
  const claude = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?:\[1m\])?$/.exec(name)
  if (!claude) return name
  const [, family, major, minor] = claude
  return `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? '.' + minor : ''}`
}
