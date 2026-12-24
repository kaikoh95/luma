// Contract 5.26, part 2: the hosted Worker with a made-up host, a made-up portal binding and a made-up object
// store, in this process. Nothing is sent anywhere, and every value is made up.
import assert from 'node:assert/strict'
import {createHash, generateKeyPairSync, sign as signWith} from 'node:crypto'
import test from 'node:test'
import worker, {Door} from '../../site/connector/worker.js'
import {challengeOf} from '../../site/connector/oauth.js'
import {canonical, open, seal, unwrap} from '../../web/workspace-crypto.js'
import {clock as scripted, random} from '../support/clock.js'

const origin = 'https://door.example.org'
const handle = 'conn_' + 'a'.repeat(22)
const clientId = 'https://agent.example.org/client.json'
const redirect = 'https://agent.example.org/back'
const verifier = 'v'.repeat(43)
const text = bytes => Buffer.from(bytes).toString('base64url')

function world() {
  const time = scripted({at: 1_800_000_000_000})
  const logs = []
  const asked = []
  const portal = {answer: () => ({ok: true})}
  const ports = {
    clock: time,
    random: random('worker'),
    log: line => logs.push(line),
    // The one document that this door fetches: the client's.
    fetch: async () =>
      new Response(JSON.stringify({client_id: clientId, client_name: 'canary-name', redirect_uris: [redirect]}), {
        headers: {'content-type': 'application/json'}
      })
  }
  const objects = new Map()
  const env = {
    ADDRESS: origin,
    CLIENTS: '["agent.example.org"]',
    PORTAL: {
      current: question => {
        asked.push(question)
        return portal.answer(question)
      }
    },
    DOOR: {
      idFromName: name => name,
      get(name) {
        if (!objects.has(name)) {
          const kept = new Map()
          const storage = {
            get: async key => structuredClone(kept.get(key)),
            put: async (key, value) => void kept.set(key, structuredClone(value)),
            delete: async key => kept.delete(key)
          }
          objects.set(name, {kept, door: new Door({storage}, env, ports)})
        }
        return {fetch: (url, init) => objects.get(name).door.fetch(new Request(url, init))}
      }
    }
  }
  const send = (path, init = {}) => worker.fetch(new Request(origin + path, init), env, undefined, ports)
  const post = (path, body) => send(path, {method: 'POST', body: JSON.stringify(body)})
  // Time passes until an answer is there: a wait of the Worker ends by the scripted clock alone.
  const passing = async promise => {
    let done = false
    promise.then(
      () => (done = true),
      () => (done = true)
    )
    while (!done) await time.advance(500)
    return promise
  }

  // A made-up host: its two keys, its vouchers and tokens, and one poll whose calls it answers.
  function host({epoch = 1, generation = 0} = {}) {
    const signing = generateKeyPairSync('ed25519')
    const sealing = generateKeyPairSync('ec', {namedCurve: 'prime256v1'})
    const sign = String(signing.publicKey.export({format: 'jwk'}).x)
    const point = sealing.publicKey.export({format: 'jwk'})
    const sealKey = text(
      Buffer.concat([Buffer.from([4]), Buffer.from(point.x, 'base64url'), Buffer.from(point.y, 'base64url')])
    )
    const route = createHash('sha256').update(Buffer.from(sign, 'base64url')).digest('hex')
    const signed = value => signWith(null, Buffer.from(value), signing.privateKey).toString('base64url')
    const one = {route, epoch, generation, seen: []}
    one.voucher = (changes = {}) => {
      const v = {
        v: 1,
        route,
        sign,
        seal: sealKey,
        epoch: one.epoch,
        generation: one.generation,
        expires: time.now() + 90000,
        ...changes
      }
      const fields = ['luma.hosted.v1', v.route, v.sign, v.seal, v.epoch, v.generation, v.expires]
      return {...v, signature: signed(canonical(fields))}
    }
    one.token = (to = handle, k = 'access') => {
      const body = text(
        canonical({k, h: to, e: time.now() + 3600000, p: one.epoch, g: one.generation, r: 'r'.repeat(32)})
      )
      return body + '.' + signed(body)
    }
    // One poll. Each call is opened, answered by answer(inner) and sent back sealed with the key of that call.
    one.turn = async answer => {
      const polled = await post('/poll', {voucher: one.voucher()})
      if (polled.status !== 200) return polled.status
      for (const call of (await polled.json()).calls) {
        const key = await unwrap({
          envelope: call.box.envelope,
          workspace: route,
          publicKey: sealKey,
          privateKey: sealing.privateKey.export({format: 'der', type: 'pkcs8'})
        })
        const inner = JSON.parse(
          Buffer.from(await open(key, ['hosted', 'call', call.id], Buffer.from(call.box.sealed, 'base64url')))
        )
        one.seen.push(inner)
        const box = text(await seal(key, ['hosted', 'reply', call.id], Buffer.from(JSON.stringify(answer(inner)))))
        assert.equal((await post('/reply', {voucher: one.voucher(), id: call.id, box})).status, 200)
      }
      return 200
    }
    // The voucher is shown without a poll that would be held.
    one.show = async () =>
      assert.equal((await post('/reply', {voucher: one.voucher(), id: 'none', box: ''})).status, 200)
    one.call = (token, {body = {jsonrpc: '2.0', id: 1, method: 'ping'}, to = handle, headers = {}} = {}) =>
      send(`/${route}/c/${to}/mcp`, {
        method: 'POST',
        headers: {authorization: 'Bearer ' + token, 'cf-connecting-ip': '203.0.113.9', ...headers},
        body: JSON.stringify(body)
      })
    return one
  }
  return {time, logs, asked, portal, objects, env, send, post, passing, host}
}

