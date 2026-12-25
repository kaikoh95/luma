// @ts-check
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {sharedChip} from '../../web/assist.js'

const now = 1893456000000
const session = {id: 'live', active: true, sender: 'web-1', until: now + 1000}
const see = (extra = {}, input = {}) =>
  sharedChip({
    session: {...session, ...extra},
    self: 'web-1',
    initiated: 'live',
    name: 'Test Mac',
    now,
    onScreen: false,
    ...input
  })

test('a chip stands only for a live share of this tab that is off the screen', () => {
  assert.deepEqual(see(), {id: 'live', name: 'Test Mac'})
  assert.equal(see({}, {onScreen: true}), null)
  assert.equal(see({active: false}), null)
  assert.equal(see({until: now}), null)
  assert.equal(see({sender: 'web-2'}), null)
  assert.equal(see({}, {initiated: 'other'}), null)
  // A blocked Mac, an ended share and the share after End have no session.
  assert.equal(see({}, {session: null}), null)
})
