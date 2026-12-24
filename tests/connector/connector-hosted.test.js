// Contract 5.26, part 1: hub/connector-hosted.js over a real host in a temporary folder. The Worker's side is played
// here with the wrap and seal of web/workspace-crypto.js, and nothing is sent anywhere.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash, createPublicKey, verify} from 'node:crypto'
import {existsSync, readFileSync, statSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createHosted} from '../../hub/connector-hosted.js'
import {openEngine} from '../../hub/cutover.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {canonical, newKey, open, seal, wrap} from '../../web/workspace-crypto.js'
import {clock as scripted, random} from '../support/clock.js'
import {account, connectionRecord, workspace} from '../support/gate.js'
import {tempFolder} from '../support/temp.js'

const address = 'https://door.example'
const verifier = 'v'.repeat(43)
const client = {
  id: 'https://client.example/agent.json',
  host: 'client.example',
  name: 'An "agent"',
  document: 'd'.repeat(64)
}
const redirect = 'http://127.0.0.1:7777/back'
const text = bytes => Buffer.from(bytes).toString('base64url')
const settle = () => new Promise(done => setImmediate(() => setImmediate(done)))

async function world(t) {
  const time = scripted({at: 1_800_000_000_000})
  const dir = tempFolder(t)
  const machineOf = id => ({
    id,
    account,
    name: 'Computer',
    online: true,
    platform: 'mac',
    load: null,
    actions: [],
    sessions: []
  })
  const secrets = hostSecrets({dir, wrapKey: random('wrap')(32)})
  const opened = await openEngine({
    dir,
    engine: {
      classes: {references: 'v1'},
      account,
      workspace,
      program: 'test',
      ports: {
        products: {
          item: () => null,
          precheck: () => ({ok: true}),
          read: () => ({ok: false, code: 'not_found'}),
          change: () => ({ok: false, code: 'not_found'}),
          readBack: () => null,
          find: () => null
        },
        catalogue: {
          list: () => [],
          machine: machineOf,
          consented: () => true,
          installed: () => ({ok: true}),
          routes: () => []
        },
        clock: time,
        random: random('engine'),
        link: {},
        models: {},
        web: {}
      },
      secrets
    }
  })
  t.after(() => opened.close())
  const {constellation} = opened
  const owner = opened.host.stamp({
    via: 'app',
    account: {id: account, standing: 'owner'},
    constellation,
    workspace,
    machine: opened.host.machine,
    deviceClass: 'hub',
    shares: 0,
    label: null,
    handle: null,
    capability: null,
    peer: null,
    insideRun: null,
    proof: null
  }).requester

  // What the made-up host saw, and a portal that was reached a moment ago.
  const seen = {changes: [], ends: [], tools: []}
  const host = {
    ...opened.host,
    contact: () => time.now(),
    change: request => {
      seen.changes.push(request.change?.op ?? 'setting')
      return opened.host.change(request)
    },
    end: id => {
      seen.ends.push(id)
      return opened.host.end(id)
    },
    toolCall: call => {
      seen.tools.push(call.tool)
      return opened.host.toolCall(call)
    }
  }
  const on = await host.change({requester: owner, change: null, setting: true})
  assert.equal(on.ok, true)
  assert.equal((await host.change({requester: owner, change: null, setting: {name: 'hosted', value: true}})).ok, true)

  // The portal's challenge: the owner answers when the test says so.
  const asked = []
  const challenges = {
    open: async ask => {
      const one = {ask, cancelled: false}
      one.done = new Promise((yes, no) => Object.assign(one, {yes: () => yes({signedInAt: 1, approvedAt: 2}), no}))
      one.done.catch(() => {})
      asked.push(one)
      return {
        code: 'CODE',
        url: 'https://portal.example/approve#' + asked.length,
        expires: time.now() + 300000,
        done: one.done,
        cancel: () => (one.cancelled = true)
      }
    }
  }
  const file = join(dir, 'hosted.json')
  const make = () => {
    const hosted = createHosted({
      secrets,
      file,
      host,
      challenges,
      address,
      clients: ['client.example'],
      account,
      constellation,
      workspace,
      clock: time,
      random: random('hosted'),
      // No poll runs in these tests: each call is handed to receive.
      post: () => new Promise(() => {})
    })
    t.after(() => hosted.close())
    return hosted
  }
  const w = {time, host, owner, seen, asked, file, make, hosted: make(), constellation}
  await w.hosted.start()

  // A call as the Worker seals it, and its answer opened again.
  let sent = 0
  w.call = async (handle, op, body, token = null) => {
    const {route, seal: recipient} = w.hosted.voucher()
    const id = 'call_' + ++sent
    const key = await newKey()
    const envelope = await wrap({key, keyVersion: 1, workspace: route, recipient})
    const inner = canonical({id, key: text(key), token, handle, op, body})
    const sealed = text(await seal(key, ['hosted', 'call', id], Buffer.from(inner)))
    const reply = await w.hosted.receive({id, handle, box: {envelope, sealed}})
    return JSON.parse(Buffer.from(await open(key, ['hosted', 'reply', id], Buffer.from(reply, 'base64url'))).toString())
  }
  w.authorize = (handle, more = {}) =>
    w.call(handle, 'authorize', {
      handle,
      client,
      redirect,
      challenge: createHash('sha256').update(verifier).digest('base64url'),
      resource: `${address}/${w.hosted.route()}/c/${handle}/mcp`,
      state: 's'.repeat(64),
      browser: 'b'.repeat(64),
      ...more
    })
  const proof = {client: client.id, document: client.document}
  w.refresh = (handle, refresh) => w.call(handle, 'token', {grant: 'refresh_token', refresh, ...proof})
  // An address, the owner's yes, and the first pair of tokens.
  w.connect = async label => {
    const {connection} = await w.hosted.open({label, requester: owner, confirmed: {passport: true, owner: true}})
    assert.equal((await w.authorize(connection)).ok, true)
    asked.at(-1).yes()
    await settle()
    const {code} = await w.authorize(connection)
    const pair = await w.call(connection, 'token', {grant: 'authorization_code', code, verifier, redirect, ...proof})
    assert.equal(pair.ok, true, pair.code)
    return {connection, code, ...pair}
  }
  return w
}

