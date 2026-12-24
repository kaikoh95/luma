// Contract L, OVER THE RATE: what admit counts of the calls it refuses, and what over() takes out.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createLimits} from '../../hub/engine-limits.js'
import {limits} from '../../hub/engine-contract.js'
import {clock} from '../support/clock.js'

const key = 'connection:conn_1'
const full = (door = 'local', who = key) => {
  const time = clock({at: 1_000_000})
  const made = createLimits({clock: time, limits, newId: () => 'resv_1'})
  for (let n = 0; n < limits.callsPerMinute[door]; n++) assert.equal(made.admit(who, door).ok, true)
  return {made, time, refuse: () => made.admit(who, door)}
}

test('the first refusal of a connection has count 1 and the ones of the next 60 s have count 0', () => {
  const {refuse} = full()
  assert.deepEqual([refuse().count, refuse().count, refuse().count], [1, 0, 0])
})

test('a refusal 60 s after the last row has as its count every refusal since that row, itself included', async () => {
  const {made, time, refuse} = full()
  refuse()
  refuse()
  refuse()
  await time.advance(60_000)
  for (let n = 0; n < limits.callsPerMinute.local; n++) made.admit(key, 'local')
  assert.equal(refuse().count, 3)
})

test('over takes out what is left once its last row is 60 s old, and with all at once', async () => {
  const {made, time, refuse} = full('paired')
  refuse()
  refuse()
  refuse()
  assert.deepEqual(made.over(), [])
  await time.advance(59_999)
  assert.deepEqual(made.over(), [])
  await time.advance(1)
  assert.deepEqual(made.over(), [{key, door: 'paired', count: 2}])
  assert.deepEqual(made.over({all: true}), [])
  for (let n = 0; n < limits.callsPerMinute.paired; n++) made.admit(key, 'paired')
  assert.equal(refuse().count, 0)
  assert.deepEqual(made.over({all: true}), [{key, door: 'paired', count: 1}])
})

test('a refusal of traffic with no connection has no count and leaves nothing for over', () => {
  const {made, refuse} = full('local', 'no-connection')
  assert.equal('count' in refuse(), false)
  assert.deepEqual(made.over({all: true}), [])
})
