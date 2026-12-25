// Synthetic notes with drawings over a view of plain maps, and the engine's way of staging and saving a draft over
// them: what the coordinator stores with each step, the edits row of a save included.
import {patchDigest, sha} from '../../hub/engine-identity.js'
import {canonical} from '../../web/workspace-crypto.js'
import {diagrams, indexBlocks, stored} from '../../web/note-blocks.js'

export const account = '11111111-1111-4111-8111-111111111111',
  workspace = '22222222-2222-4222-8222-222222222222'
export const owner = {kind: 'owner', id: account, label: 'none'}
export const actor = {account, kind: 'coordinator', id: 'surface_app'}

export const drawing = (...rows) => ['```luma-diagram', 'canvas 960 600', ...rows, '```'].join('\n')

// An edits row, as the store keeps one for every change that was made.
export const editRow = (id, item, revision) => ({
  table: 'edits',
  id,
  value: {
    id,
    n: revision,
    workspace,
    account,
    device: 'mac',
    item,
    kind: 'note',
    digest: 'digest_' + id,
    base: null,
    held: null,
    revision,
    at: 1,
    outcome: 'applied'
  }
})

export function tables() {
  const held = {}
  const table = name => (held[name] ??= new Map())
  const view = {
    row: (name, id) => table(name).get(id) ?? null,
    rows: name => [...table(name).values()],
    heads: name => [...table(name).values()],
    text: id => table('texts').get(id) ?? null,
    operation: id => table('operations').get(id) ?? null
  }
  const apply = changes => {
    for (const {table: name, id, value} of changes) value === null ? table(name).delete(id) : table(name).set(id, value)
  }
  const textRow = (id, text) => ({
    table: 'texts',
    id,
    value: {id, author: owner, text, bytes: Buffer.byteLength(text), sha: sha(Buffer.from(text))}
  })
  return {view, apply, textRow}
}

export function noteRow(id, text, {revision = 1, blocks = null, ...marks} = {}) {
  let made = 0
  const index = blocks ?? indexBlocks(text, {newId: () => 'b_' + id + '_' + ++made, revision})
  return {
    kind: 'note',
    id,
    revision,
    title: null,
    account,
    workspace,
    author: owner,
    draftedBy: null,
    withheld: false,
    restrictedTo: 'none',
    draftOf: 'none',
    ownerOfChat: 'none',
    universe: 'none',
    status: 'known',
    operation: null,
    digest: null,
    body: {text, blocks: stored(index), diagrams: diagrams(text, index), files: [], published: null, draft: false},
    ...marks
  }
}

// A world over one product file of notes. edit stands for an edit of the owner from somewhere else.
export function world(notes, clock) {
  const {view, apply, textRow} = tables()
  let operations = 0
  const put = (...rows) => apply(rows.map(row => ({table: 'notes', id: row.id, value: row})))
  const note = id => view.row('notes', id)

  const keep = (operation, action, input) => {
    const id = 'text_in_' + operation.slice(3)
    apply([textRow(id, canonical(input)), {table: 'operations', id: operation, value: {action, input: id}}])
  }

  function edit(id, change) {
    const before = note(id),
      text = change(before.body.text),
      operation = 'op_edit' + ++operations,
      revision = before.revision + 1
    const next = noteRow(id, text, {revision})
    apply([
      textRow('prev_' + operation.slice(3), canonical(before.body)),
      editRow(operation, id, revision),
      {table: 'notes', id, value: next}
    ])
  }

  function command(action, operation, input, target) {
    return {action, input, operation, digest: 'digest_' + operation, target, actor, workspace}
  }

  function draft(id, changes, {base = note(id).revision} = {}) {
    const input = {note: id, base_revision: base, changes},
      operation = 'op_draft' + ++operations
    keep(operation, 'notes.draft.change', input)
    const made = notes.change(view, {
      command: command('notes.draft.change', operation, input, {kind: 'note', id, revision: base}),
      item: note(id),
      author: owner
    })
    if (made.ok) apply(made.changes)
    const draftId = 'draft_' + operation.slice(3)
    return {...made, operation, draft: draftId, input}
  }

  function save(draftId, operation = 'op_save' + ++operations) {
    const held = view.row('drafts', draftId)
    keep(operation, 'notes.save', {draft: draftId})
    const target = {kind: 'note', id: held.body.note, revision: held.body.base}
    const made = notes.change(view, {
      command: command('notes.save', operation, {draft: draftId}, target),
      item: held,
      author: owner
    })
    if (made.ok) {
      apply(made.changes)
      const {revision} = made
      apply([editRow(operation, held.body.note, revision)])
    }
    return {...made, operation}
  }

  return {view, apply, textRow, put, note, edit, draft, save, clock, digestOf: patchDigest}
}
