// SOURCES of Contract 5.21: the states of the local and the linked graph, the calls of changed, the ops of a lesson
// and the rule of credentials of hub/universe.js. Everything is made up, and each world lies in a folder of its own.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync, readdirSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tempFolder} from '../support/temp.js'
import {credentialIn, universeRuntime, universeSources} from '../../hub/universe.js'
import {looksLikeCredential} from '../../hub/engine-workflow.js'
import {sensitive as handoffRule} from '../../hub/agent-handoffs.js'
import {importUniverseKey, sealUniverseBytes, sealUniverseGraph} from '../../web/universe-crypto.js'
import {newUniverse} from '../../web/universe-client.js'

// 24 December 2026, 10:00 UTC
const T0 = 1798106400000
const minute = 60_000
const subject = '11111111-2222-4333-8444-555555555555'
const project = {url: 'https://lumatest.supabase.co', publishableKey: ['sb', 'publishable', 'madeupmadeup'].join('_')}
const scope = project.url + '/auth/v1/' + subject
const dataKey = Buffer.alloc(32, 7).toString('base64url')
const first = '00000000-0000-4000-8000-000000000001'
const other = '00000000-0000-4000-8000-000000000002'
const entry = {
  id: '00000000-0000-4000-8000-0000000000e1',
  title: 'Harbour checklist',
  text: 'Check the moorings before the demo.',
  kind: 'Note',
  tags: [],
  themes: [],
  use: 'reference',
  apply: 'relevant',
  scope: '',
  related: [],
  design: 'amber'
}
const graphWith = (...entries) => ({...newUniverse(), entries})
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const token = expires =>
  [
    part({alg: 'none'}),
    part({sub: subject, iss: project.url + '/auth/v1', role: 'authenticated', exp: expires / 1000}),
    'made-up'
  ].join('.')
const sealed = async (version, graph) => ({
  version,
  ciphertext: await sealUniverseGraph(await importUniverseKey(dataKey), version, graph)
})

// The account's database and its file store, as hub/universe-store.js asks them.
function account() {
  const state = {row: null, originals: new Map(), down: false}
  const answer = (status, body, bytes) => ({
    ok: status < 300,
    status,
    redirected: false,
    json: async () => body,
    headers: {get: () => String(bytes?.length ?? 0)},
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)
  })
  const fetcher = async (url, {method = 'GET', body} = {}) => {
    if (state.down) return answer(503, null)
    const path = url.slice(project.url.length)
    if (path.startsWith('/rest/v1/rpc/session_active')) return answer(200, true)
    if (path.startsWith('/storage/v1/object/authenticated/')) {
      const bytes = state.originals.get(path.split('/').pop())
      return bytes ? answer(200, null, bytes) : answer(404, null)
    }
    if (method === 'GET') return answer(200, state.row ? [state.row] : [])
    const expected = /version=eq\.([0-9a-f-]{36})/.exec(path)?.[1] ?? null
    if ((state.row?.version ?? null) !== expected) return answer(200, [])
    state.row = JSON.parse(body)
    return answer(200, [{version: state.row.version}])
  }
  return {state, fetcher}
}

function world(t, {adapters = null} = {}) {
  t.mock.timers.enable({apis: ['Date'], now: T0})
  const dir = tempFolder(t)
  const net = account()
  const touched = []
  const watched = name => new Proxy({}, {get: (_, key) => (touched.push(name + '.' + String(key)), undefined)})
  const hub = {
    file: join(dir, 'luma.json'),
    data: {cloud: {machineId: 'a'.repeat(32), key: 'made-up'}, devices: []},
    save() {},
    adapters,
    agent: watched('agent'),
    ai: watched('ai')
  }
  const sent = []
  const cloud = {
    signedIn: true,
    pairingOwner: self => self === 'web',
    send: async message => (sent.push(message), {ok: true})
  }
  const runtime = universeRuntime(hub, cloud, {fetcher: net.fetcher})
  const sources = universeSources({dir, hub, fetcher: net.fetcher})
  return {dir, net, hub, cloud, sent, runtime, sources, touched}
}

