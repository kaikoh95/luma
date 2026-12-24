// Contract 4G: the coordinator takes edits from devices. An edit is no engine run. Everything is written through
// journal.transact, so there is one writer, and each rule is judged inside the transaction that writes its answer.
import {sha} from './engine-identity.js'
import {canonical, seal, wrap} from '../web/workspace-crypto.js'
import {mergeText} from '../web/workspace-merge.js'
import {fitsNoteDocument} from '../web/note-lines.js'

const page = 200
const fieldNames = ['text', 'title', 'pinned', 'draft']
const ops = ['create', 'edit', 'delete', 'restore', 'resolve']
const choices = ['restore', 'new', 'discard']
// What the on of a delete leaves out of a body.
const untracked = ['createdAt', 'updatedAt', 'was']
const emptyBody = () => ({text: '', diagrams: [], published: null, files: []})

const no = code => ({ok: false, code})
const encoder = new TextEncoder()
const same = (a, b) => canonical(a ?? null) === canonical(b ?? null)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isName = value => typeof value === 'string' && value.length > 0 && value.length <= 128
const has = (object, name) => object !== null && Object.hasOwn(object, name)
const fits = value => typeof value !== 'string' || fitsNoteDocument(value)
// A text or a title in an on. null stands for a field that the row lacks.
const words = value => value === undefined || value === null || (typeof value === 'string' && fits(value))
const get = (row, name) => (name === 'status' || name === 'title' ? row[name] : row.body[name]) ?? null

