// @ts-check
// What the doors say and ask about Universes, for the owner's two surfaces alone. A member, a guest or a program is
// told no Universe and may name none. Where a thing belongs is hub/universe-home.js's to say.
import {fromConnection} from './engine-contract.js'
import {belongs, homeOf, isThere} from './universe-home.js'

// The one name, beside the IDs, that a list may be asked for: what names a Universe that is not there.
export const away = 'away'

/** @param {any} requester */
export const ownsUniverses = requester =>
  ['coordinator', 'web'].includes(requester?.kind) &&
  requester.account?.standing === 'owner' &&
  !fromConnection(requester)

// The Universe that an input names, or null where it names none.
/** @param {any} requester @param {unknown} universe @returns {string | null} */
export function askedUniverse(requester, universe) {
  if (universe === undefined) return null
  if (!ownsUniverses(requester) || typeof universe !== 'string' || !universe || universe.length > 76)
    throw Object.assign(Error('invalid_input'), {code: 'invalid_input', status: 400})
  return universe
}

// Whether a list of this Universe holds what has this home. With no first Universe known nothing of before is left out.
/** @param {any} view @param {string | null} universe @param {string} home */
export function takes(view, universe, home) {
  if (universe === null) return true
  if (universe === away) return isAway(view, home)
  return belongs(view, universe, home)
}

/** @param {any} view @param {string} home */
export const isAway = (view, home) => home !== 'none' && !isThere(view, home)

// Whether a schedule or goal, or the workflow that it runs, is of a Universe that is not there.
/** @param {any} view @param {any} row */
export function startsAway(view, row) {
  const named = row.body?.automation?.id
  const flow = named ? view.row('automations', named) : null
  return [row, flow].some(one => !!one && isAway(view, homeOf(view, one)))
}

// The field that the owner is told with a thing: its home, and never 'none'.
/** @param {string} home */
export const named = home => (home === 'none' ? {} : {universe: home})

/** @param {any} view @param {any} requester @param {any} row */
export const toldWith = (view, requester, row) => (ownsUniverses(requester) ? named(homeOf(view, row)) : {})
