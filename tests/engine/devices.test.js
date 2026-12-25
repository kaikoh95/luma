import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createWorld, ids, machineList} from '../support/world.js'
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
    assistance: {trusted: id => id === 'device-1'},
    data: {
      devices: [device(1, 'owner'), device(2, 'owner', {platform: 'ios'}), device(3, 'member-1')]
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

test('a connection that may do everything unpairs with no card, and one without the tick is refused', async t => {
  const {world, hub} = await open(t)
  const connection = async change => {
    const record = {...world.view.connection('conn_agent'), ...change}
    const head = {epoch: 1, workspace: ids.workspace, account: ids.account, run: null, step: null, operation: null}
    const by = {kind: 'coordinator', id: ids.coordinator, account: ids.account, machine: ids.coordinator}
    await world.parts.journal.transact(
      () => ({
        entries: [{...head, requester: {...by, grant: 'none', origin: 'none'}, type: 'connection', record}],
        changes: []
      }),
      {flush: true, lane: 'owner'}
    )
  }
  const {scopes} = world.view.connection('conn_agent')
  await connection({
    scopes: scopes.map(one => ({...one, actions: one.actions.filter(id => id !== 'devices.unpair')}))
  })
  const unticked = await world.done(world.start('devices.unpair', {all: true}, {by: world.agent}))
  assert.equal(unticked.state, 'denied')
  assert.deepEqual(hub.gone, [])
  await connection({access: 'all'})
  const allowed = await world.done(world.start('devices.unpair', {devices: ['device-2']}, {by: world.agent}))
  assert.equal(allowed.state, 'done')
  assert.deepEqual(hub.gone, ['device-2'])
})

test('the browser that asks is unpaired last, once it has its answer', async t => {
  const {world, hub} = await open(t)
  const channel = {...world.owner.channel, via: 'portal', handle: 'device-1', deviceClass: 'web'}
  delete channel.proof
  const browser = {channel, requester: world.parts.stamp(channel).requester}
  const asked = await world.done(world.start('devices.unpair', {all: true}, {by: browser}))
  assert.equal(asked.state, 'done', asked.problem?.code)
  assert.equal(asked.data[0].value.removedAfterThisAnswer, 'Device 1')
  assert.deepEqual(hub.gone, ['device-2'])
  await world.clock.advance(5000)
  await world.settle()
  assert.deepEqual(hub.gone, ['device-2', 'device-1'])
})
