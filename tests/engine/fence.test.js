// Contract 6.3: the fence is on wherever there is a portal, and a host without a portal account works alone. A real
// host in a temporary folder, over the simulated portal and the scripted clock.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {verify} from '../../hub/engine-fence.js'
import {startHost} from '../../hub/engine-host.js'
import {createPresence} from '../../hub/engine-press.js'
import {createPortal} from '../../hub/portal-port.js'
import {clock, random} from '../support/clock.js'
import {portal as simulatedPortal} from '../support/portal.js'
import {tempFolder} from '../support/temp.js'

const START = 1_767_614_400_000
const account = '11111111-1111-4111-8111-111111111111',
  workspace = 'ws_1',
  constellation = 'constellation_1'

// A place that one host after another starts over: a folder, its secrets, one clock.
function place(t) {
  const stored = new Map()
  return {
    dir: tempFolder(t),
    secrets: {get: async name => stored.get(name) ?? null, set: async (name, value) => void stored.set(name, value)},
    time: clock({at: START})
  }
}

// The host as hub/cutover.js starts it: it never waits for the portal, and nothing names the fence.
const begin = (at, portal = null) =>
  startHost({
    dir: at.dir,
    secrets: at.secrets,
    portal,
    later: true,
    program: 'program_1',
    account,
    workspace,
    ports: {
      clock: at.time,
      random: random('host'),
      link: {},
      models: {},
      products: {
        item: () => null,
        precheck: () => ({ok: true}),
        read: () => ({ok: false, code: 'not_found'}),
        change: () => ({ok: false, code: 'not_found'}),
        readBack: () => null,
        find: () => null
      },
      web: {},
      catalogue: {machine: id => ({id, account}), routes: () => []},
      presence: createPresence()
    }
  })

async function start(t, at, portal) {
  const host = await begin(at, portal)
  t.after(() => host.close())
  return host
}

const owner = host => ({
  kind: 'coordinator',
  id: 'surface_coordinator',
  account: {id: account, standing: 'owner'},
  constellation,
  workspace,
  machine: host.machine,
  grant: 'none',
  origin: 'none',
  author: {kind: 'owner', id: account, label: 'none'}
})
// A write of the owner at this computer.
const write = host => host.change({requester: owner(host), change: null, setting: false})

test('no portal account: the host starts, writes and never asks for a record', async t => {
  const host = await start(t, place(t))
  assert.equal(host.epoch(), 1)
  assert.equal((await write(host)).ok, true)
  assert.equal(host.view.setting('connections'), false)
  assert.equal(host.contact(), null)
  assert.equal(host.prove({nonce: 'n', to: 'm'}), null)
  assert.deepEqual(await host.join(), {ok: true})
})

test('with a portal the host proves itself by the statement of the record, and after a promotion of another host it is retired and writes nothing', async t => {
  const at = place(t)
  const portal = simulatedPortal({workspace, fence: true})
  const host = await start(t, at, portal)
  await host.wake()
  const {statement} = host.prove({nonce: 'n', to: 'm'})
  assert.equal(verify(statement, portal.root), true)
  assert.deepEqual([statement.machine, statement.epoch], [host.machine, 1])
  assert.equal((await write(host)).ok, true)

  const destination = {machine: 'machine_new', key: 'key_new'}
  await portal.open({workspace, transfer: 'move_1', kind: 'move', from: 1, destination})
  assert.equal((await portal.promote({workspace, transfer: 'move_1', from: 1, to: 2, destination})).ok, true)
  await host.wake()
  assert.equal(host.fault, 'host_retired')
  assert.deepEqual(await write(host), {ok: false, code: 'coordinator_offline'})
  assert.deepEqual(await host.end('conn_1'), {ok: false, code: 'coordinator_offline'})
  await host.close()
  await assert.rejects(begin(at, portal), /host_retired/)
})

test('a portal that answers 400, 404, 405 or 501 is portal_offline: local work goes on', async t => {
  const at = place(t)
  let status = 404
  const send = async () => {
    throw Object.assign(new Error('refused'), {status})
  }
  const port = createPortal({send, clock: at.time})
  for (status of [400, 404, 405, 501]) {
    await assert.rejects(port.read({workspace}), /^Error: portal_offline$/)
    await assert.rejects(port.root(), /^Error: portal_offline$/)
  }
  const host = await start(t, at, port)
  await at.time.advance(60_000)
  assert.equal(host.fault, null)
  // No contact: a connection with a time limit counts its time from here.
  assert.equal(host.contact(), 0)
  assert.equal(host.prove({nonce: 'n', to: 'm'}), null)
  assert.equal((await write(host)).ok, true)
})
