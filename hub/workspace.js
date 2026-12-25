// Contract 4G: the coordinator takes edits from devices. An edit is no engine run. Everything is written through
// journal.transact, so there is one writer, and each rule is judged inside the transaction that writes its answer.
import {command as commandOf, marksChange} from './automation-rows.js'
import {findSource, sourceSha} from './diagram-source.js'
import {sha} from './engine-identity.js'
import {publishedCopy} from './import-notes.js'
import {pageOf} from './workspace-pages.js'
import {pack} from './workspace-texts.js'
import {textSha} from './workspace-import.js'
import {isThere, written as storedName} from './universe-home.js'
import {canonical, seal, wrap} from '../web/workspace-crypto.js'
import {mergeText} from '../web/workspace-merge.js'
import {fitsNoteDocument, moveNoteAnchor} from '../web/note-lines.js'
import {diagrams as diagramsOf, indexBlocks, open as openIndex, reindex, stored} from '../web/note-blocks.js'

const page = 200
const fieldNames = ['text', 'title', 'pinned', 'draft', 'universe']
// The fields that lie on the row and not in its body.
const onRow = new Set(['status', 'title', 'universe'])
const mediaNames = ['transcript', 'name']
const ops = ['create', 'edit', 'delete', 'restore', 'resolve', 'publish', 'unpublish']
const choices = ['restore', 'new', 'discard']
// What the on of a delete leaves out of a body. blocks, diagrams and the published copy are made here from what the
// device had.
const untracked = ['createdAt', 'updatedAt', 'was', 'blocks', 'diagrams', 'published']
const speechStates = ['queued', 'running', 'ready', 'none', 'unsupported', 'failed', 'cancelled']
const asidePrefixes = ['previews_', 'shared_', 'timing_']
// Kept sealed boxes of rows that a feed gave in part.
const keptPerReplica = 4,
  keptInAll = 16,
  keptFor = 10 * 60 * 1000
const emptyBody = () => ({text: '', diagrams: [], published: null, files: []})
// The verdict with the proposal of an engine taken from the media row, also where the row already says what was asked.
const unproposed = (verdict, row) => {
  if (!row.body.speech?.proposal) return verdict
  const target = verdict.row ?? row
  return {...verdict, row: {...target, body: {...target.body, speech: {...target.body.speech, proposal: null}}}}
}

const no = code => ({ok: false, code})
const encoder = new TextEncoder()
const same = (a, b) => canonical(a ?? null) === canonical(b ?? null)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isName = value => typeof value === 'string' && value.length > 0 && value.length <= 128
const has = (object, name) => object !== null && Object.hasOwn(object, name)
const fits = value => typeof value !== 'string' || fitsNoteDocument(value)
// A text or a title in an on. null stands for a field that the row lacks.
const words = value => value === undefined || value === null || (typeof value === 'string' && fits(value))
const get = (row, name) => (onRow.has(name) ? row[name] : row.body[name]) ?? null

// ---------------------------------------------------------------- the form of a submit
const plainName = value =>
  typeof value === 'string' &&
  !!value.trim() &&
  value.isWellFormed() &&
  !/[\\/\p{C}]/u.test(value) &&
  value !== '.' &&
  value !== '..' &&
  Buffer.byteLength(value) <= 240
function validField(name, value) {
  if (name === 'universe') return typeof value === 'string' && value.length > 0 && value.length <= 76
  if (name === 'transcript') return typeof value === 'string' && fits(value)
  if (name === 'name') return plainName(value)
  if (name === 'text') return typeof value === 'string' && fits(value)
  if (name === 'title') return value === null || (typeof value === 'string' && fits(value))
  return typeof value === 'boolean'
}
function changeOf(kind, change) {
  if (!isObject(change) || !ops.includes(change.op)) return null
  if (change.op === 'resolve')
    // A recording cannot be made again from its words, so it has no choice new.
    return isName(change.held) && choices.includes(change.choice) && !(kind === 'media' && change.choice === 'new')
      ? {op: change.op, held: change.held, choice: change.choice}
      : null
  if (kind === 'media') {
    const entries = Object.entries(isObject(change.fields) ? change.fields : {})
    return change.op === 'edit' &&
      entries.length === 1 &&
      mediaNames.includes(entries[0][0]) &&
      validField(...entries[0])
      ? {op: 'edit', fields: change.fields}
      : null
  }
  const fields = change.fields ?? {}
  if (
    !isObject(fields) ||
    !Object.entries(fields).every(([name, value]) => fieldNames.includes(name) && validField(name, value))
  )
    return null
  if (change.op === 'edit' && !Object.keys(fields).length) return null
  const names = Object.keys(fields).sort().join()
  if (change.op === 'publish' && !(names === 'draft,text' && fields.draft === false)) return null
  if (change.op === 'unpublish' && !(names === 'draft' && fields.draft === true)) return null
  return {op: change.op, fields}
}
function requestOf(input) {
  if (!isObject(input)) return null
  const {operation, kind, id, base = null, on = null, line = null} = input
  if (kind !== 'note' && kind !== 'media') return null
  const change = changeOf(kind, input.change)
  if (!change || !isName(operation) || !isName(id)) return null
  if (!(base === null || Number.isInteger(base)) || !(line === null || isName(line))) return null
  if (!(on === null || (isObject(on) && words(on.text) && words(on.title) && words(on.transcript) && words(on.name))))
    return null
  return {operation, kind, id, base, change, on, line}
}
const digestOf = ({kind, id, base, change, on, line}) => sha(Buffer.from(canonical([kind, id, base, change, on, line])))

// ---------------------------------------------------------------- the rules of one change over one row
// The names that a change speaks of, and the value it gives each.
const namesOf = change => [
  ...Object.keys(change.fields),
  ...(change.op === 'delete' || change.op === 'restore' ? ['status'] : [])
]
const valueOf = (change, name) =>
  name === 'status' ? (change.op === 'delete' ? 'deleted' : 'known') : change.fields[name]

const lay = (row, values) => {
  const next = {...row, body: {...row.body}}
  for (const [name, value] of Object.entries(values)) {
    if (onRow.has(name)) next[name] = value
    else next.body[name] = value
  }
  return next
}
// What a delete of another line was made on is gone with that line, so the held row carries its title and its text,
// each only where the note does not say the same.
function carried({change, on}, row) {
  const fields = {title: on?.title, text: on?.text, ...change.fields}
  return {
    op: 'delete',
    fields: Object.fromEntries(
      Object.entries(fields).filter(
        ([name, value]) => value !== undefined && value !== null && !(row && same(value, get(row, name)))
      )
    )
  }
}
const tombstone = row => ({...row, status: 'deleted', body: emptyBody()})
// The row is as the on of a delete says it: in every field of it, and it holds nothing that the on does not name. An
// empty list that the on does not name is nothing: a copy that made the note itself has no such field yet.
function wholly(on, row) {
  const names = new Set(['status', 'title', ...Object.keys(row.body), ...Object.keys(on)])
  return [...names]
    .filter(name => !untracked.includes(name))
    .every(name => {
      const present = get(row, name)
      return (!has(on, name) && Array.isArray(present) && !present.length) || same(on[name], present)
    })
}

