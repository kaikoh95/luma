// @ts-check
// What may see and use this Mac: a linked computer taken here as one's own, a proved browser, no stopped pairing.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CloudTasks} from '../../hub/cloud.js'
import {LinkedMac} from '../../hub/linked.js'
import {LinkedScreen, ScreenRelay} from '../../hub/screen-link.js'
import {directOwner} from '../../hub/paired-terminal.js'
import {inventoryOwner} from '../../hub/session-inventory.js'
import {workspaceTerminal, dropTerminals} from '../../hub/workspace-terminal.js'

/** A linked screen with no network: what it would poll and stop is left out. */
function linkedScreen(data = {}) {
  const stopped = /** @type {string[]} */ ([])
  const hub = {data: /** @type {any} */ (data), hostPlatform: 'macos', terminal: {}, save() {}}
  const service = {
    hub,
    adapter: true,
    session: null,
    stop() {},
    stopPaired: (/** @type {string} */ id) => stopped.push(id)
  }
  const link = new LinkedScreen(/** @type {any} */ (service), /** @type {any} */ ({info: {id: 'peer'}}))
  Object.assign(link, {poll() {}, isOwnerLink: () => true})
  return {hub, link, stopped}
}
const on = (/** @type {LinkedScreen} */ link) => [link.enabled, link.terminal.enabled]

test('a linked computer that says it is the owner gets terminals only where this Mac took it as its own', () => {
  assert.deepEqual(on(linkedScreen().link), [false, false])
  // 1.0.3, or a member's link, with requests on: they still ask, and nothing more comes with them.
  assert.deepEqual(on(linkedScreen({screenLink: 'peer'}).link), [true, false])
  assert.deepEqual(on(linkedScreen({screenLink: 'peer', ownLink: 'peer'}).link), [true, true])
  assert.deepEqual(on(linkedScreen({screenLink: 'peer', ownLink: 'another'}).link), [true, false])
  // A stop wins over a grant of the terminals that 1.0.3 left.
  assert.equal(linkedScreen({terminalLink: 'peer', screenLinkStopped: 'peer'}).link.terminal.enabled, false)
})

test("linking as one's own computer is the yes: unticked, or with somebody else's code, there is none", async () => {
  for (const [ownPaired, mine] of [
    [true, true],
    [true, false],
    [false, true]
  ]) {
    const {hub, link} = linkedScreen({screenLink: 'old', ownLink: 'old', terminalLink: 'old'})
    const mac = Object.assign(Object.create(LinkedMac.prototype), {
      hub: {...hub, catalog: {}, device: () => ({}), assistance: {link}},
      link: {info: {id: 'peer'}, ownPaired, pair: async () => ({id: 'peer'})},
      linkChanged() {}
    })
    await mac.handle('pair', {link: 'code', name: 'Studio', mine})
    assert.equal(hub.data.ownLink, ownPaired && mine ? 'peer' : undefined)
    assert.equal(hub.data.terminalLink === 'old' && !(ownPaired && mine), false)
  }
})

test("pairing by one code takes a computer of one's own account as one's own, never another's or a driven code", async () => {
  for (const [ownPaired, control] of [
    [true, true],
    [true, false],
    [false, true]
  ]) {
    const {hub, link} = linkedScreen()
    const mac = Object.assign(Object.create(LinkedMac.prototype), {
      hub: {...hub, catalog: {}, device: () => ({}), assistance: {link}},
      link: {info: {id: 'peer'}, ownPaired, pair: async () => ({id: 'peer'}), setHostGoals() {}},
      linkChanged() {},
      poll: async () => {}
    })
    await mac.joinByCode({pin: 'p', code: 'c'}, {relay: async () => ({}), name: 'Studio', control})
    assert.equal(hub.data.ownLink, ownPaired && control ? 'peer' : undefined)
    assert.equal(hub.data.screenLink, hub.data.ownLink)
  }
})

test('Stop control and the switch turned off end the terminals too, and both hold', () => {
  for (const stop of [
    (/** @type {LinkedScreen} */ link) => link.setTrust(false),
    (/** @type {LinkedScreen} */ link) => link.set(false)
  ]) {
    const {hub, link, stopped} = linkedScreen({screenLink: 'peer', ownLink: 'peer', terminalLink: 'peer'})
    // The other computer has not answered yet, as after a restart with it away.
    Object.assign(link, {send: async () => ({}), isOwnerLink: () => false})
    stop(link)
    Object.assign(link, {isOwnerLink: () => true})
    clearTimeout(link.timer)
    assert.equal(link.terminal.enabled, false)
    assert.equal(hub.data.terminalLink, undefined)
    assert.equal(hub.data.ownLink, undefined)
    assert.equal(hub.data.screenLinkStopped, 'peer')
    assert.deepEqual(stopped, ['linked:peer'])
  }
})

