// The rows of notes, diagrams and media. A change of a row raises its version (Contract R).
import {
  object,
  chars,
  bytes,
  oneWord,
  list,
  id,
  PRESS,
  LOCAL,
  ALL,
  row,
  keyed,
  cursor,
  revision,
  position,
  written
} from './action-row-forms.js'

const node = object({id, label: chars(200), shape: chars(32)}, ['id', 'label', 'shape'])
// One flat object for the four patch ops. validate holds which fields each op takes.
export const PATCH = {
  'split-edge': ['edge', 'node', 'keep'],
  'set-label': ['node', 'label'],
  'replace-text': ['from', 'to', 'text'],
  append: ['text']
}
const change = object(
  {
    op: oneWord(Object.keys(PATCH)),
    edge: id,
    node: {...node, type: ['string', 'object'], maxLength: 64},
    keep: oneWord(['first', 'second']),
    label: chars(200),
    from: bytes(12288),
    to: bytes(12288),
    text: bytes(12288)
  },
  ['op']
)

const notes = {scope: 'notes:read', door: LOCAL}
const draft = (name, title, properties, required, over) =>
  keyed(
    name,
    title,
    'Draft a note or a change to one. Nothing is saved until the owner saves it.',
    properties,
    required,
    {
      effect: 'draft',
      scope: 'notes:draft',
      target: 'note',
      review: {connection: 'none', owner: 'when-asked'},
      size: 'large',
      family: 'notes_draft',
      ...over
    }
  )
export const rows = [
  row('notes.search', 'Search notes', "Search the owner's notes.", {text: chars(200), cursor}, ['text'], notes),
  row(
    'notes.read',
    'Read a note',
    "Read one of the owner's notes.",
    {note: id, revision, from: position, to: position},
    ['note'],
    {...notes, target: 'note'}
  ),
  row(
    'diagrams.query',
    'Query a diagram',
    'Follow the nodes and edges of a diagram in a note.',
    {
      note: id,
      diagram: id,
      revision,
      query: oneWord(['find', 'after', 'before', 'branches', 'path', 'reachable']),
      node: id,
      to: id,
      label: chars(200),
      cursor
    },
    ['note', 'query'],
    {...notes, target: 'note'}
  ),
  draft('notes.draft.new', 'Draft a new note', {title: chars(200), content: written}, ['title'], {
    door: {...ALL, hosted: 'yes'},
    freeText: ['title', 'content']
  }),
  draft(
    'notes.draft.change',
    'Draft a change',
    {note: id, base_revision: revision, content: written, changes: list(change, 64)},
    ['note', 'base_revision'],
    {version: 2, door: LOCAL, freeText: ['content', 'changes']}
  ),
  keyed(
    'notes.save',
    'Save a draft',
    'Save a draft that the owner approves on its Review changes card.',
    {draft: id},
    ['draft'],
    {effect: 'commit', scope: 'notes:write', target: 'draft', review: PRESS, door: LOCAL}
  ),
  row(
    'media.read',
    'Read media',
    'Read the transcript of a recording by range.',
    {media: id, from: position, to: position},
    ['media'],
    {scope: 'media:read', target: 'media', door: LOCAL}
  ),

  // No tool: the owner takes a commit back from the app or the portal.
  row(
    'notes.undo',
    'Undo a saved change',
    'Put the earlier body of a note back as a new revision.',
    {note: id, revision, operation: id},
    ['note', 'revision', 'operation'],
    {
      effect: 'commit',
      scope: 'notes:write',
      target: 'note',
      retry: 'keyed',
      cancel: 'before-effect',
      door: LOCAL,
      review: {connection: 'person', owner: 'none'},
      exposure: {agent: 'person', models: 'none', reason: 'Only the owner takes a commit back.'}
    }
  )
]
