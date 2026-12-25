// @ts-check
// Where full control of the owner's pairings must end, on a Mac with a made-up screen helper.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {CloudTasks} from '../../hub/cloud.js'
import {Hub} from '../../hub/core.js'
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
  const pair = ({account = 'owner', issuer = '', pin = ''} = {}) => {
    const invite = world.hub.createInvite(account)
    Object.assign(invite, {browser: true, ...(issuer ? {issuer} : {}), ...(pin ? {cloudPin: pin} : {})})
    const {deviceId} = world.hub.pair({name: 'Web', platform: 'web', capabilities: [], code: invite.code}, true)
    return /** @type {any} */ (world.hub.data.devices.find((/** @type {any} */ d) => d.id === deviceId))
  }
  return Object.assign(world, {pair, restart: () => Object.assign(world, start())})
}

test('a web link counts only with a verified workspace, and only while the account is the owner', t => {
  const world = mac(t)
  const link = world.pair({pin: 'a'.repeat(64)})
  const cloud = /** @type {any} */ (new CloudTasks(world.hub, {}, async () => ({})))
  Object.defineProperty(cloud, 'active', {value: true})
  cloud.workspace.bound = () => true
  Object.assign(world.assist, {trustEligible: (/** @type {any} */ d) => cloud.ownPairing(d)})
  world.hub.data.cloud = {unverifiedChatLinks: [link.id]}
  assert.equal(world.assist.trusted(link.id), false)
  world.hub.data.cloud = {}
  assert.equal(world.assist.trusted(link.id), true)
  world.hub.data.accounts[0].role = 'member'
  assert.equal(world.assist.trusted(link.id), false)
})

test('no own code is made or used while somebody else watches', async t => {
  const world = mac(t)
  world.hub.data.accounts.push({id: 'member-1', role: 'member', name: 'M'})
  world.hub.data.assistAccounts.push('member-1')
  const member = world.pair({account: 'member-1'})
  const own = world.pair()
  const open = world.hub.createInvite('owner')
  await world.assist.handle(member.id, {op: 'request', target: 'mac'})
  await world.assist.handle('mac', {op: 'approve', id: world.assist.session.id})
  // The code that was open when the share began is gone, and there is no new one.
  assert.equal(world.hub.invite, null)
  assert.throws(() => world.hub.createInvite('owner'), {status: 409, message: /Somebody else is watching/})
  world.hub.invite = open
  assert.throws(() => world.hub.pair({name: 'Phone', platform: 'ios', capabilities: [], code: open.code}), {
    status: 409
  })
  world.hub.createInvite('member-1')
  world.assist.stop()

  // A share of the owner's own device does not hinder.
  await world.assist.handle(own.id, {op: 'request', target: 'mac', trustedOnly: true})
  await world.assist.confirmIndicator(world.assist.session.id)
  assert.equal(world.assist.trusted(world.pair().id), true)
})

test('a stop reaches all that the pairing paired, and no other device gives it back', async t => {
  const world = mac(t)
  const own = world.pair()
  const first = world.pair()
  const child = world.pair({issuer: first.id})
  const grandchild = world.pair({issuer: child.id})
  // The pairing between them is gone, and the chain still holds.
  world.hub.unpair(child.id)
  await world.assist.handle(own.id, {op: 'untrust', deviceId: first.id})
  world.restart()
  const trusted = () => [own, first, grandchild].map(d => world.assist.trusted(d.id))
  assert.deepEqual(trusted(), [true, false, false])
  for (const self of [own.id, 'mac'])
    await assert.rejects(world.assist.handle(self, {op: 'retrust', deviceId: first.id}), {status: 403})
  assert.deepEqual(trusted(), [true, false, false])
})

test('a stopped browser is not the owner to a linked Mac', async t => {
  const world = mac(t)
  const own = world.pair({pin: 'a'.repeat(64)})
  world.hub.workspaceOwner = () => true
  const linked = {device: {accountId: 'owner', platform: 'macos'}}
  assert.equal(world.assist.relay.ownerViewer(own.id, linked), true)
  await world.assist.handle('mac', {op: 'untrust', deviceId: own.id})
  assert.equal(world.assist.relay.ownerViewer(own.id, linked), false)
})

