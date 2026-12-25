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
  /\b(?:sk-(?=[A-Za-z_-]*\d)|sk_live_|rk_live_)[A-Za-z0-9_-]{16,}/,
  // Hugging Face, npm, a signed webhook, SendGrid.
  /\bhf_[A-Za-z0-9]{20,}|\bnpm_[A-Za-z0-9]{30,}|\bwhsec_[A-Za-z0-9+/=]{16,}|\bSG\.[\w-]{16,}\.[\w-]{16,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  // A signed web token.
  /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]{4,}/,
  // A login inside an address.
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#:@]+:[^\s/?#@]+@/i
]

// A label with its value, as in a settings file or a note: the whole label says what it is by its last words.
const labelled = /(?<![A-Za-z0-9_])((?:api |private )?[A-Za-z][\w-]*)["']?[ \t]*[:=][ \t]*(?=([^\n]*))/gi
const secretWords =
  /(?:^| )(?:password|passwd|pwd|passcode|secret|token|credentials?|authorization|apikey|(?:api|private|secret|access) key|[a-z0-9]+ pass)$/
// A type name, an environment or a variable that is named, and a call hold no secret.
const code =
  /^(?:(?:string|number|boolean|str|int|bool|null|undefined|none|true|false|any)(?![\w-])|process\.env|os\.environ|[$<]|(?:await |new )?[A-Za-z_][\w.]*\()/i

function named(/** @type {string} */ text) {
  for (const found of text.matchAll(labelled)) {
    const label = found[1]
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .trim()
      .toLowerCase()
    const rest = found[2].trim()
    if (/(?:^| )pin$/.test(label) && /^["']?\d{3}/.test(rest)) return true
    if (!secretWords.test(label) || code.test(rest)) continue
    const quoted = /^(["'])(.*?)\1/.exec(rest)
    const value = quoted ? quoted[2] : (rest.split(/\s/)[0] ?? '').replace(/[,;)}]+$/, '')
    if (label === 'authorization' && /^(?:basic|bearer|token|digest|apikey) \S{8}/i.test(rest)) return true
    if (value.length < 4 || code.test(value)) continue
    if (/[^A-Za-z.,!?:"']/.test(value)) return true
    // A plain word counts where the line is the label and that word, not inside a sentence.
    const before = text.slice(text.lastIndexOf('\n', found.index) + 1, found.index)
    if (/^\s*[{,]?\s*["']?(?:export |--)?$/.test(before) && value === rest.replace(/^["']|["',;]+$/g, '')) return true
  }
  return false
}

export const looksPrivate = (/** @type {string} */ text) =>
  marks.some(mark => mark.test(text)) || named(text) || card(text)