// What the owner's unlocked page does: it asks for a challenge and answers it with the access of the account.
async function enrol(w, expires, {automatic = false} = {}) {
  const {challenge} = await w.runtime.enrollment('web', {op: 'start', ...(automatic ? {automatic: true} : {})})
  const wrapping = await crypto.subtle.importKey(
    'spki',
    Buffer.from(w.sent.at(-1).publicKey, 'base64url'),
    {name: 'RSA-OAEP', hash: 'SHA-256'},
    false,
    ['wrapKey']
  )
  const envelope = await crypto.subtle.generateKey({name: 'AES-GCM', length: 256}, true, ['encrypt'])
  const key = Buffer.from(await crypto.subtle.wrapKey('raw', envelope, wrapping, 'RSA-OAEP')).toString('base64url')
  const iv = Buffer.alloc(12, 3)
  const content = Buffer.from(JSON.stringify({jwt: token(expires), scope, project, expires}))
  const box = await crypto.subtle.encrypt(
    {name: 'AES-GCM', iv, additionalData: Buffer.from('luma.universe.enroll.v1:' + challenge)},
    envelope,
    content
  )
  return w.runtime.enrollment('web', {
    op: 'finish',
    challenge,
    key,
    box: Buffer.concat([iv, Buffer.from(box)]).toString('base64url'),
    dataKey
  })
}

const files = dir => readdirSync(dir, {recursive: true}).sort()
const refusal = (status, code) => error => error.status === status && error.code === code

test('pause, resume, expiry by the clock, removal, another account and a failed read each give their state, and local stays open through all of them', async t => {
  const w = world(t)
  const {local, linked} = w.sources
  await w.runtime.local.connection()
  w.net.state.row = await sealed(first, graphWith(entry))
  let edits = 0
  // The local graph is read and edited, whatever the linked one stands at.
  const localHolds = async () => {
    assert.equal(local.state(), 'open')
    const {version, graph} = await local.read()
    const title = 'Local note ' + ++edits
    await local.write({expected: version, graph: {...graph, entries: [...graph.entries, {...entry, title}]}})
    assert.equal((await local.read()).graph.entries.at(-1).title, title)
  }

  assert.equal(linked.state(), 'none')
  assert.equal(linked.until(), null)
  await assert.rejects(linked.read(), refusal(404, 'not_found'))
  await localHolds()

  const expires = T0 + 60 * minute
  assert.deepEqual(await enrol(w, expires), {expires})
  assert.equal(linked.state(), 'open')
  assert.equal(linked.until(), expires)
  assert.equal(await linked.version(), first)
  assert.deepEqual(await linked.read(), {scope, version: first, graph: graphWith(entry)})
  await localHolds()

  w.net.state.down = true
  await assert.rejects(linked.read())
  assert.equal(linked.state(), 'offline')
  assert.equal(linked.until(), expires)
  await localHolds()
  w.net.state.down = false
  assert.equal((await linked.read()).version, first)
  assert.equal(linked.state(), 'open')

  // Pause sync and the removal of the enrolment are one op of today: remove.
  assert.deepEqual(await w.runtime.enrollment('web', {op: 'remove'}), {ok: true, paused: true})
  assert.equal(linked.state(), 'paused')
  assert.equal(linked.until(), null)
  assert.equal(await linked.version(), null)
  await assert.rejects(linked.read(), refusal(503, 'universe_locked'))
  await assert.rejects(linked.write({expected: first, graph: graphWith()}), refusal(503, 'universe_locked'))
  await assert.rejects(enrol(w, expires, {automatic: true}), error => error.status === 409)
  assert.equal(linked.state(), 'paused')
  await localHolds()

  assert.deepEqual(await enrol(w, expires), {expires})
  assert.equal(linked.state(), 'open')
  assert.equal((await linked.read()).version, first)

  t.mock.timers.setTime(expires - 1)
  assert.equal(linked.state(), 'open')
  t.mock.timers.setTime(expires)
  assert.equal(linked.state(), 'expired')
  assert.equal(linked.until(), expires)
  await assert.rejects(linked.read(), refusal(503, 'universe_locked'))
  await localHolds()

  const later = expires + 60 * minute
  await enrol(w, later)
  assert.equal(linked.state(), 'open')
  const bound = w.hub.data.cloud.universeAccount
  w.hub.data.cloud.universeAccount = createHash('sha256').update('another account').digest('base64url')
  assert.equal(linked.state(), 'none')
  assert.equal(linked.until(), null)
  await assert.rejects(linked.read(), refusal(404, 'not_found'))
  await localHolds()
  w.hub.data.cloud.universeAccount = bound
  assert.equal(linked.state(), 'open')
  w.hub.data.cloud.signedOut = true
  assert.equal(linked.state(), 'none')
  await localHolds()
  assert.equal(w.net.state.row.version, first)
})

