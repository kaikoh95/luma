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
  /\b(?:x-)?api[ _-]?key["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{8,}/i,
  /\botpauth:\/\//i
]

export const looksPrivate = (/** @type {string} */ text) => marks.some(mark => mark.test(text)) || card(text)
