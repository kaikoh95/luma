import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Problem} from '../../hub/core.js'
import {refusals} from '../../hub/server.js'
import {clock} from '../support/clock.js'

test('wrong secrets of one address are held from the 61st of a minute, and nothing else is', async () => {
  const time = clock({at: 0})
  const refused = refusals(() => time.now())
  const wrong = new Problem(401, 'no')
  for (let i = 0; i < 60; i++) assert.equal(refused('10.0.0.2', wrong), wrong)
  assert.equal(refused('10.0.0.2', wrong).status, 429)
  assert.equal(refused('10.0.0.2', new Problem(403, 'no'), true).status, 429)
  // Another address, and a fault that is no wrong secret, pass as they are.
  assert.equal(refused('10.0.0.3', wrong), wrong)
  const other = new Problem(409, 'busy')
  assert.equal(refused('10.0.0.2', other), other)
  await time.advance(60000)
  assert.equal(refused('10.0.0.2', wrong), wrong)
})