test('renewal near expiry keeps the graph open, and a scheduled run of today reads it', async t => {
  const w = world(t)
  w.net.state.row = await sealed(first, graphWith(entry))
  const expires = T0 + 60 * minute
  await enrol(w, expires)
  t.mock.timers.setTime(expires - 5 * minute)
  const renewed = expires + 60 * minute
  assert.deepEqual(await enrol(w, renewed, {automatic: true}), {expires: renewed})
  assert.deepEqual(await w.runtime.enrollment('web', {op: 'status'}), {expires: renewed})
  t.mock.timers.setTime(expires + 30 * minute)
  assert.equal(w.sources.linked.state(), 'open')
  assert.equal(w.sources.linked.until(), renewed)
  const context = await w.runtime.prepare({self: 'mac'}, 'Go through the Harbour checklist', undefined, {})
  assert.deepEqual(context, [
    {origin: 'linked', id: entry.id, title: entry.title, text: entry.text, instruction: false}
  ])
  t.mock.timers.setTime(renewed)
  assert.equal(w.sources.linked.state(), 'expired')
  assert.deepEqual(await w.runtime.prepare({self: 'mac'}, 'Go through the Harbour checklist', undefined, {}), [])
})

test('changed is called once after a commit and after each change of access, and an error of it changes no answer', async t => {
  const calls = []
  const knowledge = {
    // It fails in both ways that a function can.
    changed(origin) {
      calls.push(origin)
      if (calls.length % 2) throw Error('made up')
      return Promise.reject(Error('made up'))
    }
  }
  const w = world(t, {adapters: {knowledge}})
  const since = () => calls.splice(0)
  const key = await importUniverseKey(dataKey)
  w.net.state.row = await sealed(first, graphWith(entry))

  // A commit of the local graph through today's store, which the app's route and the relay's transfer both write by.
  const {store, dataKey: localKey} = await w.runtime.local.connection()
  const {row} = await store.read()
  const next = {
    expected: row.version,
    version: other,
    ciphertext: await sealUniverseGraph(await importUniverseKey(localKey), other, graphWith(entry))
  }
  assert.deepEqual(since(), [])
  await store.write(next)
  assert.deepEqual(since(), ['local'])
  assert.throws(
    () => store.write(next),
    error => error.status === 409
  )
  assert.deepEqual(since(), [])
  assert.match((await w.sources.local.write({expected: other, graph: graphWith()})).version, /^[0-9a-f-]{36}$/)
  assert.deepEqual(since(), ['local'])

  const expires = T0 + 60 * minute
  assert.deepEqual(await enrol(w, expires), {expires})
  assert.deepEqual(since(), ['linked'])
  const renewed = expires + minute
  assert.deepEqual(await enrol(w, renewed, {automatic: true}), {expires: renewed})
  assert.deepEqual(since(), ['linked'])

  const hubStore = (await w.runtime.connection('mac')).store
  await hubStore.write({expected: first, version: other, ciphertext: await sealUniverseGraph(key, other, graphWith())})
  assert.deepEqual(since(), ['linked'])
  await assert.rejects(
    hubStore.write({expected: first, version: other, ciphertext: w.net.state.row.ciphertext}),
    error => error.status === 409
  )
  assert.deepEqual(since(), [])
  await w.sources.linked.write({expected: other, graph: graphWith(entry)})
  assert.deepEqual(since(), ['linked'])

  assert.deepEqual(await w.runtime.enrollment('web', {op: 'remove'}), {ok: true, paused: true})
  assert.deepEqual(since(), ['linked'])
  assert.deepEqual(await w.runtime.enrollment('web', {op: 'status'}), {paused: true})
  assert.deepEqual(since(), [])
  assert.deepEqual(await enrol(w, renewed), {expires: renewed})
  assert.deepEqual(since(), ['linked'])

  // The end of an account is seen at the next call of the runtime, once.
  w.cloud.signedIn = false
  w.runtime.wants('mac', 'hello')
  assert.deepEqual(since(), ['linked'])
  w.runtime.wants('mac', 'hello')
  assert.deepEqual(since(), [])
})

