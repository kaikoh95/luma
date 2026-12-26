// @ts-check
// "Open Luma at login" of this Mac: the last word its app told, and the wish for it that the app has yet to take.
const WORDS = ['on', 'off', 'approve', 'helper']
export const LOGIN_UNTAKEN = 60 * 1000

/** @param {unknown} value */
export const loginWord = value => (WORDS.includes(/** @type {string} */ (value)) ? String(value) : null)

export function createLoginItem({now = Date.now} = {}) {
  /** @type {string | null} */
  let said = null
  let wish
  return {
    /** @param {unknown} value */
    heard(value) {
      said = loginWord(value)
    },
    word: () => said,
    /** @param {boolean} on */
    want(on) {
      wish = {on, at: now()}
    },
    /** @returns {boolean | undefined} given out once */
    take() {
      const kept = wish
      wish = undefined
      return kept && now() - kept.at < LOGIN_UNTAKEN ? kept.on : undefined
    }
  }
}
