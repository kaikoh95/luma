// @ts-check
// Unlock from a paired browser, with a made-up Mac: a scripted helper, and no screen, keyboard or process.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {inspect} from 'node:util'
import {createECDH, createHash} from 'node:crypto'
import {Assistance} from '../../hub/assist.js'
import {ScreenUnlock} from '../../hub/screen-unlock.js'
import {sealPassword} from '../../web/screen-unlock.js'
import {desktop} from '../support/desktop.js'

const marker = 'MARKER-password-9f2c'
const macPoint = 'BNRJGCfd3scQXHbPu0URFwUQfl4E0o2qmyKit6IN8vXOUMta6jSyTHozAI1NegKrG/BOygTzTTv/OOiqKpmGbCo='

function locked() {
  const world = desktop(Assistance)
  const lines = []
  /** @type {{answer: object, stopped: number}} */
  const helper = {answer: {ok: true, unlocked: false}, stopped: 0}
  const launch = () => {
    /** @type {object[]} */
    const replies = [{key: macPoint}]
    return {
      read: async () => replies.shift(),
      write: line => {
        lines.push(line)
        replies.push(helper.answer)
      },
      kill: () => helper.stopped++
    }
  }
  world.assist.unlocker = new ScreenUnlock(launch, {now: world.time.now, after: (ms, run) => world.time.every(ms, run)})
  const ask = (self, data) => world.assist.handle(self, {target: 'mac', ...data})
  world.assist.observeDesktop('locked')
  return Object.assign(world, {
    launch,
    lines,
    helper,
    ask,
    async unlock(self = 'web-1') {
      const started = await ask(self, {op: 'unlockStart'})
      const sealed = await sealPassword(marker, {id: started.id, device: self, key: started.key})
      return ask(self, {op: 'unlock', id: started.id, ...sealed})
    }
  })
}

test('only a device with full control of the owner may unlock, and the password stands nowhere', async () => {
  const world = locked()
  const [first, second] = world.hub.data.devices
  delete second.screenTrusted
  // A pairing of a member or a guest, even one that carries a grant.
  world.hub.data.accounts.push({id: 'member-1', role: 'member'})
  world.hub.data.assistAccounts.push('member-1')
  world.hub.data.devices.push({...first, id: 'web-3', accountId: 'member-1'})
  const said = []
  // This Mac itself stands for its tasks, chats and connected programs. A linked computer is no device of a person.
  const linked = {...first, id: 'mac-2', platform: 'macos'}
  world.hub.data.devices.push(linked)
  world.assist.relay.hosts.set('mac-2', {device: linked, at: world.time.now()})
  for (const self of ['web-2', 'web-3', 'mac', 'mac-2', 'linked:other'])
    for (const op of ['unlockStart', 'unlock'])
      await assert.rejects(
        world.ask(self, {op}),
        (/** @type {any} */ error) => (said.push(inspect(error)), error.status === 403)
      )
  world.assist.relay.hosts.clear()
  assert.equal(world.lines.length, 0)
  assert.equal(world.assist.status('web-1').targets[0].unlock, true)
  assert.equal(world.assist.status('web-2').targets[0].unlock, undefined)

  // Another device cannot send into the attempt of the trusted one.
  const started = await world.ask('web-1', {op: 'unlockStart'})
  await assert.rejects(world.ask('web-2', {op: 'unlock', id: started.id}), {status: 403})
  assert.deepEqual(await world.unlock(), {ok: true, unlocked: false})
  world.helper.answer = {ok: false, code: marker}
  await assert.rejects(world.unlock(), (/** @type {any} */ error) => (said.push(inspect(error)), error.status === 409))
  const seen = [said, world.lines, world.hub.data, world.assist.status('web-1'), world.assist.status('mac')]
  assert.ok(!JSON.stringify(seen).includes(marker))
})

test('three wrong passwords make the device wait, and after an unlock the request needs no press', async () => {
  const world = locked()
  await world.unlock()
  await world.unlock()
  assert.deepEqual(await world.unlock(), {ok: true, unlocked: false, wait: 10})
  await assert.rejects(world.unlock(), {status: 429, message: 'Try again in 10 minutes.'})
  await world.time.advance(10 * 60_000)

  // An attempt that nobody finishes ends by itself.
  const late = await world.ask('web-1', {op: 'unlockStart'})
  const stopped = world.helper.stopped
  await world.time.advance(60_000)
  assert.equal(world.helper.stopped, stopped + 1)
  await assert.rejects(world.ask('web-1', {op: 'unlock', id: late.id}), {status: 409})

  world.helper.answer = {ok: true, unlocked: true}
  assert.deepEqual(await world.unlock(), {ok: true, unlocked: true})
  world.assist.observeDesktop('ready')
  await world.ask('web-1', {op: 'request', trustedOnly: true})
  await world.assist.confirmIndicator(world.assist.session.id)
  assert.equal(world.assist.session.active, true)
})