test('write under an old version: 409 stale and nothing written', async t => {
  const calls = []
  const w = world(t, {adapters: {knowledge: {changed: origin => calls.push(origin)}}})
  await w.runtime.local.connection()
  w.net.state.row = await sealed(first, graphWith(entry))
  await enrol(w, T0 + 60 * minute)
  calls.length = 0
  const graphFile = join(w.dir, 'local-universe', 'graph.json')
  const before = readFileSync(graphFile, 'utf8')
  const row = w.net.state.row

  await assert.rejects(w.sources.local.write({expected: other, graph: graphWith(entry)}), refusal(409, 'stale'))
  await assert.rejects(w.sources.linked.write({expected: other, graph: graphWith()}), refusal(409, 'stale'))
  assert.equal(readFileSync(graphFile, 'utf8'), before)
  assert.equal(w.net.state.row, row)
  assert.deepEqual(calls, [])
  assert.equal(w.sources.linked.state(), 'open')

  const {version} = await w.sources.linked.write({expected: first, graph: graphWith()})
  assert.deepEqual(await w.sources.linked.read(), {scope, version, graph: graphWith()})
  assert.equal(await w.sources.linked.version(), version)
})

test('words gives the text of the text originals of an entry and leaves out a picture and a file that is gone', async t => {
  const w = world(t)
  const {store, dataKey: localKey} = await w.runtime.local.connection()
  const key = await importUniverseKey(localKey)
  const ids = [3, 4, 5].map(n => '00000000-0000-4000-8000-00000000000' + n)
  const put = async (id, text) =>
    store.original('PUT', id, Buffer.from(await sealUniverseBytes(key, 'original', id, Buffer.from(text))))
  await put(ids[0], 'The first page.')
  await put(ids[1], 'not a picture, but it is called one')
  const file = (id, type) => ({id, name: 'made-up', type})
  const words = await w.sources.local.words({
    ...entry,
    original: file(ids[0], 'text/plain'),
    files: [file(ids[1], 'image/png'), file(ids[2], 'text/markdown')]
  })
  assert.equal(words, 'The first page.')
  assert.equal(await w.sources.local.words(entry), '')
})

test('with the adapter there the review after a turn does not run', async t => {
  const w = world(t, {adapters: {knowledge: {changed() {}, lesson: async () => ({ok: true})}}})
  w.touched.length = 0
  assert.equal(w.runtime.review({self: 'mac', chatId: 'c', turnId: 't'}, {text: 'done'}), undefined)
  assert.deepEqual(w.touched, [])
  assert.deepEqual(files(w.dir), [])
})

test('no function of a SOURCE makes a key, a graph or a file over an empty folder, with and without the adapter', async t => {
  for (const adapters of [null, {knowledge: null}, {knowledge: {changed() {}}}]) {
    const dir = tempFolder(t)
    const net = account()
    const hub = {file: join(dir, 'luma.json'), data: {cloud: {machineId: 'a'.repeat(32)}}, adapters}
    const sources = universeSources({dir, hub, fetcher: net.fetcher})
    for (const source of [sources.local, sources.linked]) {
      assert.equal(source.state(), 'none')
      assert.equal(source.until(), null)
      assert.equal(await source.version(), null)
      await assert.rejects(source.read(), refusal(404, 'not_found'))
      await assert.rejects(source.words(entry), refusal(404, 'not_found'))
      await assert.rejects(source.write({expected: null, graph: graphWith(entry)}), refusal(404, 'not_found'))
    }
    assert.deepEqual(files(dir), [])
    assert.equal(net.state.row, null)
  }

  // A key without its document is locked, and no fresh graph is laid over it.
  const w = world(t)
  await w.runtime.local.connection()
  const graphFile = join(w.dir, 'local-universe', 'graph.json')
  rmSync(graphFile)
  const left = files(w.dir)
  assert.equal(w.sources.local.state(), 'locked')
  assert.equal(await w.sources.local.version(), null)
  await assert.rejects(w.sources.local.read(), refusal(503, 'universe_locked'))
  await assert.rejects(w.sources.local.write({expected: null, graph: graphWith()}), refusal(503, 'universe_locked'))
  assert.deepEqual(files(w.dir), left)
})

test('hub.adapters with knowledge null: strict is true, the review after a turn does not run, and lesson-undo and lesson-choose are refused with 503 coordinator_offline', async t => {
  const w = world(t, {adapters: {knowledge: null}})
  w.touched.length = 0
  assert.equal(w.runtime.review({self: 'mac', chatId: 'c', turnId: 't'}, {text: 'done'}), undefined)
  assert.deepEqual(w.touched, [])
  for (const op of ['lesson-undo', 'lesson-choose'])
    await assert.rejects(w.runtime.enrollment('web', {op, event: 'les_made_up'}), refusal(503, 'coordinator_offline'))

  // changed does nothing, and the other routes of today over a graph go on.
  w.net.state.row = await sealed(first, graphWith(entry))
  const expires = T0 + 60 * minute
  assert.deepEqual(await enrol(w, expires), {expires})
  assert.deepEqual(await w.runtime.enrollment('web', {op: 'status'}), {expires})
  assert.equal(w.sources.linked.state(), 'open')
  const {store} = await w.runtime.local.connection()
  assert.match((await store.read()).row.version, /^[0-9a-f-]{36}$/)
  assert.equal(w.sources.local.state(), 'open')
})