// ---------------------------------------------------------------- the form of a submit
function validField(name, value) {
  if (name === 'text') return typeof value === 'string' && fits(value)
  if (name === 'title') return value === null || (typeof value === 'string' && fits(value))
  return typeof value === 'boolean'
}
function changeOf(change) {
  if (!isObject(change) || !ops.includes(change.op)) return null
  if (change.op === 'resolve')
    return isName(change.held) && choices.includes(change.choice)
      ? {op: change.op, held: change.held, choice: change.choice}
      : null
  const fields = change.fields ?? {}
  if (
    !isObject(fields) ||
    !Object.entries(fields).every(([name, value]) => fieldNames.includes(name) && validField(name, value))
  )
    return null
  if (change.op === 'edit' && !Object.keys(fields).length) return null
  return {op: change.op, fields}
}
function requestOf(input) {
  if (!isObject(input)) return null
  const {operation, kind, id, base = null, on = null, line = null} = input
  const change = changeOf(input.change)
  if (!change || !isName(operation) || !isName(id) || kind !== 'note') return null
  if (!(base === null || Number.isInteger(base)) || !(line === null || isName(line))) return null
  if (!(on === null || (isObject(on) && words(on.text) && words(on.title)))) return null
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
    if (name === 'status' || name === 'title') next[name] = value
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
  const joined = {
    change: {op: change.op === 'edit' ? held.change.op : change.op, fields: {...held.change.fields, ...change.fields}},
    on: null
  }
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
export function createWorkspace({journal, clock, newId, workspace, account, keys}) {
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
  const readable = (row, replica) =>
    mine(row) && row.author?.kind !== 'member' && (replica.via !== 'relay' || row.withheld === false)
  const edits = view => view.rows('edits').filter(mine)
  const topOf = view => edits(view).reduce((top, row) => Math.max(top, row.n), 0)

  // The replica of this channel, or the refusal.
  function replicaOf(view, channel) {
    if (channel.account !== account || channel.workspace !== workspace) return no('not_found')
    if (leaving.has(channel.device)) return no('not_connected')
    const row = view.row('replicas', channel.device)
    return row && mine(row) && row.state === 'active' ? {ok: true, row} : no('not_connected')
  }

  const editRow = (view, {operation, device, kind = 'note', id, base, digest, outcome, revision, held}) => ({
    table: 'edits',
    id: operation,
    value: {
      id: operation,
      n: topOf(view) + 1,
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

  const keep = (operation, author, text) => ({
    table: 'texts',
    id: 'prev_' + operation,
    value: {id: 'prev_' + operation, author, text, bytes: Buffer.byteLength(text), sha: sha(Buffer.from(text))}
  })

  function newNote(id, fields, from) {
    const at = new Date(clock.now()).toISOString()
    // A pin and a draft mark stand only where they were given, as in the copy of the device that made the note.
    const {text = '', title = null, ...marks} = fields
    return {
      kind: 'note',
      id,
      revision: 0,
      title,
      account,
      workspace,
      author: {kind: 'owner', id: 'none', label: 'none'},
      draftedBy: from?.draftedBy ?? null,
      withheld: from?.withheld ?? false,
      restrictedTo: from?.restrictedTo ?? 'none',
      draftOf: 'none',
      ownerOfChat: 'none',
      universe: 'none',
      status: 'known',
      operation: null,
      digest: null,
      body: {text, diagrams: [], published: null, files: [], ...marks, createdAt: at, updatedAt: at}
    }
  }

  // The rows of a note that changes: the row, the text before it, and the uploads that a deletion pauses.
  function noteChanges(view, before, row, {operation, digest}) {
    const next = {
      ...row,
      revision: (before?.revision ?? 0) + 1,
      operation,
      digest,
      body: row.status === 'deleted' ? row.body : {...row.body, updatedAt: new Date(clock.now()).toISOString()}
    }
    const changes = [{table: 'notes', id: next.id, value: next}]
    if (before) changes.push(keep(operation, before.author, JSON.stringify(before.body)))
    if (next.status === 'deleted')
      for (const upload of view.rows('uploads')) {
        if (upload.note === next.id && mine(upload) && upload.state === 'open')
          changes.push({table: 'uploads', id: upload.id, value: {...upload, state: 'paused', reason: 'note_deleted'}})
      }
    return {next, changes}
  }

  const beforeDeletion = (view, row) => () => {
    const kept = row.operation === null ? null : view.text('prev_' + row.operation)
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
  function apply(view, device, replica, request) {
    const {operation, id, base, on, line} = request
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
    const row = view.row('notes', id)
    if (row && !readable(row, replica)) return {value: no('not_found')}

    const answer = (outcome, {item = id, revision = row?.revision ?? 0, held = null, changes = []} = {}) => {
      const edit = editRow(view, {operation, device, id: item, base, digest, outcome, revision, held})
      return {changes: [...changes, edit], value: {ok: true, outcome, revision, n: edit.value.n, held, line: current}}
    }

    if (request.change.op === 'resolve') return resolve(view, replica, request, digest, row, answer)

    const otherLine = line !== null && line !== current
    const change = otherLine && request.change.op === 'delete' ? carried(request, row) : request.change
    const context = {otherLine, id, make: newNote, before: row ? beforeDeletion(view, row) : () => ({})}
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
    const commit = verdict => {
      if (!verdict.row) return row?.revision ?? 0
      const {next, changes} = noteChanges(view, row, verdict.row, {operation, digest})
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
        const gone = edit.n >= from && edit.held !== null ? view.row('held', edit.held) : null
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
      const verdict = judge(joined.change, joined.on, row, context)
      if (clean(verdict)) {
        const revision = commit(verdict)
        // A delete closes no held edit: a restore can come behind it and would bring the note back without that text.
        if (joined.change.op !== 'delete' || followed.change.op === 'delete') close(followed)
        const rest = verdict.rest ? hold({change: verdict.rest, on: null}, followed) : null
        const back = carriedBack(followed)
        const held = rest ?? back
        return answer(verdict.outcome, {revision, held, changes: written})
      }
    }
    const alone = judge(change, on, row, context)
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
  function resolve(view, replica, {operation, id, change, on}, digest, row, answer) {
    const held = view.row('held', change.held)
    if (!held || held.item !== id || !heldShown(view, replica, held)) return {value: no('not_found')}
    const target = held.id
    if (held.closed) return answer('already', {held: target})
    const written = [heldClosed(held, change.choice)]
    const commit = (before, next) => {
      const made = noteChanges(view, before, next, {operation, digest})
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
    const wanted = {op: held.change.op === 'delete' ? 'delete' : 'restore', fields: held.change.fields ?? {}}
    const again = () => answer('held', {held: target})
    if (!row) {
      if (on !== null) return again()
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
    const verdict = judge(wanted, on, row, {
      otherLine: false,
      id,
      make: newNote,
      before: beforeDeletion(view, row),
      answered: true
    })
    if (!clean(verdict)) return again()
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

  // ---------------------------------------------------------------- the feed
  const ancestryOf = view => restored(view)?.ancestry ?? []

  // What one row of edits brings, as [table, id].
  function brought(view, edit, heldOf) {
    const items = []
    const item = (table, id) => items.push([table, id])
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
    const note = view.row('notes', held.item)
    return mine(held) && (note ? readable(note, replica) : replica.via !== 'relay')
  }

  function visible(view, replica, table, row) {
    if (table === 'held') return heldShown(view, replica, row)
    if (!readable(row, replica)) return false
    if (table !== 'media') return true
    const note = row.body.note ? view.row('notes', row.body.note) : null
    return !note || readable(note, replica)
  }

  // Inside one transaction: the rows as they stand, the key and the envelope that go with them.
  function gather(view, replica, cursor, line) {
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
        const fresh = []
        for (const [table, id] of brought(view, edit, heldOf)) {
          const key = JSON.stringify([table, id])
          if (taken.has(key) || fresh.some(other => other.key === key)) continue
          const found = entry(table, id)
          if (found) fresh.push({key, found})
        }
        // What one row of edits brings is never cut in two.
        if (rows.length && rows.length + fresh.length > page) break
        for (const {key, found} of fresh) {
          taken.add(key)
          rows.push(found)
        }
        next = edit.n
        if (rows.length >= page) break
      }
    }
    return {rows, next, snapshot, line: current, ancestry}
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

  async function feed(channel, {cursor = 0, line = null} = {}) {
    if (!Number.isInteger(cursor) || cursor < 0 || !(line === null || isName(line))) return no('invalid_input')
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
            ...gather(view, found.row, cursor, line),
            keyVersion: now.version,
            envelope: found.row.envelope
          }
        }
      })
      if (!read.ok) return read
      if (read.again) continue
      const rows = await Promise.all(
        read.rows.map(async ({row, ...entry}) => {
          if (!row) return entry
          const place = [account, workspace, entry.table, entry.id, entry.revision, read.keyVersion]
          const box = await seal(key, place, encoder.encode(JSON.stringify(row)))
          return {...entry, box: Buffer.from(box).toString('base64url')}
        })
      )
      return {...read, rows}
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
    const removal = rotate(device).finally(() => leaving.delete(device))
    leaving.set(device, removal)
    return removal
  }

  // Another device that is leaving gets no envelope either. Where it stays after all, its next feed writes one.
  const stays = row => active(row) && !leaving.has(row.id)

  async function rotate(device) {
    await keys.next()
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
          if (table !== 'notes' || !value || !mine(value)) continue
          const before = view.row('notes', value.id)
          // The products of step 2 name the kept text without the prefix of the operation.
          const prev = command.operation.replace(/^op_/, '')
          if (before && !changes.some(change => change.table === 'texts' && change.id === 'prev_' + prev))
            changes.push(keep(prev, before.author, JSON.stringify(before.body)))
          changes.push(
            editRow(view, {
              operation: command.operation,
              device: 'none',
              id: value.id,
              base: before?.revision ?? null,
              digest: command.digest,
              outcome: 'applied',
              revision: value.revision,
              held: null
            })
          )
        }
        return {...result, changes}
      }
    })
  }

  return Object.freeze({submit, feed, acknowledge, enrol, remove, recorded})
}
