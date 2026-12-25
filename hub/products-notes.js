// @ts-check
// The notes, drafts and media of step 4 behind the product port (Contract M, Contract 5.11, 5, and Contract 5.12). It
// writes nothing itself: change answers the rows. Who may read is told by allowed (Contract Q).
import {randomBytes} from 'node:crypto'
import {findSource, sourceSha} from './diagram-source.js'
import {limits} from './engine-contract.js'
import {patchDigest, sha} from './engine-identity.js'
import {createIndex, termsOf} from './universe-index.js'
import {writtenIn} from './universe-home.js'
import {publishedCopy} from './import-notes.js'
import {textAt} from './workspace-texts.js'
import {project} from '../web/diagram-model.js'
import {compare, rebase} from '../web/diagram-patch.js'
import {canonical} from '../web/workspace-crypto.js'
import {diagrams, indexBlocks, open, patchText, reindex, stored, units} from '../web/note-blocks.js'
import {fitsNoteDocument} from '../web/note-lines.js'
import {noteName} from '../web/references.js'

// A note is its text, and the first line is its title. A title that came on its own goes there, once.
const titled = (title, text) => {
  const first = text.trimStart().split(/\r?\n/, 1)[0]
  if (!title?.trim() || first.replace(/^#{1,6}\s+|\*\*/g, '').trim() === title.trim()) return text
  return text.trim() ? title.trim() + '\n\n' + text : title.trim()
}

const tables = {note: 'notes', draft: 'drafts', media: 'media'}
const day = 86400000
// A tab and a line end are text. Every other control character is none that a note holds.
const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
const titleControl = /[\u0000-\u001f\u007f]/

const no = (code, more = {}) => ({ok: false, code, ...more})
class Refused extends Error {
  constructor(code, at) {
    super(code)
    this.code = code
    this.at = at
  }
}
const refuse = (code, at) => {
  throw new Refused(code, at)
}
const answered = fn => {
  try {
    return fn()
  } catch (error) {
    if (error instanceof Refused) return no(error.code, error.at ? {at: error.at} : {})
    throw error
  }
}

// Owner-account notes only (12:97). A member's row under the owner's account is none of them.
const listed = row => row.status !== 'deleted' && row.author?.kind !== 'member'
// A split or a label: the changes that go on over a note that moved, and that are compared after the save.
const onDrawing = change => change.op === 'split-edge' || change.op === 'set-label'
const drawingPatch = ({title = null, content = null, changes = []}) =>
  title === null && content === null && !!changes.length && changes.every(onDrawing)
// Where a copy of a drawing may come from: a connection names nothing that it may not read.
const copyable = connection => row =>
  listed(row) &&
  (!connection ||
    (row.withheld === false && row.restrictedTo === 'none' && ['none', connection.id].includes(row.draftOf)))

// The connection that an operation of the journal was reserved for, or null.
const connectionOf = requester =>
  requester?.kind === 'connection' ? requester.id : (requester?.origin?.connection ?? null)

/**
 * Contract 5.25, WHERE THE FACTS COME FROM: what the gate asks about a note before a standing grant for own_note_save
 * counts. Pure, over the view. A fact that cannot be read gives null for the whole, and null is a no.
 * @param {any} view
 * @param {string} note
 * @param {string} connection
 * @returns {{author: object, share: boolean, ownerEditAt: number | null} | null}
 */
export function noteFacts(view, note, connection) {
  try {
    const row = view.row('notes', note)
    if (!row || !listed(row)) return null
    const marks = JSON.parse(view.text('shared_notes')?.text ?? '[]')
    if (!Array.isArray(marks)) return null
    // The public mark alone. Published is no share, and a publish by the owner ends the grant as an owner edit.
    const share = marks.includes(row.id)
    const edit = view
      .rows('edits')
      .filter(
        one =>
          one.kind === 'note' &&
          one.item === row.id &&
          ['applied', 'merged'].includes(one.outcome) &&
          connectionOf(view.operation(one.id)?.requester) !== connection
      )
      .reduce((newest, one) => (newest && newest.n > one.n ? newest : one), null)
    return {author: row.draftedBy ?? row.author, share, ownerEditAt: edit ? edit.at : null}
  } catch {
    return null
  }
}

/** @param {{clock: any, diagram?: any, index?: any}} options */
export function notesKind({clock, diagram = null, index = createIndex()}) {
  const item = (view, {kind, id}) => (Object.hasOwn(tables, kind) ? (view.row(tables[kind], id) ?? null) : null)

  function at(view, {kind, id, revision}) {
    const row = item(view, {kind, id})
    if (!row || revision === undefined || revision === null || revision === row.revision) return row
    const found = kind !== 'draft' && textAt(view, {id, revision})
    return found ? {...row, ...found} : null
  }

  // Today's notes have no title. They are named as their markers are (Contract 5.3).
  function nameOf(view, row) {
    if (row.title) return row.title
    const file = (row.body.files ?? [])
      .map(id => view.row('media', id))
      .find(found => found && found.status !== 'deleted')
    return noteName(row.body.text, file?.title)
  }

  // A reader is told who drafted a row, so that a connection's text is not taken for the owner's after a Save.
  const given = (row, value, {partial = false, omitted = 0} = {}) => ({
    kind: row.kind,
    author: row.draftedBy ?? row.author,
    at: clock.now(),
    value,
    source: {kind: row.kind, id: row.id, revision: row.revision, sha: sha(row.body)},
    restrictedTo: row.restrictedTo,
    partial,
    omitted,
    sources: []
  })

  const readableRow = (view, allowed, kind, id, revision) => {
    const row = item(view, {kind, id})
    if (!row || !listed(row) || !allowed(row)) refuse('not_found')
    return at(view, {kind, id, revision}) ?? refuse('stale_revision')
  }

  // ---- search
  const wordsOf = wanted => [...new Set(wanted.toLowerCase().match(/[\p{L}\p{N}]+/gu))]

  // At most 160 characters around the first match, from that one line alone, cut at word ends where the match allows.
  function excerpt(text, words, size = 160) {
    if (!words.length) return null
    const pattern = new RegExp(words.join('|'), 'iu')
    for (const line of text.split(/\r\n|[\n\r\u2028\u2029]/)) {
      const match = pattern.exec(line)
      if (!match) continue
      const after = match.index + match[0].length
      let from = Math.max(
        0,
        Math.min(match.index - Math.max(0, Math.floor((size - match[0].length) / 2)), line.length - size)
      )
      let to = Math.min(line.length, from + size)
      if (from > 0 && /\S/.test(line[from - 1])) {
        const space = line.slice(from, match.index).search(/\s/)
        if (space >= 0) from += space + 1
      }
      if (to < line.length && /\S/.test(line[to])) {
        const last = /\s\S*$/.exec(line.slice(after, to))
        if (last) to = after + last.index
      }
      return line
        .slice(from, to)
        .replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '')
        .trim()
    }
    return null
  }

  function search(view, {input, allowed}) {
    const words = wordsOf(input.text)
    index.fresh(view)
    const found = [...index.search(termsOf(input.text), {partial: true}).hits]
      .flatMap(([key, {score}]) => {
        const form = index.form(key)
        const row = form?.table === 'notes' ? view.row('notes', form.id) : null
        return row && listed(row) && allowed(row) ? [{row, title: nameOf(view, row), score}] : []
      })
      .sort((a, b) => b.score - a.score || (a.row.id < b.row.id ? -1 : 1))
    let start = 0
    if (input.cursor !== undefined) {
      const form = /^p1\.(\d{1,9})$/.exec(input.cursor)
      if (!form) return no('invalid_input', {at: 'cursor'})
      start = Number(form[1])
    }
    const data = []
    let size = 2
    for (let i = start; i < found.length; i++) {
      const {row, title} = found[i]
      const next = given(row, {title, line: excerpt(row.body.text, words), sources: []})
      size += JSON.stringify(next).length + 1
      if (data.length && size > limits.page) break
      data.push(next)
    }
    const omitted = Math.max(0, found.length - start - data.length)
    return {
      ok: true,
      data,
      omitted,
      cursor: omitted ? 'p1.' + (start + data.length) : null,
      evidence: {kind: 'digest', ref: 'search', sha: sha(data.map(hit => hit.source))}
    }
  }

  // ---- reads of one item
  // A range in UTF-16 units, moved to whole characters, of which the ITEM gives the longest start that the page holds.
  // omitted counts every character of the text that is not given.
  function ranged(row, valueOf, text, {from = 0, to = text.length}) {
    const start = units(text, from, 'utf16', 'utf16'),
      end = Math.max(start, units(text, to, 'utf16', 'utf16'))
    const whole = text.slice(start, end),
      base = given(row, null)
    const cut = length => {
      const part = whole.slice(0, units(whole, length, 'utf16', 'utf16'))
      return {...base, value: valueOf(part), partial: part.length < text.length, omitted: text.length - part.length}
    }
    // A character takes at least one of the page in JSON, so no longer start can fit.
    let low = 0,
      high = Math.min(whole.length, limits.page)
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (JSON.stringify([cut(middle)]).length <= limits.page) low = middle
      else high = middle - 1
    }
    return {
      ok: true,
      data: [cut(low)],
      omitted: 0,
      cursor: null,
      evidence: {kind: 'revision', ref: row.id, sha: base.source.sha}
    }
  }

  const reads = {
    'notes.search': search,
    'notes.read'(view, {input, allowed}) {
      const row = readableRow(view, allowed, 'note', input.note, input.revision)
      const marks = (row.body.diagrams ?? []).map(({id, title}) => ({id, title}))
      const title = nameOf(view, row)
      return ranged(row, text => ({title, text, diagrams: marks}), row.body.text, input)
    },
    // No image and no sound goes with it (Contract 5.12). consumed says whether the text of a transcript is given.
    'media.read'(view, {input, allowed}) {
      const row = readableRow(view, allowed, 'media', input.media)
      const {type, name = null, duration = null, transcript} = row.body
      return ranged(
        row,
        text => ({title: row.title, type, text, name, duration, consumed: text ? 'transcript' : 'none'}),
        transcript ?? '',
        input
      )
    }
  }
  const read = (view, request) =>
    Object.hasOwn(reads, request.action) ? answered(() => reads[request.action](view, request)) : no('unsupported')

  // ---- drawings over a note that moved
  const blockOf = (body, id) => open(body.text, body.blocks)?.blocks.find(block => block.id === id) ?? null
  /** @returns {any} */
  const projectionOf = (body, id) => {
    const block = blockOf(body, id)
    if (block?.kind !== 'diagram') return null
    const mark = body.diagrams.find(held => held.id === id)?.mark ?? 0
    const made = project(body.text.slice(block.start, block.start + block.length), {
      id,
      revision: block.revision,
      mark
    })
    return made.ok ? made : null
  }

  // The changes by the drawing that each names, as patchText finds it, with the drawing's ID before the name.
  function byDrawing(body, changes) {
    const found = new Map()
    const all = (open(body.text, body.blocks)?.blocks ?? [])
      .filter(block => block.kind === 'diagram')
      .map(block => projectionOf(body, block.id))
      .filter(Boolean)
    for (const change of changes) {
      const key = change.op === 'split-edge' ? 'edge' : 'node'
      const name = String(change[key])
      const point = name.lastIndexOf('.')
      const holders = all.filter(diagram =>
        point < 0
          ? [...diagram.nodes, ...diagram.edges].some(shape => shape.own === name)
          : diagram.id === name.slice(0, point)
      )
      if (holders.length !== 1) return null
      const [{id}] = holders
      if (!found.has(id)) found.set(id, [])
      found.get(id).push({...change, [key]: point < 0 ? id + '.' + name : name})
    }
    return found
  }

  // Contract 5.16, 5: the changes to make on the present note where every one can be made on it, else null.
  function rebased(view, note, base, patch) {
    if (!diagram || !drawingPatch(patch)) return null
    const before = at(view, {kind: 'note', id: note.id, revision: base})?.body
    const named = before && byDrawing(before, patch.changes)
    if (!named) return null
    for (const [id, changes] of named) {
      const one = projectionOf(before, id),
        now = projectionOf(note.body, id)
      if (!one || !now || !rebase({base: one, now}, changes).ok) return null
    }
    return [...named.values()].flat()
  }

  // The drawing, compared before the row is written: it is as before with exactly what the change names.
  const checked =
    diagram &&
    ((block, change) => {
      const made = diagram(block, change)
      if (!made.ok) return made
      const before = project(block.source, block),
        after = project(made.source, block)
      return before.ok && compare(before, after, [change]).ok ? made : {ok: false, code: 'invalid_input', at: 'changes'}
    })

  // Whether the saved note shows what a save of a drawing's draft meant, read from the text before it.
  function shows(view, operation, note) {
    const commit = view.operation(operation)
    if (commit?.action !== 'notes.save') return true
    const {draft} = JSON.parse(view.text(commit.input).text)
    const staged = view.operation('op_' + draft.slice('draft_'.length))
    const patch = staged && JSON.parse(view.text(staged.input).text)
    if (!patch || !drawingPatch(patch)) return true
    const kept = view.text('prev_' + operation.slice(3))?.text
    const before = kept ? JSON.parse(kept) : at(view, {kind: 'note', id: note.id, revision: note.revision - 1})?.body
    const named = before && byDrawing(before, patch.changes)
    if (!named) return false
    return [...named].every(([id, changes]) => {
      const one = projectionOf(before, id),
        two = projectionOf(note.body, id)
      return !!one && !!two && compare(one, two, changes).ok
    })
  }

  // ---- precheck
  function precheck(view, {row, input, target}) {
    const fail = code => no(code, {place: null, candidates: [], at: null})
    if (target.id === 'new' || !Object.hasOwn(tables, target.kind)) return {ok: true}
    const held = item(view, target)
    if (!held || held.status === 'deleted') return fail('not_found')
    // A read names an earlier revision on purpose.
    if (
      target.revision !== null &&
      target.revision !== held.revision &&
      !(row.id === 'notes.read' && at(view, target)) &&
      !(row.id === 'notes.draft.change' && held.kind === 'note' && rebased(view, held, target.revision, input))
    )
      return fail('stale_revision')
    if (held.kind === 'draft') {
      if (clock.now() > held.body.expires) return fail('expired')
      if (held.body.note === 'new') return {ok: true}
      const note = item(view, {kind: 'note', id: held.body.note})
      if (note?.revision !== held.body.base && !(note && rebased(view, note, held.body.base, held.body)))
        return fail('stale_revision')
    }
    return {ok: true}
  }

  // ---- changes
  const inputOf = (view, command) => command.input ?? JSON.parse(view.text(command.textId).text)
  // Block IDs come from the operation and their order, so that a change made again gives the same rows.
  const blockIds = operation => {
    let made = 0
    return () => 'b_' + sha(operation + ':' + made++).slice(7, 39)
  }
  const indexOf = (body, make) => open(body.text, body.blocks) ?? indexBlocks(body.text, make)

  // The text after content and then changes. All or nothing, and what a note cannot hold is named with its place.
  function patched(body, {content, changes}, make) {
    if (content !== null && control.test(content)) refuse('invalid_input', 'content')
    for (const [i, change] of changes.entries())
      if (typeof change.text === 'string' && control.test(change.text))
        refuse('invalid_input', 'changes.' + i + '.text')
    let text = content ?? body?.text ?? ''
    if (changes.length) {
      const made = patchText(text, indexOf({text, blocks: content === null ? body?.blocks : null}, make), changes, {
        diagram: checked,
        diagrams: body?.diagrams ?? []
      })
      if (!made.ok) refuse(made.code, made.at)
      text = made.text
    }
    if (!fitsNoteDocument(text)) refuse('invalid_input', content !== null ? 'content' : 'changes')
    return text
  }

  const rowChange = (table, value) => ({table, id: value.id, value})
  const stamped = (command, author) => ({operation: command.operation, digest: command.digest, author})

  // The note that the command targets, for an actor of its account.
  function held(view, command) {
    const note = item(view, {kind: 'note', id: command.target.id})
    if (!note || note.status === 'deleted' || note.account !== command.actor.account) refuse('not_found')
    return note
  }
  // The note that the command targets, at the revision it names.
  function targeted(view, command) {
    const note = held(view, command)
    if (note.revision !== command.target.revision) refuse('stale_revision')
    return note
  }
  // The note that a draft of this base goes onto and the changes to make: as they are where the base is the present
  // revision, else those of rebase, or stale_revision.
  function onto(view, command, base, patch) {
    const note = held(view, command)
    if (command.target.revision !== base) refuse('stale_revision')
    if (note.revision === base) return {note, changes: patch.changes ?? []}
    return {note, changes: rebased(view, note, base, patch) ?? refuse('stale_revision')}
  }

  function stage(view, command, author) {
    const input = inputOf(view, command)
    const {base_revision: base, title = null, content = null, changes = []} = input
    const found = command.action === 'notes.draft.new' ? null : onto(view, command, base, {content, changes})
    const note = found?.note ?? null
    if (note && input.note !== note.id) refuse('stale_revision')
    if (title !== null && titleControl.test(title)) refuse('invalid_input', 'title')
    patched(
      note?.body,
      {content, changes: found?.changes ?? changes},
      {newId: blockIds(command.operation), revision: note?.revision ?? 1}
    )
    const digest = patchDigest(input)
    const value = {
      kind: 'draft',
      id: 'draft_' + command.operation.slice(3),
      revision: 1,
      title: note ? nameOf(view, note) : title,
      account: command.actor.account,
      workspace: command.workspace,
      draftedBy: null,
      withheld: note?.withheld ?? false,
      restrictedTo: note?.restrictedTo ?? 'none',
      draftOf: command.actor.kind === 'connection' ? command.actor.id : 'none',
      ownerOfChat: note?.ownerOfChat ?? 'none',
      universe: writtenIn(view, command.run),
      status: 'known',
      ...stamped(command, author),
      body: {
        note: note?.id ?? 'new',
        base: note ? base : null,
        title,
        content,
        changes,
        patchDigest: digest,
        expires: clock.now() + limits.drafts.days * day
      }
    }
    return {
      ok: true,
      changes: [rowChange('drafts', value)],
      revision: null,
      evidence: {kind: 'digest', ref: value.body.note, sha: digest},
      data: []
    }
  }

  const saved = (note, changes) => ({
    ok: true,
    changes: [rowChange('notes', note), ...changes],
    revision: note.revision,
    evidence: {kind: 'revision', ref: note.id, sha: sha(note.body)},
    data: []
  })

  const textRow = (id, author, text) => ({
    id,
    author,
    text,
    bytes: Buffer.byteLength(text),
    sha: sha(Buffer.from(text))
  })

  // DRAFT AND PUBLISHED (Contract 4G): the copy of the note before, in a text of its own.
  function publication(view, note) {
    const medias = (note.body.files ?? []).map(id => view.row('media', id)).filter(Boolean)
    const held = 'text_' + randomBytes(24).toString('base64url')
    return {
      published: {revision: note.revision, sha: sha(Buffer.from(note.body.text)), held},
      change: {table: 'texts', id: held, value: textRow(held, note.author, publishedCopy(note, medias, []))}
    }
  }

  function save(view, command, draft, author) {
    const {note: noteId, base, title, content, changes} = draft.body
    if (clock.now() > draft.body.expires) refuse('expired')
    const dropped = {table: 'drafts', id: draft.id, value: null}
    // draftOf names the connection also where its run had a provider write the text.
    const connection =
      draft.draftOf === 'none'
        ? null
        : draft.author.kind === 'connection'
          ? draft.author
          : {kind: 'connection', id: draft.draftOf, label: 'none'}
    const newId = blockIds(command.operation)
    const mayRead = copyable(connection)
    /** @type {any} */
    const find = source => findSource(view, {account: command.actor.account, sha: sourceSha(source), mayRead})
    const now = new Date(clock.now()).toISOString()
    if (noteId === 'new') {
      const hex = sha(command.operation).slice(7)
      const id = [
        hex.slice(0, 8),
        hex.slice(8, 12),
        '4' + hex.slice(13, 16),
        '8' + hex.slice(17, 20),
        hex.slice(20, 32)
      ].join('-')
      const make = {newId, revision: 1}
      const text = titled(title, patched(null, {content, changes}, make))
      if (!fitsNoteDocument(text)) refuse('invalid_input', 'content')
      const index = indexBlocks(text, make)
      const {account, workspace, withheld, restrictedTo, ownerOfChat, universe, status} = draft
      return saved(
        {
          kind: 'note',
          id,
          revision: 1,
          title: null,
          account,
          workspace,
          withheld,
          restrictedTo,
          draftOf: 'none',
          ownerOfChat,
          universe,
          status,
          draftedBy: connection,
          ...stamped(command, author),
          body: {
            text,
            blocks: stored(index),
            diagrams: diagrams(text, index, [], find),
            published: null,
            files: [],
            pinned: false,
            draft: false,
            createdAt: now,
            updatedAt: now
          }
        },
        [dropped]
      )
    }
    const found = onto(view, command, base, {content, changes})
    const {note} = found
    const revision = note.revision + 1
    const make = {newId, revision}
    const text = patched(note.body, {content, changes: found.changes}, make)
    const index = reindex(indexOf(note.body, {newId, revision: note.revision}), note.body.text, text, make)
    const body = {
      ...note.body,
      text,
      blocks: stored(index),
      diagrams: diagrams(text, index, note.body.diagrams, find),
      updatedAt: now
    }
    const prev = 'prev_' + command.operation.slice(3)
    const rows = [dropped, {table: 'texts', id: prev, value: textRow(prev, note.author, canonical(note.body))}]
    // A connection never changes what is published: the note becomes a draft and its copy stands.
    if (connection && !note.body.draft) {
      const made = publication(view, note)
      body.draft = true
      body.published = made.published
      rows.push(made.change)
    }
    // A connection's text may stay in the note through later saves, so the row goes on saying who drafted it.
    return saved(
      {
        ...note,
        draftedBy: connection ?? note.draftedBy,
        title: title ?? note.title,
        revision,
        ...stamped(command, author),
        body
      },
      rows
    )
  }

  function undo(view, command, author) {
    const note = targeted(view, command)
    const {operation} = inputOf(view, command)
    // Only the commit that made this revision of this note can be taken back. A file that joins makes a revision and
    // leaves the operation of the row, so the edit of that operation says which revision it made.
    const edit = view.row('edits', operation)
    if (note.operation !== operation || edit?.item !== note.id || edit.revision !== note.revision)
      refuse('stale_revision')
    const before = view.text('prev_' + operation.slice(3))?.text ?? refuse('not_found')
    return saved({...note, revision: note.revision + 1, ...stamped(command, author), body: JSON.parse(before)}, [])
  }

  const change = (view, {command, item: held, author}) =>
    answered(() => {
      if (command.action === 'notes.draft.new' || command.action === 'notes.draft.change')
        return stage(view, command, author)
      if (command.action === 'notes.save') return save(view, command, held ?? refuse('not_found'), author)
      if (command.action === 'notes.undo') return undo(view, command, author)
      return no('unsupported')
    })

  // ---- what stands
  const carrying = (view, operation) =>
    ['drafts', 'notes'].flatMap(table => view.rows(table)).find(row => row.operation === operation) ?? null
  // A draft by its row. A save by the edit of recorded, or without one by the note that carries the operation.
  function standing(view, operation) {
    const row = carrying(view, operation)
    if (row?.kind === 'draft')
      return {kind: 'draft', id: row.id, revision: null, sha: row.body.patchDigest, digest: row.digest}
    const edit = view.row('edits', operation)
    if (edit?.kind !== 'note' || !['applied', 'merged'].includes(edit.outcome))
      return row && shows(view, operation, row)
        ? {kind: 'note', id: row.id, revision: row.revision, sha: sha(row.body), digest: row.digest}
        : null
    // The edit of recorded says which revision the operation made, also where the row has moved on. While that revision
    // is the present one the stored body is read back. Past it the edit's own sha stands, so no earlier text is needed.
    // An edit without one has the body of that revision or nothing: the present body is that of another revision.
    const stands = view.row('notes', edit.item)
    const present = stands?.revision === edit.revision
    if (present && !shows(view, operation, stands)) return null
    const body = present || !edit.sha ? at(view, {kind: 'note', id: edit.item, revision: edit.revision})?.body : null
    const made = body ? sha(body) : edit.sha
    return made ? {kind: 'note', id: edit.item, revision: edit.revision, sha: made, digest: edit.digest} : null
  }
  function readBack(view, {operation}) {
    const found = standing(view, operation)
    return found && {revision: found.revision, sha: found.sha}
  }
  function find(view, operation) {
    const found = standing(view, operation)
    if (!found) return null
    const {kind, id, revision, digest} = found
    return {target: {kind, id, revision}, revision, sha: found.sha, digest}
  }

  return Object.freeze({
    name: 'notes',
    kinds: Object.keys(tables),
    actions: [
      'notes.search',
      'notes.read',
      'notes.draft.new',
      'notes.draft.change',
      'notes.save',
      'notes.undo',
      'media.read'
    ],
    item,
    precheck,
    read,
    change,
    readBack,
    find,
    at
  })
}
