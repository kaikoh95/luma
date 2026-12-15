import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {beforeEach, test} from 'node:test'
import {createLocalJWKSet, exportJWK, generateKeyPair, SignJWT} from 'jose'
import {identity} from './lib/auth.js'

// All requests and keys live inside this test process. There is no network or environment setup.
const origin = 'https://companion.example'
const clientId = '123456-fixture.apps.googleusercontent.com'
const secret = randomBytes(32).toString('base64url')
const session = '__Host-luma', challenge = '__Host-luma-challenge'
const profile = {name:'Mira', email:'mira@example.test'}
const {privateKey, publicKey} = await generateKeyPair('RS256')
const keys = createLocalJWKSet({keys:[{...await exportJWK(publicKey), kid:'fixture', alg:'RS256'}]})

beforeEach(t => {
  t.mock.timers.enable({apis:['Date'], now:Date.UTC(2030, 2, 1)})
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network call') })
  t.after(() => assert.equal(fetch.mock.callCount(), 0))
})

function signed(nonce, changes = {}) {
  const now = Math.floor(Date.now()/1000)
  return new SignJWT({
    ...profile, email_verified:true, sub:'person-1', iss:'https://accounts.google.com',
    aud:clientId, azp:clientId, iat:now, exp:now + 3600, nonce, ...changes
  }).setProtectedHeader({alg:'RS256', kid:'fixture'}).sign(privateKey)
}

// Apply Set-Cookie to a tiny single-origin cookie jar, including both deletions on logout.
function browser(config = {}) {
  const handler = identity({origin, clientId, secret, keys, ...config})
  const jar = new Map()
  async function request(method = 'GET', body, overrides = {}) {
    const headers = {
      host:new URL(origin).host, 'sec-fetch-site':'same-origin', 'content-type':'application/json',
      origin:method === 'GET' ? undefined : origin,
      cookie:Array.from(jar, ([name, value]) => name + '=' + value).join('; '),
      ...overrides
    }
    const output = new Map(), ages = {}
    let json
    const response = {
      setHeader(name, value) { output.set(name.toLowerCase(), value) },
      end(value) { json = JSON.parse(value) }
    }
    await handler({method, body, headers}, response)
    assert.equal(output.get('cache-control'), 'private, no-store')
    assert.equal(output.get('vary'), 'Cookie, Origin')
    assert.equal(output.get('content-type'), 'application/json; charset=utf-8')
    const set = output.get('set-cookie') ?? []
    for (const value of Array.isArray(set) ? set : [set]) {
      const [pair, ...attrs] = value.split('; ')
      const [name, content] = pair.split('=')
      assert.ok(name === session || name === challenge)
      for (const attr of ['HttpOnly', 'Secure', 'Path=/', 'SameSite=Lax']) assert.ok(attrs.includes(attr))
      assert.ok(!attrs.some(attr => /^domain=/i.test(attr)))
      const seconds = Number(attrs.find(attr => attr.startsWith('Max-Age='))?.slice(8))
      assert.ok(Number.isInteger(seconds) && seconds >= 0)
      ages[name] = seconds
      if (seconds) {
        assert.ok(content && !content.includes(profile.email))
        jar.set(name, content)
      } else {
        assert.equal(content, '')
        jar.delete(name)
      }
    }
    return {status:response.statusCode, json, ages}
  }
  const login = async changes => {
    const {json:{nonce}} = await request()
    return request('POST', {credential:await signed(nonce, changes)})
  }
  return {jar, request, login}
}