const listRequest = {jsonrpc: '2.0', id: 7, method: 'tools/list'}
const old = {'mcp-protocol-version': '2025-11-25'}

test('with a made-up host and a made-up portal binding: one call goes through sealed both ways, and the store and the log hold none of it', async () => {
  const w = world()
  const x = w.host()
  const token = x.token()
  await x.show()

  const waiting = x.turn(() => ({ok: true, revision: 'r1', tools: ['luma_status']}))
  const response = await x.call(token, {body: listRequest, headers: {...old, 'x-canary': 'canary-header'}})
  await waiting
  assert.equal(response.status, 200)
  const reply = await response.json()
  assert.deepEqual(
    reply.result.tools.map(tool => tool.name),
    ['luma_status']
  )
  // The host got the call whole, with the token, under the key of the call.
  assert.deepEqual(
    x.seen.map(({op, token: sent, handle: to}) => ({op, sent, to})),
    [{op: 'list', sent: token, to: handle}]
  )
  // The portal was asked for the call, with its handle.
  assert.deepEqual(
    w.asked.filter(question => question.handle !== null),
    [{route: x.route, epoch: 1, handle}]
  )

  // A sign-in with a name, a code and a state, so that the store has held all it ever holds.
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    code_challenge: await challengeOf(verifier),
    code_challenge_method: 'S256',
    resource: `${origin}/${x.route}/c/${handle}/mcp`,
    state: 'canary-body'
  })
  const page = x.turn(() => ({ok: true, approve: 'https://portal.example.org/approve#1'}))
  const first = await w.send(`/${x.route}/authorize?${query}`, {headers: {'cf-connecting-ip': '203.0.113.9'}})
  await page
  assert.equal(first.status, 200)
  assert.match(await first.text(), /https:\/\/portal\.example\.org\/approve#1/)
  const cookie = first.headers.get('set-cookie')
  assert.match(
    cookie,
    /^luma_flow=[A-Za-z0-9_-]{43}; Path=\/[0-9a-f]{64}\/authorize; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/
  )

  // Another browser learns nothing, and the host is not asked for it.
  const seen = x.seen.length
  assert.equal((await w.send(`/${x.route}/authorize?${query}`)).status, 403)
  assert.equal(x.seen.length, seen)

  // The page that waits asks again with its cookie, and goes to the client with code, state and iss.
  const done = x.turn(() => ({ok: true, code: 'canary-code'}))
  const second = await w.send(`/${x.route}/authorize?${query}`, {headers: {cookie: cookie.split(';')[0]}})
  await done
  assert.equal(second.status, 302)
  const location = new URL(second.headers.get('location'))
  assert.equal(location.origin + location.pathname, redirect)
  assert.deepEqual(Object.fromEntries(location.searchParams), {
    code: 'canary-code',
    state: 'canary-body',
    iss: `${origin}/${x.route}`
  })
  assert.equal(x.seen.at(-1).body.browser, createHash('sha256').update(cookie.slice(10, 53)).digest('hex'))

  // Six canaries: body, header, token, code, name, address.
  const dump = JSON.stringify([...w.objects.values()].map(one => [...one.kept])) + w.logs.join('\n')
  for (const canary of ['canary-body', 'canary-header', token, 'canary-code', 'canary-name', '203.0.113.9', handle]) {
    assert.equal(dump.includes(canary), false)
  }
  assert.deepEqual(Object.keys(JSON.parse(w.logs[0])), ['status', 'route', 'size', 'ms'])
})

