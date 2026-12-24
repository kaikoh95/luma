// Contracts 5.1 and 5.24, 6: what one start option opens beyond this computer. openEngine runs over a real host in a
// temporary folder. The socket, the link, the portal and the second machine are doubles in memory.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {join} from 'node:path'
import {connect, pair} from '../../hub/connector-channel.js'
import {openEngine} from '../../hub/cutover.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {machineLink} from '../../hub/machine-link.js'
import {machinePorts} from '../../hub/machine-ports.js'
import {clock as scripted, random} from '../support/clock.js'
import {fakeTabs} from '../support/tab.js'
import {tempFolder} from '../support/temp.js'

const account = '11111111-1111-4111-8111-111111111111',
  workspace = 'ws_1'
const peer = {pid: 1, uid: 501, path: '/agent', chain: [{pid: 1, path: '/agent'}]}
const workcall = {op: 'engineWork', epoch: 0, replies: [], asks: [], more: false, got: null}
const home = {v: 1, id: '11111111-1111-4111-8111-111111111111', type: 'home'}
const never = () => new Promise(() => {})

const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate)
}
// The clock moves until the promise has ended: a start and a close wait on it for the portal.
async function until(time, promise) {
  let done = false
  const ended = () => {
    done = true
  }
  promise.then(ended, ended)
  while (!done) await time.advance(1000)
  return promise
}

// What openSocket was asked, with no socket.
function sockets() {
  const made = {syncs: [], closed: 0, serve: null, channelOf: null}
  made.open = ({serve, channelOf}) => {
    made.serve = serve
    made.channelOf = channelOf
    return {
      async sync(on, names) {
        made.syncs.push({on, names: structuredClone(names)})
      },
      async close() {
        made.closed++
      }
    }
  }
  return made
}

async function world(t, {engine = {}, connector = {}, ports = {}, made = {}} = {}) {
  const dir = tempFolder(t)
  const time = scripted({at: 1_800_000_000_000})
  const socket = sockets()
  const logged = []
  const opened = await until(
    time,
    openEngine({
      dir,
      log: code => logged.push(code),
      made: {dir, hub: {data: {devices: [], shares: []}}, ...made},
      engine: {
        classes: {references: 'v1'},
        account,
        workspace,
        program: 'test',
        secrets: hostSecrets({dir, wrapKey: random('wrap')(32)}),
        ...engine,
        ports: {
          products: {},
          catalogue: {list: () => [], machine: () => null, routes: () => []},
          clock: time,
          random: random('outward'),
          link: {},
          models: {},
          web: {},
          ...ports
        },
        connector: {
          send: never,
          site: 'https://portal.example',
          identity: () => ({signedIn: true, account: 'uaccount_1', registration: 'registration_1'}),
          socket: socket.open,
          system: 'macos',
          results: {},
          clock: time,
          ...connector
        }
      }
    })
  )
  const close = () => until(time, opened.close())
  t.after(close)
  const ask = async (entry, input = {}) => (await opened.door.handle({surface: 'app', body: {entry, input}})).value
  return {dir, time, socket, logged, opened, close, ask}
}

test('outward has its four names, and null with a fault. With a portal that never answers and a hosted side that cannot start, the local door and the paired one answer', async t => {
  const asked = []
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.endsWith('/connector-hosted.js')) asked.push(specifier)
      return next(specifier, context)
    }
  })
  t.after(() => hooks.deregister())

  // The portal is asked over the send of the connector, which never answers.
  const plain = await world(t, {engine: {portal: true}})
  assert.equal(plain.opened.fault, null)
  assert.deepEqual(Object.keys(plain.opened.outward).sort(), ['linkChanged', 'paired', 'wake', 'work'])
  assert.equal((await plain.ask('agents.list')).setting, false)
  assert.ok(plain.socket.syncs.length > 0)
  // Without connector.hosted nothing of the hosted side is loaded.
  assert.deepEqual(asked, [])
  // The paired door answers a home for a native desktop of the owner, and one no for anybody else.
  const sender = {
    id: 'device_1',
    native: true,
    deviceClass: 'desktop',
    standing: 'owner',
    shares: 0,
    accountId: account
  }
  const answer = await plain.opened.outward.paired({sender, route: 'direct', message: home, bytes: 80})
  assert.equal(answer.ok, true)
  assert.deepEqual([answer.home.workspace, answer.home.open, answer.home.proof], [workspace, false, null])
  const shared = await plain.opened.outward.paired({
    sender: {...sender, shares: 1},
    route: 'direct',
    message: home,
    bytes: 80
  })
  assert.deepEqual(shared, {v: 1, re: home.id, code: 'not_connected'})
  // Without ENGINE.far no machine takes work here.
  await assert.rejects(plain.opened.outward.work('device_1', workcall), {code: 'update_needed'})
  await plain.close()
  assert.equal(plain.socket.closed, 1)

  // The hosted side has its own word. One that cannot start is told by its code, and the local door stays.
  const hosted = await world(t, {
    connector: {hosted: {address: 'https://door.example', clients: [], post: never}}
  })
  assert.equal(asked.length, 1)
  assert.deepEqual(hosted.logged, ['hosted_failed'])
  assert.equal(hosted.opened.fault, null)
  assert.equal((await hosted.ask('agents.list')).setting, false)
  assert.ok(hosted.opened.outward)

  // A start that fails: the fence without a portal.
  const failed = await world(t, {engine: {fence: true}})
  assert.equal(failed.opened.fault, 'fence_needs_portal')
  assert.equal(failed.opened.outward, null)
})