test('after the update the Mac is told once who has full control, and a refusal that shows is kept', async t => {
  const world = mac(t)
  const [kept, stopped] = [world.pair(), world.pair()]
  const update = () => {
    delete world.hub.data.controlRule
    delete world.hub.data.controlReview
    world.hub.save()
    world.restart()
  }
  delete world.hub.data.controlNotices
  update()
  const review = () => world.assist.status('mac').controlReview?.map((/** @type {any} */ d) => d.id)
  assert.deepEqual(review(), [kept.id, stopped.id])
  assert.equal(world.assist.status(kept.id).controlReview, undefined)
  await world.assist.handle('mac', {op: 'untrust', deviceId: stopped.id})
  assert.deepEqual(review(), [kept.id])
  await world.assist.handle('mac', {op: 'reviewed'})
  world.restart()
  assert.equal(review(), undefined)

  // 1.0.2 gave control once, and the owner's screen access has been turned off since.
  world.hub.data.controlNotices = [{id: 'gone', name: 'Web', at: '2030-01-01T00:00:00.000Z'}]
  world.hub.data.assistAccounts = []
  update()
  assert.equal(world.assist.trusted(kept.id), false)
  assert.equal(review(), undefined)
})

test('unpairing stops what that pairing paired, which stays paired, and names it first', t => {
  const world = mac(t)
  const [own, first] = [world.pair(), world.pair()]
  const child = world.pair({issuer: first.id})
  const grandchild = world.pair({issuer: child.id})
  assert.deepEqual(world.hub.unpairStops('mac').pairedBy[first.id], ['Web', 'Web'])
  assert.equal(world.hub.unpairStops(own.id).unpairStops, undefined)
  world.hub.unpair(first.id)
  world.restart()
  assert.equal(world.hub.data.devices.length, 3)
  assert.deepEqual(
    [own, child, grandchild].map(d => world.assist.trusted(d.id)),
    [true, false, false]
  )
})

test('a code made while an own device drives the screen counts as that device', async t => {
  const world = mac(t)
  const [own, driver] = [world.pair(), world.pair()]
  await world.assist.handle(driver.id, {op: 'request', target: 'mac', trustedOnly: true})
  await world.assist.confirmIndicator(world.assist.session.id)
  const made = world.pair()
  world.assist.stop()
  const after = world.pair()
  assert.deepEqual([made.issuedBy, after.issuedBy], [[driver.id], undefined])
  await world.assist.handle(own.id, {op: 'untrust', deviceId: driver.id})
  assert.deepEqual(
    [made, after].map(d => world.assist.trusted(d.id)),
    [false, true]
  )
})

test('a sign-in code that is shown is cancelled when somebody else starts to watch', async t => {
  const world = mac(t)
  world.hub.data.accounts.push({id: 'member-1', role: 'member', name: 'M'})
  world.hub.data.assistAccounts.push('member-1')
  const cloud = /** @type {any} */ (new CloudTasks(world.hub, {assistance: world.assist}, async () => ({})))
  cloud.signIn = {invitation: {}}
  const member = world.pair({account: 'member-1'})
  await world.assist.handle(member.id, {op: 'request', target: 'mac'})
  await world.assist.handle('mac', {op: 'approve', id: world.assist.session.id})
  assert.equal(cloud.signIn, null)
})

test('who watches is the owner only where that device or link has full control', t => {
  const world = mac(t)
  const link = world.pair({pin: 'a'.repeat(64)})
  Object.assign(world.assist, {trustEligible: () => false})
  assert.equal(world.assist.ownSession({sender: link.id}), false)
  // A linked computer that calls its viewer the owner, on a link that is not the owner's.
  const peer = {enabled: true, link: {info: {id: 'peer'}}, isOwnerLink: () => false}
  Object.assign(world.assist, {link: peer})
  assert.equal(world.assist.ownSession({upstream: 'peer', ownerRequest: true}), false)
  peer.isOwnerLink = () => true
  Object.assign(world.assist, {trustEligible: () => true})
  assert.equal(world.assist.ownSession({upstream: 'peer', ownerRequest: true}), true)
})

test('a pairing that was given control back pairs as any other', t => {
  const world = mac(t)
  const first = world.pair()
  const child = world.pair({issuer: first.id})
  world.assist.revoke(first)
  assert.equal(world.assist.trusted(world.pair({issuer: child.id}).id), false)
  world.assist.setTrust({deviceId: child.id, enabled: true, agent: false, requestId: undefined})
  assert.equal(world.assist.trusted(world.pair({issuer: child.id}).id), true)
})
