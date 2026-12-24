// @ts-check
// Contract 5.11, 4: the notes of today's clients (phones, members, older pages) over the rows of Contract 4G. The
// answers and refusals are those of today's organizer. What only the hub knows (timers, the writer, sharing, files
// that may be added, preview history) the adapter of hub/notes-today.js adds to an answer.
import {randomBytes, randomUUID} from 'node:crypto'
import {baseId} from './coordinator.js'
import {newId as identityId, sha} from './engine-identity.js'
import {todayNote} from './import-notes.js'
import {item} from './note-item.js'
import {fitsNoteDocument, noteDocumentMessage, noteRows, noteSearch} from '../web/note-lines.js'

const size = 10
const cut = 5000

const say = {
  member: 'Use your own notebook in this Constellation.',
  missing: 'This note is no longer available.',
  version: 'The note changed. Refresh and review the latest task.',
  done: 'This task is complete. Choose an open task.',
  filter: 'Choose all notes, pinned notes, drafts or open tasks.',
  query: 'Use up to 120 characters to search notes.',
  draftId: 'Reopen the editor to start a new note.',
  saved: 'This item changed on another device. Check the saved copy before continuing.',
  op: 'Choose a supported organizer action.',
  gone: 'This item no longer exists. Refresh the organizer.',
  changed: 'This item changed on another device. Refresh and check it before continuing.',
  pinned: 'Choose whether to pin this note.',
  pinState: 'This pin is already in that state. Refresh your notes.',
  line: 'Choose a valid checklist line.',
  noTask: 'Choose a checklist item outside a code block.',
  checked: 'Choose a checklist line and its new state.',
  tickState: 'This task is already in that state. Refresh your notes.'
}

/** @type {(value: unknown, status: number, message: string) => asserts value} */
function must(value, status, message) {
  if (!value) throw Object.assign(Error(message), {status})
}

const validDraftId = id =>
  typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)

const validText = (op, {text, checkpoint, draft}) =>
  typeof text === 'string' &&
  text.isWellFormed() &&
  fitsNoteDocument(text) &&
  (op === 'edit' || !!text.trim() || (checkpoint === true && draft === true))

const mustHaveText = (op, data) =>
  must(
    validText(op, data),
    400,
    typeof data.text === 'string' && !fitsNoteDocument(data.text) ? noteDocumentMessage : 'Enter valid note text.'
  )

function pageIndex(value) {
  must(value === undefined || (Number.isSafeInteger(value) && value >= 0), 400, 'Choose a valid page.')
  return value ?? 0
}

function checklistLine(text, line) {
  must(Number.isSafeInteger(line) && line >= 0, 400, say.line)
  for (const record of noteRows(text)) {
    if (record.line === line && record.task) return record.task
    if (record.line >= line) break
  }
  must(false, 400, say.noTask)
}

// What a delete was made on: the whole row, but for what the coordinator makes and what only tells a time.
const wholeRow = ({status, title, body}) => {
  const {createdAt, updatedAt, was, blocks, diagrams, published, ...fields} = body
  return {status, title, ...fields}
}

// Today's page of the list. rows are the readable rows, the newest first.
function library(rows, index, noteFilter, noteQuery, created, project) {
  const matches = noteSearch(noteQuery)
  const pins = [],
    others = []
  let pinnedCount = 0,
    draftCount = 0,
    openTaskCount = 0,
    firstMatches = false
  for (const [i, {body}] of rows.entries()) {
    const pinned = body.pinned === true
    if (pinned) pinnedCount++
    if (body.draft) draftCount++
    let open = 0
    if (body.text.includes('[ ]')) {
      for (const {task} of noteRows(body.text)) if (task && !task.checked) open++
      openTaskCount += open
    }
    if (
      (noteFilter === 'pinned' && !pinned) ||
      (noteFilter === 'drafts' && !body.draft) ||
      (noteFilter === 'tasks' && !open) ||
      !matches(body.text)
    )
      continue
    if (i === 0) firstMatches = true
    ;(pinned ? pins : others).push(rows[i])
  }
  const found = [...pins, ...others]
  // A new note is the first unpinned result when it matches.
  if (created && firstMatches) index = Math.floor(pins.length / size)
  const notePage = Math.min(index, Math.max(0, Math.ceil(found.length / size) - 1))
  const notes = found.slice(notePage * size, (notePage + 1) * size).map(row => {
    const note = project(row)
    // The full revision and its attachments are fetched independently.
    if (note.text.length > cut) return {...note, text: note.text.slice(0, cut).toWellFormed(), excerpt: true}
    return note
  })
  return {
    libraryV1: true,
    publishV1: true,
    noteFilter,
    noteQuery,
    notes,
    notePage,
    totalNotes: found.length,
    noteCount: rows.length,
    pinnedCount,
    draftCount,
    openTaskCount
  }
}

