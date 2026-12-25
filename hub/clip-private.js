// @ts-check
// What of a copy on this Mac looks like a real secret. Such a copy is not shared by itself: Clipboard says so and
// offers Share. The marks of a password manager and Luma's pairing codes are refused before this (the Mac app).

// A card number: 13 to 19 digits, alone or in groups, whose check digit is right.
function card(/** @type {string} */ text) {
  for (const [found] of text.matchAll(/(?<![\w.-])\d(?:[ -]?\d){12,18}(?![\w.-])/g)) {
    const digits = found.replace(/\D/g, '')
    let sum = 0
    for (let i = 0; i < digits.length; i++) {
      const value = Number(digits[digits.length - 1 - i]) * (i % 2 ? 2 : 1)
      sum += value > 9 ? value - 9 : value
    }
    if (sum % 10 === 0 && /^[2-6]/.test(digits)) return true
  }
  return false
}

const marks = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY/,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /\botpauth:\/\//i,
  // Keys that say what they are by how they begin: GitHub, AWS, OpenAI and Anthropic, Slack, Google, GitLab.
  /\b(?:gh[pousr]_|github_pat_|glpat-)[A-Za-z0-9_-]{16,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\b(?:sk-|sk_live_|rk_live_)[A-Za-z0-9_-]{16,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  // A signed web token.
  /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]{4,}/,
  // A name of a secret with its value: one with a digit or a sign in it, or the last thing on the line. A sentence
  // that only mentions the word goes through.
  /(?:password|passwd|secret|token|api[ _-]?key)[\w-]*["']?[ \t]*[:=][ \t]*["']?(?=\S{4})(?:\S*[\d_+/=$@#%^&*!]|\S+[ \t]*$)/im,
  // A login inside an address.
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#:@]+:[^\s/?#@]+@/i
]

export const looksPrivate = (/** @type {string} */ text) => marks.some(mark => mark.test(text)) || card(text)