test('far: a task for the second machine goes to it, one for this machine stays, and one for a machine that is not linked answers no_reply', async t => {
  let port = null
  const devices = [
    {id: 'device_far', name: 'Far', accountId: 'owner', platform: 'macos'},
    {id: 'device_lent', name: 'Lent', accountId: 'owner', platform: 'macos'},
    {id: 'device_web', name: 'Page', accountId: 'owner', platform: 'web'}
  ]
  const w = await world(t, {
    engine: {far: true},
    made: {hub: {data: {devices, shares: [{deviceId: 'device_lent'}]}}},
    ports: {
      link(given) {
        port = machineLink({machine: given.machine, receive: async message => ({here: message.op}), other: given.other})
        return {send: port.send, close: async () => {}}
      }
    }
  })
  const {outward, host} = w.opened
  const message = {id: 'message_1', op: 'lookup', body: {operation: 'operation_1'}, epoch: 1}

  assert.deepEqual(await port.send(host.machine, message), {here: 'lookup'})
  // A page, a machine with a share row and one that keeps no call waiting are not there.
  for (const id of ['device_web', 'device_lent', 'device_far'])
    await assert.rejects(port.send(id, message), {message: 'no_reply'})
  await assert.rejects(outward.work('device_lent', workcall), {code: 'not_found'})

  // The second machine keeps one call waiting, and the message leaves with its answer.
  const waiting = outward.work('device_far', workcall)
  await settle()
  port.send('device_far', message).catch(() => {})
  const answer = await waiting
  assert.equal(answer.messages.length, 1)
  assert.deepEqual(JSON.parse(Buffer.from(answer.messages[0].data, 'base64').toString()), message)
})

test('a computer with a link: the far end starts after the first HOME with the device of the link as its machine, linkChanged makes it anew, and the socket is there for a name with the tag while the HOME says open', async t => {
  const tag = 'abcdef12'
  let info = {device: 'device_1', pairing: 'a'.repeat(64)},
    polls = 0
  const carried = []
  const link = {
    info: () => info,
    async connector(message) {
      const {id, type} = message
      if (type === 'home')
        return {
          v: 1,
          re: id,
          ok: true,
          home: {tag, workspace: 'ws_home', open: true, epoch: 3, statement: null, proof: null}
        }
      carried.push(message)
      return {v: 1, re: id, ok: true, revision: 1, tools: ['luma_status']}
    },
    // The call that the far end keeps waiting at its coordinator.
    work: (_call, {signal}) =>
      new Promise((_, reject) => {
        polls++
        signal.addEventListener('abort', () => reject(new Error('gone')), {once: true})
      })
  }
  const executors = [],
    ended = []
  const w = await world(t, {
    engine: {far: true},
    made: {link},
    ports: {
      async far({machine, epoch}) {
        executors.push({machine, epoch: epoch()})
        return {receive: async () => ({}), close: async () => ended.push(machine)}
      }
    }
  })
  await settle()
  assert.deepEqual(executors, [{machine: 'device_1', epoch: 3}])
  assert.ok(polls > 0)

  // The own Connections setting is off, and the HOME says open.
  await w.time.advance(2000)
  assert.equal((await w.ask('agents.list')).setting, false)
  assert.equal(w.socket.syncs.at(-1).on, true)
  const hello = async label => {
    const [hub, client] = pair({peerA: null, peerB: peer})
    w.socket.serve({channel: w.socket.channelOf(peer), stream: hub, clock: w.time})
    return connect({stream: client, clock: w.time}).hello({label, served: null})
  }
  assert.equal((await hello('agent.' + tag)).ok, true)
  assert.deepEqual(
    carried.map(({type, label, inside}) => ({type, label, inside})),
    [{type: 'hello', label: 'agent', inside: false}]
  )
  await settle()
  assert.deepEqual(w.socket.syncs.at(-1).names, {['agent.' + tag]: ['luma_status']})
  // A name without the tag is one of this hub, which has no such connection.
  assert.equal((await hello('agent')).code, 'not_connected')
  assert.equal(carried.length, 1)

  await w.opened.outward.linkChanged()
  assert.deepEqual(ended, ['device_1'])
  assert.equal(executors.length, 2)

  // The link goes: the far end ends, and the socket with it.
  info = null
  await w.opened.outward.linkChanged()
  assert.deepEqual(ended, ['device_1', 'device_1'])
  assert.equal(executors.length, 2)
  await w.time.advance(2000)
  assert.deepEqual(w.socket.syncs.at(-1), {on: false, names: {}})
})

test('the executor of a far coordinator keeps its own store, far.db, beside machine.db, and answers under the device of the link', async t => {
  const dir = tempFolder(t)
  const time = scripted({at: 1_800_000_000_000})
  const browser = fakeTabs()
  const ports = machinePorts({
    base: {catalogue: {}, doors: {}, attach: async () => ({close: async () => {}})},
    dir,
    open: {clock: time, browser: browser.start, serve: browser.serve, resolve: async () => '93.184.216.34'}
  })
  const given = {program: 'test', secret: async () => Buffer.alloc(32, 7), epoch: 1, made: false}
  const link = await ports.link({...given, machine: 'machine_own', may: () => ({ok: true})})
  const far = await ports.far({
    machine: 'device_1',
    may: () => ({ok: false, state: 'blocked', code: 'coordinator_offline'}),
    epoch: () => 3,
    open: async () => {},
    closed() {}
  })
  t.after(async () => {
    await far.close()
    await link.close()
  })
  assert.ok(existsSync(join(dir, 'engine', 'machine.db')))
  assert.ok(existsSync(join(dir, 'engine', 'far.db')))
  const lookup = {id: 'message_1', op: 'lookup', body: {operation: 'operation_1'}, epoch: 3}
  assert.equal((await far.receive(lookup)).found, 'none')
})