// Field by field, each with on, the new value and the present one.
function threeWay(change, on, row) {
  const taken = {}
  let clean = true,
    moved = false
  for (const name of namesOf(change)) {
    const value = valueOf(change, name),
      present = get(row, name),
      known = has(on, name)
    if (!known || !same(on[name], present)) clean = false
    let result
    if (same(value, present) || (known && same(value, on[name]))) result = present
    else if (known && same(on[name], present)) result = value
    else {
      const texts = name === 'text' && known && [on[name], value, present].every(text => typeof text === 'string')
      const merged = texts ? mergeText(on[name], value, present) : {ok: false}
      if (!merged.ok || !fits(merged.text)) return {outcome: 'held'}
      result = merged.text
    }
    if (!same(result, present)) moved = true
    taken[name] = result
  }
  if (!moved) return {outcome: 'already'}
  return {outcome: clean ? 'applied' : 'merged', row: lay(row, taken)}
}

// A restore that meets a tombstone brings the body from before the deletion back. What it names is judged over that
// body as an edit, unless the owner has just answered for it. Where it is held, the fields that differ are the rest.
function restore(change, on, row, before, answered) {
  const back = {...row, status: 'known', body: {...row.body, ...before()}}
  if (answered) return {outcome: 'applied', row: lay(back, change.fields)}
  const verdict = threeWay({op: 'edit', fields: change.fields}, on, back)
  if (clean(verdict)) return {outcome: 'applied', row: verdict.row ?? back}
  const rest = Object.entries(change.fields).filter(([name, value]) => !same(value, get(back, name)))
  return {outcome: 'applied', row: back, rest: {op: 'edit', fields: Object.fromEntries(rest)}}
}

// 2 to 7, and what a line of another history does to them. before() is the body from before the deletion.
function judge(change, on, row, {otherLine, id, make, before, answered = false}) {
  const {op, fields} = change
  const equals = () => row !== null && namesOf(change).every(name => same(valueOf(change, name), get(row, name)))
  const held = {outcome: 'held'}
  if (op === 'delete') {
    if (row?.status === 'deleted') return {outcome: 'already'}
    if (otherLine || !row || on === null || !wholly(on, row)) return held
    return {outcome: 'applied', row: tombstone(row)}
  }
  if (op === 'create') {
    if (!row) return {outcome: 'applied', row: make(id, fields)}
    return namesOf({op: 'restore', fields}).every(name => same(valueOf({op: 'restore', fields}, name), get(row, name)))
      ? {outcome: 'already'}
      : held
  }
  if (otherLine) return equals() ? {outcome: 'already'} : held
  if (!row) return held
  if (row.status === 'deleted') {
    return op === 'restore' ? restore(change, on, row, before, answered) : held
  }
  return threeWay(change, on, row)
}

// publish and unpublish take the published copy away wherever they are not held.
function settle(op, verdict, row) {
  if ((op !== 'publish' && op !== 'unpublish') || verdict.outcome === 'held') return verdict
  const target = verdict.row ?? row
  if ((target?.body.published ?? null) === null) return verdict
  return {
    ...verdict,
    outcome: verdict.outcome === 'already' ? 'applied' : verdict.outcome,
    row: {...target, body: {...target.body, published: null}}
  }
}

// ---------------------------------------------------------------- the blocks of a new text
// Block IDs come from the operation, so that the caller's newId counts items and held rows alone.
function indexed(id, operation, prior, text, revision, find) {
  let made = 0
  const newId = () => 'b_' + sha(Buffer.from(id + '\0' + operation + '\0' + made++)).slice(7, 29)
  let index
  if (prior) {
    const before =
      openIndex(prior.body.text, prior.body.blocks) ?? indexBlocks(prior.body.text, {newId, revision: prior.revision})
    index = reindex(before, prior.body.text, text, {newId, revision})
  } else index = indexBlocks(text, {newId, revision})
  return {blocks: stored(index), diagrams: diagramsOf(text, index, prior?.body.diagrams, find)}
}

// ---------------------------------------------------------------- FOLLOWS
// The edit was made on the text that this held row holds.
function followsOf({change, on}, held) {
  if ((change.op === 'edit' || change.op === 'create') && held.change.op === 'delete') return false
  const known = namesOf(held.change).filter(name => has(on, name))
  return (
    known.length > 0 &&
    known.every(name => same(on[name], valueOf(held.change, name))) &&
    // Else it would lay a value over one that it was not made on.
    namesOf(change).every(
      name =>
        !namesOf(held.change).includes(name) || has(on, name) || same(valueOf(change, name), valueOf(held.change, name))
    )
  )
}
const disjoint = (a, b) => !namesOf(a).some(name => namesOf(b).includes(name))
// The held change with the fields of the edit over it, and the on of the edit with that of the held row over it. The
// on of the edit shows the held text and not what that was made on, so what the held on lacks stays missing.
function join({change, on}, held) {
  const fields = {...held.change.fields, ...change.fields}
  let op = change.op === 'edit' ? held.change.op : change.op
  // A publish whose note is a draft again publishes nothing, and an unpublish that ends the draft is an edit too.
  if ((op === 'publish' && fields.draft !== false) || (op === 'unpublish' && fields.draft !== true)) op = 'edit'
  const joined = {change: {op, fields}, on: null}
  if (held.on === null) return joined
  joined.on = {...on, ...held.on}
  for (const name of namesOf(held.change)) if (!has(held.on, name)) delete joined.on[name]
  return joined
}
const clean = verdict => verdict.outcome !== 'held'

// An open row that says this already. Two deletes of one device say the same, but one that holds more text than the
// other is never dropped for it.
const holds = (row, {change}, device) => {
  if (row.change.op !== change.op) return false
  if (change.op === 'delete' && row.device === device)
    return Object.entries(change.fields).every(
      ([name, value]) => has(row.change.fields, name) && same(row.change.fields[name], value)
    )
  return same(row.change.fields, change.fields)
}

