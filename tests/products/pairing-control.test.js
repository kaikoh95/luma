// @ts-check
// Full control belongs to each of the owner's own pairings, on a Mac with a made-up screen helper.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {Hub} from '../../hub/core.js'
import {LinkedScreen} from '../../hub/screen-link.js'
import {inventoryOwner} from '../../hub/session-inventory.js'
import {tempFolder} from '../support/temp.js'

function mac(/** @type {import('node:test').TestContext} */ t) {
  const folder = tempFolder(t)
  const adapter = Object.assign(async () => ({ok: true}), {
    begin: async () => ({ok: true}),
    checkAccess: async () => true,
    end() {}
  })
  const start = () => {
    const hub = /** @type {any} */ (new Hub(folder, {hostPlatform: 'macos'}))
    const assist = (hub.assistance = new Assistance(hub, adapter))
    Object.assign(assist, {trustEligible: () => true})
    return {hub, assist}
  }
  const world = start()
  /** A browser pairs with a code of the Mac, or with one that a paired browser made in the portal. */
  const pair = ({account = 'owner', issuer = ''} = {}) => {
    const invite = world.hub.createInvite(account)
    Object.assign(invite, {browser: true, ...(issuer ? {issuer} : {})})
    const {deviceId} = world.hub.pair({name: 'Web', platform: 'web', capabilities: [], code: invite.code}, true)
    return /** @type {any} */ (world.hub.data.devices.find((/** @type {any} */ d) => d.id === deviceId))
  }
  // The request of a trusted device goes through: no press on the Mac, only its indicator.
  const connects = async (/** @type {string} */ self) => {
    await world.assist.handle(self, {op: 'request', target: 'mac', trustedOnly: true})
    await world.assist.confirmIndicator(world.assist.session.id)
    assert.equal(world.assist.session.active, true)
  }
  const restart = () => Object.assign(world, start())
  return Object.assign(world, {pair, connects, restart})
}

test('each own pairing has full control, old or new, and a stopped one stays stopped', async t => {
  const world = mac(t)
  const old = world.pair()
  // As a pairing from before this version stands: no grant, and requests off.
  world.hub.data.assistAccounts = []
  delete world.hub.data.controlRule
  world.hub.save()
  world.restart()
  await world.connects(old.id)
  // Luma's own work on the screen for the owner's tasks comes with the pairing, and this Mac's owner needs no switch.
  assert.equal(world.assist.session.agent, true)
  assert.ok(world.assist.accounts().includes('owner'))
  world.assist.stop()

  const portal = world.pair({issuer: old.id})
  assert.equal(world.assist.trusted(portal.id), true)
  // A code of a browser whose workspace was never proved gives a stopped pairing.
  world.hub.data.cloud = {unverifiedChatLinks: [old.id]}
  assert.equal(world.assist.trusted(world.pair({issuer: old.id}).id), false)
  delete world.hub.data.cloud

  const other = world.pair()
  await world.assist.handle(other.id, {op: 'untrust', deviceId: old.id})
  assert.equal(world.assist.session, null)
  world.restart()
  assert.equal(world.assist.trusted(old.id), false)
  await assert.rejects(world.connects(old.id), {status: 403})
  // Nor by a code that it made itself.
  assert.equal(world.assist.trusted(world.pair({issuer: old.id}).id), false)

  // Given back at this Mac's own panel.
  world.assist.setTrust({deviceId: old.id, enabled: true, requestId: undefined})
  assert.equal(world.assist.trusted(old.id), true)
  await world.connects(old.id)
  world.hub.unpair(old.id)
  assert.equal(world.assist.session, null)
})

test('a member, a guest and another account have none, and a grant taken back in 1.0.2 stays taken', async t => {
  const world = mac(t)
  world.hub.data.accounts.push({id: 'member-1', role: 'member', name: 'M'}, {id: 'guest-1', role: 'guest', name: 'G'})
  world.hub.data.assistAccounts.push('member-1', 'guest-1')
  for (const account of ['member-1', 'guest-1']) {
    const other = world.pair({account})
    assert.equal(world.assist.trusted(other.id), false)
    await assert.rejects(world.assist.handle(other.id, {op: 'request', target: 'mac', trustedOnly: true}), {
      status: 403
    })
  }
  const [taken, kept] = [world.pair(), world.pair()]
  delete world.hub.data.controlRule
  // 1.0.2 turned the owner's screen access on with each grant.
  world.hub.data.assistAccounts.push('owner')
  world.hub.data.controlNotices = [{id: taken.id, name: 'Web', at: '2030-01-01T00:00:00.000Z'}]
  world.hub.save()
  world.restart()
  assert.deepEqual([world.assist.trusted(taken.id), world.assist.trusted(kept.id)], [false, true])
})

test("the owner's own coordinator has screen and terminals once it is linked here as own, until stopped", () => {
  const data = /** @type {any} */ ({})
  const hub = {data, hostPlatform: 'macos', terminal: {}}
  const link = new LinkedScreen(/** @type {any} */ ({hub}), /** @type {any} */ ({info: {id: 'peer'}}))
  let own = false
  Object.assign(link, {isOwnerLink: () => own})
  assert.deepEqual([link.enabled, link.terminal.enabled], [false, false])
  own = true
  // What the other computer says of itself opens nothing: only this Mac's own yes for that link does.
  assert.deepEqual([link.enabled, link.terminal.enabled], [false, false])
  // Requests that are on, as for anybody's computer, give no terminals either.
  data.screenLink = 'peer'
  assert.deepEqual([link.enabled, link.terminal.enabled], [true, false])
  data.ownLink = 'peer'
  assert.deepEqual([link.enabled, link.terminal.enabled], [true, true])
  data.screenLinkStopped = 'peer'
  assert.equal(link.terminal.enabled, false)
})

test('a stopped pairing reaches no terminal', t => {
  const world = mac(t)
  const device = world.pair()
  Object.assign(device, {cloudPin: 'pin'})
  assert.equal(inventoryOwner(world.hub, device.id), true)
  world.assist.revoke(device)
  assert.equal(inventoryOwner(world.hub, device.id), false)
})