test('route is the hash of the sign key. A voucher with one changed byte, a past one and one of an older generation do not verify', async t => {
  const w = await world(t)
  const voucher = w.hosted.voucher()
  const key = Buffer.from(voucher.sign, 'base64url')
  assert.equal(voucher.route, createHash('sha256').update(key).digest('hex'))
  assert.equal(w.hosted.route(), voucher.route)
  assert.equal(voucher.expires, w.time.now() + 90000)
  const good = one =>
    verify(
      null,
      Buffer.from(canonical(['luma.hosted.v1', one.route, one.sign, one.seal, one.epoch, one.generation, one.expires])),
      createPublicKey({key: {kty: 'OKP', crv: 'Ed25519', x: one.sign}, format: 'jwk'}),
      Buffer.from(one.signature, 'base64url')
    )
  assert.equal(good(voucher), true)
  assert.equal(good({...voucher, expires: voucher.expires + 1}), false)
  assert.equal(good({...voucher, generation: voucher.generation + 1}), false)
  await w.hosted.endAll()
  assert.equal(w.hosted.voucher().generation, voucher.generation + 1)
})

test('each step of a connection is a call of host.change, and no clear token stands in hosted.json', async t => {
  const w = await world(t)
  const made = await w.hosted.open({label: 'far', requester: w.owner, confirmed: {passport: true, owner: true}})
  assert.equal(made.address, `${address}/${w.hosted.route()}/c/${made.connection}/mcp`)
  assert.equal(made.expires, w.time.now() + 600000)
  assert.equal(w.host.view.connection(made.connection).base, 'pending')
  assert.equal(statSync(w.file).mode & 0o777, 0o600)

  // Nothing pending under that handle, a client that is not on the list: no challenge is opened.
  assert.deepEqual(await w.authorize('conn_none'), {ok: false, code: 'not_connected'})
  const other = {...client, id: 'https://else.example/a.json', host: 'else.example'}
  assert.deepEqual(await w.authorize(made.connection, {client: other}), {ok: false, code: 'not_connected'})
  assert.equal(w.asked.length, 0)

  const first = await w.authorize(made.connection)
  assert.equal(first.approve, 'https://portal.example/approve#1')
  const {ask} = w.asked[0]
  assert.equal(ask.kind, 'grant')
  assert.equal(ask.connection, made.connection)
  const lines = ask.lines.map(line => line.text)
  assert.equal(lines.filter(line => line.includes('An "agent"')).length, 1)
  assert.ok(lines.includes('The operator of this door can read what passes through it and send as this connection.'))
  assert.ok(lines.includes('Sites this agent chooses will see this computer’s network address.'))
  assert.ok(lines.includes('Another program of that computer can take this answer.'))
  // A second one of another browser opens nothing and learns nothing. The page that waits is told to wait.
  assert.deepEqual(await w.authorize(made.connection, {browser: 'x'.repeat(64)}), {ok: false, code: 'not_connected'})
  assert.deepEqual(await w.authorize(made.connection), first)
  assert.equal(w.asked.length, 1)

  w.asked[0].yes()
  await settle()
  assert.deepEqual(w.seen.changes, ['setting', 'setting', 'make', 'regrant'])
  const record = w.host.view.connection(made.connection)
  assert.equal(record.base, 'active')
  assert.deepEqual(
    record.scopes.map(grant => grant.scope),
    ['status']
  )

  const {code} = await w.authorize(made.connection)
  const exchange = {grant: 'authorization_code', code, verifier, redirect, client: client.id, document: client.document}
  assert.equal((await w.call(made.connection, 'token', {...exchange, verifier: 'w'.repeat(43)})).ok, false)
  const pair = await w.call(made.connection, 'token', exchange)
  assert.equal(pair.ok, true)
  assert.equal(pair.expires, w.time.now() + 3600000)
  assert.equal(pair.scope, 'status')
  // A code counts once.
  assert.deepEqual(await w.call(made.connection, 'token', exchange), {ok: false, code: 'not_connected'})

  const kept = readFileSync(w.file, 'utf8')
  for (const clear of [code, pair.access, pair.refresh]) assert.equal(kept.includes(clear.split('.')[1]), false)
  assert.ok(kept.includes(createHash('sha256').update(pair.access).digest('hex')))

  const listed = await w.call(made.connection, 'list', null, pair.access)
  assert.equal(listed.ok, true)
  assert.ok(listed.tools.includes('luma_status'))
  const status = await w.call(made.connection, 'call', {tool: 'luma_status', input: {}}, pair.access)
  assert.equal(status.result.problem, null)
  // An access token lasts one hour, and a refresh token is no access token.
  assert.equal((await w.call(made.connection, 'list', null, pair.refresh)).ok, false)
  await w.time.advance(3600000)
  assert.deepEqual(await w.call(made.connection, 'list', null, pair.access), {ok: false, code: 'not_connected'})
})

