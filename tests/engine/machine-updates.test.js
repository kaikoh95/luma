// The coordinator's word to update a paired Mac, with a scripted clock.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createMachineUpdates} from '../../hub/machine-updates.js'
import {MachinePool} from '../../hub/pool.js'

const luma = (more = {}) => ({version: '1.0.0', can: true, running: false, updating: false, failed: false, ...more})
const machine = (id, more = {}) => ({id, accountId: 'owner', platform: 'macos', online: true, shared: false, ...more})

function world() {
  const devices = [machine('m1'), machine('theirs', {accountId: 'sam'}), machine('off', {online: false})]
  const hub = {
    data: {devices},
    devices: (self = 'mac') => [
      ...[machine('mac'), ...devices].map(one => ({...one, shared: self === 'sam' && one.accountId === 'owner'}))
    ]
  }
  const clock = {at: 1_000_000}
  const updater = {latest: () => '2.0.0', told: () => luma({version: '2.0.0'})}
  const updates = createMachineUpdates({hub, updater, now: () => clock.at})
  for (const one of devices) updates.heard(one.id, luma())
  const ask = (stop, id = 'm1') => updates.ask(id, {version: '2.0.0', stop})
  const row = () => updates.row(machine('m1'))
  return {hub, clock, updates, ask, row}
}

test('a word is answered once and never again', () => {
  const {updates, ask, row} = world()
  ask()
  assert.equal(row().updating, true)
  assert.deepEqual(updates.answer('m1'), {update: {version: '2.0.0', stop: false}})
  assert.deepEqual(updates.answer('m1'), {})
  updates.heard('m1', luma({updating: true}))
  assert.deepEqual(updates.answer('m1'), {})
  updates.heard('m1', luma({version: '2.0.0'}))
  assert.deepEqual([row().updating, row().behind, row().failed], [false, false, false])
})

test('a busy machine lets the word go, and one that did not update has failed', () => {
  const {updates, ask, row} = world()
  ask()
  updates.answer('m1')
  updates.heard('m1', luma({running: true}))
  assert.deepEqual([row().updating, row().failed], [false, false])
  assert.throws(() => ask(false), {status: 409, code: 'luma_running'})
  ask(true)
  updates.answer('m1')
  updates.heard('m1', luma())
  assert.deepEqual([row().updating, row().failed], [false, true])
})

test('a word not taken in 60 s, or not finished in 20 minutes, has failed', () => {
  const {clock, updates, ask, row} = world()
  ask()
  clock.at += 60_000
  assert.deepEqual(updates.answer('m1'), {})
  assert.equal(row().failed, true)
  ask()
  updates.answer('m1')
  updates.heard('m1', luma({updating: true}))
  clock.at += 20 * 60_000
  assert.deepEqual([row().updating, row().failed], [false, true])
})

test('no word for a member, a guest, a machine that is offline, another version or one that changed hands', () => {
  const {hub, updates, ask} = world()
  for (const id of ['theirs', 'off', 'guest']) assert.throws(() => ask(false, id), {status: 409})
  assert.throws(() => updates.ask('m1', {version: '3.0.0'}), {status: 409})
  ask()
  hub.data.devices[0].accountId = 'sam'
  assert.deepEqual(updates.answer('m1'), {})
})

test("a member's state has no word of anyone's Luma", () => {
  const {hub, updates} = world()
  const pool = new MachinePool({...hub, data: {...hub.data, jobs: [], destinations: []}})
  pool.updates = updates
  assert.ok(pool.state('mac').machines.some(row => row.luma))
  assert.deepEqual(
    pool.state('sam').machines.filter(row => row.luma),
    []
  )
})
