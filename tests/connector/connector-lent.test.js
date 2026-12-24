// A run on another computer of the owner (Contract 5.24 and M): the launcher there, the door there, the link and the
// coordinator's end, with a real bridge. Both channels are in memory.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createCarried, createLent, homeTag} from '../../hub/connector-carried.js'
import {createCarrier} from '../../hub/connector-carrier.js'
import {connect, pair, serve} from '../../hub/connector-channel.js'
import {createPaired} from '../../hub/connector-paired.js'
import {createBridge} from '../../hub/engine-bridge.js'
import {clock, random} from '../support/clock.js'

const workspace = 'ws-1',
  constellation = 'constellation-1',
  device = 'device-1'

async function world(t) {
  const time = clock({at: 1_800_000_000_000})
  const bridge = createBridge({random: random('bridge')})
  const calls = []
  // The coordinator: its bridge judges the capability, as the gate's stamp does.
  const coordinator = createPaired({
    host: {
      machine: 'coordinator',
      epoch: () => 1,
      stamp: channel =>
        channel.via === 'bridge' && bridge.find(channel.capability, channel.peer).ok
          ? {ok: true, requester: {id: 'the-run'}}
          : {ok: false, code: 'not_connected'},
      view: {connection: () => null},
      contract: {describe: async () => ({problem: null, data: [{kind: 'tools', value: [{name: 'notes_save'}]}]})},
      toolCall: async ({tool, input}) => ({state: 'done', tool, input})
    },
    constellation,
    home: () => ({tag: homeTag(constellation), workspace, open: false, epoch: 1}),
    prove: () => null,
    watch: async () => {},
    carried: createCarried(),
    clock: time
  })

  let held = null
  const carrier = createCarrier({
    call: message => {
      calls.push(message)
      const sender = {
        id: device,
        native: true,
        deviceClass: 'desktop',
        standing: 'owner',
        shares: 0,
        accountId: 'owner'
      }
      return coordinator.receive({sender, message, bytes: JSON.stringify(message).length})
    },
    link: () => ({device, pairing: 'pairing-1'}),
    root: async () => null,
    load: () => held,
    save: value => {
      held = value
    },
    clock: time,
    random: random('carrier')
  })
  t.after(() => carrier.close())

  // The other computer's door. Its own stamp knows nothing of the capability.
  const lent = createLent()
  async function launcher(capability) {
    const [near, door] = pair({peerA: null, peerB: null})
    serve(
      {
        contract: {},
        stamp: () => ({ok: false, code: 'not_connected'}),
        toolCall: () => assert.fail('the call stayed on this computer'),
        borrowed: (given, peer) => (lent.has(given) ? carrier.lend(given, peer) : null)
      },
      {channel: {via: 'local', peer: {pid: 7, path: '/usr/bin/node'}, insideRun: true}, stream: door, clock: time}
    )
    const hub = connect({stream: near, clock: time})
    t.after(() => hub.close())
    return {hub, hello: await hub.hello({capability, served: null})}
  }
  const run = () => bridge.open({run: 'run-1', launch: 'launch-1', epoch: 1, connection: null, machine: device})
  return {bridge, lent, launcher, run, calls}
}

test("a call from a run on the other computer reaches the coordinator's tools", async t => {
  const w = await world(t)
  const {capability} = w.run()
  w.lent.add(capability)
  const {hub, hello} = await w.launcher(capability)

  assert.equal(hello.ok, true)
  assert.deepEqual((await hub.list(null)).tools, ['notes_save'])
  assert.deepEqual(await hub.call('notes_save', {title: 'Hi'}), {
    state: 'done',
    tool: 'notes_save',
    input: {title: 'Hi'}
  })
})

test('after the end of the run the same capability is refused, by either end', async t => {
  const w = await world(t)
  const {capability} = w.run()
  const end = w.lent.add(capability)
  const {hub} = await w.launcher(capability)

  // The coordinator ends it: the channel that stands gets nothing more.
  w.bridge.close({machine: device}, 'lost')
  assert.equal((await hub.call('notes_save', {})).problem, 'not_connected')
  // The other computer ends it: nothing of it goes over the link.
  end()
  const sent = w.calls.length
  assert.equal((await w.launcher(capability)).hello.code, 'not_connected')
  assert.equal(w.calls.length, sent)
})