test('a stable, short-lived challenge becomes a private eight-hour session', async () => {
  const {request, jar} = browser()
  const first = await request('GET', undefined, {'sec-fetch-site':'none'})
  assert.equal(first.status, 200)
  assert.equal(first.json.user, null)
  assert.equal(first.json.clientId, clientId)
  assert.match(first.json.nonce, /^[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(first.ages, {[challenge]:600})
  assert.deepEqual(await request(), {...first, ages:{}})
  const credential = await signed(first.json.nonce)
  const result = await request('POST', {credential}, {'content-type':'application/json; charset=UTF-8'})
  assert.deepEqual(result, {status:200, json:{user:profile}, ages:{[challenge]:0, [session]:28800}})
  assert.deepEqual([...jar.keys()], [session])
  assert.deepEqual(await request(), {status:200, json:{user:profile}, ages:{}})
})

test('both issuer forms work and profile output is bounded', async () => {
  const fallback = await browser().login({iss:'accounts.google.com', azp:undefined, name:undefined})
  assert.deepEqual(fallback.json.user, {...profile, name:profile.email})
  const long = await browser().login({name:'a'.repeat(101)})
  assert.deepEqual(long.json.user, {...profile, name:'a'.repeat(100)})
})

test('invalid signed identity claims never open a session', async () => {
  const {jar, request} = browser()
  const {json:{nonce}} = await request()
  const now = Math.floor(Date.now()/1000)
  for (const [reason, changes] of Object.entries({
    issuer:{iss:'https://issuer.example'}, audience:{aud:'different'},
    multipleAudiences:{aud:[clientId, 'different']}, authorizedParty:{azp:'different'},
    nonce:{nonce:'different'}, missingNonce:{nonce:undefined}, missingSubject:{sub:undefined},
    emptySubject:{sub:''}, oversizedSubject:{sub:'a'.repeat(256)}, missingEmail:{email:undefined},
    unverified:{email_verified:false}, nonBoolean:{email_verified:'true'}, oversizedEmail:{email:'a'.repeat(321)},
    missingExpiration:{exp:undefined}, expired:{exp:now - 60}, missingIssuedAt:{iat:undefined},
    stale:{iat:now - 650}, future:{iat:now + 60}
  })) {
    const result = await request('POST', {credential:await signed(nonce, changes)})
    assert.equal(result.status, 401, reason)
    assert.ok(result.json.error, reason)
    assert.deepEqual(result.ages, {}, reason)
    assert.equal(jar.has(session), false, reason)
  }
})

test('challenges are specific to one browser and expire after ten minutes', async t => {
  const {request} = browser()
  const {json:{nonce}} = await request()
  const other = browser()
  const credential = await signed(nonce)
  assert.equal((await other.request('POST', {credential})).status, 401)
  await other.request()
  assert.equal((await other.request('POST', {credential})).status, 401)
  t.mock.timers.tick(600_000)
  assert.equal((await request('POST', {credential:await signed(nonce)})).status, 401)
  const renewed = await request()
  assert.notEqual(renewed.json.nonce, nonce)
  assert.deepEqual(renewed.ages, {[challenge]:600})
})

test('logout clears both browser cookies and a subsequent visit requires a fresh sign-in', async () => {
  const {request, jar} = browser()
  const {json:{nonce}} = await request()
  const credential = await signed(nonce)
  assert.equal((await request('POST', {credential})).status, 200)
  const logout = await request('DELETE')
  assert.deepEqual(logout, {status:200, json:{ok:true}, ages:{[session]:0, [challenge]:0}})
  assert.equal(jar.size, 0)
  const next = await request()
  assert.equal(next.json.user, null)
  assert.notEqual(next.json.nonce, nonce)
  assert.equal((await request('POST', {credential})).status, 401)
  assert.equal((await request()).json.user, null)
})

test('a session expires without rolling renewal even when the browser retains its cookie', async t => {
  const {request, login} = browser()
  assert.equal((await login()).status, 200)
  t.mock.timers.tick(28_799_000)
  assert.deepEqual((await request()).json.user, profile)
  t.mock.timers.tick(1000)
  const next = await request()
  assert.equal(next.json.user, null)
  assert.deepEqual(next.ages, {[challenge]:600})
})

test('corrupted, oversized or wrong-purpose cookies fall back to a new challenge', async () => {
  const {jar, request, login} = browser()
  assert.equal((await login()).status, 200)
  const active = jar.get(session)
  const tag = active.lastIndexOf('.') + 1
  const corrupted = active.slice(0, tag) + (active[tag] === 'a' ? 'b' : 'a') + active.slice(tag + 1)
  const other = browser()
  await other.request()
  for (const value of [corrupted, 'invalid', 'a'.repeat(3801), other.jar.get(challenge)]) {
    jar.clear()
    jar.set(session, value)
    const next = await request()
    assert.equal(next.json.user, null)
    assert.deepEqual(next.ages, {[challenge]:600})
  }
})

test('request origin, host and fetch metadata are checked before session changes', async () => {
  const {request, login} = browser()
  assert.equal((await login()).status, 200)
  for (const method of ['GET', 'POST', 'DELETE']) {
    for (const headers of [{host:'elsewhere.example'}, {'sec-fetch-site':'cross-site'}, {'sec-fetch-site':'same-site'}]) {
      const denied = await request(method, {}, headers)
      assert.equal(denied.status, 403)
      assert.deepEqual(denied.ages, {})
    }
    if (method !== 'GET') {
      for (const supplied of [undefined, 'https://elsewhere.example', 'null'])
        assert.equal((await request(method, {}, {origin:supplied})).status, 403)
    }
  }
  assert.deepEqual((await request()).json.user, profile)
})

test('invalid methods, content types, lengths and malformed bodies return JSON errors', async () => {
  const {request, jar} = browser()
  await request()
  assert.equal((await request('PUT')).status, 405)
  assert.equal((await request('POST', {}, {'content-type':'text/plain'})).status, 415)
  assert.equal((await request('POST', {}, {'content-length':'12289'})).status, 413)
  for (const body of [undefined, null, {}, {credential:3}, {credential:'invalid'}, {credential:'a'.repeat(10001)}]) {
    const response = await request('POST', body)
    assert.equal(response.status, 401)
    assert.deepEqual(Object.keys(response.json), ['error'])
    assert.deepEqual(response.ages, {})
  }
  assert.equal(jar.has(session), false)
})

test('disabled configuration hides sign-in and still permits clearing browser cookies', async () => {
  for (const config of [{clientId:'invalid'}, {secret:undefined}, {secret:randomBytes(31).toString('base64url')}]) {
    const {request} = browser(config)
    assert.deepEqual(await request(), {status:200, json:{user:null}, ages:{}})
    assert.equal((await request('POST', {})).status, 503)
    assert.deepEqual((await request('DELETE')).ages, {[session]:0, [challenge]:0})
  }
})