test('lesson-undo and lesson-choose go to the adapter for the owner alone, and with no adapter they are refused', async t => {
  const asked = []
  const lesson = async (op, data) => (asked.push([op, data]), {ok: true, op})
  const w = world(t, {adapters: {knowledge: {changed() {}, lesson}}})
  const undo = {op: 'lesson-undo', event: 'les_made_up'}
  const choose = {op: 'lesson-choose', event: 'les_made_up', universe: first}
  assert.deepEqual(await w.runtime.enrollment('mac', undo), {ok: true, op: 'lesson-undo'})
  assert.deepEqual(await w.runtime.enrollment('web', choose), {ok: true, op: 'lesson-choose'})
  assert.deepEqual(asked, [
    ['lesson-undo', undo],
    ['lesson-choose', choose]
  ])
  await assert.rejects(w.runtime.enrollment('guest', undo), error => error.status === 403)
  assert.equal(asked.length, 2)

  w.hub.adapters = null
  await assert.rejects(w.runtime.enrollment('web', undo), refusal(503, 'coordinator_offline'))
})

// Made up, and put together from parts so that no scan takes one for a real secret.
const chars = 'Qm4Tz9Lw2Hx7Rd5Kp8Nc3Jv6'
const code = ['ABCD', 'EFGH', 'JKMN', 'PQRS', 'TVWX', 'YZ23']
const forms = {
  key: ['sk-', 'xai-', 'ghp' + '_', 'github' + '_pat_', 'AI' + 'za'].map(prefix => 'Use ' + prefix + chars + ' here.'),
  bearer: ['Authorization: Bearer ' + chars],
  'private key': ['-----BEGIN ' + 'PRIVATE KEY-----', '-----BEGIN RSA ' + 'PRIVATE KEY-----'],
  'signed token': [['eyJ' + 'hbGciOiJIUzI1', 'eyJzdWIiOiIxMjM0', 'c2lnbmF0dXJl'].join('.')],
  invitation: [code.join('-'), code.join(''), 'luma://' + 'pair?k=abc', 'https://example.com/#join=abc']
}
const harmless = [
  '',
  'The checks pass and hosting is ready.',
  'Meet on 24 December 2026 at 10:30.',
  'See https://example.com/docs/setup for the steps.',
  'Commit 1a8afe2 merged the branch.',
  'The invoice total is 1,240.50 dollars.'
]

test('credentialIn finds a key, a bearer, a private key, a signed token and an invitation by its form, and lets pass a sentence that names a password or a code, a user name in an address, a short number, a digest and a UUID', () => {
  for (const [form, texts] of Object.entries(forms))
    for (const text of texts) assert.equal(credentialIn(text), true, form + ', ' + text.length + ' characters')
  const passes = [
    'The password is on the desk.',
    'Enter the verification code on your phone.',
    'Write to sam@example.com or open https://sam@example.com/notes.',
    'Room 481 516 is free.',
    'Digest ' + createHash('sha256').update('made up').digest('hex'),
    'id 123e4567-e89b-12d3-a456-426614174000 was saved',
    ...harmless
  ]
  for (const text of passes) assert.equal(credentialIn(text), false, text)
  assert.equal(credentialIn(undefined), false)
  assert.equal(credentialIn(null), false)
})

test('credentialIn agrees with hub/agent-handoffs.js and hub/engine-workflow.js on one list of keys, invitations and harmless texts (gate list 50)', () => {
  // The rule of a step is stricter on prose, on purpose (tests/engine/credential-rule.test.js). On this list all agree.
  const list = [
    ...forms.key.map(text => [text, true]),
    ...forms.invitation.map(text => [text, true]),
    ...harmless.map(text => [text, false])
  ]
  for (const [text, is] of list) {
    assert.equal(credentialIn(text), is, 'universe, ' + text.length + ' characters')
    assert.equal(looksLikeCredential(text), is, 'workflow, ' + text.length + ' characters')
    assert.equal(handoffRule(text), is, 'handoffs, ' + text.length + ' characters')
  }
})