/** The portal's browser at this Mac, proved as the owner's workspace or not. */
function portal(/** @type {{stopped?: boolean, proved?: boolean}} */ {stopped = false, proved = true} = {}) {
  const device = {
    id: 'web1',
    platform: 'web',
    accountId: 'owner',
    cloudPin: 'p',
    expiresAt: '2099-01-01T00:00:00.000Z',
    screenStopped: stopped
  }
  const ran = /** @type {string[]} */ ([])
  const hub = {
    hostPlatform: 'macos',
    data: {cloud: {unverifiedChatLinks: proved ? [] : ['web1']}},
    clipOwner: () => device,
    identity: () => ({id: 'owner', role: 'owner'}),
    readTmux: async () => ({inventory: {checkedAt: '2026-12-25T00:00:00.000Z', total: 0, attached: 0, sessions: []}}),
    device: () => ({online: true, shared: false, accountId: 'owner', platform: 'macos', name: 'Mac'}),
    terminal: {
      currentRef: () => null,
      references: () => () => {},
      status: () => ({}),
      handle: async (/** @type {any} */ scope, /** @type {any} */ command) => (ran.push(command.op), {ok: true, scope})
    }
  }
  const cloud = Object.create(CloudTasks.prototype, {
    hub: {value: hub},
    active: {value: true},
    workspace: {value: {bound: () => true}}
  })
  const client = '00000000-0000-4000-8000-000000000001'
  const ask = (/** @type {object} */ data) => workspaceTerminal(cloud, 'web1', {target: 'mac', client, ...data})
  Object.assign(hub, {
    workspaceOwner: (/** @type {string} */ id) => cloud.pairingOwner(id),
    ownWeb: (/** @type {string} */ id) => cloud.engineOwner(id)
  })
  const list = () => ask({op: 'inventory', countOnly: false})
  return {hub, device, ran, ask, list}
}

test('a stopped browser attaches no terminal, and a stop closes what it had attached', async () => {
  await assert.rejects(portal({stopped: true}).list(), {status: 403})
  const world = portal()
  await world.list()
  const {scope} = /** @type {any} */ (await world.ask({op: 'terminalAttach', ref: 'r'}))
  dropTerminals(world.device)
  assert.equal(scope.cancel.signal.aborted, true)
  world.device.screenStopped = true
  await assert.rejects(world.ask({op: 'terminalInput', ref: 'r', input: {text: 'x'}}), {status: 403})
})

test('a browser whose workspace was never proved reaches no screen and no terminal, here or on a linked Mac', async () => {
  for (const proved of [true, false]) {
    const {hub} = portal({proved})
    const service = /** @type {any} */ ({hub, now: () => 0, session: null})
    const far = /** @type {any} */ ({device: {id: 'far', accountId: 'owner', platform: 'macos'}, terminalDirect: true})
    assert.equal(new ScreenRelay(service).ownerViewer('web1', far), proved)
    assert.equal(directOwner(service, 'web1', far), proved)
    assert.equal(inventoryOwner(hub, 'web1'), proved)
  }
  await assert.rejects(portal({proved: false}).list(), {status: 403})
})

test("the coordinator's word to update reaches the updater only on the owner's own Mac", async t => {
  t.mock.timers.enable({apis: ['Date'], now: 1_000_000})
  const poll = async (/** @type {any} */ mine) => {
    const taken = /** @type {any[]} */ ([])
    const sent = /** @type {any[]} */ ([])
    const mac = Object.create(LinkedMac.prototype)
    const state = {self: 'peer', account: {id: 'owner', role: 'owner'}, jobs: [], devices: [{id: 'peer', ...mine}]}
    Object.assign(mac, {
      hub: {pool: {readings: new Map([['mac', {at: 1_000_000, metrics: {cores: 8}}]])}},
      link: {
        connected: true,
        info: {id: 'peer'},
        call: async (/** @type {string} */ path, /** @type {any} */ data) => {
          sent.push([path, data])
          return {ok: true, update: {version: '2.0.0', stop: false}}
        }
      },
      machine: {poll: async () => {}, busy: () => false},
      attempted: new Map(),
      claims: new Set(),
      snapshot: async () => state,
      tellPortalId: async () => {},
      wake() {},
      updater: {told: () => ({version: '1.0.0'}), asked: async (/** @type {any} */ word) => taken.push(word)}
    })
    await mac.poll()
    return {taken, luma: sent[0]?.[1].luma}
  }
  const own = {platform: 'macos', shared: false, accountId: 'owner'}
  assert.deepEqual((await poll(own)).taken, [{version: '2.0.0', stop: false}])
  for (const other of [{shared: true}, {accountId: 'sam'}, {platform: 'linux'}])
    assert.deepEqual((await poll({...own, ...other})).taken, [])
  assert.deepEqual((await poll({...own, platform: 'linux'})).luma, {version: '1.0.0'})
})
