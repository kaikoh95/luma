// @ts-check
// Contract 5.18, 9: the switch DRAWN. Whoever hands drawnStart in as the option drawn lets a schedule or a goal start
// a drawn workflow with nobody there. No caller of start() hands it in until Kai says yes.
import {sha} from './engine-identity.js'

const no = (code, at) => ({ok: false, code, at})

/**
 * May this revision of a drawn workflow be started by a schedule or a goal? Only the one revision that is pinned, and
 * only where no step of it waits for a person. It reads rows and writes nothing.
 * @param {any} view
 * @param {{automation: string, revision: number, digest: string}} pin
 * @returns {{ok: true} | {ok: false, code: string, at: string}}
 */
export function drawnStart(view, {automation, revision, digest}) {
  const row = view.row('automations', automation)
  if (!row || row.status === 'deleted') return no('not_found', 'automation')
  if (row.revision !== revision || sha(row.body) !== digest) return no('stale_revision', 'automation')
  const person = row.body.nodes.find(node => node.kind === 'human')
  return person ? no('invalid_input', person.id) : {ok: true}
}
