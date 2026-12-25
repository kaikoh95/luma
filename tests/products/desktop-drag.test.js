// The messages of a live drag (hub/screen-pointer.js), and its button where the viewer looks elsewhere
// (hub/assist.js). All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {screenPointer} from '../../hub/screen-pointer.js'
import {Assistance} from '../../hub/assist.js'

test('a drag message is its name and one place inside the picture, and nothing else', () => {
  for (const op of ['dragStart', 'dragMove', 'dragEnd']) {
    assert.deepEqual(screenPointer({op, x: 0, y: 1}), {op, x: 0, y: 1})
    for (const bad of [
      {op, x: 1.01, y: 0},
      {op, x: 0},
      {op, x: Number.NaN, y: 0},
      {op, x: 0, y: 0, own: true}
    ])
      assert.equal(screenPointer(bad), undefined)
  }
  assert.equal(screenPointer({op: 'release'}), undefined)
})

test('a button that may be down is let go once when what it was pressed on is no longer looked at', async () => {
  const made = []
  const hub = {data: {controlRule: 2, assistAccounts: []}, hostPlatform: 'macos'}
  const assist = new Assistance(hub, async command => (made.push(command.op), {ok: true}))
  assist.ownSession = () => true
  const s = {active: true, cancel: new AbortController()}
  assist.session = s
  await assist.dispatch(s, {op: 'dragStart', x: 0, y: 0})
  assist.look(s, {display: 2})
  assist.viewClosed(s)
  assert.deepEqual(made, ['dragStart', 'release'])
  await assist.dispatch(s, {op: 'dragStart', x: 0, y: 0})
  await assist.dispatch(s, {op: 'dragEnd', x: 0, y: 0})
  assist.look(s, undefined)
  assert.deepEqual(made.slice(2), ['dragStart', 'dragEnd'])
})
