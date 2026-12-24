import {test} from 'node:test'
import assert from 'node:assert/strict'
import {looksLikeCredential} from '../../hub/engine-workflow.js'

// All of it is made up. A shape that a secret scan knows is put together from parts.
const chars = 'Qm4Tz9Lw2Hx7Rd5Kp8Nc3Jv6'
const key = prefix => prefix + chars
const token = ['eyJ' + 'hbGciOiJIUzI1', 'eyJzdWIiOiIxMjM0', 'c2lnbmF0dXJl'].join('.')
const code = ['ABCD', 'EFGH', 'JKMN', 'PQRS', 'TVWX', 'YZ23']

// [string, is a credential]
const table = [
  ['The checks pass and hosting is ready.', false],
  ['Meet on 24 December 2026 at 10:30.', false],
  ['See https://example.com/docs/setup for the steps.', false],
  ['Commit 1a8afe2 merged the branch.', false],
  ['The invoice total is 1,240.50 dollars.', false],
  ['id 123e4567-e89b-12d3-a456-426614174000 was saved', true],
  ['', false],
  [key('sk-'), true],
  [key('xai-'), true],
  [key('ghp' + '_'), true],
  [key('github' + '_pat_'), true],
  [key('AI' + 'za'), true],
  [token, true],
  [code.join('-'), true],
  [code.join(''), true],
  ['luma://' + 'pair?k=abc', true],
  ['https://example.com/#join=abc', true],
  ['Bearer ' + chars, true],
  ['-----BEGIN ' + 'PRIVATE KEY-----', true],
  ['The password is on the desk.', true],
  ['Enter the verification code on your phone.', true],
  ['Rotate the API key next week.', true],
  ['Their PIN was asked for.', true],
  ['The secret of a good review is time.', true],
  ['https://user:pw@example.com/', true],
  ['token: abc', true],
  ['cookie=abc', true],
  ['481 516', true],
  [chars + chars, true],
  [code.slice(0, 3).join('') + ' ' + code.slice(3).join(''), true]
]

test('a table of 30 strings: what looks like a credential stops a step, a UUID too, and plain prose, a date and a short commit ID do not', () => {
  assert.equal(table.length, 30)
  for (const [text, expected] of table) assert.equal(looksLikeCredential(text), expected, text)
})
