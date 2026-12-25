// @ts-check
// Who wrote the words and settings of each step of a saved workflow last, and whether full access was allowed for
// it. Marks of the row, never part of the definition: its digest, its drawing and a copy of it know nothing of them.
import {silences} from './provider-choices.js'

/** @typedef {{writer: string, full: boolean}} Mark writer is 'owner', 'luma' or 'connection:<id>'. */

export const fullMode = mode => ['claude', 'codex', 'gemini-cli'].some(one => silences(one, mode) === 'full')

/** The mode of a program that stands next below full access. */
export const narrower = provider => ({claude: 'auto', codex: 'automatic', 'gemini-cli': 'auto_edit'})[provider] ?? null

export const ofConnection = writer => !!writer?.startsWith('connection:')

/**
 * A row from before the marks is all of the connection that drafted it. One that anything else drafted is a model's,
 * without the allowance, and one that nothing drafted is the owner's.
 * @returns {Mark}
 */
export function markOf(row, step) {
  const held = row?.stepMarks?.[step]
  if (held) return held
  const by = row?.draftedBy
  if (!by) return {writer: 'owner', full: true}
  return {writer: by.kind === 'connection' ? 'connection:' + by.id : 'luma', full: false}
}

/** Whether a program or a model reads this node of a definition as a step. */
export const worked = node => node.kind === 'step' || (node.kind !== 'human' && !!node.instructions?.trim())

/** The named full mode of the first step that nobody allowed it for, or null. */
export const unallowedFull = row =>
  row?.body.nodes?.find(node => worked(node) && fullMode(node.mode) && !markOf(row, node.id).full)?.mode ?? null

/** The row's marks once the owner approved a start that named full. */
export const allowed = row =>
  Object.fromEntries(
    row.body.nodes.filter(worked).map(node => {
      const mark = markOf(row, node.id)
      return [node.id, fullMode(node.mode) ? {...mark, full: true} : mark]
    })
  )
