// "Open Luma at login": the word a Mac tells, the wish it is given once, and who may ask.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createLoginItem} from '../../hub/login-item.js'
import {createMachineUpdates} from '../../hub/machine-updates.js'
import {MachinePool} from '../../hub/pool.js'
import {updateDoors} from '../../hub/self-update.js'

const luma = (more = {}) => ({version: '1.0.0', can: true, running: false, updating: false, failed: false, ...more})
const machine = (id, more = {}) => ({id, accountId: 'owner', platform: 'macos', online: true, shared: false, ...more})

function world() {
  const devices = [machine('m1'), machine('theirs', {accountId: 'sam'}), machine('off', {online: false})]
  let saved = 0
  const hub = {
    data: {devices, jobs: [], destinations: []},
    save: () => saved++,
    devices: (self = 'mac') =>
      [machine('mac'), ...devices].map(one => ({...one, shared: self === 'sam' && one.accountId === 'owner'}))
  }
  const clock = {at: 1_000_000}
  const now = () => clock.at
  const login = createLoginItem({now})
  const updater = {latest: () => '1.0.0', told: () => luma()}
  const updates = createMachineUpdates({hub, updater, login, now})
  const row = (id = 'mac') => updates.row(machine(id))
  return {hub, clock, login, updates, row, saved: () => saved}
}

test('a wish goes out once, and one not taken in 60 s is dropped', () => {
  const {clock, login, updates} = world()
  login.heard('off')
  updates.heard('m1', luma({login: 'off'}))
  updates.loginSet('mac', true)
  assert.deepEqual([login.take(), login.take()], [true, undefined])
  updates.loginSet('m1', false)
  assert.deepEqual(updates.answer('m1'), {login: false})
  assert.deepEqual(updates.answer('m1'), {})
  updates.loginSet('mac', true)
  updates.loginSet('m1', true)
  clock.at += 60_000
  assert.equal(login.take(), undefined)
  assert.deepEqual(updates.answer('m1'), {})
})

test('an odd word is null, and a Mac of before still counts', () => {
  const {login, updates, row} = world()
  login.heard('yes')
  assert.equal(row().login, null)
  updates.heard('m1', luma({login: 7}))
  assert.deepEqual([row('m1').version, row('m1').login], ['1.0.0', null])
  updates.heard('m1', luma())
  assert.deepEqual([row('m1').version, row('m1').login], ['1.0.0', null])
})

test('refused for a machine of another person, one that is offline, one with no word and the helper', () => {
  const {updates} = world()
  for (const id of ['theirs', 'off']) updates.heard(id, luma({login: 'off'}))
  updates.heard('m1', luma({login: 'helper'}))
  for (const id of ['theirs', 'off', 'm1', 'mac', 'nobody'])
    assert.throws(() => updates.loginSet(id, true), {status: 409})
})

test('the question stands until it is answered once', () => {
  const {hub, login, updates, row, saved} = world()
  login.heard('off')
  updates.heard('m1', luma({login: 'off'}))
  assert.equal(row().loginAsk, true)
  assert.equal(row('m1').loginAsk, undefined)
  updates.loginSet('m1', true)
  assert.equal(row().loginAsk, true)
  updates.loginSet('mac', false)
  assert.deepEqual([hub.data.loginAsked, saved(), row().loginAsk], [true, 1, undefined])
})

test("a member's state has neither the word nor the question", () => {
  const {hub, login, updates} = world()
  login.heard('off')
  const pool = new MachinePool(hub)
  pool.updates = updates
  assert.ok(pool.state('mac').machines.some(row => row.luma?.loginAsk))
  assert.doesNotMatch(JSON.stringify(pool.state('sam')), /login/)
})

test('only the owner, from the app or the portal', async () => {
  const {login, updates} = world()
  login.heard('off')
  const door = updateDoors({}, updates)['login.set']
  const press = (via, standing, more = {}) =>
    door.run({
      channel: {via},
      requester: {kind: 'device', origin: 'none', account: {standing}, ...more},
      input: {machine: 'mac', on: true}
    })
  await assert.rejects(press('app', 'member'), {status: 403})
  await assert.rejects(press('connector', 'owner'), {status: 403})
  await assert.rejects(press('app', 'owner', {origin: {connection: 'c1'}}), {status: 403})
  assert.equal(login.take(), undefined)
  assert.deepEqual(await press('portal', 'owner'), {ok: true})
})
