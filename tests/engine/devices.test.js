import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createWorld, machineList} from '../support/world.js'
import {devicesKind} from '../../hub/products-devices.js'

const device = (n, accountId, more = {}) => ({
  id: 'device-' + n,
  accountId,
  name: 'Device ' + n,
  platform: 'web',
  hash: 'HASH' + n,
  cloudPin: 'PIN' + n,
  host: 'ADDRESS' + n,
  ...more
})

function hubOf() {
  const gone = []
  const hub = {
    gone,
    seen: new Map(),
    data: {
      devices: [device(1, 'owner', {screenTrusted: true}), device(2, 'owner', {platform: 'ios'}), device(3, 'member-1')]
    },
    unpair(id) {
      gone.push(id)
      hub.data.devices = hub.data.devices.filter(one => one.id !== id)
      return {ok: true}
    }
  }
  return hub
}

async function open(t) {
  const hub = hubOf()
  const world = await createWorld({
    machines: machineList(),
    kinds: clock => [devicesKind({clock, hub, ended: () => true})]
  })
  t.after(() => world.close())
  return {world, hub}
}

test('the list tells the owner’s own pairings, with nothing secret', async t => {
  const {world} = await open(t)
  const listed = await world.done(world.start('devices.list', {}))
  const [{value}] = listed.data
  assert.deepEqual(
    value.devices.map(one => [one.name, one.kind, one.fullControl]),
    [
      ['Device 1', 'browser', true],
      ['Device 2', 'phone', false]
    ]
  )
  assert.doesNotMatch(JSON.stringify(listed), /HASH|PIN|ADDRESS|member-1|Device 3/)
})

test('all removes the owner’s own pairings, and another account’s only where it is named', async t => {
  const {world, hub} = await open(t)
  const all = await world.done(world.start('devices.unpair', {all: true}))
  assert.equal(all.state, 'done')
  assert.deepEqual(hub.gone, ['device-1', 'device-2'])
  assert.deepEqual(all.data[0].value.removed, ['Device 1', 'Device 2'])
  await world.done(world.start('devices.unpair', {devices: ['device-3']}))
  assert.deepEqual(hub.gone, ['device-1', 'device-2', 'device-3'])
})

test('a connection with single ticks waits for the owner, and a scheduled run is refused', async t => {
  const {world, hub} = await open(t)
  const ticked = await world.done(world.start('devices.unpair', {all: true}, {by: world.agent}))
  // Ticked in this world: it waits for the owner's yes. One that is not ticked has no such action at all.
  assert.equal(ticked.state, 'waiting')
  const scheduled = {channel: {...world.owner.channel, via: 'schedule', handle: 'sched_1'}}
  scheduled.requester = world.parts.stamp(scheduled.channel).requester
  const unwatched = await world.done(world.start('devices.unpair', {all: true}, {by: scheduled}))
  assert.equal(unwatched.state, 'denied')
  assert.deepEqual(hub.gone, [])
})
