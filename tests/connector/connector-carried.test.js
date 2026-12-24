// Contract 4J as part 5i mends it, and part 1 of Contract 5.24: the words of the carried call, its pure queue and
// the name of a connection on a paired machine.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {registry} from '../../hub/action-registry.js'
import {carried, classOf, createCarried, homeTag, splitName} from '../../hub/connector-carried.js'

const call = (id, more) => ({id, connection: 'claude', pairing: 'pairing-a', class: 'work', bytes: 0, at: 0, ...more})
const busy = {ok: false, code: 'busy'},
  bad = {ok: false, code: 'invalid_input'}

test('the names of carried.named are exactly the rows whose size is large. 65,536 bytes pass for each and 16,385 do not for any other', () => {
  const large = registry.actions.filter(row => row.size === 'large').map(row => row.id)
  assert.deepEqual([...carried.named].sort(), [...large].sort())
  assert.deepEqual(carried.bytes, {usual: 16384, named: 65536})

  const queue = createCarried()
  let n = 0
  const sized = (action, bytes) => {
    const id = 'call-' + n++
    const answer = queue.take(call(id, {action, bytes, at: n * 60000}))
    queue.done({pairing: 'pairing-a', id})
    return answer.ok ? 'ok' : answer.code
  }
  for (const action of carried.named) {
    assert.equal(sized(action, 65536), 'ok', action)
    assert.equal(sized(action, 65537), 'invalid_input', action)
  }
  for (const {id} of registry.actions.filter(row => row.size !== 'large')) {
    assert.equal(sized(id, 16384), 'ok', id)
    assert.equal(sized(id, 16385), 'invalid_input', id)
  }
  // A call that names no action, as a hello or a list.
  assert.equal(sized(undefined, 16384), 'ok')
  assert.equal(sized(undefined, 16385), 'invalid_input')
})

test('six places, one of them for control. A read does not wait behind five calls of work. The 8 of the device are not touched', () => {
  assert.deepEqual(carried.portal, {perPairing: 50, perCoordinator: 100, places: 6, of: 24})
  const queue = createCarried()
  for (let n = 1; n <= 4; n++) assert.deepEqual(queue.take(call('work-' + n)), {ok: true, place: n})
  // Four calls of work wait, and the read has its place at once.
  assert.deepEqual(queue.take(call('read-1', {class: 'read'})), {ok: true, place: 5})
  queue.done({pairing: 'pairing-a', id: 'read-1'})
  assert.deepEqual(queue.take(call('work-5')), {ok: true, place: 5})
  // Behind five calls of work a read is answered now and is not kept for later.
  assert.deepEqual(queue.take(call('read-2', {class: 'read'})), busy)
  assert.deepEqual(queue.waiting(), {read: 0, work: 5, control: 0})
  assert.deepEqual(queue.take(call('stop-1', {class: 'control'})), {ok: true, place: 6})
  assert.deepEqual(queue.take(call('stop-2', {class: 'control'})), busy)
  queue.done({pairing: 'pairing-a', id: 'work-5'})
  assert.deepEqual(queue.take(call('read-2', {class: 'read'})), {ok: true, place: 5})
  // The queue counts its own six and nothing else: it is asked for no place of the device and knows none.
  assert.deepEqual(queue.waiting(), {read: 1, work: 4, control: 1})
  assert.deepEqual(Object.keys(queue).sort(), ['done', 'take', 'waiting'])
  assert.deepEqual(queue.take(call('odd', {class: 'owner'})), bad)
})

test('the class of a call comes from its row: control for the four words of control, read for a reading row, else work', () => {
  for (const action of ['luma.stop', 'luma.pause', 'luma.check', 'luma.status'])
    assert.equal(classOf({action, effect: registry.action(action).effect}), 'control', action)
  assert.equal(classOf({action: 'notes.read', effect: 'read'}), 'read')
  assert.equal(classOf({action: 'files.write', effect: 'commit'}), 'work')
  assert.equal(classOf({}), 'work')
})

test('homeTag is the first 8 hex characters of the SHA-256 of the canonical pair, and no two Constellations share the words', () => {
  const tag = homeTag('constellation_1')
  const bytes = JSON.stringify(['luma.home.v1', 'constellation_1'])
  assert.equal(tag, createHash('sha256').update(bytes).digest('hex').slice(0, 8))
  assert.match(tag, /^[0-9a-f]{8}$/)
  assert.notEqual(homeTag('constellation_2'), tag)
})

test('splitName takes a label, or a label and a tag, and nothing else', () => {
  assert.deepEqual(splitName('claude'), {label: 'claude', tag: null})
  assert.deepEqual(splitName('claude.0a1b2c3d'), {label: 'claude', tag: '0a1b2c3d'})
  assert.deepEqual(splitName('a-1.ffffffff'), {label: 'a-1', tag: 'ffffffff'})
  assert.deepEqual(splitName('a'.repeat(32)), {label: 'a'.repeat(32), tag: null})
  for (const text of [
    '',
    'Claude',
    '-claude',
    'a'.repeat(33),
    'claude.',
    'claude.0a1b2c3',
    'claude.0a1b2c3d4',
    'claude.0A1B2C3D',
    'claude.0a1b2c3g',
    'claude.0a1b2c3d.0a1b2c3d',
    '.0a1b2c3d',
    'claude 0a1b2c3d',
    'claude.0a1b2c3d\n',
    null,
    7,
    ['claude']
  ])
    assert.equal(splitName(text), null, JSON.stringify(text))
})
