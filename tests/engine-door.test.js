// Contract 5.1: the door in today's hub. A real start() over a new temporary folder, a relay and a LAN inside this
// process, the engine over the simulator's ports and a scripted model. All of it is synthetic.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { start } from '../hub/server.js'
import { cloudExchange, seal, unseal } from '../hub/cloud.js'
import { MacLink } from '../hub/mac-link.js'
import { Problem } from '../hub/core.js'
import { switches } from '../hub/cutover.js'
import * as actions from '../hub/action-registry.js'
import * as contractWords from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as operations from '../hub/engine-operations.js'
import { realClock } from '../hub/engine-clock.js'
import { doubles } from './simulator/doubles.js'
import { fixture } from './simulator/fixture.js'
import { models } from './simulator/models.js'
import { products } from './simulator/products.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const workspace = fixture.workspaces[0].id
const sha = text => createHash('sha256').update(text).digest('hex')
const reading = { cpuPercent: 10, cores: 8, memoryTotalBytes: 16 * 2 ** 30, memoryAvailableBytes: 8 * 2 ** 30,
  diskTotalBytes: 512 * 2 ** 30, diskAvailableBytes: 256 * 2 ** 30 }
const proof = 'p'.repeat(43)

function engineFor (more = {}) {
  const stand = doubles({ lib: { contract: contractWords, identity, operations, registry: actions } })
  const scripted = models([1, 2].map(nth => ({ for: { purpose: 'reasoning-only', nth }, text: 'A scripted answer ' + nth })))
  const ports = { link: stand.ports.link, catalogue: stand.ports.catalogue, web: stand.ports.web, models: scripted,
    products: products({ clock: realClock() }) }
  return { classes: { chat: 'v1' }, account: fixture.accounts[0].id, workspace, program: '1.0.0', ports, ...more }
}

const entry = more => ({ read: false, long: false, through: 'contract', lane: () => null,
  run: async () => ({ done: true }), ...more })

function gate () {
  let open
  const wait = new Promise(resolve => { open = resolve })
  return { wait, open }
}

