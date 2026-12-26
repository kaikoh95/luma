// The portal's part of an invitation by email: how long it waits, whose address a first message carries, and who may
// have a mail sent. Every account, address and code is made up.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {EncryptJWT} from 'jose'
import {tasks} from '../../site/lib/tasks.js'
import {tempFolder} from '../support/temp.js'

const AT = 1_800_000_000_000
const DAY = 86400000
const origin = 'https://luma.kaikoh.io'
const secret = Buffer.alloc(32, 7).toString('base64url')
const supabase = {url: 'https://made-up.supabase.co', publishableKey: 'sb_publishable_made_up_key', email: true}
const sha = value => createHash('sha256').update(value).digest('hex')
const pin = 'c'.repeat(64),
  box = 'a'.repeat(64),
  code = '0123456789ABCDEFGHJKMNPQ'
const settle = () => new Promise(done => setImmediate(done))

function world(t, {inviteKey = 'made-up-invite-key'} = {}) {
  t.mock.timers.enable({apis: ['Date'], now: AT})
  const dir = tempFolder(t)
  const open = () => tasks({secret, supabase, origin, dir, inviteKey, receiveMs: 200, sendMs: 3000})
  let inbox = open()
  async function request(body, headers = {}) {
    const res = {
      statusCode: 0,
      setHeader() {},
      end(data) {
        this.writableEnded = true
        this.data = data
      },
      once() {},
      off() {}
    }
    const host = new URL(origin).host
    await inbox({method: 'POST', body, headers: {host, 'content-type': 'application/json', ...headers}}, res)
    return {status: res.statusCode, body: JSON.parse(res.data)}
  }
  async function signedIn(n) {
    const binding = String(n).repeat(43),
      now = AT / 1000
    const cookie = await new EncryptJWT({
      sub: `supabase:made-up:${n}1111111-1111-4111-8111-111111111111`,
      provider: 'supabase',
      binding,
      email: `person-${n}@example.com`,
      name: 'Person ' + n
    })
      .setProtectedHeader({alg: 'dir', enc: 'A256GCM'})
      .setIssuer(origin)
      .setAudience('__Host-luma')
      .setIssuedAt(now)
      .setExpirationTime(now + 30 * 86400)
      .encrypt(Buffer.from(secret, 'base64url'))
    const headers = {origin, 'x-luma-binding': binding, cookie: '__Host-luma=' + cookie}
    return body => request(body, headers)
  }
  async function computer(browser, verifier) {
    const challenge = sha(verifier)
    await request({op: 'startDevice', challenge, label: 'macos'})
    assert.equal((await browser({op: 'claimDevice', challenge})).status, 200)
    const {body} = await request({op: 'finishDevice', verifier})
    return {key: body.key, proof: body.proof}
  }
  return {dir, request, signedIn, computer, restart: () => (inbox = open())}
}

test('an invitation waits seven days and through a restart, and only a session names who opens it', async t => {
  const {dir, request, signedIn, computer, restart} = world(t)
  const mac = await computer(await signedIn(1), 'v'.repeat(43))
  assert.equal((await request({op: 'createInvite', key: mac.key, pin})).status, 200)
  t.mock.timers.setTime(AT + 7 * DAY - 60000)
  restart()
  const carried = async send => {
    const sending = send({op: 'send', pin, box})
    await settle()
    const [task] = (await request({op: 'receive', key: mac.key})).body.tasks
    await request({op: 'result', key: mac.key, id: task.id, box})
    assert.equal((await sending).status, 200)
    return task
  }
  const invited = await carried(await signedIn(2))
  assert.equal(invited.email, 'person-2@example.com')
  assert.equal(invited.name, 'Person 2')
  assert.equal('email' in (await carried(body => request(body))), false)
  assert.doesNotMatch(readFileSync(join(dir, 'tasks.json'), 'utf8'), /@/)
  t.mock.timers.setTime(AT + 7 * DAY + 1)
  assert.equal((await (await signedIn(2))({op: 'send', pin, box})).status, 403)
})

test('a mail is sent only for the computer of the signed inviter', async t => {
  const {request, signedIn, computer} = world(t)
  const mine = await computer(await signedIn(1), 'v'.repeat(43))
  const theirs = await computer(await signedIn(2), 'w'.repeat(43))
  const sent = []
  t.mock.method(globalThis, 'fetch', async (url, {headers, body}) => {
    sent.push({url, key: headers.Authorization, body: JSON.parse(body)})
    return Response.json({sent: true})
  })
  const ask = {op: 'sendInvite', key: mine.key, proof: mine.proof, to: 'friend@example.com', code}
  const invite = {...ask, machines: ['Studio'], level: 'view'}
  const [payload] = mine.proof.split('.')
  for (const refused of [
    {...invite, key: 'x'.repeat(43)},
    {...invite, key: theirs.key},
    {...invite, proof: theirs.proof},
    {...invite, proof: payload + '.' + '0'.repeat(64)}
  ])
    assert.equal((await request(refused)).status, 403)
  assert.equal((await request(invite, {origin})).status, 403)
  assert.equal(sent.length, 0)
  assert.deepEqual((await request(invite)).body, {sent: true})
  const [{url, key, body}] = sent
  assert.equal(url, 'https://made-up.supabase.co/functions/v1/luma-invite')
  assert.equal(key, 'Bearer made-up-invite-key')
  assert.deepEqual(body.inviter, {name: 'Person 1', email: 'person-1@example.com'})
  assert.match(body.owner, /^[a-f0-9]{64}$/)
})

test('a portal without the key says that mail is off', async t => {
  const {request, signedIn, computer} = world(t, {inviteKey: ''})
  const mac = await computer(await signedIn(1), 'v'.repeat(43))
  t.mock.method(globalThis, 'fetch', () => assert.fail('nothing is called'))
  const invite = {op: 'sendInvite', key: mac.key, proof: mac.proof, to: 'friend@example.com', code}
  assert.deepEqual((await request({...invite, machines: [], level: 'off'})).body, {sent: false, reason: 'off'})
})
