// The colours of Universes are seen against the page in both themes, and the stylesheet holds the same values.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {COLOURS, colourOf, nextColour} from '../../web/universe-colours.js'

const sheet = readFileSync(new URL('../../web/universe.css', import.meta.url), 'utf8')
const light = hex => {
  const [r, g, b] = [1, 3, 5].map(at => {
    const part = parseInt(hex.slice(at, at + 2), 16) / 255
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)

test('every colour reaches 3 to 1 against the light and the dark page', () => {
  for (const colour of COLOURS) {
    assert.ok(contrast(colour.light, '#f7f8f6') >= 3, colour.id + ' light')
    assert.ok(contrast(colour.dark, '#161e20') >= 3, colour.id + ' dark')
    if (colour.id === 'sea') continue
    assert.ok(sheet.includes(`[data-colour=${colour.id}]{--orbit:${colour.light}}`), colour.id)
    assert.ok(sheet.includes(`[data-colour=${colour.id}]{--orbit:${colour.dark}}`), colour.id)
  }
})

test('an unknown colour is sea, and a new Universe takes the first colour not used', () => {
  assert.equal(colourOf('plaid'), 'sea')
  assert.equal(nextColour(['sea', 'azure']), 'amber')
})