test('the same 401 in every byte with the host there and not there, and no invented bearer reaches the portal', async () => {
  const w = world()
  const x = w.host()
  const nowhere = '0'.repeat(64)
  const invented = route =>
    w.send(`/${route}/c/${handle}/mcp`, {
      method: 'POST',
      headers: {authorization: 'Bearer ' + x.token(handle, 'refresh')},
      body: '{}'
    })
  const away = await invented(nowhere)
  await x.show()
  const asked = w.asked.length
  const there = await invented(x.route)
  assert.equal(away.status, 401)
  assert.equal(there.status, 401)
  assert.equal(await there.text(), await away.text())
  const header = one => one.headers.get('www-authenticate').replace(/[0-9a-f]{64}/, '')
  assert.equal(header(there), header(away))
  // A token of this host for another handle, and one of another host, are the same 401.
  assert.equal((await x.call(x.token('conn_' + 'b'.repeat(22)))).status, 401)
  assert.equal((await x.call(w.host().token())).status, 401)
  assert.equal(w.asked.length, asked)
  // GET and DELETE there: 405. Another Origin: 403.
  assert.equal((await w.send(`/${x.route}/c/${handle}/mcp`)).status, 405)
  assert.equal((await x.call(x.token(), {headers: {origin: 'https://other.example.org'}})).status, 403)
})

test('no binding, an error, 2 s of silence and ok false: closed, for a call, token and the poll. The question is asked for each call and nothing keeps it', async () => {
  const w = world()
  const x = w.host()
  await x.show()
  const token = x.token()
  const code = x.token(handle, 'code')
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    client_id: clientId,
    redirect_uri: redirect
  })
  const exchange = () =>
    w.send(`/${x.route}/token`, {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: String(form)
    })

  const noes = [
    () => ({ok: false}),
    () => ({ok: true, more: 1}),
    () => Promise.reject(new Error('down')),
    () => new Promise(() => {})
  ]
  for (const no of noes) {
    w.portal.answer = no
    assert.equal((await w.passing(x.call(token))).status, 503)
    assert.equal((await w.passing(exchange())).status, 503)
    assert.equal(await w.passing(x.turn(() => null)), 403)
  }
  const whole = w.env.PORTAL
  delete w.env.PORTAL
  assert.equal((await x.call(token)).status, 503)
  assert.equal(await x.turn(() => null), 403)
  w.env.PORTAL = whole

  // Open again at the next question: no answer was kept.
  w.portal.answer = () => ({ok: true})
  const before = w.asked.length
  assert.equal((await x.call(token)).status, 200)
  assert.equal((await x.call(token)).status, 200)
  assert.equal(w.asked.length, before + 2)
  // The host is away for longer than its voucher lasts: coordinator_offline in a 200.
  await w.time.advance(91000)
  const offline = await x.call(token, {
    body: {jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'luma_status', arguments: {}}},
    headers: old
  })
  assert.equal(offline.status, 200)
  assert.equal((await offline.json()).result.structuredContent.problem, 'coordinator_offline')
})

