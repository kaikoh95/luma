// A skill or connector that lives in another program, such as Codex or Claude Code: Luma cannot run it. It gives the
// owner a text to take there, and takes the answer that the owner pastes back. That answer is what the owner
// reported: Luma has not checked it, and the mark says so wherever it goes.
// Parity register, row 43: this paste way stays until Kai answers.
import {sensitive} from './agent-handoffs.js'

const plain = (text, max) =>
  typeof text === 'string' &&
  text.length <= max &&
  text.isWellFormed() &&
  !/[\p{C}]/u.test(text.replace(/[\r\n\t]/g, '')) &&
  !sensitive(text)

/** A skill that the owner wrote in Luma is used as it stands and is never handed over. */
const own = row => row.kind === 'skill' && row.via === 'Luma' && row.origin === 'custom'

/**
 * The text that the owner takes to the other program.
 * @param {{kind: string, name: string, via: string, origin?: string}} row a row that is switched on
 * @param {string} request what to ask there, at most 580 characters and nothing that looks like a credential
 * @returns {{ok: true, text: string} | {ok: false, code: 'unsupported' | 'invalid_input'}}
 */
export function handOver(row, request) {
  if (own(row)) return {ok: false, code: 'unsupported'}
  if (!plain(request, 580) || !request.trim()) return {ok: false, code: 'invalid_input'}
  return {
    ok: true,
    text:
      `Use ${row.name} through ${row.via} for this request:\n\n${request.trim()}\n\n` +
      `Then paste its answer here. Luma cannot check what ${row.via} answers.`
  }
}

/**
 * The pasted answer, with the mark.
 * @param {{name: string, via: string}} row
 * @param {string} answer
 * @returns {{via: string, name: string, ownerReported: string, verified: false}}
 */
export const handBack = (row, answer) => ({
  via: row.via,
  name: row.name,
  ownerReported: String(answer),
  verified: false
})
