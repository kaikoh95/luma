// Contract 5.16, 3: where a drawing came from, found by its source. Never add // @ts-check: the file it takes the
// picture of a workflow from holds model instructions.
import {createHash} from 'node:crypto'
import {diagrams, open} from '../web/note-blocks.js'
import {workflowPlan} from '../web/workflow-plan.js'
import {workflowPreview} from './workflow-drawing.js'

// The sha of a source, in the form of Contract 5.11, 2.
export const sourceSha = source => createHash('sha256').update(JSON.stringify(source)).digest('hex')

// The picture of a drawn workflow, as it is looked at and copied into a note. It is never read back into a workflow.
export function workflowSource(drawn) {
  try {
    return workflowPreview(workflowPlan(drawn).graph, [])?.replace(/(\r\n?|\n)$/, '') ?? null
  } catch {
    return null
  }
}

// The drawings of a note, each with its source. A row without stored blocks has no IDs to name.
function ofNote(row) {
  const index = open(row.body.text, row.body.blocks)
  if (!index) return []
  return diagrams(row.body.text, index, [], source => source).map(({id, from}) => ({diagram: id, source: from}))
}

const holders = [
  ['notes', 'note', ofNote],
  [
    'automations',
    'workflow',
    row => (row.body.drawn ? [{diagram: 'main', source: workflowSource(row.body.drawn)}] : [])
  ]
]

// -> from | null: the first drawing of a note or a workflow of that account with this source that the writer may read.
export function findSource(view, {account, sha, mayRead}) {
  for (const [table, kind, drawings] of holders)
    for (const row of view.rows(table)) {
      if (row.account !== account || row.status === 'deleted' || !mayRead(row)) continue
      for (const {diagram, source} of drawings(row))
        if (source !== null && sourceSha(source) === sha) return {kind, owner: row.id, diagram, revision: row.revision}
    }
  return null
}
