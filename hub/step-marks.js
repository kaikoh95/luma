// @ts-check
// Who wrote the words and settings of each step of a saved workflow last, and whether full access was allowed for
// it. Marks of the row, never part of the definition: its digest, its drawing and a copy of it know nothing of them.
import {silences} from './provider-choices.js'

/**
 * @typedef {{writer: string, full: boolean}} Mark writer is 'owner', 'luma', 'connection:<id>', or 'unproven' for a
 * save from a paired device that does not count as the owner's own: such a step never gets full access.
 */

export const fullMode = mode => ['claude', 'codex', 'gemini-cli'].some(one => silences(one, mode) === 'full')

export const ofConnection = writer => !!writer?.startsWith('connection:')

/**
 * A row from before the marks is all of the connection that drafted it. One that anything else drafted is a model's,
 * without the allowance, and one that nothing drafted is the owner's.
 * @returns {Mark}
 */
export function markOf(row, step) {
  const held = row?.stepMarks?.[step]
  if (held) return held
  if (row?.stepMarks) return {writer: 'unproven', full: false}
  const by = row?.draftedBy
  if (!by) return {writer: 'owner', full: true}
  return {writer: by.kind === 'connection' ? 'connection:' + by.id : 'luma', full: false}
}

/**
 * A row that was saved before saves said which device they came from, so nobody can tell whose words it holds: it is
 * not taken for the owner's own until they save it once. vouched is set by a save from a device of their own.
 */
export const unsure = row => !!row && !row.vouched && (!!row.stepMarks || row.body?.was != null)

/** Whether some words of the row may be anybody's but the owner's, their programs' or their models'. */
export const foreign = row =>
  unsure(row) || Object.values(row?.stepMarks ?? {}).some(mark => mark.writer === 'unproven')

/** Whether a program or a model reads this node of a definition as a step. */
export const worked = node => node.kind === 'step' || (node.kind !== 'human' && !!node.instructions?.trim())

/** The named full mode of the first step that nobody allowed it for, or null. */
export const unallowedFull = row =>
  row?.body.nodes?.find(node => {
    const mark = worked(node) && fullMode(node.mode) ? markOf(row, node.id) : null
    // A step from a device that is not proven own takes no full mode at all, so there is nothing to ask.
    return !!mark && !mark.full && mark.writer !== 'unproven'
  })?.mode ?? null

/** The row's marks once the owner approved a start that named full. */
export const allowed = row =>
  Object.fromEntries(
    row.body.nodes.filter(worked).map(node => {
      const mark = markOf(row, node.id)
      return [node.id, fullMode(node.mode) && mark.writer !== 'unproven' ? {...mark, full: true} : mark]
    })
  )
