// hub/skill-handback.js: a skill that lives in another program is handed to the owner, and what the owner pastes
// back is marked as reported and not checked.
import assert from 'node:assert/strict'
import test from 'node:test'
import {handBack, handOver} from '../../hub/skill-handback.js'

test('a skill of another program gives its hand-over text, and its pasted answer carries the mark', () => {
  const row = {id: 'installed-1', kind: 'skill', name: 'review', via: 'Codex', origin: 'installed'}

  const handed = handOver(row, '  Look at the last change  ')
  assert.equal(handed.ok, true)
  for (const part of ['review', 'Codex', 'Look at the last change']) assert.ok(handed.text.includes(part), part)

  // The answer goes on as the owner's report. Luma never says that it checked it.
  assert.deepEqual(handBack(row, 'It is fine.'), {
    via: 'Codex',
    name: 'review',
    ownerReported: 'It is fine.',
    verified: false
  })

  // Nothing that looks like a credential is handed over, and a skill written in Luma is used as it stands.
  assert.deepEqual(handOver(row, 'use the key sk-' + 'a'.repeat(40)), {ok: false, code: 'invalid_input'})
  assert.deepEqual(handOver(row, '   '), {ok: false, code: 'invalid_input'})
  assert.deepEqual(handOver({kind: 'skill', name: 'tone', via: 'Luma', origin: 'custom'}, 'x'), {
    ok: false,
    code: 'unsupported'
  })
})
