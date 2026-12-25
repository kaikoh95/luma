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

test('a linked computer that says it is the owner opens nothing without the yes of this Mac', () => {
  assert.deepEqual(on(linkedScreen().link), [false, false])
  // 1.0.3 had the switch on for this link: it stays on. Another link's yes counts for nothing.
  assert.deepEqual(on(linkedScreen({screenLink: 'peer'}).link), [true, true])
  assert.deepEqual(on(linkedScreen({screenLink: 'another'}).link), [false, false])
})

test('linking as the own computer is the yes, and a link with somebody else as owner has none', async () => {
  for (const own of [true, false]) {
    const {hub, link} = linkedScreen({screenLink: 'old', terminalLink: 'old'})
    const mac = Object.assign(Object.create(LinkedMac.prototype), {
      hub: {...hub, catalog: {}, device: () => ({}), assistance: {link}},
      link: {info: {id: 'peer'}, ownPaired: own, pair: async () => ({id: 'peer'})},
      linkChanged() {}
    })
    await mac.handle('pair', {link: 'code', name: 'Studio'})
    assert.equal(hub.data.screenLink, own ? 'peer' : undefined)
  }
})

test('Stop control and the switch turned off end the terminals too, and both hold', () => {
  for (const stop of [
    (/** @type {LinkedScreen} */ link) => link.setTrust(false),
    (/** @type {LinkedScreen} */ link) => link.set(false)
  ]) {
    const {hub, link, stopped} = linkedScreen({screenLink: 'peer', terminalLink: 'peer'})
    Object.assign(link, {send: async () => ({})})
    stop(link)
    clearTimeout(link.timer)
    assert.equal(link.terminal.enabled, false)
    assert.equal(hub.data.terminalLink, undefined)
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