// ----------------------------------------------------------------
// head and limits of the contract's call are not needed: no entry is written, and what is too large is what
// fitsNoteDocument refuses.
// member: the notebook of a member, whose rows are those that the member is the author of.
export function createWorkspace({journal, clock, newId, workspace, account, keys, member = false}) {
  const lane = {lane: 'owner'}
  const offline = ['not_stored', 'writer_held', 'closed']
  async function transact(fn, options = {flush: true}) {
    try {
      return await journal.transact(fn, {...lane, ...options})
    } catch (error) {
      if (offline.includes(error.message)) return no('coordinator_offline')
      throw error
    }
  }

  // The devices whose removal is under way, each with that removal. One process holds the store, so memory will do.
  const leaving = new Map()
  const restored = view => view.setting('restored')
  const lineOf = view => restored(view)?.line ?? 'first'
  const mine = row => row.account === account && row.workspace === workspace
  const authored = row =>
    member ? row.author?.kind === 'member' && row.author.id === account : row.author?.kind !== 'member'
  const readable = (row, replica) => mine(row) && authored(row) && (replica.via !== 'relay' || row.withheld === false)
  const edits = view => view.rows('edits').filter(mine)
  const topOf = view => edits(view).reduce((top, row) => Math.max(top, row.n), 0)
  // A rejection of these is what a caller of today sees, so it is a throw and no answer.
  async function must(fn) {
    const answer = await transact(fn)
    if (answer?.ok === false) throw new Error(answer.code)
    return answer
  }

  // The replica of this channel, or the refusal.
  function replicaOf(view, channel) {
    if (channel.account !== account || channel.workspace !== workspace) return no('not_found')
    if (leaving.has(channel.device)) return no('not_connected')
    const row = view.row('replicas', channel.device)
    return row && mine(row) && row.state === 'active' ? {ok: true, row} : no('not_connected')
  }

  // later counts the rows of edits that stand before this one in the same append.
  const editRow = (view, {operation, device, kind = 'note', id, base, digest, outcome, revision, held}, later = 0) => ({
    table: 'edits',
    id: operation,
    value: {
      id: operation,
      n: topOf(view) + 1 + later,
      workspace,
      account,
      device,
      kind,
      item: id,
      base,
      digest,
      outcome,
      revision,
      held,
      at: clock.now()
    }
  })

  const keptText = (operation, author, text) => ({
    table: 'texts',
    id: 'prev_' + operation,
    value: {id: 'prev_' + operation, author, text, bytes: Buffer.byteLength(text), sha: sha(Buffer.from(text))}
  })

  function newNote(id, fields, from) {
    const at = new Date(clock.now()).toISOString()
    // A pin and a draft mark stand only where they were given, as in the copy of the device that made the note.
    const {text = '', title = null, universe = from?.universe ?? 'none', ...marks} = fields
    const author = member ? {kind: 'member', id: account, label: 'none'} : {kind: 'owner', id: 'none', label: 'none'}
    return {
      kind: 'note',
      id,
      revision: 0,
      title,
      account,
      workspace,
      author,
      draftedBy: from?.draftedBy ?? null,
      withheld: from?.withheld ?? false,
      restrictedTo: from?.restrictedTo ?? 'none',
      draftOf: 'none',
      ownerOfChat: 'none',
      universe,
      status: 'known',
      operation: null,
      digest: null,
      body: {text, diagrams: [], published: null, files: [], ...marks, createdAt: at, updatedAt: at}
    }
  }

  // A published copy and a proposal can outlive every row that names them, so their author names the account.
  const authorOf = row => ({kind: row.author?.kind ?? 'owner', id: row.account, label: 'none'})
  const textRow = (id, author, text) => ({
    table: 'texts',
    id,
    value: {id, author, text, bytes: Buffer.byteLength(text), sha: textSha(text), span: null}
  })

  // The anchor of each reserved upload of a note moves with its text.
  const reservedOf = (view, note) =>
    view.rows('uploads').filter(upload => upload.note === note && mine(upload) && upload.state === 'reserved')
  const movedAnchor = (upload, before, after) =>
    upload.anchor === null || before === after ? upload.anchor : (moveNoteAnchor(upload.anchor, before, after) ?? null)

  // The rows of a note that changes: the row, the text before it, the published copy that a first draft edit keeps,
  // and what the uploads need.
  // mayRead says which rows the writer of this change reads, so that a copy names nothing that it may not see.
  function noteChanges(view, before, row, {operation, digest, unpublishing = false, mayRead}) {
    const revision = (before?.revision ?? 0) + 1
    const deleted = row.status === 'deleted'
    // Before a restore the text is the one from before the deletion.
    const prior =
      before && before.status === 'deleted'
        ? {...before, body: {...before.body, ...beforeDeletion(view, before)()}}
        : before
    const next = {
      ...row,
      revision,
      operation,
      digest,
      body: deleted ? row.body : {...row.body, updatedAt: new Date(clock.now()).toISOString()}
    }
    const changes = []
    const text = next.body.text
    const changed = !deleted && (!prior || prior.body.text !== text)
    if (changed)
      Object.assign(
        next.body,
        indexed(next.id, operation, typeof prior?.body.text === 'string' ? prior : null, text, revision, source =>
          findSource(view, {account, sha: sourceSha(source), mayRead})
        )
      )
    // For a note that comes back, the body before the edit is the one from before the deletion, one revision earlier.
    if (
      !deleted &&
      !unpublishing &&
      typeof prior?.body.text === 'string' &&
      !prior.body.draft &&
      next.body.draft === true &&
      (before.status !== 'deleted' || prior.body.createdAt !== undefined)
    ) {
      const held = 'text_' + newId()
      const copy = publishedCopy(
        {...prior, status: 'known'},
        (prior.body.files ?? []).map(id => view.row('media', id)).filter(Boolean),
        []
      )
      changes.push(textRow(held, authorOf(before), copy))
      next.body.published = {
        revision: before.status === 'deleted' ? before.revision - 1 : before.revision,
        sha: textSha(prior.body.text),
        held
      }
    }
    changes.unshift({table: 'notes', id: next.id, value: next})
    if (before)
      changes.push({
        table: 'texts',
        id: 'prev_' + operation,
        value: pack(view, {id: next.id, operation, before, after: next})
      })
    if (deleted)
      for (const upload of view.rows('uploads')) {
        if (upload.note !== next.id || !mine(upload)) continue
        if (upload.state === 'open')
          changes.push({table: 'uploads', id: upload.id, value: {...upload, state: 'paused', reason: 'note_deleted'}})
        else if (upload.state === 'reserved')
          changes.push({table: 'uploads', id: upload.id, value: {...upload, reason: 'note_deleted'}})
      }
    else if (changed && typeof prior?.body.text === 'string')
      for (const upload of reservedOf(view, next.id)) {
        const anchor = movedAnchor(upload, prior.body.text, text)
        if (anchor !== upload.anchor) changes.push({table: 'uploads', id: upload.id, value: {...upload, anchor}})
      }
    return {next, changes}
  }

  // A transcript that a person typed is theirs, and takes a queued job away.
  const speechOf = body =>
    body.speech ?? {
      source: 'engine',
      engine: null,
      language: null,
      key: null,
      state: 'none',
      segments: [],
      sha: null,
      proposal: null
    }
  const typed = body => ({
    ...speechOf(body),
    source: 'person',
    state: 'ready',
    key: null,
    sha: textSha(body.transcript),
    proposal: null
  })

  function mediaChanges(view, before, row, {operation, digest}) {
    const next = {...row, revision: before.revision + 1, operation, digest, body: {...row.body}}
    if (next.body.name !== before.body.name) next.title = next.body.name
    if (next.body.transcript !== before.body.transcript) next.body.speech = typed(next.body)
    return {
      next,
      changes: [
        {table: 'media', id: next.id, value: next},
        {table: 'texts', id: 'prev_' + operation, value: pack(view, {id: next.id, operation, before, after: next})}
      ]
    }
  }

  // A held transcript that the owner restores is a person's, also where an engine wrote the same words: a later text of
  // an engine is then a proposal beside it.
  const chosen = (verdict, row) => {
    const target = verdict.row ?? row
    if (speechOf(target.body).source === 'person') return unproposed(verdict, row)
    return {...verdict, row: {...target, body: {...target.body, speech: typed(target.body)}}}
  }

  const beforeDeletion = (view, row) => () => {
    // The engine names its kept text without 'op_'.
    const kept =
      row.operation === null
        ? null
        : (view.text('prev_' + row.operation) ?? view.text('prev_' + row.operation.replace(/^op_/, '')))
    return kept ? JSON.parse(kept.text) : {}
  }
  // The fields of a note as it stands, or as they stood before its deletion.
  function standing(view, row) {
    const body = row.status === 'deleted' ? beforeDeletion(view, row)() : row.body
    const marks = ['text', 'pinned', 'draft'].filter(name => body[name] !== undefined).map(name => [name, body[name]])
    return {title: row.title, ...Object.fromEntries(marks)}
  }
  const heldClosed = (row, how) => ({table: 'held', id: row.id, value: {...row, closed: how}})

  // One submit inside its transaction: what it answers and what it writes.
  function apply(view, device, replica, request, {exact = false} = {}) {
    const {operation, kind, id, base, line} = request
    let {on} = request
    const media = kind === 'media'
    const table = media ? 'media' : 'notes'
    // Over what was sent, also where the held row carries more.
    const digest = digestOf(request)
    const current = lineOf(view)
    const known = view.row('edits', operation)
    if (known) {
      if (!mine(known)) return {value: no('not_found')}
      if (known.digest !== digest) return {value: no('key_reused')}
      const {outcome, revision, n, held} = known
      return {value: {ok: true, outcome, revision, n, held, line: current}}
    }
    const row = view.row(table, id)
    if (view.row(media ? 'notes' : 'media', id)) return {value: no('not_found')}
    if (row && !(media ? visible(view, replica, 'media', row) : readable(row, replica))) return {value: no('not_found')}
    if (exact && base !== (row?.revision ?? null)) return {value: no('stale_revision')}

    const answer = (outcome, {item = id, revision = row?.revision ?? 0, held = null, changes = []} = {}) => {
      const edit = editRow(view, {operation, device, kind, id: item, base, digest, outcome, revision, held})
      return {changes: [...changes, edit], value: {ok: true, outcome, revision, n: edit.value.n, held, line: current}}
    }

    // The first Universe stands as 'none' in a row, so it is read so wherever a change or its on names it.
    const stored = fields =>
      has(fields, 'universe') ? {...fields, universe: storedName(view, fields.universe)} : fields
    let sent = request.change
    on = stored(on)
    if (sent.fields) {
      sent = {...sent, fields: stored(sent.fields)}
      const to = sent.fields.universe
      // A member has no Universes. A note goes only to one that is there.
      if (to !== undefined && (member || (to !== 'none' && !isThere(view, to)))) return {value: no('invalid_input')}
    }

    if (request.change.op === 'resolve') return resolve(view, replica, {...request, on}, digest, row, answer)

    const otherLine = line !== null && line !== current
    const change = otherLine && sent.op === 'delete' ? carried({change: sent, on}, row) : sent
    const context = {otherLine, id, make: newNote, before: row && !media ? beforeDeletion(view, row) : () => ({})}
    // A media edit that is not held takes a proposal of an engine away, also where it says what stands.
    const judged = (change, on) => {
      const verdict = settle(change.op, judge(change, on, row, context), row)
      return media && row && verdict.outcome !== 'held' ? unproposed(verdict, row) : verdict
    }
    const edit = {change, on}
    const open = view
      .rows('held')
      .filter(held => mine(held) && held.item === id && !held.closed)
      .reverse()
      .sort((a, b) => b.at - a.at)
    const own = open.filter(held => held.device === device)
    const followed = own.find(held => followsOf(edit, held))
    // The held row that an edit of another line opens has on null: its on speaks of a history that was lost.
    const joinedWith = held => {
      const joined = join(edit, held)
      return otherLine ? {...joined, on: null} : joined
    }

    const written = []
    let restoredRow = null
    const commit = (verdict, op = change.op) => {
      if (!verdict.row) return row?.revision ?? 0
      const {next, changes} = media
        ? mediaChanges(view, row, verdict.row, {operation, digest})
        : noteChanges(view, row, verdict.row, {
            operation,
            digest,
            unpublishing: op === 'unpublish',
            mayRead: other => readable(other, replica)
          })
      written.push(...changes)
      if (row?.status === 'deleted' && next.status !== 'deleted') restoredRow = next
      return next.revision
    }
    // The held row that holds this change: one that is open already or that this submit opens, or a new one.
    const hold = (wanted, closing) => {
      const opened = written.filter(made => made.table === 'held' && !made.value.closed).map(made => made.value)
      const there = [...open, ...opened].find(held => held !== closing && holds(held, wanted, device))
      if (there) return there.id
      const key = opened.length ? newId() : operation
      written.push({
        table: 'held',
        id: key,
        value: {
          id: key,
          workspace,
          account,
          item: id,
          base,
          change: wanted.change,
          on: wanted.on,
          device,
          at: clock.now(),
          closed: null
        }
      })
      return key
    }
    // What the held deletes carried that the choice restore has closed since the note was last there comes back with
    // it. It answers the newest row that holds some of it.
    const carriedBack = closing => {
      if (!restoredRow) return null
      const all = edits(view)
        .filter(edit => edit.item === id)
        .sort((a, b) => a.n - b.n)
      const from = all.find(edit => edit.id === row.operation)?.n ?? Infinity
      let newest = null
      for (const edit of all) {
        // The one that closed the row is the first that names it and did not hold.
        const closer =
          edit.n >= from &&
          edit.held !== null &&
          edit.outcome !== 'held' &&
          all.find(other => other.held === edit.held && other.outcome !== 'held') === edit
        const gone = closer ? view.row('held', edit.held) : null
        if (gone?.change.op !== 'delete' || gone.closed !== 'restore') continue
        const fields = Object.fromEntries(
          Object.entries(gone.change.fields ?? {}).filter(([name, value]) => !same(value, get(restoredRow, name)))
        )
        if (Object.keys(fields).length) newest = hold({change: {op: 'edit', fields}, on: null}, closing)
      }
      return newest
    }
    const close = held => written.push(heldClosed(held, 'followed'))

    if (followed) {
      const joined = join(edit, followed)
      const verdict = judged(joined.change, joined.on)
      if (clean(verdict)) {
        const revision = commit(verdict, joined.change.op)
        // A delete closes no held edit: a restore can come behind it and would bring the note back without that text.
        if (joined.change.op !== 'delete' || followed.change.op === 'delete') close(followed)
        const rest = verdict.rest ? hold({change: verdict.rest, on: null}, followed) : null
        const back = carriedBack(followed)
        const held = rest ?? back
        return answer(verdict.outcome, {revision, held, changes: written})
      }
    }
    const alone = judged(change, on)
    // A later media edit of this device that is not held ends its held rows. From another device a resolve ends them.
    if (media && clean(alone)) for (const held of own.filter(held => !disjoint(change, held.change))) close(held)
    if (media && clean(alone)) return answer(alone.outcome, {revision: commit(alone), changes: written})
    if (clean(alone)) {
      const revision = commit(alone)
      const rest = alone.rest ? hold({change: alone.rest, on: null}) : null
      const back = carriedBack()
      let held = rest ?? back
      if (followed && !disjoint(change, followed.change) && change.op !== 'delete') {
        close(followed)
        held = hold(joinedWith(followed), followed)
      }
      return answer(alone.outcome, {revision, held, changes: written})
    }
    const other =
      followed ??
      (change.op === 'delete'
        ? undefined
        : own.find(held => held.change.op !== 'delete' && disjoint(change, held.change)))
    if (other) close(other)
    const held = hold(other ? joinedWith(other) : {change, on: otherLine ? null : on}, other)
    return answer('held', {held, changes: written})
  }

  // 8. It closes a held row once.
  function resolve(view, replica, {operation, kind, id, change, on}, digest, row, answer) {
    const media = kind === 'media'
    const held = view.row('held', change.held)
    if (!held || held.item !== id || !heldShown(view, replica, held)) return {value: no('not_found')}
    // A held row has no kind of its own. Only one of a recording names a transcript or a name.
    if (media !== Object.keys(held.change.fields ?? {}).some(name => mediaNames.includes(name)))
      return {value: no('invalid_input')}
    const target = held.id
    if (held.closed) return answer('already', {held: target})
    const written = [heldClosed(held, change.choice)]
    const commit = (before, next) => {
      const made = media
        ? mediaChanges(view, before, next, {operation, digest})
        : noteChanges(view, before, next, {
            operation,
            digest,
            unpublishing: held.change.op === 'unpublish',
            mayRead: other => readable(other, replica)
          })
      written.push(...made.changes)
      return made.next.revision
    }
    if (change.choice === 'discard') return answer('applied', {held: target, changes: written})
    if (change.choice === 'new') {
      const named = held.change.fields ?? {}
      if (held.change.op === 'delete' && !Object.keys(named).length) return {value: no('invalid_input')}
      const fresh = newId()
      const revision = commit(null, newNote(fresh, {...(row && standing(view, row)), ...named}, row))
      return answer('applied', {item: fresh, revision, held: target, changes: written})
    }
    // A held recording is laid over its row as an edit, which never brings a deleted one back.
    const wanted = {
      op: media ? 'edit' : held.change.op === 'delete' ? 'delete' : 'restore',
      fields: held.change.fields ?? {}
    }
    const again = () => answer('held', {held: target})
    if (!row) {
      if (media || on !== null) return again()
      if (wanted.op === 'delete') return answer('already', {held: target, changes: written})
      const revision = commit(null, newNote(id, wanted.fields))
      return answer('applied', {revision, held: target, changes: written})
    }
    // The owner was shown another state, or the text of the device itself, which 3 and 4 would drop.
    if (!has(on, 'status') || on.status !== row.status) return again()
    if (
      Object.entries(wanted.fields).some(
        ([name, value]) => has(on, name) && same(value, on[name]) && !same(value, get(row, name))
      )
    )
      return again()
    let verdict = settle(
      held.change.op,
      judge(wanted, on, row, {otherLine: false, id, make: newNote, before: beforeDeletion(view, row), answered: true}),
      row
    )
    if (!clean(verdict)) return again()
    if (media) verdict = wanted.fields.transcript === undefined ? unproposed(verdict, row) : chosen(verdict, row)
    const revision = verdict.row ? commit(row, verdict.row) : row.revision
    return answer(verdict.outcome, {revision, held: target, changes: written})
  }

  async function submit(channel, input) {
    const request = requestOf(input)
    return transact(view => {
      const replica = replicaOf(view, channel)
      if (!replica.ok) return {value: replica}
      if (!request) return {value: no('invalid_input')}
      return apply(view, channel.device, replica.row, request)
    })
  }

  // A client of today has no row of replicas. Its mark of local work stands in the append of its change.
  async function submitLocal(input) {
    const {account: of, device, withheld = false, exact = false} = input ?? {}
    const request = requestOf({...input, line: null})
    return transact(view => {
      if (of !== account) return {value: no('not_found')}
      if (!request || !isName(device) || typeof withheld !== 'boolean' || typeof exact !== 'boolean')
        return {value: no('invalid_input')}
      const made = apply(view, device, {via: 'direct'}, request, {exact})
      return withheld ? marked(view, request, made) : made
    })
  }

  // The rows of edits that bring a changed mark to the replicas, numbered after those the append has already.
  function markRows(view, items, later) {
    return items.map(({kind, row}, i) => {
      const id = 'withheld_' + newId()
      return editRow(
        view,
        {
          operation: id,
          device: 'none',
          kind,
          id: row.id,
          base: row.revision,
          digest: sha(Buffer.from(canonical(['withhold', row.id, row.withheld]))),
          outcome: 'already',
          revision: row.revision,
          held: null
        },
        later + i
      )
    })
  }

  // The answer of apply with its note marked as local work, and its media with it. A note that is new was never
  // seen by a relay, so it gets no row of its own.
  function marked(view, request, made) {
    if (!made.value.ok || !made.changes) return made
    const changes = made.changes.map(change =>
      change.table === 'notes' || change.table === 'media'
        ? {...change, value: {...change.value, withheld: true}}
        : change
    )
    const touched = []
    const mark = (kind, table, id) => {
      const before = view.row(table, id)
      if (!before || !mine(before) || before.withheld !== false) return
      let change = changes.find(change => change.table === table && change.id === id)
      if (!change) changes.push((change = {table, id, value: {...before, withheld: true}}))
      touched.push({kind, row: change.value})
    }
    const note = request.kind === 'media' ? view.row('media', request.id)?.body.note : request.id
    if (note) {
      mark('note', 'notes', note)
      for (const media of view.rows('media')) if (media.body.note === note) mark('media', 'media', media.id)
    }
    const later = changes.filter(change => change.table === 'edits').length
    return {changes: [...changes, ...markRows(view, touched, later)], value: made.value}
  }

  async function withhold({account: of, held = [], free = []}) {
    if (of !== account) throw new Error('not_found')
    await must(view => {
      const changes = [],
        touched = []
      const media = view.rows('media').filter(mine)
      for (const [ids, withheld] of [
        [held, true],
        [free, false]
      ])
        for (const id of new Set(ids)) {
          const note = view.row('notes', id)
          if (!note || !mine(note)) continue
          for (const [kind, table, row] of [
            ['note', 'notes', note],
            ...media.filter(row => row.body.note === id).map(row => ['media', 'media', row])
          ]) {
            if (row.withheld === withheld) continue
            const value = {...row, withheld}
            changes.push({table, id: row.id, value})
            touched.push({kind, row: value})
          }
        }
      // A replica holds none of these three kinds, so the field changes and no row of edits tells of it.
      for (const table of ['automations', 'schedules', 'goals'])
        for (const [ids, withheld] of [
          [held, true],
          [free, false]
        ])
          for (const id of new Set(ids)) {
            const row = view.row(table, id)
            if (row && mine(row) && row.withheld !== withheld) changes.push({table, id, value: {...row, withheld}})
          }
      return {changes: [...changes, ...markRows(view, touched, 0)], value: {ok: true}}
    })
  }

  // One row of texts beside the notes: previews, public shares and timings.
  async function aside({account: of, id, change}) {
    if (of !== account || !asidePrefixes.some(prefix => String(id).startsWith(prefix))) throw new Error('invalid_input')
    const answer = await must(view => {
      const before = view.text(id)?.text ?? null
      const after = change(before) ?? null
      if (after === before) return {value: {ok: true, text: before}}
      const value =
        after === null
          ? null
          : {
              id,
              author: {kind: 'owner', id: account, label: 'none'},
              text: after,
              bytes: Buffer.byteLength(after),
              sha: textSha(after),
              span: null
            }
      return {changes: [{table: 'texts', id, value}], value: {ok: true, text: after}}
    })
    return answer.text
  }

  // The one way of a change to a workflow, a goal or a schedule that is no run of the engine: the row, its receipt and
  // the marks of a schedule in one append. command.operation names it, so that the same call again is answered from
  // its row of edits.
  async function keep({account: of, self = null, command}) {
    const {operation, action, input, base = null, withheld = false, universe} = command
    if (!isName(operation)) return no('invalid_input')
    // The time and the new IDs of a repeat are others, so they do not count.
    const digest = sha(JSON.parse(JSON.stringify({of, action, input, base, universe})))
    return transact(view => {
      if (of !== account || command.account !== account) return {value: no('not_found')}
      const known = view.row('edits', operation)
      if (known) {
        if (!mine(known)) return {value: no('not_found')}
        if (known.digest !== digest) return {value: no('key_reused')}
        return {value: {ok: true, outcome: 'already', id: known.item, revision: known.revision}}
      }
      // What it makes is in the Universe that the command names, else the first. A member has none.
      if (universe !== undefined && (member || (universe !== 'none' && !isThere(view, universe))))
        return {value: no('invalid_input')}
      const home = universe === undefined ? {} : {universe: storedName(view, universe)}
      const made = commandOf(view, {...command, ...home, base, newId: command.newId ?? newId})
      if (!made.ok) return {value: no(made.code)}
      const {was} = made
      const row = withheld ? {...made.row, withheld: true} : made.row
      // A skipped slot is a mark alone.
      const changes = made.row === was ? [] : [{table: row.kind + 's', id: row.id, value: row}]
      const marked = made.marks && marksChange(view, {account, schedule: row.id, change: made.marks})
      if (marked) changes.push(marked)
      changes.push(
        editRow(view, {
          operation,
          device: isName(self) ? self : 'none',
          kind: row.kind,
          id: row.id,
          base: was?.revision ?? null,
          digest,
          outcome: 'applied',
          revision: row.revision,
          held: null
        })
      )
      return {changes, value: {ok: true, outcome: 'applied', id: row.id, revision: row.revision}}
    })
  }

  // The marks of a schedule are no revision of it, so a tick ends no consent. A schedule that has no row has none.
  async function marks({schedule, change}) {
    await must(view => {
      const row = view.row('schedules', schedule)
      if (!row || !mine(row)) return {value: {ok: true}}
      const marked = marksChange(view, {account, schedule, change})
      return {changes: marked ? [marked] : [], value: {ok: true}}
    })
  }

  // The rows of a member who is removed, with their texts.
  async function forget(member) {
    if (member === account || !isName(member)) throw new Error('invalid_input')
    await must(view => {
      const theirs = table => view.rows(table).filter(row => row.account === member && row.workspace === workspace)
      const rows = {}
      const tables = ['notes', 'media', 'held', 'edits', 'uploads', 'replicas', 'automations', 'schedules', 'goals']
      for (const table of tables) rows[table] = theirs(table)
      const texts = new Set()
      for (const edit of rows.edits) texts.add('prev_' + edit.id).add('prev_' + edit.id.replace(/^op_/, ''))
      for (const note of rows.notes) {
        texts.add('previews_' + note.id)
        if (note.body.published?.held) texts.add(note.body.published.held)
      }
      for (const media of rows.media) if (media.body.speech?.proposal) texts.add(media.body.speech.proposal.text)
      for (const upload of rows.uploads) texts.add('upload_' + upload.id)
      for (const schedule of rows.schedules) texts.add('timing_' + schedule.id)
      const changes = Object.entries(rows).flatMap(([table, found]) =>
        found.map(row => ({table, id: row.id, value: null}))
      )
      for (const row of view.rows('texts'))
        if (row.id.startsWith('text_') && row.author?.id === member) texts.add(row.id)
      for (const id of texts) if (view.text(id)) changes.push({table: 'texts', id, value: null})
      return {changes, value: {ok: true}}
    })
  }

  // The way of an engine of speech. Every step of a job is a revision of the media row, so that it is fed.
  async function transcribed(input) {
    const {file, key = null, engine = null, language = null, state, segments = [], text = null} = input ?? {}
    const optional = value => value === null || isName(value)
    if (
      !isName(file) ||
      !optional(key) ||
      !optional(engine) ||
      !optional(language) ||
      !speechStates.includes(state) ||
      !Array.isArray(segments) ||
      !(text === null || (typeof text === 'string' && fits(text)))
    )
      return no('invalid_input')
    return transact(view => {
      const row = view.row('media', file)
      if (!row || !mine(row) || row.status === 'deleted') return {value: no('not_found')}
      const before = speechOf(row.body),
        person = before.source === 'person'
      const speech = {...before, engine, language, key, state, segments}
      const body = {...row.body, speech}
      const changes = []
      const operation = 'speech_' + newId()
      if (text !== null && !person) {
        body.transcript = text
        Object.assign(speech, {source: 'engine', sha: textSha(text), proposal: null})
      } else if (text !== null && text !== row.body.transcript) {
        const held =
          before.proposal && view.text(before.proposal.text)?.text === text ? before.proposal.text : 'text_' + newId()
        if (!view.text(held)) changes.push(textRow(held, authorOf(row), text))
        speech.proposal = {text: held, key}
      } else if (text !== null) speech.proposal = null
      if (same(body, row.body)) return {value: {ok: true, revision: row.revision}}
      const next = {...row, revision: row.revision + 1, operation, body}
      const edit = editRow(view, {
        operation,
        device: 'none',
        kind: 'media',
        id: file,
        base: row.revision,
        digest: sha(Buffer.from(canonical(['transcribed', file, key, state, segments, text]))),
        outcome: 'applied',
        revision: next.revision,
        held: null
      })
      return {
        changes: [
          {table: 'media', id: file, value: next},
          {table: 'texts', id: 'prev_' + operation, value: pack(view, {id: file, operation, before: row, after: next})},
          ...changes,
          edit
        ],
        value: {ok: true, revision: next.revision}
      }
    })
  }

  // ---------------------------------------------------------------- the feed
  const ancestryOf = view => restored(view)?.ancestry ?? []

  // What one row of edits brings, as [table, id].
  function brought(view, edit, heldOf) {
    const items = []
    const item = (table, id) => items.push([table, id])
    // A replica holds no row of a workflow, a goal or a schedule.
    if (edit.kind !== 'note' && edit.kind !== 'media') return items
    if (edit.kind === 'media') {
      item('media', edit.item)
      const note = view.row('media', edit.item)?.body.note
      if (note) item('notes', note)
    } else item('notes', edit.item)
    for (const held of heldOf.get(edit.item) ?? []) item('held', held.id)
    const named = edit.held === null ? null : view.row('held', edit.held)
    if (named) {
      item('held', named.id)
      item('notes', named.item)
    }
    return items
  }

  // Where the note of a held row has no row, nothing says that it is not withheld: a relay does not see it.
  const heldShown = (view, replica, held) => {
    if (!mine(held)) return false
    const note = view.row('notes', held.item)
    if (note) return readable(note, replica)
    const media = view.row('media', held.item)
    return media ? visible(view, replica, 'media', media) : replica.via !== 'relay'
  }

  function visible(view, replica, table, row) {
    if (table === 'held') return heldShown(view, replica, row)
    if (!readable(row, replica)) return false
    if (table !== 'media') return true
    // A file of a chat goes to no copy of the notes.
    if (row.body.chat) return false
    const note = row.body.note ? view.row('notes', row.body.note) : null
    return !note || readable(note, replica)
  }

  // Inside one transaction: the rows as they stand, the key and the envelope that go with them.
  // upTo is the next of the first page: a later page brings the rows of that same answer.
  function gather(view, replica, cursor, line, upTo) {
    const current = lineOf(view),
      ancestry = ancestryOf(view)
    const all = edits(view).sort((a, b) => a.n - b.n)
    const heldOf = new Map()
    for (const held of view.rows('held').filter(mine)) {
      if (!heldOf.has(held.item)) heldOf.set(held.item, [])
      heldOf.get(held.item).push(held)
    }
    const newest = new Map()
    for (const edit of all) for (const item of brought(view, edit, heldOf)) newest.set(JSON.stringify(item), edit.n)

    const entry = (table, id) => {
      const n = newest.get(JSON.stringify([table, id])) ?? 0
      const row = view.row(table, id)
      // A row that is not there is told. One that this device may not read is left out without a mark.
      if (!row) return table === 'held' ? null : {table, id, revision: 0, n, box: null}
      if (!visible(view, replica, table, row)) return null
      return {
        table,
        id,
        revision: row.revision ?? 0,
        n,
        line: ancestry.find(past => past.until >= n)?.line ?? current,
        row
      }
    }

    const snapshot = cursor === 0 || line !== current
    const rows = []
    let next = all.at(-1)?.n ?? 0
    if (snapshot) {
      for (const table of ['notes', 'media', 'held'])
        for (const row of view.rows(table)) {
          const found = entry(table, row.id)
          if (found) rows.push(found)
        }
    } else {
      const taken = new Set()
      next = cursor
      for (const edit of all) {
        if (edit.n <= cursor) continue
        if (upTo !== null && edit.n > upTo) break
        const fresh = []
        // What became local work is taken out of the copy of a relay.
        if (replica.via === 'relay' && edit.id.startsWith('withheld_')) {
          const table = edit.kind === 'media' ? 'media' : 'notes',
            row = view.row(table, edit.item)
          const key = JSON.stringify([table, edit.item])
          if (row && mine(row) && row.withheld && !taken.has(key))
            fresh.push({key, found: {table, id: edit.item, revision: 0, n: edit.n, box: null}})
        }
        for (const [table, id] of brought(view, edit, heldOf)) {
          const key = JSON.stringify([table, id])
          if (taken.has(key) || fresh.some(other => other.key === key)) continue
          const found = entry(table, id)
          if (found) fresh.push({key, found})
        }
        // What one row of edits brings is never cut in two.
        // A later page brings all that the first found, whatever its rows bring by now.
        if (upTo === null && rows.length && rows.length + fresh.length > page) break
        for (const {key, found} of fresh) {
          taken.add(key)
          rows.push(found)
        }
        next = edit.n
        if (upTo === null && rows.length >= page) break
      }
    }
    return {rows, next: upTo ?? next, snapshot, line: current, ancestry}
  }

  // The replica's row under the present key. Its envelope is written anew first where it holds an older one.
  async function current(channel) {
    for (;;) {
      const found = replicaOf(journal.view, channel)
      if (!found.ok) return found
      const {version, key} = keys.current()
      if (found.row.keyVersion === version) return found
      const envelope = await wrap({key, keyVersion: version, workspace, recipient: found.row.publicKey})
      const written = await transact(view => {
        const now = replicaOf(view, channel)
        if (!now.ok || now.row.keyVersion >= version) return {value: now}
        return {
          changes: [{table: 'replicas', id: now.row.id, value: {...now.row, keyVersion: version, envelope}}],
          value: {ok: true}
        }
      })
      if (!written.ok) return written
    }
  }

  // A box that is cut must be the same bytes on every page, and seal takes a new nonce each time. By use, oldest first.
  const boxes = new Map()
  const drop = device => {
    for (const [name, kept] of boxes) if (kept.device === device) boxes.delete(name)
  }
  function keepBox(name, kept) {
    boxes.delete(name)
    boxes.set(name, kept)
    const own = [...boxes].filter(([, other]) => other.device === kept.device)
    for (const [oldest] of own.slice(0, -keptPerReplica)) boxes.delete(oldest)
    for (const oldest of boxes.keys()) {
      if (boxes.size <= keptInAll) break
      boxes.delete(oldest)
    }
  }

  async function feed(channel, {cursor = 0, line = null, more = null, bytes = null} = {}) {
    if (!Number.isInteger(cursor) || cursor < 0 || !(line === null || isName(line))) return no('invalid_input')
    if (!(bytes === null || (Number.isInteger(bytes) && bytes > 0))) return no('invalid_input')
    if (!(more === null || (bytes !== null && isObject(more) && Number.isInteger(more.next))))
      return no('invalid_input')
    for (;;) {
      const ready = await current(channel)
      if (!ready.ok) return ready
      let key
      const read = await transact(view => {
        const found = replicaOf(view, channel)
        if (!found.ok) return {value: found}
        const now = keys.current()
        // A new key came in between: once more.
        if (found.row.keyVersion !== now.version) return {value: {ok: true, again: true}}
        key = now.key
        return {
          value: {
            ok: true,
            ...gather(view, found.row, cursor, line, more?.next ?? null),
            keyVersion: now.version,
            envelope: found.row.envelope
          }
        }
      })
      if (!read.ok) return read
      if (read.again) continue
      for (const [name, kept] of boxes) if (clock.now() - kept.used > keptFor) boxes.delete(name)
      const sealed = new Map()
      const rows = await Promise.all(
        read.rows.map(async ({row, ...entry}) => {
          if (!row) return entry
          const place = [account, workspace, entry.table, entry.id, entry.revision, read.keyVersion]
          const plain = encoder.encode(JSON.stringify(row))
          const name = JSON.stringify([channel.device, entry.table, entry.id, entry.revision, read.keyVersion])
          const kept = bytes === null ? null : boxes.get(name)
          const goesOn = more?.at > 0 && more.after?.[0] === entry.table && more.after?.[1] === entry.id
          const digest = bytes === null ? null : sha(Buffer.from(plain))
          const used =
            kept && (goesOn || kept.digest === digest)
              ? kept
              : {device: channel.device, digest, box: Buffer.from(await seal(key, place, plain)).toString('base64url')}
          sealed.set(entry.table + '\0' + entry.id, {name, used})
          return {...entry, box: used.box}
        })
      )
      if (bytes === null) return {...read, rows}
      let cut
      try {
        cut = pageOf(rows, {bytes, more: more ?? {next: read.next}})
      } catch (error) {
        if (error.message === 'page_too_small') return no('invalid_input')
        throw error
      }
      for (const row of cut.rows)
        if (row.slice) {
          const {name, used} = sealed.get(row.table + '\0' + row.id)
          keepBox(name, {...used, used: clock.now()})
        }
      return {...read, rows: cut.rows, more: cut.more}
    }
  }

  async function acknowledge(channel, cursor) {
    if (!Number.isInteger(cursor) || cursor < 0) return no('invalid_input')
    return transact(
      view => {
        const found = replicaOf(view, channel)
        if (!found.ok) return {value: found}
        return {changes: [{table: 'replicas', id: found.row.id, value: {...found.row, cursor}}], value: {ok: true}}
      },
      {flush: false}
    )
  }

  // ---------------------------------------------------------------- devices
  async function enrol({device, publicKey, via}) {
    if (!isName(device) || !['relay', 'direct'].includes(via)) return no('invalid_input')
    if (leaving.has(device)) return no('not_connected')
    for (;;) {
      const {version, key} = keys.current()
      let envelope
      try {
        envelope = await wrap({key, keyVersion: version, workspace, recipient: publicKey})
      } catch {
        return no('invalid_input')
      }
      const written = await transact(view => {
        if (leaving.has(device)) return {value: no('not_connected')}
        if (keys.current().version !== version) return {value: {ok: true, again: true}}
        const value = {
          id: device,
          workspace,
          account,
          publicKey,
          via,
          cursor: 0,
          keyVersion: version,
          envelope,
          state: 'active'
        }
        return {
          changes: [{table: 'replicas', id: device, value}],
          value: {ok: true, cursor: 0, envelope, line: lineOf(view)}
        }
      })
      if (!written.again) return written
    }
  }

  const active = row => mine(row) && row.state === 'active'

  // From the mark until the append has ended the leaving device is served nothing, so it never gets the new key.
  // Where the append fails the mark is lifted.
  function remove(device) {
    if (leaving.has(device)) return leaving.get(device)
    const gone = journal.view.row('replicas', device)
    if (!gone || !active(gone)) return Promise.resolve(no('not_found'))
    drop(device)
    const removal = rotate(device).finally(() => leaving.delete(device))
    leaving.set(device, removal)
    return removal
  }

  // Another device that is leaving gets no envelope either. Where it stays after all, its next feed writes one.
  const stays = row => active(row) && !leaving.has(row.id)

  async function rotate(device) {
    await keys.next()
    boxes.clear()
    for (;;) {
      const {version, key} = keys.current()
      const envelopes = new Map()
      for (const row of journal.view.rows('replicas').filter(stays)) {
        envelopes.set(row.publicKey, await wrap({key, keyVersion: version, workspace, recipient: row.publicKey}))
      }
      const written = await transact(view => {
        const behind = view.rows('replicas').filter(row => stays(row) && row.keyVersion < version)
        if (keys.current().version !== version || behind.some(row => !envelopes.has(row.publicKey)))
          return {value: {ok: true, again: true}}
        const changes = behind.map(row => ({
          table: 'replicas',
          id: row.id,
          value: {...row, keyVersion: version, envelope: envelopes.get(row.publicKey)}
        }))
        const removed = view.row('replicas', device)
        if (removed && active(removed))
          changes.push({table: 'replicas', id: device, value: {...removed, state: 'removed'}})
        return {changes, value: {ok: true}}
      })
      if (!written.again) return written
    }
  }

  // ---------------------------------------------------------------- the engine's saves
  // A save by the engine gets its row of edits and keeps the text before it, so that it reaches the replicas.
  function recorded(products) {
    return Object.freeze({
      ...products,
      change(view, args) {
        const result = products.change(view, args)
        if (!result.ok) return result
        const {command} = args
        const changes = [...result.changes]
        for (const {table, value} of result.changes) {
          if (!value || !mine(value)) continue
          // A workflow, a goal or a schedule gets its row of edits alone: no replica holds one.
          if (['automations', 'schedules', 'goals'].includes(table)) {
            const edit = editRow(view, {
              operation: command.operation,
              device: 'none',
              kind: value.kind,
              id: value.id,
              base: view.row(table, value.id)?.revision ?? null,
              digest: command.digest,
              outcome: 'applied',
              revision: value.revision,
              held: null
            })
            edit.value.sha = sha(JSON.parse(JSON.stringify(value.body)))
            changes.push(edit)
          }
          if (table !== 'notes') continue
          const before = view.row('notes', value.id)
          // The products of step 2 name the kept text without the prefix of the operation.
          const prev = command.operation.replace(/^op_/, '')
          if (before && !changes.some(change => change.table === 'texts' && change.id === 'prev_' + prev))
            changes.push(keptText(prev, before.author, JSON.stringify(before.body)))
          // A note that comes back is compared with its text from before the deletion.
          const earlier = before?.status === 'deleted' ? beforeDeletion(view, before)().text : before?.body.text
          if (typeof earlier === 'string' && value.status !== 'deleted')
            for (const upload of reservedOf(view, value.id)) {
              const anchor = movedAnchor(upload, earlier, value.body.text)
              if (anchor !== upload.anchor) changes.push({table: 'uploads', id: upload.id, value: {...upload, anchor}})
            }
          const edit = editRow(view, {
            operation: command.operation,
            device: 'none',
            id: value.id,
            base: before?.revision ?? null,
            digest: command.digest,
            outcome: 'applied',
            revision: value.revision,
            held: null
          })
          // Of the body as the store takes it, so that a save is still known by its text after a file joins the note.
          edit.value.sha = sha(JSON.parse(JSON.stringify(value.body)))
          changes.push(edit)
        }
        return {...result, changes}
      }
    })
  }

  return Object.freeze({
    submit,
    submitLocal,
    transcribed,
    withhold,
    aside,
    keep,
    marks,
    forget,
    feed,
    acknowledge,
    enrol,
    remove,
    recorded
  })
}
