// @ts-check
// A share whose tab is hidden, and the keys that the picture sends. All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {keyStep} from '../../web/assist.js'
import {desktop} from '../support/desktop.js'

const minutes = 60000

async function shared({own = true} = {}) {
  const world = desktop(Assistance, {trusted: own})
  if (own) await world.connect()
  else {
    // A pairing without full control, as a member's or a guest's: allowed by a press at the Mac.
    await world.assist.handle('web-1', {op: 'request', target: 'mac'})
    await world.assist.handle('mac', {op: 'approve', id: /** @type {any} */ (world.assist.session).id})
  }
  const session = () => /** @type {any} */ (world.assist.session)
  const id = session().id
  const say = (/** @type {object} */ data) => world.assist.handle('web-1', {id, target: 'mac', ...data})
  /** Time passes: the Mac's indicator is there, the page says only what `beat` holds. */
  const pass = async (/** @type {number} */ ms, /** @type {object | undefined} */ beat) => {
    for (let gone = 0; gone < ms && world.assist.session; gone += 5000) {
      await world.time.advance(5000)
      if (world.assist.session) session().host = world.time.now()
      if (beat && gone % minutes === 0 && world.assist.session) await say({op: 'heartbeat', ...beat})
      world.assist.expire()
    }
  }
  const hide = async () => {
    await say({op: 'heartbeat', hidden: true})
    await world.time.advance(3000)
    await say({op: 'heartbeat', hidden: true})
  }
  return {world, say, pass, hide, open: () => !!world.assist.session}
}

test('a hidden tab keeps an own share for 9 minutes without a word, and 11 minutes end it', async () => {
  const short = await shared()
  await short.hide()
  await short.pass(9 * minutes, undefined)
  assert.equal(short.open(), true)
  const long = await shared()
  await long.hide()
  await long.pass(11 * minutes, undefined)
  assert.equal(long.open(), false)
})

test('a share without full control ends 15 s after its hidden viewer falls silent, as a closed tab does', async () => {
  const other = await shared({own: false})
  await other.hide()
  await other.pass(20000, undefined)
  assert.equal(other.open(), false)
  const closed = await shared()
  await closed.say({op: 'heartbeat', hidden: true})
  await closed.pass(20000, undefined)
  assert.equal(closed.open(), false)
})

test('a hidden viewer puts nothing in, and after its return only behind a fresh picture', async () => {
  const s = await shared()
  await s.say({op: 'frame'})
  await s.hide()
  await assert.rejects(s.say({op: 'input', input: {op: 'key', key: 'return'}}), {status: 409})
  await s.say({op: 'heartbeat'})
  await assert.rejects(s.say({op: 'input', input: {op: 'key', key: 'return'}}))
  assert.equal(s.world.sent.filter(c => /** @type {any} */ (c).op === 'key').length, 0)
  await s.say({op: 'frame'})
  await s.say({op: 'input', input: {op: 'key', key: 'c', mods: ['cmd']}})
  assert.deepEqual(s.world.sent.at(-1), {op: 'key', key: 'c', mods: ['cmd'], own: true})
})

test('physical keys go to the computer: Tab, Esc, shortcuts by their letter, and layout characters as text', () => {
  const press = (/** @type {object} */ e) =>
    keyStep(/** @type {any} */ ({getModifierState: () => false, code: '', ...e}))
  assert.deepEqual(press({key: 'Tab'}), {op: 'key', key: 'tab'})
  assert.deepEqual(press({key: 'Escape'}), {op: 'key', key: 'escape'})
  assert.deepEqual(press({key: 'Delete'}), {op: 'key', key: 'delete'})
  assert.deepEqual(press({key: 'v', metaKey: true}), {op: 'key', key: 'v', mods: ['cmd']})
  assert.deepEqual(press({key: 'ç', altKey: true, metaKey: true, code: 'KeyC'}), {
    op: 'key',
    key: 'c',
    mods: ['cmd', 'alt']
  })
  assert.deepEqual(press({key: '@', altKey: true}), {op: 'type', text: '@'})
  assert.deepEqual(press({key: 'é'}), {op: 'type', text: 'é'})
})