/**
 * The service of one notebook. account and self of each call are the account of the person and the client that asks.
 * For a member, workspace and uploads are those made for that account with member true.
 * @param {{workspace: any, uploads?: any, view: any, clock: {now(): number}, newId: (prefix?: string) => string}} given
 */
export function createNotesService({workspace, view, clock, newId}) {
  // What is held back as local work is seen on this machine alone.
  const notebook = account =>
    view
      .rows('notes')
      .filter(row => row.account === account && row.status !== 'deleted')
      .reverse()
      .sort((a, b) => String(b.body.createdAt).localeCompare(String(a.body.createdAt)))
  const visible = (self, row) => self === baseId || row.withheld === false
  const readable = (account, self) => notebook(account).filter(row => visible(self, row))
  const find = (account, self, id) => readable(account, self).find(row => row.id === id)

  // The note of a row as a client of today sees it. A published copy can name files that the row no longer lists.
  function today(row) {
    const held = row.body.draft && row.body.published?.held ? view.text(row.body.published.held) : null
    const named = held?.text ? (JSON.parse(held.text).attachments ?? []).map(file => file.id) : []
    const media = [...new Set([...(row.body.files ?? []), ...named])].map(id => view.row('media', id)).filter(Boolean)
    // Null only for a deleted row, which is never asked for here.
    return /** @type {any} */ (todayNote(row, media, held ? [held] : []))
  }
  const project = row => item('notes', today(row))
  const saved = id => ({saved: project(view.row('notes', id))})

  // What every request of the list asks first, in today's order.
  function listed(data) {
    const {noteFilter = 'all', noteQuery = ''} = data
    must(['all', 'pinned', 'drafts', 'tasks'].includes(noteFilter), 400, say.filter)
    must(typeof noteQuery === 'string' && noteQuery.length <= 120 && noteQuery.isWellFormed(), 400, say.query)
    const notePage = pageIndex(data.notePage)
    pageIndex(data.timerPage)
    must(data.draft === undefined || typeof data.draft === 'boolean', 400, 'Choose a valid note revision.')
    return {noteFilter, noteQuery: noteQuery.trim(), notePage}
  }

  const page = (account, self, {noteFilter, noteQuery, notePage}, created) => ({
    now: clock.now(),
    autosave: true,
    pageSize: size,
    ...library(readable(account, self), notePage, noteFilter, noteQuery, created, project)
  })

  // One write. Every request is an act of its own, but for the create that has a draftId.
  const submit = (account, self, id, row, change, on, {withheld = false, operation = newId('op_')} = {}) =>
    workspace.submitLocal({
      account,
      device: self,
      operation,
      kind: 'note',
      id,
      base: row?.revision ?? null,
      change,
      on,
      withheld,
      exact: true
    })

  function accepted(answer, refusal) {
    if (answer.code === 'coordinator_offline')
      throw Object.assign(Error('Luma cannot be reached. Try again later.'), {status: 503})
    must(answer.ok && answer.outcome !== 'held', 409, refusal)
  }

  // A change of a note that stands. plan reads the row and answers {done} or {change, on, after}. Where another write
  // came between the check and the append, it is all judged once more from the start.
  async function changeNote(account, self, data, op, plan, /** @type {{withheld?: boolean}} */ {withheld} = {}) {
    const asked = listed(data)
    const checkpoint = data.checkpoint === true
    if (checkpoint) {
      must(data.kind === 'notes' && op === 'edit', 400, 'Choose a note to save.')
      mustHaveText(op, data)
    }
    must(data.kind === 'notes', 400, 'Choose notes or timers.')
    for (let attempt = 0; attempt < 2; attempt++) {
      const row = typeof data.id === 'string' ? find(account, self, data.id) : undefined
      must(row, 404, say.gone)
      if (checkpoint && row.body.text === data.text && typeof data.version === 'string') return saved(row.id)
      must(data.version === project(row).version, 409, say.changed)
      const planned = plan(row, asked)
      if (planned.done) return planned.done
      const answer = await submit(account, self, row.id, row, planned.change, planned.on, {withheld})
      if (answer.code === 'stale_revision') continue
      accepted(answer, say.changed)
      return planned.after ? planned.after() : page(account, self, asked, false)
    }
    must(false, 409, say.changed)
  }

  // The first change that asks for a draft makes one. Nothing here ends one.
  const drafted = (row, draft) => (draft === true && !row.body.draft ? {draft: true} : {})
  const onText = row => ({text: row.body.text, draft: row.body.draft ?? null})

  async function create(account, self, data, {withheld = false} = {}) {
    const asked = listed(data)
    const checkpoint = data.checkpoint === true
    if (checkpoint) {
      must(data.kind === 'notes', 400, 'Choose a note to save.')
      mustHaveText('create', data)
      must(validDraftId(data.draftId), 400, say.draftId)
    }
    must(data.kind === 'notes', 400, 'Choose notes or timers.')
    if (!checkpoint) mustHaveText('create', data)
    const text = checkpoint ? data.text : data.text.trim()
    const id = checkpoint ? data.draftId : randomUUID()
    const operation = checkpoint ? 'today_' + sha({account, draftId: id}).slice('sha256:'.length) : newId('op_')
    const change = {op: 'create', fields: {text, ...(data.draft ? {draft: true} : {})}}
    for (let attempt = 0; attempt < 2; attempt++) {
      // One identity across retries, where the answer was lost.
      const row = checkpoint ? view.row('notes', id) : null
      if (row) {
        must(
          row.account === account && row.status !== 'deleted' && visible(self, row) && row.body.text === data.text,
          409,
          say.saved
        )
        return saved(id)
      }
      const answer = await submit(account, self, id, null, change, null, {withheld, operation})
      if (answer.code === 'stale_revision') continue
      accepted(answer, say.saved)
      if (!checkpoint) return page(account, self, asked, true)
      // A stored answer brings back nothing that was deleted since.
      must(view.row('notes', id)?.status === 'known', 409, say.saved)
      return saved(id)
    }
    must(false, 409, say.saved)
  }

  const edit = (account, self, data, {withheld = false} = {}) =>
    changeNote(
      account,
      self,
      data,
      'edit',
      row => {
        if (data.checkpoint !== true) mustHaveText('edit', data)
        const text = data.checkpoint === true ? data.text : data.text.trim()
        return {
          change: {op: 'edit', fields: {text, ...drafted(row, data.draft)}},
          on: onText(row),
          after: data.checkpoint === true ? () => saved(row.id) : undefined
        }
      },
      {withheld}
    )

  const remove = (account, self, data) =>
    changeNote(account, self, data, 'remove', row => ({change: {op: 'delete'}, on: wholeRow(row)}))

  const pin = (account, self, data) =>
    changeNote(account, self, data, 'pin', row => {
      must(typeof data.pinned === 'boolean', 400, say.pinned)
      must((row.body.pinned === true) !== data.pinned, 409, say.pinState)
      return {change: {op: 'edit', fields: {pinned: data.pinned}}, on: {pinned: row.body.pinned ?? null}}
    })

  const toggle = (account, self, data, {withheld = false} = {}) =>
    changeNote(
      account,
      self,
      data,
      'toggle',
      row => {
        const {line, checked, draft} = data
        must(typeof checked === 'boolean', 400, say.checked)
        const task = checklistLine(row.body.text, line)
        must(task.checked !== checked, 409, say.tickState)
        const {text} = row.body
        const ticked = text.slice(0, task.index) + (checked ? 'x' : ' ') + text.slice(task.index + 1)
        return {change: {op: 'edit', fields: {text: ticked, ...drafted(row, draft)}}, on: onText(row)}
      },
      {withheld}
    )

  async function publish(account, self, data, {withheld = false} = {}) {
    must(!Object.hasOwn(data, 'accountId'), 403, say.member)
    return changeNote(
      account,
      self,
      data,
      'publish',
      row => {
        if (!row.body.draft) return {done: saved(row.id)}
        return {
          change: {op: 'publish', fields: {text: row.body.text, draft: false}},
          on: onText(row),
          after: () => saved(row.id)
        }
      },
      {withheld}
    )
  }

  async function published(account, self, data) {
    must(!Object.hasOwn(data, 'accountId'), 403, say.member)
    must((data.kind === undefined || data.kind === 'notes') && typeof data.id === 'string', 400, 'Choose a saved note.')
    const row = find(account, self, data.id)
    must(row, 404, say.missing)
    const note = today(row)
    const shown = note.draft ? note.published : note
    return {note: shown ? item('notes', shown) : null}
  }

  async function draft(account, self, data) {
    const {id, version, checkLine} = data
    const row = id !== undefined ? find(account, self, id) : undefined
    must(id === undefined || row, 404, say.missing)
    if (checkLine !== undefined) {
      // A planning handoff is a read. It proves the displayed line without sending the note again.
      must(row && typeof id === 'string', 400, 'Select a saved note.')
      must(project(row).version === version, 409, say.version)
      must(!checklistLine(row.body.text, checkLine).checked, 409, say.done)
      return {note: {id, version}, openLine: checkLine}
    }
    return {autosave: true, publishV1: true, ...(row ? {note: project(row)} : {})}
  }

  async function list(account, self, data) {
    return page(account, self, listed(data), false)
  }

  return {list, create, edit, remove, pin, toggle, draft, publish, published}
}

const services = new WeakMap()
// The one service of a host, over the owner's notebook.
export function notesOf(host) {
  let service = services.get(host)
  if (!service) {
    service = createNotesService({
      workspace: host.workspace,
      uploads: host.uploads,
      view: host.view,
      clock: {now: Date.now},
      newId: prefix => identityId(prefix, randomBytes)
    })
    services.set(host, service)
  }
  return service
}
