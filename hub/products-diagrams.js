// @ts-check
// The questions about the drawings of a note behind the product port (Contract 5.16, 5). It answers from the
// projection of each block and writes nothing. A change of a drawing is a draft of the note (hub/products-notes.js).
import {sha} from './engine-identity.js'
import {ask, project} from '../web/diagram-model.js'
import {patchDiagram} from '../web/diagram-patch.js'
import {open} from '../web/note-blocks.js'

// What the kind of notes changes a drawing with.
export const noteDiagram = patchDiagram

const no = (code, more = {}) => ({ok: false, code, ...more})

export function diagramKind({clock}) {
  // The projections of the drawings that the question is over, the one that input names or all, and their titles.
  function drawings(row, wanted) {
    const index = open(row.body.text, row.body.blocks)
    const titles = new Map(row.body.diagrams.map(held => [held.id, held]))
    const projections = (index?.blocks ?? [])
      .filter(block => block.kind === 'diagram' && (wanted === undefined || block.id === wanted))
      .map(({id, revision, start, length}) =>
        project(row.body.text.slice(start, start + length), {id, revision, mark: titles.get(id)?.mark ?? 0})
      )
    return {projections, title: id => titles.get(id)?.title ?? ''}
  }

  const itemOf = (row, kind, id, value, partial) => ({
    kind,
    author: row.draftedBy ?? row.author,
    at: clock.now(),
    value,
    source: {kind, id, revision: row.revision, sha: sha(row.body)},
    restrictedTo: row.restrictedTo,
    partial,
    omitted: 0,
    sources: []
  })

  // -> the answer of ask(), with the titles filled in.
  function asked(row, input, choice) {
    const {projections, title} = drawings(row, input.diagram)
    const {query, node, to, label, cursor} = input
    const answer = ask(projections, {query, node, to, label, choice}, /** @type {any} */ ({cursor}))
    return {answer, title}
  }

  const noteOf = (view, {id}) => {
    const row = view.row('notes', id)
    return row && row.status !== 'deleted' && row.author?.kind !== 'member' ? row : null
  }

  function precheck(view, {input, target, choice = null}) {
    const fail = (code, more = {}) => no(code, {place: null, candidates: [], at: null, ...more})
    const row = noteOf(view, target)
    if (!row) return fail('not_found')
    if (target.revision !== null && target.revision !== row.revision) return fail('stale_revision')
    const {answer, title} = asked(row, input, choice)
    // A cut search that found no two ways is said by the read.
    if (answer.ok === true || answer.code === 'limit_reached') return {ok: true}
    if (answer.code === 'ambiguous')
      return fail('ambiguous', {
        place: 'query',
        candidates: answer.candidates.map(found =>
          itemOf(
            row,
            'edge',
            found.id,
            {
              diagram: {id: found.diagram.id, title: title(found.diagram.id)},
              from: found.from,
              to: found.to,
              label: found.label
            },
            found.partial
          )
        )
      })
    return fail(answer.code, {at: answer.at})
  }

  function read(view, {input, target, choice = null, allowed}) {
    const row = noteOf(view, target)
    if (!row || !allowed(row)) return no('not_found')
    if (target.revision !== null && target.revision !== row.revision) return no('stale_revision')
    const {answer, title} = asked(row, input, choice)
    if (!answer.ok) return no(answer.code, answer.at ? {at: answer.at} : {})
    const data = answer.items.map(({diagram, nodes, edges}) => ({
      ...itemOf(
        row,
        'diagram',
        row.id,
        {diagram: {id: diagram.id, title: title(diagram.id)}, nodes, edges},
        answer.partial
      ),
      source: {kind: 'note', id: row.id, revision: row.revision, sha: sha(row.body)}
    }))
    return {
      ok: true,
      data,
      omitted: answer.omitted,
      cursor: answer.cursor,
      evidence: {kind: 'revision', ref: row.id, sha: sha(row.body)}
    }
  }

  return Object.freeze({
    name: 'diagrams',
    kinds: [],
    actions: ['diagrams.query'],
    item: () => null,
    precheck,
    read,
    change: () => no('unsupported'),
    readBack: () => null,
    find: () => null,
    at: () => null
  })
}
