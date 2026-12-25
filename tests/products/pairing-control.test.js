// @ts-check
// Full control that comes with a pairing code, on a Mac with a made-up screen helper.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {Hub} from '../../hub/core.js'
import {tempFolder} from '../support/temp.js'

function mac(/** @type {import('node:test').TestContext} */ t) {
  const hub = /** @type {any} */ (new Hub(tempFolder(t), {hostPlatform: 'macos'}))
  const adapter = Object.assign(async () => ({ok: true}), {
    begin: async () => ({ok: true}),
    checkAccess: async () => true,
    end() {}
  })
  const assist = (hub.assistance = new Assistance(hub, adapter))
  Object.assign(assist, {trustEligible: () => true})
  hub.data.accounts.push({id: 'member-1', role: 'member', name: 'Guest'})
  /** A browser pairs with a code. The Mac's tick is set as the Mac app sets it. */
  const pair = ({account = 'owner', tick = true, issuer = '', before = () => {}} = {}) => {
    const invite = hub.createInvite(account)
    Object.assign(invite, {browser: true, ...(issuer ? {issuer} : {})})
    if (tick) assist.offerControl([invite], true)
    before()
    const {deviceId} = hub.pair({name: 'Web', platform: 'web', capabilities: [], code: invite.code}, true)
    return /** @type {any} */ (hub.data.devices.find(d => d.id === deviceId))
  }
  const watch = async (/** @type {string} */ self) => {
    await assist.handle(self, {op: 'request', target: 'mac'})
    await assist.confirmIndicator(assist.session.id)
    assert.equal(assist.session.active, true)
  }
  return {hub, assist, pair, watch}
}

test('only a ticked code of this Mac, used by the owner while nobody watches, gives full control', async t => {
  const {hub, assist, pair, watch} = mac(t)
  const first = pair()
  assert.equal(first.trustedBy, 'pairing')
  assert.equal(assist.trusted(first.id), true)
  assert.equal(assist.status('mac').granted[0].name, 'Web')

  for (const options of [{tick: false}, {account: 'member-1'}, {issuer: first.id}])
    assert.equal(pair(options).screenTrusted, undefined)

  await watch(first.id)
  assert.throws(() => pair(), {status: 409})
  assert.equal(pair({tick: false}).screenTrusted, undefined)
  assist.stop()
  // Ticked before the session, used during it.
  const invite = hub.createInvite()
  invite.browser = true
  assist.offerControl([invite], true)
  await watch(first.id)
  const {deviceId} = hub.pair({name: 'Web', platform: 'web', capabilities: [], code: invite.code}, true)
  assert.equal(assist.trusted(deviceId), false)
})

test('stopping full control and unpairing remove it and end the session at once', async t => {
  const {hub, assist, pair, watch} = mac(t)
  const first = pair()
  const second = pair()
  const plain = pair({tick: false})
  await assert.rejects(assist.handle(plain.id, {op: 'untrust', deviceId: first.id}), {status: 403})

  await watch(first.id)
  await assist.handle(second.id, {op: 'untrust', deviceId: first.id})
  assert.equal(assist.session, null)
  assert.equal(assist.trusted(first.id), false)

  await watch(second.id)
  hub.unpair(second.id)
  assert.equal(assist.session, null)
  assert.equal(assist.status('mac').granted, undefined)
})