test('resend within 60 s once while the new pair is unused, also after a restart. Then never, and a refresh token twice after that ends the connection', async t => {
  const w = await world(t)
  const first = await w.connect('far')
  const second = await w.refresh(first.connection, first.refresh)
  assert.equal(second.ok, true)
  assert.notEqual(second.refresh, first.refresh)

  // The host stops before its answer arrives, and the client asks again.
  w.hosted.close()
  w.hosted = w.make()
  await w.hosted.start()
  await w.time.advance(59000)
  const again = await w.refresh(first.connection, first.refresh)
  assert.deepEqual({access: again.access, refresh: again.refresh}, {access: second.access, refresh: second.refresh})
  assert.equal(readFileSync(w.file, 'utf8').includes(second.refresh.split('.')[1]), false)
  assert.equal(w.host.view.connection(first.connection).base, 'active')

  // Once: the third time is a token that was used twice.
  assert.deepEqual(await w.refresh(first.connection, first.refresh), {ok: false, code: 'not_connected'})
  assert.deepEqual(w.seen.ends, [first.connection])
  assert.equal(w.host.view.connection(first.connection).base, 'ended')
  assert.equal((await w.call(first.connection, 'list', null, second.access)).ok, false)
})

test('the copy for a resend is gone after a pause, and a changed client document refuses a refresh', async t => {
  const w = await world(t)
  const first = await w.connect('far')
  const changed = await w.call(first.connection, 'token', {
    grant: 'refresh_token',
    refresh: first.refresh,
    client: client.id,
    document: 'e'.repeat(64)
  })
  assert.deepEqual(changed, {ok: false, code: 'not_connected'})
  assert.equal((await w.refresh(first.connection, first.refresh)).ok, true)
  const pause = {op: 'pause', id: first.connection, record: null, by: 'owner', confirmed: null}
  assert.equal((await w.host.change({requester: w.owner, change: pause})).ok, true)
  assert.equal((await w.refresh(first.connection, first.refresh)).ok, false)
  assert.equal(
    JSON.parse(readFileSync(w.file, 'utf8')).tokens.some(row => row.resend !== null),
    false
  )
})