const until = async found => {
  for (let turn = 0; turn < 500; turn++) {
    if (found()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('It did not happen.')
}

// Today's hub with a relay in this process, as tests/cloud-fixture.js has one, and every live path closed.
async function hubWith (t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-door-'))
  const key = randomBytes(32).toString('base64url')
  const deliveries = new Map(), pins = new Set()
  let app
  const send = async r => {
    if (r.op === 'register') return { key, expires: Date.now() + 86400000 }
    if (['send', 'screen', 'noteFile', 'clipFile', 'chatMessage'].includes(r.op)) {
      assert.ok(pins.has(r.pin))
      const id = randomUUID()
      await app.cloud.process({ id, pinHash: sha(r.pin), box: r.box,
        ...(r.op === 'chatMessage' ? { chatMessage: true } : {}) }, key)
      if (!deliveries.has(id)) throw new Error('Undelivered')
      return deliveries.get(id)
    }
    if (r.op === 'create') pins.add(r.pin)
    if (r.op === 'result') deliveries.set(r.id, { box: r.box })
    return r.op === 'receive' ? { tasks: [] } : { ok: true }
  }
  t.after(async () => {
    await app?.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const providerKey = async () => { throw new Error('No key store in a test.') }
  const providerFetch = async () => { throw new TypeError('fetch failed') }
  app = await start({ dir, port: 0, lanPort: 0, hostPlatform: 'linux', hosts: () => [], execute: null, think: null,
    catalog: { apps: [], browsers: [] }, releaseDir: join(dir, 'releases'), open: async () => false, cloudSend: send,
    sample: () => reading, providerKey, providerFetch, ...options })
  const { hub, cloud } = app
  hub.data.profile.name = 'Alex'
  hub.manage({ op: 'rename', accountId: 'owner', name: 'Alex' })
  await cloud.setup({ ticket: randomBytes(32).toString('base64url') })
  const origin = 'http://127.0.0.1:' + app.port

  // The dashboard's own request. A string is sent as it stands.
  async function local (path, data, headers = {}) {
    const response = await fetch(origin + path, data === undefined
      ? { headers: { authorization: 'Bearer ' + app.token, ...headers } }
      : { method: 'POST', headers: { authorization: 'Bearer ' + app.token, 'content-type': 'application/json', ...headers },
          body: typeof data === 'string' ? data : JSON.stringify(data) })
    return { status: response.status, body: await response.json() }
  }

  // A pairing over the relay. A web pairing of the owner holds the owner's workspace once it is bound.
  async function pair ({ account = 'owner', platform = 'web', bind = platform === 'web' && account === 'owner' } = {}) {
    const { link } = await cloud.invite(account, platform === 'web')
    const params = new URL(link).searchParams
    const peer = { pin: params.get('pin') }
    const code = params.get('code')
    const request = randomUUID()
    const box = seal({ op: 'pair', data: { code, name: 'Device ' + platform, platform, capabilities: ['note', 'timer'] },
      request, at: Date.now() }, sha(code), peer.pin, 'request')
    const reply = unseal((await send({ op: 'send', pin: peer.pin, box })).box, sha(code), peer.pin, 'response')
    assert.equal(reply.status, 200, JSON.stringify(reply.data))
    Object.assign(peer, { token: reply.data.token, id: reply.data.deviceId })
    if (bind) await cloud.process({ id: randomBytes(16).toString('hex'), pinHash: sha(peer.pin),
      storage: { op: 'bind', pool: randomBytes(16).toString('hex'), access: randomBytes(48).toString('base64url') } }, key)
    return peer
  }

  // One sealed request and its sealed answer, with the code that cloudExchange does not hand on.
  async function relayed (peer, op, data, relayOp = 'send') {
    const request = randomUUID(), secret = sha(peer.token)
    const box = seal({ op, data, request, at: Date.now(), token: peer.token }, secret, peer.pin, 'request')
    const message = unseal((await send({ op: relayOp, pin: peer.pin, box })).box, secret, peer.pin, 'response')
    return { status: message.status, body: message.data }
  }

  return { dir, app, hub, cloud, origin, local, pair, relayed, send, providerKey, providerFetch }
}

const ask = (text, more = {}) => ({ entry: 'start', input: { action: 'luma.ask', input: { text }, wait: 25, ...more } })

test('without the option: state, a POST to engine (404 engine_off) and the files of the folder are as before, and no engine file is loaded. tests/engine-parts.test.js says that server.js reaches them only through the import() of hub/cutover.js', async t => {
  const f = await hubWith(t)
  const owner = await f.pair()
  assert.equal('engine' in (await f.local('/v1/state')).body, false)
  assert.equal('engine' in (await f.relayed(owner, 'state', {})).body, false)
  const off = { status: 404, body: { error: 'engine_off', code: 'engine_off' } }
  assert.deepEqual(await f.local('/v1/engine', { entry: 'describe', input: {} }), off)
  assert.deepEqual(await f.relayed(owner, 'engine', { entry: 'describe', input: {} }), off)
  assert.equal(f.hub.adapters, null)
  assert.equal(existsSync(join(f.dir, 'engine')), false)

  const dir = mkdtempSync(join(tmpdir(), 'luma-door-off-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const script = `
    import {registerHooks} from 'node:module'
    const seen=[]
    registerHooks({load(url,context,next){ seen.push(url); return next(url,context) }})
    const {start}=await import(${JSON.stringify(new URL('../hub/server.js', import.meta.url).href)})
    const no=async()=>{throw new TypeError('not in a test')}
    const app=await start({dir:${JSON.stringify(dir)},port:0,lanPort:0,hostPlatform:'linux',hosts:()=>[],execute:null,
      think:null,catalog:{apps:[],browsers:[]},open:async()=>false,cloudSend:no,providerKey:no,providerFetch:no})
    app.close()
    console.log(JSON.stringify(seen))
    process.exit(0)`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30000 })
  assert.equal(child.status, 0, child.stderr)
  const loaded = JSON.parse(child.stdout.trim().split('\n').at(-1)).filter(url => url.includes('/hub/'))
    .map(url => url.slice(url.lastIndexOf('/') + 1))
  assert.ok(loaded.includes('cutover.js'))
  assert.deepEqual(loaded.filter(name => /^(engine|connections|connector|luma-mcp|action-|references|host-secrets)/.test(name)), [])
  assert.equal(readdirSync(dir).includes('engine'), false)
})

test('with it: the same start with the same key over /v1/engine and over the relay gives one run and one result', async t => {
  const f = await hubWith(t, { engine: engineFor() })
  const owner = await f.pair()
  const body = ask('One question', { key: randomUUID() })
  const first = await f.local('/v1/engine', body)
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.equal(first.body.result.state, 'done', JSON.stringify(first.body))
  const second = await f.relayed(owner, 'engine', body, 'chatMessage')
  assert.equal(second.status, 200, JSON.stringify(second.body))
  const { ids, data } = first.body.result
  assert.deepEqual([second.body.result.ids.operation, second.body.result.ids.run], [ids.operation, ids.run])
  assert.match(JSON.stringify(data), /A scripted answer 1/)
  assert.match(JSON.stringify(second.body.result.data), /A scripted answer 1/)
  assert.doesNotMatch(JSON.stringify(second.body), /A scripted answer 2/)
})

// Over the LAN and over the browser listener, with no certificate check: both ends are in this process.
function call (url, { method = 'GET', headers = {}, data } = {}) {
  const lib = url.startsWith('https:') ? https : http
  const text = data === undefined ? undefined : JSON.stringify(data)
  return new Promise((resolve, reject) => {
    const req = lib.request(url, { method, rejectUnauthorized: false, agent: false,
      headers: { ...(text ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } : {}), ...headers } },
    res => {
      let body = ''
      res.on('data', part => { body += part })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(body) }))
    })
    req.on('error', reject)
    req.end(text)
  })
}

test('a member, a guest, a phone, a desktop pairing, a paired browser and Beam get 403 on both ways. A linked computer gets not_here and no field engine in its state', async t => {
  const f = await hubWith(t, { engine: engineFor(), hosts: () => [{ name: 'Fixture', host: '127.0.0.1' }],
    browserOrigin: 'loopback' })
  const { account } = f.hub.manage({ op: 'create', name: 'Sam' })
  const notOwner = { error: 'not_owner', code: 'not_owner' }
  const body = { entry: 'describe', input: {} }

  // The relay: a member, a guest on the web, a phone, a desktop pairing.
  for (const given of [{ account: account.id, platform: 'windows' }, { account: account.id, platform: 'web', bind: true },
    { platform: 'ios' }, { platform: 'windows' }]) {
    const peer = await f.pair(given)
    assert.deepEqual(await f.relayed(peer, 'engine', body), { status: 403, body: notOwner }, JSON.stringify(given))
    assert.equal('engine' in (await f.relayed(peer, 'state', {})).body, false, JSON.stringify(given))
  }
  // A web page of the owner that holds no workspace is not verified.
  const unbound = await f.pair({ bind: false })
  assert.deepEqual(await f.relayed(unbound, 'engine', body), { status: 403, body: notOwner })

  // The LAN listener: the same devices as paired devices of this hub.
  for (const [accountId, platform] of [[account.id, 'windows'], ['owner', 'ios'], ['owner', 'windows']]) {
    const invite = new URL((await f.local('/v1/invite', { accountId })).body.link).searchParams
    const url = invite.get('url')
    const paired = await call(url + '/v1/pair', { method: 'POST',
      data: { code: invite.get('code'), name: 'Device', platform, capabilities: ['note'] } })
    assert.equal(paired.status, 200, JSON.stringify(paired.body))
    const headers = { authorization: 'Bearer ' + paired.body.token }
    const answer = await call(url + '/v1/engine', { method: 'POST', headers, data: body })
    assert.deepEqual([answer.status, answer.body], [403, notOwner], accountId + ' ' + platform)
    assert.equal('engine' in (await call(url + '/v1/state', { headers })).body, false)
  }

  // A paired browser.
  const origin = f.app.browserURL
  const join_ = new URL((await f.local('/v1/browser/invite', { accountId: 'owner' })).body.link).hash.slice('#join='.length)
  const browser = { origin, 'sec-fetch-site': 'same-origin' }
  const paired = await call(origin + '/v1/pair', { method: 'POST', headers: browser,
    data: { code: join_, name: 'Browser', platform: 'web', capabilities: [] } })
  assert.equal(paired.status, 200, JSON.stringify(paired.body))
  const cookie = paired.headers['set-cookie'][0].split(';')[0]
  const answer = await call(origin + '/v1/engine', { method: 'POST', headers: { ...browser, cookie }, data: body })
  assert.deepEqual([answer.status, answer.body], [403, notOwner])

  // Beam is a browser extension: it holds no bearer and its origin is not this page's.
  const beam = await f.local('/v1/engine', body, { authorization: '', origin: 'chrome-extension://' + 'a'.repeat(32) })
  assert.equal(beam.status, 403)

  // A linked computer. Its link to the coordinator is made up: nothing is paired and nothing is sent.
  t.mock.method(MacLink.prototype, 'call', async () => ({ self: 'linked-device', jobs: [], devices: [],
    engine: { contract: 'x', classes: {} } }))
  t.mock.getter(MacLink.prototype, 'info', () => ({ id: 'linked-device' }))
  const state = await f.local('/v1/linked/state')
  assert.equal(state.status, 200, JSON.stringify(state.body))
  assert.equal(state.body.self, 'linked-device')
  assert.equal('engine' in state.body, false)
  const refused = await f.local('/v1/linked/engine', body)
  assert.deepEqual([refused.status, refused.body.code], [409, 'not_here'])
})

test('a held inspect of 25 s takes no lane and no mutation ID, and a stop beside it is answered at once', async t => {
  const f = await hubWith(t, { engine: engineFor() })
  const owner = await f.pair()
  const held = gate()
  const real = f.cloud.engine.door
  let holding = false
  f.cloud.engine.door = { traits: real.traits, async handle (given) {
    if (given.body.entry !== 'inspect') return real.handle(given)
    holding = true
    await held.wait
    return real.handle(given)
  } }
  const history = () => (f.hub.data.devices.find(device => device.id === owner.id).history ?? []).length
  const before = history()
  const inspect = f.relayed(owner, 'engine', { entry: 'inspect', input: { operation: 'op_nothing', wait: 25 } })
  await until(() => holding)
  assert.equal(history(), before)
  assert.equal(f.cloud.lanes.size, 0)
  const from = performance.now()
  const stop = await f.relayed(owner, 'engine', { entry: 'stop', input: { operation: 'op_nothing' } })
  assert.equal(stop.status, 200, JSON.stringify(stop.body))
  assert.ok(performance.now() - from < 2000)
  assert.equal(history(), before + 1)
  held.open()
  assert.equal((await inspect).status, 200)
})

test('a refused pairing gives 409 with code no_key on /v1 and through the relay, and an error with no code gives none. A code of a wrong form is left out', async t => {
  const f = await hubWith(t)
  const owner = await f.pair()
  const refusal = code => () => { throw Object.assign(new Problem(409, 'Refused.'), code === undefined ? {} : { code }) }
  for (const [code, body] of [['no_key', { error: 'Refused.', code: 'no_key' }], [undefined, { error: 'Refused.' }],
    ['NO-KEY', { error: 'Refused.' }], ['a'.repeat(41), { error: 'Refused.' }], [7, { error: 'Refused.' }]]) {
    f.hub.assistance.link.link.pair = async () => refusal(code)()
    assert.deepEqual(await f.local('/v1/linked/pair', { link: 'luma://pair?url=https://10.0.0.1:1', name: 'Made-up Mac' }),
      { status: 409, body }, String(code))
    f.hub.destination = refusal(code)
    assert.deepEqual(await f.relayed(owner, 'destinations', {}), { status: 409, body }, String(code))
  }
})

test('the main block passes no engine, and nothing in mac/, windows/ and scripts/ names it', () => {
  const server = readFileSync(join(root, 'hub/server.js'), 'utf8')
  const main = server.slice(server.indexOf('if (process.argv[1]'))
  assert.ok(main.length > 100 && main.length < server.length)
  assert.equal(/\bengine\s*[=:,}]|openEngine/.test(main), false, 'the main block of hub/server.js')
  const tracked = spawnSync('git', ['ls-files', '-z', 'mac', 'windows', 'scripts'], { cwd: root, encoding: 'utf8', timeout: 30000 })
  assert.equal(tracked.status, 0, tracked.stderr)
  const files = tracked.stdout.split('\0').filter(Boolean)
  assert.ok(files.length > 10)
  for (const file of files)
    assert.equal(/openEngine|cutover\.js|v1\/engine|\bengine\s*:\s*\{/.test(readFileSync(join(root, file), 'utf8')), false, file)
})

const channels = seen => ({ 'notes.channel': entry({ read: true, through: null,
  run: async ({ channel }) => { seen.push([channel.via, channel.constellation]); return null } }) })

test('start() adds no constellation to ENGINE, and one that the caller put there reaches the door as it is', async t => {
  const derived = createHash('sha256').update(identity.canonical(['luma.constellation.v1', workspace])).digest('hex').slice(0, 32)
  for (const [given, wanted] of [[{}, derived], [{ constellation: 'given-constellation' }, 'given-constellation']]) {
    const seen = []
    const engine = engineFor({ doors: channels(seen), ...given })
    const f = await hubWith(t, { engine })
    const owner = await f.pair()
    assert.equal((await f.local('/v1/engine', { entry: 'notes.channel', input: {} })).status, 200)
    assert.equal((await f.relayed(owner, 'engine', { entry: 'notes.channel', input: {} })).status, 200)
    assert.deepEqual(seen, [['app', wanted], ['portal', wanted]])
    assert.equal(engine.constellation, given.constellation)
  }
})

test('hub/cloud.js puts the peer before every lane of traits that is not null, and queues nothing for null', async t => {
  let held = gate(), running = 0
  const doors = { 'notes.thing': entry({ lane: input => input.lane,
    run: async () => { running++; await held.wait; return null } }) }
  const f = await hubWith(t, { engine: engineFor({ doors }) })
  const owner = await f.pair()
  for (const [lane, lanes] of [['note:1', [owner.id + ':note:1']], [null, []]]) {
    held = gate()
    running = 0
    const sent = f.relayed(owner, 'engine', { entry: 'notes.thing', input: { lane } })
    await until(() => running === 1)
    assert.deepEqual([...f.cloud.lanes.keys()], lanes, String(lane))
    held.open()
    assert.equal((await sent).status, 200)
  }
})

test('openEngine is handed made with dir, hub, metrics, think, keychain and fetcher, each the one that start() uses itself', async t => {
  const think = async () => ({ available: true })
  let made
  const attach = async given => { made = given.made; return { close: async () => {} } }
  const f = await hubWith(t, { engine: engineFor({ attach }), think })
  assert.deepEqual(Object.keys(made), ['dir', 'hub', 'metrics', 'think', 'keychain', 'fetcher'])
  assert.equal(made.dir, f.dir)
  assert.equal(made.hub, f.hub)
  assert.equal(made.metrics, f.hub.sessions.metrics)
  assert.equal(made.think, think)
  assert.equal(made.keychain, f.providerKey)
  assert.equal(made.fetcher, f.providerFetch)
})

test('hub.adapters is today of ENGINEHOST and null without the option, openEngine is awaited before the server listens, and its close is awaited in the close of the server', async t => {
  const order = []
  const listen = net.Server.prototype.listen
  t.mock.method(net.Server.prototype, 'listen', function (...args) { order.push('listen'); return listen.apply(this, args) })
  const adapter = { name: 'chat' }
  const attach = async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
    order.push('opened')
    return { close: async () => { await new Promise(resolve => setTimeout(resolve, 50)); order.push('closed') } }
  }
  const f = await hubWith(t, { engine: engineFor({ attach, today: { chat: () => adapter } }) })
  assert.equal(order[0], 'opened')
  assert.ok(order.includes('listen'))
  assert.deepEqual(f.hub.adapters, { chat: adapter })
  await f.app.close()
  assert.equal(order.at(-1), 'closed')

  const without = await hubWith(t)
  assert.equal(without.hub.adapters, null)
})

// A body of exactly this many bytes, for an entry of the made-up doors.
const sized = (name, bytes) => {
  const body = { entry: name, input: { text: '' } }
  body.input.text = 'a'.repeat(bytes - Buffer.byteLength(JSON.stringify(body)))
  return body
}

test('a body of 550,000 bytes passes for an entry with long \'file\' on /v1/engine and over the relay as noteFile from the owner\'s web workspace. Any other entry of that size is 413 too_large, and another peer is refused', async t => {
  const doors = { 'notes.piece': entry({ long: 'file' }), 'notes.plain': entry(), 'notes.long': entry({ long: true }) }
  const f = await hubWith(t, { engine: engineFor({ doors }) })
  const owner = await f.pair()
  const { account } = f.hub.manage({ op: 'create', name: 'Sam' })
  const member = await f.pair({ account: account.id, bind: true })
  const tooLarge = { status: 413, body: { error: 'too_large', code: 'too_large' } }
  const done = { status: 200, body: { value: { done: true } } }

  assert.deepEqual(await f.local('/v1/engine', sized('notes.piece', 550000)), done)
  assert.deepEqual(await f.relayed(owner, 'engine', sized('notes.piece', 550000), 'noteFile'), done)
  assert.deepEqual(await f.local('/v1/engine', sized('notes.piece', 550001)), tooLarge)
  for (const name of ['notes.plain', 'notes.long']) {
    assert.deepEqual(await f.local('/v1/engine', sized(name, 550000)), tooLarge, name)
    assert.deepEqual(await f.relayed(owner, 'engine', sized(name, 550000), 'noteFile'), tooLarge, name)
  }
  // The usual limit, and that of a chat message for an entry that is long.
  assert.deepEqual(await f.local('/v1/engine', sized('notes.plain', 16384)), done)
  assert.deepEqual(await f.local('/v1/engine', sized('notes.plain', 16385)), tooLarge)
  assert.deepEqual(await f.relayed(owner, 'engine', sized('notes.plain', 20000)), tooLarge)
  assert.deepEqual(await f.local('/v1/engine', sized('notes.long', 65536)), done)
  assert.deepEqual(await f.relayed(owner, 'engine', sized('notes.long', 65536), 'chatMessage'), done)
  assert.deepEqual(await f.local('/v1/engine', sized('notes.long', 65537)), tooLarge)
  assert.deepEqual((await f.relayed(member, 'engine', sized('notes.piece', 550000), 'noteFile')).body.code, 'not_owner')
  // A wrong BODY.
  const wrong = { status: 400, body: { error: 'invalid_input', code: 'invalid_input' } }
  for (const body of ['{', '[]', { entry: 'describe' }, { entry: 'no.such', input: {} }])
    assert.deepEqual(await f.local('/v1/engine', body), wrong, JSON.stringify(body))
  assert.deepEqual(await f.relayed(owner, 'engine', { entry: 'describe' }), wrong)
})

test('op state over the relay carries every field of engine that hub/server.js hands it, a made-up one too', async t => {
  const f = await hubWith(t, { engine: engineFor() })
  const owner = await f.pair()
  const wanted = { contract: contractWords.contractVersion, classes: switches({ chat: 'v1' }) }
  assert.deepEqual((await f.local('/v1/state')).body.engine, wanted)
  assert.deepEqual((await f.relayed(owner, 'state', {})).body.engine, wanted)
  const made = { ...wanted, madeUp: { list: [1, 'two'] } }
  f.cloud.engine.state = () => made
  assert.deepEqual((await f.relayed(owner, 'state', {})).body.engine, made)
})

test('a host with a fault puts no field engine into a state, and its door answers offline', async t => {
  const attach = async () => { throw new Error('port_failed') }
  t.mock.method(console, 'error', () => {})
  const f = await hubWith(t, { engine: engineFor({ attach }) })
  const owner = await f.pair()
  assert.equal('engine' in (await f.local('/v1/state')).body, false)
  assert.equal('engine' in (await f.relayed(owner, 'state', {})).body, false)
  assert.equal((await f.local('/v1/engine', { entry: 'describe', input: {} })).body.result.problem, 'coordinator_offline')
})

test('the card route answers under the native rule of the press, and is 404 where there is no host', async t => {
  const mac = { hostPlatform: 'macos', instance: randomUUID(), permissionsProof: proof }
  let host
  const attach = async given => { host = given.host; return { close: async () => {} } }
  const f = await hubWith(t, { engine: engineFor({ attach }), ...mac })
  const native = { authorization: 'Bearer ' + f.app.token + '.' + proof }

  const { parts, machine } = host
  const [atlas] = fixture.connections
  const account = fixture.accounts[0].id
  const yes = { passport: true, owner: true }
  await parts.journal.transact(view => {
    const made = [parts.access.set(view, { name: 'connections', value: true, confirmed: yes }),
      parts.access.change(view, { op: 'make', id: atlas.id, record: atlas, by: null, reason: null, confirmed: yes })]
    const head = { epoch: host.epoch(), workspace, account, run: null, step: null, operation: null,
      requester: { kind: 'coordinator', id: machine, account, machine, grant: 'none', origin: 'none' } }
    return { entries: made.flatMap(answer => answer.entries).map(made => ({ ...head, ...made })) }
  }, { flush: true, lane: 'owner' })
  const channel = { via: atlas.door, account: fixture.accounts[0], constellation: fixture.constellation, workspace,
    machine, deviceClass: 'hub', shares: 0, label: atlas.label, handle: null, capability: null, peer: null,
    insideRun: false, proof: null }
  await host.toolCall({ channel, requester: host.stamp(channel).requester, tool: 'luma_ask',
    input: { text: 'From an agent', key: randomUUID(), wait: 0 }, signal: new AbortController().signal })
  const [waiting] = parts.control.open(host.view)

  const card = await f.local('/v1/host/card/' + waiting.handoff, undefined, native)
  assert.deepEqual([card.status, card.body.handoff], [200, waiting.handoff], JSON.stringify(card.body))
  assert.equal((await f.local('/v1/host/card/hand_nothing00', undefined, native)).status, 404)
  assert.equal((await f.local('/v1/host/card/' + waiting.handoff)).status, 403)
  assert.equal((await f.local('/v1/host/card/' + waiting.handoff, undefined, { ...native, origin: f.origin })).status, 403)

  const without = await hubWith(t, mac)
  const headers = { authorization: 'Bearer ' + without.app.token + '.' + proof }
  assert.equal((await without.local('/v1/host/card/' + waiting.handoff, undefined, headers)).status, 404)
})

test('over the relay, op engine with data that is not an object is 400 invalid_input, as /v1/engine answers', async t => {
  const f = await hubWith(t, { engine: engineFor() })
  const owner = await f.pair()
  const wrong = { status: 400, body: { error: 'invalid_input', code: 'invalid_input' } }
  for (const data of [null, [], 'describe', 7])
    assert.deepEqual(await f.relayed(owner, 'engine', data), wrong, JSON.stringify(data))
})

test('the client of the relay keeps the code of a sealed answer, and engine is no path that it sends', async t => {
  const f = await hubWith(t)
  const owner = await f.pair()
  const exchange = path => cloudExchange(owner, path, Buffer.from('{}'), f.send)
  for (const code of ['no_key', undefined]) {
    f.hub.destination = () => { throw Object.assign(new Problem(409, 'Refused.'), code ? { code } : {}) }
    await assert.rejects(exchange('destinations'),
      error => error.status === 409 && error.message === 'Refused.' && error.code === code, String(code))
  }
  let sent = 0
  await assert.rejects(cloudExchange(owner, 'engine', Buffer.from('{}'), async () => { sent++ }),
    error => error.status === 403 && error.code === undefined)
  assert.equal(sent, 0)
})

test('a web link of the owner that is in unverifiedChatLinks gets 403 at the door and no field engine', async t => {
  const f = await hubWith(t, { engine: engineFor() })
  const owner = await f.pair()
  assert.ok((await f.relayed(owner, 'state', {})).body.engine)
  f.hub.data.cloud.unverifiedChatLinks = [owner.id]
  assert.deepEqual(await f.relayed(owner, 'engine', { entry: 'describe', input: {} }),
    { status: 403, body: { error: 'not_owner', code: 'not_owner' } })
  assert.equal('engine' in (await f.relayed(owner, 'state', {})).body, false)
})

test('a local request that closes fires the signal of a held entry', async t => {
  const held = gate()
  let signal
  const doors = { 'notes.held': entry({ read: true, through: null,
    run: async given => { signal = given.signal; await held.wait; return null } }) }
  const f = await hubWith(t, { engine: engineFor({ doors }) })
  const closing = new AbortController()
  const request = fetch(f.origin + '/v1/engine', { method: 'POST', signal: closing.signal,
    headers: { authorization: 'Bearer ' + f.app.token, 'content-type': 'application/json' },
    body: JSON.stringify({ entry: 'notes.held', input: {} }) })
  await until(() => signal)
  assert.equal(signal.aborted, false)
  closing.abort()
  await assert.rejects(request, { name: 'AbortError' })
  await until(() => signal.aborted)
  held.open()
})