test('a voucher of a lower epoch or generation, a past one and one whose route is another hash: 403. X cannot poll or answer for Y', async () => {
  const w = world()
  const x = w.host({epoch: 3, generation: 2})
  const y = w.host()
  await x.show()
  await y.show()
  const poll = voucher => w.post('/poll', {voucher}).then(response => response.status)
  assert.equal(await poll(x.voucher({epoch: 2})), 403)
  assert.equal(await poll(x.voucher({generation: 1})), 403)
  assert.equal(await poll(x.voucher({expires: w.time.now()})), 403)
  // X signs a voucher for the route of Y, and X shows its own voucher with the route of Y written in.
  assert.equal(await poll(x.voucher({route: y.route})), 403)
  assert.equal(await poll({...x.voucher(), route: y.route}), 403)

  // A call for Y waits at Y. X gets none of it at its own poll, and cannot answer it.
  const answered = y.call(y.token(), {body: listRequest, headers: old})
  while (w.objects.get(y.route).door.calls.size < 1) await w.time.advance(1)
  assert.equal(w.objects.get(x.route).door.calls.size, 0)
  const [waiting] = [...w.objects.get(y.route).door.calls.keys()]
  assert.equal((await w.post('/reply', {voucher: x.voucher({route: y.route}), id: waiting, box: 'AAAA'})).status, 403)
  assert.equal((await w.post('/reply', {voucher: x.voucher(), id: waiting, box: 'AAAA'})).status, 200)
  assert.equal(w.objects.get(y.route).door.calls.size, 1)
  // What waits at Y is ciphertext.
  assert.deepEqual(Object.keys(w.objects.get(y.route).door.calls.get(waiting).call.box), ['envelope', 'sealed'])
  await y.turn(() => ({ok: true, revision: 'r1', tools: []}))
  assert.equal((await answered).status, 200)
  // A token of X at the route of Y is the 401.
  assert.equal(
    (
      await w.send(`/${y.route}/c/${handle}/mcp`, {
        method: 'POST',
        headers: {authorization: 'Bearer ' + x.token()},
        body: '{}'
      })
    ).status,
    401
  )
})

test('the counts of a handle and of an address, and that they are not stored', async () => {
  const w = world()
  const x = w.host()
  await x.show()
  const token = x.token()
  for (let n = 0; n < 20; n++) assert.equal((await x.call(token)).status, 200)
  assert.equal((await x.call(token)).status, 429)
  // An address without a good token: 20 a minute, then 429 in place of the 401.
  const bad = () => x.call('e30.AAAA', {headers: {'cf-connecting-ip': '198.51.100.7'}})
  for (let n = 0; n < 20; n++) assert.equal((await bad()).status, 401)
  assert.equal((await bad()).status, 429)
  assert.deepEqual([...w.objects.get(x.route).kept.keys()], ['voucher'])
  // The next minute counts anew.
  await w.time.advance(60000)
  await x.show()
  assert.equal((await x.call(token)).status, 200)

  // Two calls of one handle wait. The third is refused.
  const list = () => x.call(token, {body: listRequest, headers: old})
  const first = list()
  const second = list()
  while (w.objects.get(x.route).door.calls.size < 2) await w.time.advance(1)
  assert.equal((await list()).status, 429)
  await x.turn(() => ({ok: true, revision: 'r1', tools: []}))
  assert.equal((await first).status, 200)
  assert.equal((await second).status, 200)
})