test('endAll ends each older token, and the generation is still up after a restart. A local handle and an action over the ceiling are refused', async t => {
  const w = await world(t)
  const first = await w.connect('far')

  // A tool whose rows all say no for this door never reaches the engine, with a good token too.
  const {actions} = w.host.parts.registry
  const nameOf = row => (row.family === 'none' ? row.id.replaceAll('.', '_') : row.family)
  const closed = nameOf(
    actions.find(row => actions.filter(one => nameOf(one) === nameOf(row)).every(one => one.door.hosted === 'no'))
  )
  const over = await w.call(first.connection, 'call', {tool: closed, input: {}}, first.access)
  assert.equal(over.result.problem, 'unsupported')
  assert.deepEqual(w.seen.tools, [])
  // The class has no way to a setting, a card or a connection: its ops are the five.
  assert.equal((await w.call(first.connection, 'setting', {on: true}, first.access)).ok, false)

  // A connection of the local door is not reached by its ID, with the token of another too.
  const local = connectionRecord({
    id: 'conn_local',
    constellation: w.constellation,
    label: 'near',
    registryRevision: w.host.parts.registry.revision
  })
  const change = {op: 'make', id: local.id, record: local, by: null, confirmed: {passport: true, owner: true}}
  assert.equal((await w.host.change({requester: w.owner, change})).ok, true)
  assert.deepEqual(await w.call('conn_local', 'list', null, first.access), {ok: false, code: 'not_connected'})

  const before = w.hosted.voucher().generation
  const {reports} = await w.hosted.endAll()
  assert.deepEqual(
    reports.map(report => [report.connection, report.state]),
    [[first.connection, 'ended']]
  )
  assert.equal(w.host.view.connection('conn_local').base, 'active')
  assert.equal((await w.call(first.connection, 'list', null, first.access)).ok, false)
  w.hosted.close()
  w.hosted = w.make()
  await w.hosted.start()
  assert.equal(w.hosted.voucher().generation, before + 1)
})

test('a cut file keeps the door shut and is not replaced', async t => {
  const w = await world(t)
  const first = await w.connect('far')
  const cut = readFileSync(w.file, 'utf8').slice(0, 40)
  writeFileSync(w.file, cut)
  w.hosted.close()
  w.hosted = w.make()
  await w.hosted.start()
  assert.deepEqual(await w.call(first.connection, 'list', null, first.access), {ok: false, code: 'not_connected'})
  await assert.rejects(w.hosted.open({label: 'next', requester: w.owner, confirmed: {passport: true, owner: true}}))
  assert.equal(readFileSync(w.file, 'utf8'), cut)
  assert.equal(existsSync(w.file + '.new'), false)
})