test('an own pairing gets full control with the Mac password, and shares the limits of the unlock', async () => {
  const world = locked()
  const [first, second] = world.hub.data.devices
  delete second.screenTrusted
  world.hub.data.accounts.push({id: 'member-1', role: 'member'}, {id: 'guest-1', role: 'guest'})
  world.hub.data.assistAccounts.push('member-1', 'guest-1')
  world.hub.data.devices.push(
    {...second, id: 'web-3', accountId: 'member-1'},
    {...second, id: 'web-4', accountId: 'guest-1'}
  )
  // A trusted device has nothing to get, and a member or a guest may not ask.
  for (const self of [first.id, 'web-3', 'web-4', 'mac'])
    await assert.rejects(world.ask(self, {op: 'grantStart'}), {status: 403})
  assert.equal(world.assist.status('web-2').targets[0].grant, 'locked')

  const attempt = async () => {
    const started = await world.ask('web-2', {op: 'grantStart'})
    const sealed = await sealPassword(marker, {id: started.id, device: 'web-2', key: started.key})
    return world.ask('web-2', {op: 'grant', id: started.id, ...sealed})
  }
  world.helper.answer = {ok: true, verified: false}
  assert.deepEqual(await attempt(), {ok: true, unlocked: false, granted: false})
  await attempt()
  assert.equal((await attempt()).wait, 10)
  await assert.rejects(world.ask('web-2', {op: 'grantStart'}), {status: 429})
  // The three tries count for the Mac too: three more of another device close it for everyone.
  world.helper.answer = {ok: true, unlocked: false}
  for (let i = 0; i < 3; i++) await world.unlock()
  delete first.screenTrusted
  await assert.rejects(world.ask('web-1', {op: 'grantStart'}), {status: 429})
  assert.equal(second.screenTrusted, undefined)

  await world.time.advance(10 * 60_000)
  world.helper.answer = {ok: true, verified: true, unlocked: true}
  assert.deepEqual(await attempt(), {ok: true, unlocked: true, granted: true})
  assert.equal(world.assist.trusted('web-2'), true)
  assert.ok(!JSON.stringify([world.lines, world.hub.data]).includes(marker))
})

test('an attempt that nobody sends blocks nobody for long, and starts are limited', async () => {
  const world = locked()
  delete world.hub.data.devices[1].screenTrusted
  await world.ask('web-2', {op: 'grantStart'})
  await assert.rejects(world.ask('web-1', {op: 'unlockStart'}), {status: 409})
  await world.time.advance(10_000)
  await world.ask('web-1', {op: 'unlockStart'})
  await world.time.advance(10_000)
  for (let i = 0; i < 5; i++) {
    await world.ask('web-2', {op: 'grantStart'})
    await world.time.advance(10_000)
  }
  await assert.rejects(world.ask('web-2', {op: 'grantStart'}), {status: 429})
  await world.ask('web-1', {op: 'unlockStart'})
})

test('stopping full control or unpairing ends an attempt and its helper, and only a browser may try', async () => {
  const world = locked()
  const [first] = world.hub.data.devices
  world.hub.data.devices.push({...first, id: 'mac-2', platform: 'macos'})
  for (const op of ['unlockStart', 'grantStart']) await assert.rejects(world.ask('mac-2', {op}), {status: 403})

  for (const stop of [
    () => world.ask('web-2', {op: 'untrust', deviceId: 'web-1'}),
    () => world.assist.unpaired('web-1')
  ]) {
    first.screenTrusted = true
    const started = await world.ask('web-1', {op: 'unlockStart'})
    const stopped = world.helper.stopped
    await stop()
    assert.equal(world.helper.stopped, stopped + 1)
    await assert.rejects(world.ask('web-1', {op: 'unlock', id: started.id}), {status: first.screenTrusted ? 409 : 403})
  }
})

test('failed tries still count after a restart, saved as device and time alone', async () => {
  const world = locked()
  const restart = () => {
    const adapter = Object.assign(world.assist.adapter, {unlock: world.launch})
    world.assist = new Assistance(world.hub, adapter, world.time.now)
    world.assist.trustEligible = () => true
    world.assist.observeDesktop('locked')
  }
  restart()
  for (let i = 0; i < 3; i++) await world.unlock()
  assert.deepEqual(Object.keys(world.hub.data.unlockFailures[0]), ['device', 'at'])
  restart()
  await assert.rejects(world.unlock(), {status: 429})
})

// mac/Tests/UnlockTests.swift opens the same box with the private half of macPoint.
test('the browser seals as the helper of the Mac opens', async () => {
  const curve = {name: 'ECDH', namedCurve: 'P-256'}
  const half = createECDH('prime256v1')
  half.setPrivateKey(createHash('sha256').update('luma unlock vector: page').digest())
  const point = half.getPublicKey()
  const open = {
    kty: 'EC',
    crv: 'P-256',
    x: point.subarray(1, 33).toString('base64url'),
    y: point.subarray(33).toString('base64url')
  }
  const pair = {
    privateKey: await crypto.subtle.importKey(
      'jwk',
      {...open, d: half.getPrivateKey().toString('base64url')},
      curve,
      false,
      ['deriveBits']
    ),
    publicKey: await crypto.subtle.importKey('jwk', open, curve, true, [])
  }
  const iv = Uint8Array.from({length: 12}, (_, i) => i)
  const sealed = await sealPassword('Sample-unlock 1é', {id: 'attempt-1', device: 'web-1', key: macPoint}, {pair, iv})
  assert.deepEqual(sealed, {
    key: point.toString('base64'),
    iv: 'AAECAwQFBgcICQoL',
    box: 'Ic9alO1EtJK/pabQkgSuW/+5vB98pO8UEUSU1a6PCP5J'
  })
})
