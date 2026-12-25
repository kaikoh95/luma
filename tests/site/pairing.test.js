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
import {LinkedMac} from '../../hub/linked.js'
import {deadCode, Pairing} from '../../hub/pairing.js'
import {appInvitation, pairingSecrets} from '../../hub/pairing-code.js'
import {random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

globalThis.location = {origin: site}
// What one browser keeps: its own keys.
const kept = new Map()
globalThis.localStorage = {
  getItem: name => kept.get(name) ?? null,
  setItem: (name, value) => void kept.set(name, value),
  removeItem: name => void kept.delete(name)
}
const {accountKey, joinComputer, linkPool, openPools, pairingCode} = await import(
  '../../site/public/workspace-pools.js'
)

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
  async function signedIn(person, session) {
    const now = Date.now() / 1000,
      binding = session.repeat(43)
    const cookie = await new EncryptJWT({sub: person, binding, email: person + '@example.com'})
      .setProtectedHeader({alg: 'dir', enc: 'A256GCM'})
      .setIssuer(site)
      .setAudience('__Host-luma')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .encrypt(Buffer.from(secret, 'base64url'))
    const headers = {origin: site, 'x-luma-binding': binding, cookie: '__Host-luma=' + cookie}
    return async payload => {
      const answer = await request(payload, headers)
      if (answer.status !== 200)
        throw Object.assign(Error('Portal refused.'), {status: answer.status, code: answer.body.code})
      return answer.body
    }
  }
  const browser = await signedIn('person-1', 'b')
  const sent = []
  const send = async (payload, {signal} = {}) => {
    sent.push(payload.op)
    const answer = await request(payload, {}, signal)
    if (answer.status !== 200)
      throw Object.assign(new Problem(503, 'Portal refused.'), {
        relayStatus: answer.status,
        portalCode: answer.body.code
      })
    return answer.body
  }
  // A Mac as the app makes it. The waits for the portal are run by hand, with step().
  function mac(name) {
    const hub = new Hub(tempFolder(t), {hostPlatform: 'macos'})
    hub.startClipboard = () => {}
    // No chat of its own, which is all a sign-in asks of the engine.
    hub.adapters = {chat: {localChats: () => []}}
    // What a page asks for at its first state, which the app's own services answer.
    hub.pool = {state: () => ({coordinatorId: 'mac'})}
    const cloud = new CloudTasks(hub, {assistance: {status: () => ({})}}, send)
    const linked = new LinkedMac(tempFolder(t), hub, send)
    const waits = []
    cloud.own = new Pairing(hub, cloud, {linked, later: run => waits.push(run), name: () => name})
    cloud.watching = true
    t.after(() => cloud.close())
    return {hub, cloud, linked, own: cloud.own, step: async () => waits.shift()?.()}
  }
  const {hub, cloud} = mac('Studio')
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
  return {hub, cloud, sent, browser, claim, start, mac, signedIn, request, inbox}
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

// The browser's part of a pairing that a Mac made the invitation for.
const link = async (key, code, browser) => {
  const {pin, code: secret} = await pairingCode(code)
  return linkPool(key, {pin, code: secret}, browser, {privateLink: true})
}
const until = async ready => {
  for (let n = 0; !ready(); n++) {
    assert.ok(n < 400, 'it never happened')
    await new Promise(resolve => setImmediate(resolve))
  }
}

test('the portal shows a code, a fresh Mac types it: asked once, registered, paired, and the code is used up', async t => {
  const {mac, browser, signedIn, sent} = await world(t)
  const air = mac('Air')
  const shown = appInvitation()
  const {challenge} = await pairingCode(shown.shortCode)
  await browser({op: 'offerPair', challenge})
  assert.deepEqual(await air.own.type(shown.shortCode), {confirm: {email: 'person-1@example.com'}})
  assert.deepEqual(sent, ['lookPair'])
  assert.equal(air.hub.data.cloud, undefined)
  await air.own.confirm()
  assert.equal(air.cloud.signedIn, true)
  assert.equal(air.hub.data.cloud.email, 'person-1@example.com')
  assert.deepEqual(await browser({op: 'waitPair', verifier: shown.verifier}), {
    done: true,
    peer: 'mac',
    peerName: 'Air'
  })
  const key = await accountKey(random(2)(32).toString('base64url'))
  const {pool} = await link(key, shown.shortCode, browser)
  assert.equal(air.hub.data.devices.length, 1)
  assert.equal(air.own.status.open.state, 'done')
  await assert.rejects(browser({op: 'lookPair', challenge}), status(403))
  // Another browser of the same account has the sign-in alone, and cannot open the link.
  const {pools} = await (await signedIn('person-1', 'c'))({op: 'pools'})
  kept.clear()
  const [seen] = await openPools(key, pools)
  assert.equal(seen.locked, true)
  assert.equal(seen.computer, air.hub.data.cloud.machineId)
  assert.equal(pool.computer, undefined)
})

test('a Mac shows a code and the browser takes it, also a Mac from before the update', async t => {
  const {mac, browser, claim, start, hub, cloud} = await world(t)
  const air = mac('Air')
  const {code} = await air.own.show()
  const target = await pairingCode(code)
  assert.equal((await browser({op: 'takePair', challenge: target.challenge})).ok, true)
  await air.step()
  assert.equal(air.cloud.signedIn, true)
  assert.equal(air.hub.invite.browser, true)
  // The old way of a Mac, taken by the new page.
  const {shown, finish} = await start()
  assert.equal((await browser({op: 'takePair', challenge: shown.challenge})).ok, true)
  await assert.rejects(claim(shown.challenge), status(409))
  await finish()
  assert.equal(cloud.signedIn, true)
  assert.equal(hub.invite.browser, true)
})

test('two Macs: the one with pairings is the main one, and only the other one can take its invitation', async t => {
  const {mac, browser, request} = await world(t)
  const studio = mac('Studio'),
    mini = mac('Mini')
  const first = await studio.own.show()
  const target = await pairingCode(first.code)
  await browser({op: 'takePair', challenge: target.challenge})
  await studio.step()
  await linkPool(await accountKey(random(3)(32).toString('base64url')), target, browser)
  assert.equal(studio.hub.data.devices.length, 1)
  // The fresh Mac shows, the signed-in one types: the one with pairings stays the main one.
  const {code} = await mini.own.show()
  await studio.own.type(code)
  assert.equal(studio.hub.invite.browser, false)
  const pin = studio.hub.invite.cloudPin,
    raw = pairingSecrets(code).pin
  assert.equal(pin, raw)
  const box = 'a'.repeat(64)
  assert.equal((await request({op: 'send', pin: raw, box})).status, 403)
  assert.equal((await request({op: 'joinMac', key: studio.hub.data.cloud.key, pin: raw, box})).status, 403)
  await mini.step()
  await until(() => mini.own.status.open?.state === 'done')
  assert.equal(mini.linked.link.connected, true)
  assert.deepEqual(
    studio.hub.data.devices.map(d => d.platform),
    ['web', 'macos']
  )
})

test('another account’s code is refused like a wrong one, and a forged proof is refused', async t => {
  const {mac, browser, signedIn, request} = await world(t)
  const studio = mac('Studio')
  const first = await studio.own.show()
  await browser({op: 'takePair', challenge: (await pairingCode(first.code)).challenge})
  await studio.step()
  const other = await signedIn('person-2', 'd')
  const theirs = appInvitation()
  await other({op: 'offerPair', challenge: (await pairingCode(theirs.shortCode)).challenge})
  await assert.rejects(studio.own.type(theirs.shortCode), {message: deadCode})
  await assert.rejects(studio.own.type(appInvitation().shortCode), {message: deadCode})
  const [payload] = studio.hub.data.cloud.proof.split('.')
  const forged = payload + '.' + '0'.repeat(64)
  const answer = await request({
    op: 'offerPair',
    challenge: '1'.repeat(64),
    label: 'macos',
    paired: false,
    key: studio.hub.data.cloud.key,
    proof: forged
  })
  assert.equal(answer.status, 403)
})

test('a code that ran out, was cancelled or was shown to somebody else leaves no invitation', async t => {
  const {mac, browser} = await world(t)
  const air = mac('Air')
  const late = await air.own.show()
  t.mock.timers.setTime(AT + 300001)
  await assert.rejects(browser({op: 'takePair', challenge: (await pairingCode(late.code)).challenge}))
  t.mock.timers.setTime(AT)
  const gone = await air.own.show()
  air.cloud.cancelPairing()
  await new Promise(resolve => setImmediate(resolve))
  await assert.rejects(browser({op: 'takePair', challenge: (await pairingCode(gone.code)).challenge}), status(403))
  air.hub.assistance = {othersWatching: () => true, driving: () => []}
  await assert.rejects(air.own.show(), status(409))
  await assert.rejects(air.own.type(gone.code), status(409))
  assert.equal(air.hub.invite, null)
  const tries = async () => {
    for (let n = 0; n < 20; n++)
      await browser({op: 'lookPair', challenge: '2'.repeat(64)}).catch(e => e.status === 429 && Promise.reject(e))
  }
  await assert.rejects(tries(), status(429))
})

test('a device that drives the screen counts as issuer of an open code, and a lost one drops it', async t => {
  const {mac} = await world(t)
  const air = mac('Air')
  await air.own.show()
  air.cloud.addIssuers(['linked:main'])
  assert.deepEqual(air.own.open.invitation.issuers, ['linked:main'])
  air.cloud.dropIssuer('linked:main')
  assert.equal(air.own.open, null)
})

test('near: only the same account, never what is paired, gone when silent, and not now stays quiet', async t => {
  const {mac, browser, signedIn} = await world(t)
  const air = mac('Air')
  const {code} = await air.own.show()
  await browser({op: 'takePair', challenge: (await pairingCode(code)).challenge})
  await air.step()
  const id = 'e'.repeat(32)
  const near = (who, ids = []) => who({op: 'near', id, name: 'Safari on iPhone', ids})
  await air.own.report()
  assert.deepEqual(
    (await near(browser)).found.map(row => row.name),
    ['Air']
  )
  assert.deepEqual((await near(await signedIn('person-2', 'f'))).found, [])
  assert.deepEqual((await near(browser, [air.hub.data.cloud.machineId])).found, [])
  await near(browser)
  await air.own.report()
  assert.deepEqual(air.own.status.found, [{id, kind: 'browser', name: 'Safari on iPhone'}])
  air.own.notNow(id)
  assert.equal(air.own.status.found[0].later, true)
  // Paired, then unpaired: shown again, with its prompt.
  const paired = air.hub.data.devices[0]
  if (paired) air.hub.unpair(paired.id)
  air.hub.data.devices.push({id: 'x', accountId: 'owner', platform: 'web', browserId: id})
  air.hub.unpair('x')
  assert.equal(air.own.status.found[0].later, undefined)
  t.mock.timers.setTime(AT + 151000)
  await air.own.report()
  assert.deepEqual(air.own.found, [])
})
