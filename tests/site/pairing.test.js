// One code, typed once: the computer shows it, and the signed-in portal signs that computer in and pairs the
// browser with it. The hub, the portal and the browser's part are the real ones, joined in this process. Every
// account and code is made up, and a failure prints no code.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {EncryptJWT} from 'jose'
import {tasks} from '../../site/lib/tasks.js'
import {CloudTasks, site} from '../../hub/cloud.js'
import {Hub, Problem} from '../../hub/core.js'
import {appInvitation, pairingSecrets} from '../../hub/pairing-code.js'
import {random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

globalThis.location = {origin: site}
const {accountKey, joinComputer, linkPool, pairingCode} = await import('../../site/public/workspace-pools.js')

const AT = 1_800_000_000_000
const sha = value => createHash('sha256').update(value).digest('hex')
const dead = /^That code didn't work\. It may have expired\./
const status = wanted => error => error.status === wanted

test('the hub and the portal read one code as the same pin, secret and challenge', async () => {
  const code = '0123-4567-89AB-CDEF-GHJK-MNPQ'
  const hub = pairingSecrets(code)
  const portal = await pairingCode(code)
  assert.equal(portal.pin, hub.pin)
  assert.equal(portal.code, hub.code)
  assert.equal(portal.challenge, sha(hub.verifier))
  assert.match(hub.verifier, /^[\w-]{43}$/)
  assert.equal(new Set([hub.pin, hub.code, hub.verifier]).size, 3)
  // A letter read for a digit is the digit.
  assert.deepEqual(await pairingCode('oi23 4567 89ab cdef ghjk mnpq'), portal)
  assert.deepEqual(await pairingCode('Ol23-4567-89AB-CDEF-GHJK-MNPQ'), portal)
  const shown = appInvitation()
  assert.equal((await pairingCode(shown.shortCode)).challenge, sha(shown.verifier))
})

test('a claimed computer is linked once its invitation is there', async () => {
  const target = {pin: 'p', code: 'c', challenge: 'h'}
  let tries = 0,
    waits = 0
  const linked = await joinComputer(target, {
    claim: async challenge => ({ok: challenge === 'h'}),
    link: async invited => {
      assert.deepEqual(invited, {pin: 'p', code: 'c'})
      if (++tries < 3) throw Object.assign(Error('not yet'), {status: 403})
      return 'linked'
    },
    wait: async () => void waits++
  })
  assert.deepEqual([linked, tries, waits], ['linked', 3, 2])
})

test('a code that nothing claimed, and a computer that never answers, give the one sentence', async () => {
  const refused = async () => {
    throw Object.assign(Error('refused'), {status: 403})
  }
  const gone = async () => {
    throw Object.assign(Error('gone'), {status: 409})
  }
  await assert.rejects(joinComputer({challenge: 'h'}, {claim: gone, link: refused, wait: assert.fail}), {message: dead})
  await assert.rejects(joinComputer({}, {claim: assert.fail, link: refused, wait: assert.fail}), {message: dead})
  let time = 0
  await assert.rejects(
    joinComputer(
      {challenge: 'h'},
      {claim: async () => ({ok: true}), link: refused, now: () => time, wait: async ms => void (time += ms)}
    ),
    {message: dead}
  )
  assert.equal(time, 20000)
  // Any other answer of the claim stops before a link is tried.
  await assert.rejects(joinComputer({challenge: 'h'}, {claim: refused, link: assert.fail}), status(403))
})

// The portal of the repository over a folder of its own, a hub that reaches it as the app does, and a browser with
// the session of one made-up account.
async function world(t) {
  t.mock.timers.enable({apis: ['Date'], now: AT})
  const secret = Buffer.alloc(32, 7).toString('base64url')
  const inbox = tasks({
    clientId: '1-made-up.apps.googleusercontent.com',
    secret,
    origin: site,
    dir: tempFolder(t),
    receiveMs: 200,
    sendMs: 3000
  })
  async function request(body, headers = {}, signal) {
    const closing = new Set()
    const res = {
      statusCode: 0,
      destroyed: false,
      writableEnded: false,
      setHeader() {},
      end(data) {
        this.writableEnded = true
        this.data = data
      },
      once: (event, fn) => event === 'close' && closing.add(fn),
      off: (event, fn) => closing.delete(fn)
    }
    const close = () => {
      for (const fn of [...closing]) fn()
    }
    signal?.addEventListener('abort', close)
    const host = new URL(site).host
    await inbox(
      {
        method: 'POST',
        body: JSON.parse(JSON.stringify(body)),
        headers: {host, 'content-type': 'application/json', ...headers},
        clientAddress: 'here'
      },
      res
    )
    signal?.removeEventListener('abort', close)
    return {status: res.statusCode, body: JSON.parse(res.data)}
  }
  const now = AT / 1000,
    binding = 'b'.repeat(43)
  const cookie = await new EncryptJWT({sub: 'person-1', binding})
    .setProtectedHeader({alg: 'dir', enc: 'A256GCM'})
    .setIssuer(site)
    .setAudience('__Host-luma')
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .encrypt(Buffer.from(secret, 'base64url'))
  const signedIn = {origin: site, 'x-luma-binding': binding, cookie: '__Host-luma=' + cookie}
  const browser = async payload => {
    const answer = await request(payload, signedIn)
    if (answer.status !== 200) throw Object.assign(Error('Portal refused.'), {status: answer.status})
    return answer.body
  }
  const hub = new Hub(tempFolder(t), {hostPlatform: 'macos'})
  hub.startClipboard = () => {}
  // No chat of its own, which is all a sign-in asks of the engine.
  hub.adapters = {chat: {localChats: () => []}}
  // What a page asks for at its first state, which the app's own services answer.
  hub.pool = {state: () => ({coordinatorId: 'mac'})}
  const sent = []
  const services = {assistance: {status: () => ({})}}
  const cloud = new CloudTasks(hub, services, async (payload, {signal} = {}) => {
    sent.push(payload.op)
    const answer = await request(payload, {}, signal)
    if (answer.status !== 200) throw Object.assign(new Problem(503, 'Portal refused.'), {relayStatus: answer.status})
    return answer.body
  })
  t.after(() => cloud.close())
  // The wait for the portal's answer is called by hand, so that the test can await it.
  async function start() {
    const finish = cloud.finishSignIn
    cloud.finishSignIn = async () => {}
    const shown = await cloud.startSignIn()
    cloud.finishSignIn = finish
    const entry = cloud.signIn
    return {shown, entry, finish: () => cloud.finishSignIn(entry)}
  }
  const claim = challenge => browser({op: 'claimDevice', challenge})
  return {hub, cloud, sent, browser, claim, start}
}

test('one typed code signs the computer in and pairs the browser, and works once', async t => {
  const {hub, cloud, browser, claim, start} = await world(t)
  cloud.watching = true
  const {shown, entry, finish} = await start()
  const target = await pairingCode(shown.shortCode)
  assert.equal(target.challenge, shown.challenge)
  const key = await accountKey(random(1)(32).toString('base64url'))
  const linked = await joinComputer(target, {
    claim,
    // The computer hears of the claim after the browser's first try to link.
    wait: () => finish(),
    link: invited => linkPool(key, invited, browser)
  })
  assert.equal(cloud.signedIn, true)
  assert.equal(cloud.status.paired, true)
  assert.equal(cloud.status.pairingError, undefined)
  assert.equal(hub.data.devices.filter(d => d.platform === 'web' && d.accountId === 'owner').length, 1)
  assert.match(linked.pool.id, /./)
  assert.ok(entry.invitation.expires <= AT + 300000)
  await assert.rejects(claim(target.challenge), status(409))
  await assert.rejects(linkPool(key, {pin: target.pin, code: target.code}, browser))
  assert.equal(hub.data.devices.filter(d => d.platform === 'web').length, 1)
})

test('the invitation ends when the code does, not five minutes after the sign-in', async t => {
  const {hub, claim, start} = await world(t)
  const {shown, entry, finish} = await start()
  entry.invitation.expires = AT + 60000
  await claim(shown.challenge)
  await finish()
  assert.equal(hub.invite.expires, entry.invitation.expires)
})

test('a cancelled code is never claimed by the computer', async t => {
  const {hub, cloud, sent, claim, start} = await world(t)
  const {shown, finish} = await start()
  cloud.cancelPairing()
  await claim(shown.challenge)
  await finish()
  assert.equal(sent.includes('finishDevice'), false)
  assert.equal(cloud.signedIn, false)
  assert.equal(hub.invite, null)
})

test('a cancel while the invitation is on its way leaves no invitation, and the sign-in stands', async t => {
  const {hub, cloud, claim, start} = await world(t)
  const {shown, finish} = await start()
  await claim(shown.challenge)
  const send = cloud.send
  cloud.send = async (payload, options) => {
    const answer = await send(payload, options)
    if (payload.op === 'createWorkspace') cloud.cancelPairing()
    return answer
  }
  await finish()
  assert.equal(cloud.signedIn, true)
  assert.equal(hub.invite, null)
  assert.equal(cloud.status.pairingError, undefined)
})

test('a failed invitation never undoes the sign-in, and a refresh makes none', async t => {
  const {hub, cloud, claim, start} = await world(t)
  const {shown, finish} = await start()
  await claim(shown.challenge)
  const send = cloud.send
  cloud.send = async (payload, options) => {
    if (payload.op === 'createWorkspace') throw new Problem(503, 'Portal refused.')
    return send(payload, options)
  }
  await finish()
  assert.equal(cloud.signedIn, true)
  assert.equal(cloud.signIn, null)
  assert.equal(cloud.status.signInError, undefined)
  assert.match(cloud.status.pairingError, /pairing could not start/)
  assert.equal(hub.invite, null)
  const refresh = await start()
  assert.equal(refresh.shown.shortCode, undefined)
  assert.equal(refresh.entry.invitation, undefined)
})
