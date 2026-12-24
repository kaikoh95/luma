// Contract 6.3: engineOf puts the engine together, in one fixed order, with the IDs of the first start.
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {test} from 'node:test'
import {beforeDoors, engineOf, order} from '../../hub/assembly.js'
import {classes, openEngine} from '../../hub/cutover.js'
import {firstStart} from '../../hub/first-start.js'
import {clock, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const AT = 1_800_000_000_000
const WRAP = Buffer.alloc(32, 7).toString('base64')
const emptyScan = async () => ({programs: {}, clients: [], models: [], servers: [], connections: []})

// Today's hub as far as the attaches read it. Its portal account is one that the engine must never take.
function todayHub(dir) {
  const found = {detected: [], discover: rows => (found.detected = rows)}
  const mac = {id: 'mac', name: 'Test Mac', platform: 'macos', accountId: 'owner', shared: false, online: true}
  return {
    file: dir + '/luma.json',
    data: {usage: {}, devices: [], shares: [], cloud: {machineId: 'portal-machine', universeAccount: 'portal-account'}},
    identity: () => ({id: 'owner'}),
    devices: () => [mac],
    device: () => mac,
    ai: {agentVariants: () => [], agentModel: () => ({model: null})},
    agent: {featureRoutes: found, scanInstalled: async () => [], machines: {chatInventory: () => undefined}},
    adapters: null
  }
}

async function opened(t, change = engine => engine) {
  const dir = tempFolder(t)
  const tick = clock({at: AT})
  const start = await firstStart({dir, clock: tick, random: random('ids'), wrapKey: WRAP})
  const hub = todayHub(dir)
  const engine = engineOf({
    hub,
    dir,
    start,
    wrapKey: WRAP,
    ports: {
      clock: tick,
      random: random('assembly'),
      open: {scan: emptyScan, fetcher: async () => assert.fail('no network')}
    }
  })
  const made = {dir, hub, metrics: {}, think: null, keychain: async () => ({key: WRAP}), fetcher: null}
  // The door for agents and the portal open a socket and ask the network: they have tests of their own.
  const host = await openEngine({dir, made, engine: change({...engine, connector: false, portal: null, fence: false})})
  t.after(() => host.close())
  return {start, hub, engine, host}
}

test('the workspace and the account are those of the first start and never come from the portal account', async t => {
  const {start, engine, host} = await opened(t)
  assert.equal(host.fault, null)
  assert.equal(start.state, 'new')
  assert.deepEqual([engine.workspace, engine.account], [start.workspace, start.account])
  assert.deepEqual([host.host.inside.workspace, host.host.inside.account], [start.workspace, start.account])
  assert.notEqual(engine.account, 'portal-account')
  // No class is left to an older way, and every product that today's clients speak to has its adapter.
  assert.deepEqual(Object.keys(engine.classes), [...classes])
  assert.equal(new Set(Object.values(engine.classes)).size, 1)
  for (const name of ['notes', 'chat', 'workflows', 'knowledge', 'clipboard']) assert.ok(host.today[name], name)
})

test('attach runs in the written order (providers, notes, chats, automations, machines, Universes, clips, learning last) and close in the opposite one, also after a failure in the middle', async t => {
  assert.deepEqual(order, ['providers', 'notes', 'chats', 'automations', 'machines', 'universes', 'clips', 'learning'])
  // What each attach leaves in today's hub is there after the start and gone after the close.
  const whole = await opened(t)
  assert.equal(whole.host.fault, null)
  assert.ok(whole.hub.providerLink)
  assert.ok(whole.hub.beamFlows)
  await whole.host.close()
  assert.equal(whole.hub.providerLink, null)
  assert.equal(whole.hub.beamFlows, null)

  // Learning is last. Where it fails, everything before it is closed again and the start tells the fault.
  const cut = await opened(t, engine => ({
    ...engine,
    attach: async given => {
      const made = await engine.attach(given)
      await made.close()
      throw new Error('cut_here')
    }
  }))
  assert.equal(cut.host.fault, 'cut_here')
  assert.equal(cut.hub.providerLink, null)
  assert.equal(cut.hub.beamFlows, null)
})

test('storage.before: the owner in the app gets the place of the folder of before, the owner\u2019s web workspace the report without it, a member and a connection 404, and a new computer null', async t => {
  const folder = tempFolder(t)
  const report = {v: 1, at: AT, counts: {notes: 2}, left: [], waiting: [], bytes: 10}
  writeFileSync(folder + '/report.json', JSON.stringify(report))
  const {run} = beforeDoors(folder)['storage.before']
  const person = standing => ({kind: 'person', id: 'p', origin: 'none', account: {id: 'a', standing}})
  const told = {at: AT, counts: {notes: 2}, left: [], waiting: [], bytes: 10}

  assert.deepEqual(await run({channel: {via: 'app'}, requester: person('owner'), input: {}}), {...told, folder})
  assert.deepEqual(await run({channel: {via: 'portal'}, requester: person('owner'), input: {}}), {
    ...told,
    folder: null
  })
  const connection = {...person('owner'), origin: {connection: 'c'}}
  for (const requester of [person('member'), connection, {...person('owner'), kind: 'connection'}])
    await assert.rejects(run({channel: {via: 'app'}, requester, input: {}}), {code: 'not_found', status: 404})
  assert.equal(
    await beforeDoors(null)['storage.before'].run({channel: {via: 'app'}, requester: person('owner'), input: {}}),
    null
  )
})
