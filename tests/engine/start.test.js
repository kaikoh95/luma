// Contracts 6.2 and 6.3: the order in which the hub starts, and an engine that does not open.
import assert from 'node:assert/strict'
import {cpSync, readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {engineOf} from '../../hub/assembly.js'
import {inOrder, openEngine} from '../../hub/cutover.js'
import {firstStart} from '../../hub/first-start.js'
import {clock, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const AT = 1_800_000_000_000
const WRAP = Buffer.alloc(32, 7).toString('base64')
const START = {state: 'open', workspace: 'ws_1', account: 'acct_1', folder: null, report: null}

// Scripted parts that write down when each one runs. over replaces a part.
function scripted(over = {}) {
  const ran = []
  let status = null
  const part = name => async () => void ran.push(name)
  const parts = {
    port: async () => (ran.push('port'), 9),
    page: asked => ((status = asked), ran.push('page')),
    moving: () => void ran.push('moving'),
    first: async () => (ran.push('first'), START),
    hub: part('hub'),
    engine: part('engine'),
    adapters: part('adapters'),
    outside: part('outside'),
    clocks: part('clocks'),
    ...over
  }
  return {ran, parts, status: () => status()}
}

test('the order with scripted parts: port, health, mark of a move, first start, new Hub, engine, adapters, home network and portal, clocks', async () => {
  // The import still runs when start() has its port, and the page says how far it is.
  let end
  const importing = new Promise(resolve => (end = resolve))
  const w = scripted({
    first: async onStep => {
      w.ran.push('first')
      await onStep('first.1')
      await importing
      return START
    }
  })
  const started = await inOrder(w.parts)
  assert.equal(started.port, 9)
  assert.deepEqual(w.ran, ['port', 'page', 'moving', 'first'])
  assert.deepEqual([w.status().step, w.status().ready, w.status().fault], ['first.1', false, null])
  end()
  await started.ready
  assert.deepEqual(w.ran, ['port', 'page', 'moving', 'first', 'hub', 'engine', 'adapters', 'outside', 'clocks'])
  assert.deepEqual([w.status().ready, w.status().done, w.status().of], [true, 20, 20])

  // Another Luma holds the port: nothing else runs, so the folder is not touched.
  const taken = scripted({port: async () => Promise.reject(Object.assign(new Error('taken'), {code: 'EADDRINUSE'}))})
  await assert.rejects(inOrder(taken.parts), {code: 'EADDRINUSE'})
  assert.deepEqual(taken.ran, [])

  // The mark of an old move: the page names it, and nothing is read, imported or opened.
  const moved = scripted({
    moving() {
      throw new Error('moved')
    }
  })
  await assert.rejects((await inOrder(moved.parts)).ready, {message: 'moved'})
  assert.deepEqual(moved.ran, ['port', 'page'])
  assert.deepEqual([moved.status().fault.code, moved.status().ready], ['moved', false])

  // An engine that does not open: no adapter, no device, no portal and no clock after it.
  const cut = scripted({
    engine: async () => Promise.reject(new Error('store_newer'))
  })
  await assert.rejects((await inOrder(cut.parts)).ready, {message: 'store_newer'})
  assert.deepEqual(cut.ran, ['port', 'page', 'moving', 'first', 'hub'])
  assert.deepEqual([cut.status().fault.code, cut.status().ready], ['store_newer', false])
})

// Every file below a folder with its bytes.
function tree(root, at = '') {
  return readdirSync(join(root, at), {withFileTypes: true}).flatMap(entry => {
    const name = join(at, entry.name)
    return entry.isDirectory()
      ? [name + '/', ...tree(root, name)]
      : [name + ' ' + readFileSync(join(root, name), 'hex')]
  })
}

// Today's hub as far as the attaches read it.
function todayHub(dir) {
  const found = {detected: [], discover: rows => (found.detected = rows)}
  const mac = {id: 'mac', name: 'Test Mac', platform: 'macos', accountId: 'owner', shared: false, online: true}
  return {
    file: dir + '/luma.json',
    data: {usage: {}, devices: [], shares: [], cloud: null},
    identity: () => ({id: 'owner'}),
    devices: () => [mac],
    device: () => mac,
    ai: {agentVariants: () => [], agentModel: () => ({model: null})},
    agent: {featureRoutes: found, scanInstalled: async () => [], machines: {chatInventory: () => undefined}},
    adapters: null
  }
}

// What start() of hub/server.js does in its steps (4) and (6), without the door for agents and the portal.
async function open(t, dir, wrapKey) {
  const tick = clock({at: AT})
  const start = await firstStart({dir, clock: tick, random: random('ids'), wrapKey})
  const hub = todayHub(dir)
  const scan = async () => ({programs: {}, clients: [], models: [], servers: [], connections: []})
  const engine = engineOf({
    hub,
    dir,
    start,
    wrapKey,
    ports: {clock: tick, random: random('start'), open: {scan, fetcher: async () => assert.fail('no network')}}
  })
  const made = {dir, hub, metrics: {}, think: null, keychain: null, fetcher: null}
  const host = await openEngine({dir, made, engine: {...engine, connector: false, portal: null, fence: false}})
  t.after(() => host.close())
  return {start, host}
}

test('a store that was sealed with a key and is started without one gives keys_locked, writes nothing, deletes nothing and makes no new key', async t => {
  // The wrapping key reaches the first call of hostSecrets for engine.part and for engine: the store opens with it.
  const dir = tempFolder(t)
  const first = await open(t, dir, WRAP)
  assert.deepEqual([first.start.state, first.host.fault], ['new', null])
  await first.host.close()

  // The same data in another folder, as after a restore to another computer, and no key from the start line.
  const copy = join(tempFolder(t), 'luma')
  cpSync(dir, copy, {recursive: true})
  const before = tree(copy)
  const {start, host} = await open(t, copy, null)
  assert.equal(start.state, 'open')
  // The start page tells both codes as keys_locked.
  assert.ok(['secrets_locked', 'store_key'].includes(host.fault), host.fault)
  assert.equal(host.host, null)

  // Each product call is refused, by the door and by the adapters of the apps.
  const answer = await host.door.handle({surface: 'app', body: {entry: 'describe', input: {}}})
  assert.equal(answer.result.problem, 'coordinator_offline')
  assert.equal(host.today.notes.offline, true)
  await host.close()
  assert.deepEqual(tree(copy), before)
})
