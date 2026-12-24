// Contract 5.10, PUT TOGETHER. The provider is a function in memory: no network, no program, no account.
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {existsSync} from 'node:fs'
import {join, sep} from 'node:path'
import test from 'node:test'
import {openEngine} from '../../hub/cutover.js'
import {createProducts} from '../../hub/engine-products.js'
import {createProgram} from '../../hub/model-program.js'
import {
  connectionsOf,
  guardedCodexReader,
  limitsMachine,
  machineScan,
  providerPorts,
  todayOf
} from '../../hub/provider-ports.js'
import {providerStore} from '../../hub/provider-store.js'
import {clock, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const ACCOUNT = '11111111-1111-4111-8111-111111111111',
  WORKSPACE = '22222222-2222-4222-8222-222222222222'
const START = 1_800_000_000_000
const keychain = async () => ({key: Buffer.alloc(32, 7).toString('base64')})
const KEY = 'sk-test-' + 'a'.repeat(24)
const never = () => new Promise(() => {})

// ---------------------------------------------------------------- the provider in memory

const sse = event => 'data: ' + JSON.stringify(event) + '\n\n'
const delta = text => sse({type: 'response.output_text.delta', delta: text})
const completed = sse({type: 'response.completed', response: {usage: {input_tokens: 3, output_tokens: 1}}})

// A stream that gives each piece when it is asked for. A function in the list is waited for first.
function stream(pieces, signal) {
  let at = 0
  return new Response(
    new ReadableStream(
      {
        start(controller) {
          signal?.addEventListener('abort', () => controller.error(Error('aborted')), {once: true})
        },
        async pull(controller) {
          while (typeof pieces[at] === 'function') await pieces[at++]()
          if (at >= pieces.length) return controller.close()
          controller.enqueue(Buffer.from(pieces[at++]))
        }
      },
      {highWaterMark: 0}
    )
  )
}

function server(answer = () => [delta('Hi'), completed]) {
  const seen = []
  const fetcher = async (url, options = {}) => {
    // What a model of Anthropic can write, asked before its first answer.
    if (String(url).includes('/v1/models/')) return Response.json({})
    seen.push({url: String(url), body: options.body ? JSON.parse(options.body) : null})
    return stream(answer(String(url)), options.signal)
  }
  return {seen, fetcher}
}

// ---------------------------------------------------------------- today's hub, and a host over it

async function save(dir, provider, row, apiKey = KEY) {
  const store = providerStore(dir, keychain, 'ai')
  const sealed = await store.seal(provider, row.endpoint, apiKey)
  store.save({...store.all(), [provider]: {...row, sealed}})
}

function todayHub({variants = {}} = {}) {
  return {
    data: {usage: {}},
    identity: () => ({id: 'owner'}),
    devices: () => [
      {
        id: 'mac',
        name: 'Test Mac',
        platform: 'macos',
        accountId: 'owner',
        shared: false,
        online: true,
        capabilities: ['note'],
        tokenDigest: 'digest-of-a-token'
      }
    ],
    ai: {
      agentVariants: id => Object.keys(variants[id] ?? {}).map(each => ({id: each})),
      agentModel: id => ({model: Object.values(variants).find(each => id in each)?.[id]})
    }
  }
}

const emptyScan = async () => ({programs: {}, clients: [], models: [], servers: [], connections: []})
// A scan that finds the saved connections and nothing else.
const savedScan = dir => async () => ({
  ...(await emptyScan()),
  connections: connectionsOf(providerStore(dir, keychain, 'ai').all(), todayHub().ai)
})

async function host(t, {dir = tempFolder(t), fetcher, scan = never, hub = todayHub(), before, tick, ...more} = {}) {
  tick ??= clock({at: START})
  const ports = providerPorts({clock: tick, fetcher, scan, ...more})
  const made = {dir, hub, keychain, fetcher, think: null}
  const engine = await openEngine({
    dir,
    made,
    engine: {
      classes: {providers: 'v1'},
      account: ACCOUNT,
      workspace: WORKSPACE,
      program: 'test',
      doors: ports.doors,
      attach: async args => {
        await before?.(args.host)
        return ports.attach(args)
      },
      ports: {
        link: {send: async () => ({ok: false}), close() {}},
        models: ports.models,
        catalogue: ports.catalogue,
        products: createProducts({kinds: []}),
        web: {},
        clock: tick,
        random: random('ports')
      }
    }
  })
  assert.equal(engine.fault, null)
  t.after(() => engine.close())
  const call = async (entry, input) => engine.door.handle({surface: 'app', body: {entry, input}})
  const own = engine.host.machine
  const list = async () => (await call('providers.list', {})).value
  const choose = (name, value) => call('providers.choose', {name, value})
  // The owner's yes and the choice of the model, as the page makes them.
  async function agree(provider, model) {
    const listed = (await list()).machines[0].providers.find(each => each.provider === provider)
    await choose(`providers.consent.${own}.${provider}`, {name: listed.label, to: listed.to})
    await choose('route.role.reasoning-only', {machine: own, provider, model, effort: null, mode: null})
  }
  let asked = 0
  const ask = async (extra = {}) => {
    const key = `0f1e2d3c-4b5a-4968-8776-6554433${String(++asked).padStart(5, '0')}`
    const answered = await call('start', {action: 'luma.ask', input: {text: 'hello'}, key, ...extra})
    return answered.result
  }
  return {dir, engine, ports, made, tick, call, own, list, choose, agree, ask}
}

const answerOf = result => result.data.find(each => each.kind === 'answer')?.value
const usageRows = h => h.engine.host.view.activity().filter(entry => entry.kind === 'usage')

async function openaiHost(t, {model = 'm-1', ...options} = {}) {
  const dir = tempFolder(t)
  await save(dir, 'openai', {model})
  const h = await host(t, {dir, ...options})
  await h.agree('openai', model)
  return h
}

// A wait of the door runs on the scripted clock.
async function waited(h, promise, ms = 30_000) {
  let value, done
  promise.then(found => {
    value = found
    done = true
  })
  for (let spent = 0; !done && spent < ms; spent += 100) await h.tick.advance(100)
  assert.ok(done, 'the door answered')
  return value
}

// ---------------------------------------------------------------- turns

test('openEngine with these ports over a made-up profile and the fake server: a greeting ends done, after one call, and its first delta is read at the door before the last', async t => {
  let release
  const gate = new Promise(done => (release = done))
  const fake = server(() => [delta('Hi'), () => gate, delta(' there'), completed])
  const h = await openaiHost(t, {fetcher: fake.fetcher})

  const started = await waited(h, h.ask({wait: 1}))
  assert.equal(started.state, 'running')
  const {operation, run} = started.ids
  const deltas = () =>
    h.engine.host.parts.journal
      .after(run, 0)
      .filter(entry => entry.type === 'event' && entry.name === 'delta')
      .map(entry => entry.value)
  for (let turn = 0; !deltas().length && turn < 100; turn++) await h.tick.advance(100)
  assert.deepEqual(deltas(), ['Hi'])

  release()
  const ended = await waited(h, h.call('inspect', {operation, wait: 20}))
  assert.equal(ended.result.state, 'done')
  assert.equal(answerOf(ended.result), 'Hi there')
  assert.equal(fake.seen.length, 1)
})

test('a restart: choices, kept catalogue and imported block are there, takeOver does not run again, and the first turn waits for no scan', async t => {
  const fake = server()
  const dir = tempFolder(t)
  await save(dir, 'openai', {model: 'm-1'})
  const first = await host(t, {dir, fetcher: fake.fetcher, scan: savedScan(dir)})
  await first.agree('openai', 'm-1')
  await first.ports.catalogue.refresh(first.own)
  await first.tick.advance(100)
  const text = JSON.stringify({v: 1, at: 0, counted: 'earlier', accounts: {}})
  const row = {
    id: 'text_usage',
    author: {kind: 'luma', id: 'none', label: 'none'},
    text,
    bytes: Buffer.byteLength(text),
    sha: 'sha256:' + '0'.repeat(64)
  }
  await first.engine.host.parts.journal.transact(() => ({changes: [{table: 'texts', id: 'text_usage', value: row}]}), {
    flush: true,
    lane: 'owner'
  })
  const imported = first.engine.host.view.setting('providers.imported')
  const kept = first.engine.host.view.setting('providers.catalogue.' + first.own)
  assert.ok(kept)
  await first.engine.close()

  const tick = clock({at: START + 1000})
  const second = await host(t, {dir: first.dir, fetcher: fake.fetcher, scan: never, tick})
  const {view} = second.engine.host
  assert.deepEqual(view.setting('providers.imported'), imported)
  assert.equal(view.text('text_usage').text, text)
  const listed = await second.list()
  assert.equal(listed.choices.find(each => each.name === 'route.role.reasoning-only').pin.model, 'm-1')
  assert.equal(listed.machines[0].providers[0].provider, 'openai')
  assert.equal((await waited(second, second.ask())).state, 'done')
})

test('a freshly imported folder with the API choice saved:<p>:<24 hex> as its choice: the first turn after the start uses that model, before any scan has ended', async t => {
  const id = 'saved:openai:' + 'a'.repeat(24)
  const dir = tempFolder(t)
  await save(dir, 'openai', {model: 'm-1', discovery: {scope: 'scope', models: ['m-2']}})
  const {read} = await import('../../hub/import-providers.js')
  const data = {profile: {intelligence: true}, agentSettings: {enabled: true, provider: id}}
  const {rows} = await read({data, machine: 'mac'})
  const fake = server()
  const h = await host(t, {
    dir,
    fetcher: fake.fetcher,
    scan: never,
    hub: todayHub({variants: {'saved:openai': {[id]: 'm-2'}}}),
    before: ({parts}) =>
      parts.journal.transact(
        () => ({changes: rows.map(row => ({table: row.table, id: row.id, value: JSON.parse(row.text)}))}),
        {flush: true, lane: 'owner'}
      )
  })
  assert.equal((await waited(h, h.ask())).state, 'done')
  assert.equal(fake.seen[0].body.model, 'm-2')
})

test('the address of a saved row changes, and then its key: each time the very next turn, with no scan between, is refused until a new yes, and the fake server has seen no request', async t => {
  const dir = tempFolder(t)
  const row = {model: 'm-1', endpoint: 'https://one.example.invalid/v1/'}
  await save(dir, 'ollama-custom', row)
  const fake = server(() => [sse({choices: [{delta: {content: 'Hi'}, finish_reason: 'stop'}]}), 'data: [DONE]\n\n'])
  const h = await host(t, {dir, fetcher: fake.fetcher})

  for (const change of [{endpoint: 'https://two.example.invalid/v1/'}, {key: 'sk-test-' + 'b'.repeat(24)}]) {
    await h.agree('ollama-custom', 'm-1')
    const before = fake.seen.length
    await save(dir, 'ollama-custom', {...row, ...(change.endpoint ? {endpoint: change.endpoint} : {})}, change.key)
    const refused = await waited(h, h.ask())
    assert.notEqual(refused.state, 'done')
    assert.equal(fake.seen.length, before)
  }
})

test('a stop after the fake server has sent the usage of the start of an answer: the run is stopped, its call is journalled cancelled with that usage, and the usage row has it', async t => {
  let sent
  const read = new Promise(done => (sent = done))
  const fake = server(() => [
    sse({type: 'message_start', message: {usage: {input_tokens: 41, output_tokens: 1}}}),
    () => (sent(), never())
  ])
  const dir = tempFolder(t)
  await save(dir, 'anthropic', {model: 'm-1'})
  const h = await host(t, {dir, fetcher: fake.fetcher})
  await h.agree('anthropic', 'm-1')
  const started = await waited(h, h.ask({wait: 1}))
  await read
  await h.tick.advance(100)
  await waited(h, h.call('stop', {operation: started.ids.operation}))
  await h.tick.advance(1000)

  const [{row}] = usageRows(h)
  assert.equal(row.input, 41)
  assert.equal(h.engine.host.view.call(row.call).settled.outcome, 'cancelled')
  assert.equal(h.engine.host.view.run(started.ids.run).state, 'stopped')
})

// ---------------------------------------------------------------- the usage answer

// What the earlier version counted for the owner: five calls, three of them in one chat that the phone sent.
const counted = {
  owner: {
    total: {requests: 4, calls: 5, input: 50, output: 10, cost: 0.5, measured: 5},
    sessions: [
      {
        id: 'chat_old',
        category: 'Chat',
        sender: 'phone-1',
        updatedAt: '2026-01-01T00:00:00.000Z',
        requests: 2,
        calls: 3
      }
    ]
  },
  'member-1': {total: {requests: 9, calls: 9}, sessions: []}
}

test('the usage answer has the fields that the iPhone, Android and Windows sources read, with the imported part counted once', async () => {
  const requester = {kind: 'device', id: 'phone-1', account: ACCOUNT, machine: 'none', grant: 'none', origin: 'none'}
  const usage = {requester, run: 'run_1', call: 'call_1', kind: 'turn', input: 7, output: 2, price: 'unpriced'}
  const block = {sha: 'sha256:1', text: JSON.stringify({v: 1, at: 0, counted: 'earlier', accounts: counted})}
  const view = {
    setting: () => ({at: 0}),
    text: () => ({text: '{}'}),
    row: (table, id) => (table === 'texts' && id === 'text_usage' ? block : null),
    activity: () => [{seq: 1, kind: 'usage', at: START, row: usage}],
    activitySeq: () => 1,
    run: () => ({chat: 'chat_1', operation: 'op_1'}),
    operation: () => ({admission: {standing: 'owner'}}),
    call: () => ({route: {host: 'machine-1', provider: 'openai', model: 'm-1', type: 'api'}, at: START})
  }
  const ports = providerPorts({clock: clock({at: START}), fetcher: server().fetcher, scan: emptyScan})
  const members = {'tablet-1': 'member-1'}
  const hub = {...todayHub(), identity: self => ({id: members[self] ?? 'owner'})}
  const made = {dir: '/nowhere', hub, keychain}
  const closing = await ports.attach({
    made,
    host: {
      machine: 'machine-1',
      inside: {account: ACCOUNT, workspace: WORKSPACE},
      epoch: () => 1,
      view,
      parts: {journal: {transact: async fn => ({ok: true, value: fn(view).value})}}
    }
  })
  const shown = made.hub.providerLink.usage('phone-1')

  // The imported five and the engine's one, and no member's nine.
  assert.equal(shown.total.calls, 6)
  assert.equal(shown.total.requests, 5)
  assert.equal(shown.total.input, 57)
  for (const field of [
    'requests',
    'calls',
    'input',
    'output',
    'cost',
    'failed',
    'ms',
    'measured',
    'missingUsage',
    'unavailable',
    'external',
    'unpriced',
    'cached',
    'cacheWrite',
    'reportedCosts',
    'reportedUSD'
  ])
    assert.equal(typeof shown.total[field], 'number', field)
  assert.deepEqual(shown.sessions.map(row => row.id).sort(), ['chat_1', 'chat_old'])
  for (const row of shown.sessions) {
    for (const field of ['id', 'category', 'updatedAt', 'here', 'work', 'calls', 'requests'])
      assert.ok(field in row, field)
    // The device that sent a session is never told to another.
    assert.equal('sender' in row, false)
  }
  assert.ok(shown.actors.every(row => typeof row.actor === 'string' && typeof row.calls === 'number'))
  assert.equal(shown.currency, 'USD')
  assert.equal(typeof shown.estimated, 'boolean')
  assert.equal(typeof shown.provider, 'string')

  // Both chats are here for the phone that sent them, and for no other device.
  const here = self => made.hub.providerLink.usage(self).sessions.map(row => row.here)
  assert.deepEqual(here('phone-1'), [true, true])
  assert.deepEqual(here('phone-2'), [false, false])
  assert.deepEqual(here('mac'), [false, false])

  // A member reads the member's own figures, never the owner's.
  const theirs = made.hub.providerLink.usage('tablet-1')
  assert.equal(theirs.total.calls, 9)
  assert.equal(
    theirs.sessions.some(row => ['chat_1', 'chat_old'].includes(row.id)),
    false
  )
  await closing.close()
})

// ---------------------------------------------------------------- closing and the link

const counting = () => {
  const base = clock({at: START})
  let timers = 0
  return {
    ...base,
    every(ms, fn) {
      const stop = base.every(ms, fn)
      timers++
      return () => {
        timers--
        stop()
      }
    },
    timers: () => timers
  }
}

test('close leaves no timer, no process and no open connection', async t => {
  let sent, gone
  const read = new Promise(done => (sent = done))
  const ended = new Promise(done => (gone = done))
  const fetcher = async (_url, {signal}) => {
    signal.addEventListener('abort', gone, {once: true})
    return stream([delta('Hi'), () => (sent(), never())], signal)
  }
  const tick = counting()
  const h = await openaiHost(t, {fetcher, tick})
  await waited(h, h.ask({wait: 1}))
  await read
  await h.engine.close()
  await ended
  assert.equal(tick.timers(), 0)
  assert.equal(h.made.hub.providerLink, null)
})

test("attach gives hub.providerLink, its think calls the host's own model once, and close sets it to null", async t => {
  const fake = server()
  const h = await openaiHost(t, {fetcher: fake.fetcher})
  const link = h.made.hub.providerLink
  assert.deepEqual(Object.keys(link), ['rows', 'advert', 'seen', 'think', 'state', 'routed', 'usage'])
  // The menu and the answer on tools read this: on, and the reasoning model that the owner pinned.
  assert.deepEqual(link.state(), {on: true, name: 'OpenAI · m-1', external: true})
  assert.equal(link.rows().routes[0].provider, 'openai')
  const thought = await link.think(
    {v: 1, call: 'call_far', provider: 'openai', model: 'm-1', effort: null, parts: [], tools: [], schema: null},
    new AbortController().signal
  )
  assert.equal(thought.call, 'call_far')
  assert.equal(thought.events.at(-1).text, 'Hi')
  assert.equal(fake.seen.length, 1)
  await h.engine.close()
  assert.equal(h.made.hub.providerLink, null)
})

// ---------------------------------------------------------------- scan and today

const states = names =>
  Object.fromEntries(['codex', 'claude', 'gemini-cli'].map(name => [name, {state: async () => ({name, ...names})}]))

// Ollama's list as discovery asks for it. hf.co/user/model:Q4 is a name that discovery leaves out.
const tags = () => ({
  models: ['llama3:8b', 'hf.co/user/model:Q4'].map(name => ({name, model: name, size: 2 * 1024 * 1024}))
})
const ollamaOnly = (lists = Infinity) => {
  let asked = 0
  return async url => {
    if (url !== 'http://127.0.0.1:11434/api/tags' || ++asked > lists) throw Error('refused')
    return Response.json(tags())
  }
}

test("the scan gives a model of Ollama's own list that discoverServers leaves out behind the others, once. Where that list fails after discovery the models known before stay and read as stopped", async () => {
  const scanned = fetcher =>
    machineScan({states: states(), fetcher, think: null, connections: () => [], clients: async () => []})({})
  const found = await scanned(ollamaOnly())
  assert.deepEqual(
    found.models.map(row => row.id),
    ['local:llama3:8b', 'local:hf.co/user/model:Q4']
  )
  const failed = await scanned(ollamaOnly(1))
  assert.equal(failed.servers.find(server => server.id === 'ollama').detected, false)
  assert.deepEqual(failed.models, [])

  // The catalogue keeps what it knew and says that it stopped.
  const {createCatalogue} = await import('../../hub/provider-catalogue.js')
  const answers = [found, failed]
  const catalogue = createCatalogue({
    clock: clock({at: START}),
    scan: async () => answers.shift() ?? failed,
    today: {devices: () => [], actions: () => [], inventory: () => null}
  })
  catalogue.attach({own: 'm', name: 'Mac', view: {setting: () => null}, append: async () => {}, connections: []})
  await catalogue.refresh('m')
  await catalogue.refresh('m')
  const routes = catalogue.routes('m')
  assert.equal(routes.length, 2)
  assert.ok(routes.every(route => route.available === 'no'))
  catalogue.close()
})

test("the real scan and today have the forms of Contract 5.8: the row of Apple's model only where it can be used, the own device under the machine ID of the host, and no token, digest, key or address in either", async () => {
  const scanned = available =>
    machineScan({
      states: states(),
      fetcher: ollamaOnly(),
      think: async () => ({available}),
      connections: () => [{provider: 'openai', id: 'openai', model: 'm-1', models: [], to: 'b', variants: {}}],
      clients: async () => [{id: 'codex', detected: true}]
    })({})
  const found = await scanned(true)
  assert.deepEqual(Object.keys(found).sort(), ['clients', 'connections', 'models', 'programs', 'servers'])
  assert.deepEqual(Object.keys(found.programs), ['codex', 'claude', 'gemini-cli'])
  assert.deepEqual(found.models.at(-1), {id: 'apple', name: 'Apple Intelligence', service: 'apple'})
  assert.ok(!(await scanned(false)).models.some(row => row.id === 'apple'))

  const hub = todayHub()
  const today = todayOf(() => ({hub, own: 'machine-1'}))
  const [device] = today.devices()
  assert.deepEqual(Object.keys(device), ['id', 'name', 'platform', 'accountId', 'shared', 'online'])
  assert.equal(device.id, 'machine-1')
  assert.deepEqual(today.actions(device), ['note'])
  assert.equal(today.inventory('machine-1'), null)
  assert.deepEqual(todayOf(() => null).devices(), [])
  assert.doesNotMatch(JSON.stringify([found.connections, today.devices()]), /digest|token|sealed|sk-|:\/\//i)
})

test("machine of the limits readers: the host's machine is own, online and host, a paired one of the owner's is own and not host, a shared one is not own, and an unknown one is null", () => {
  const device = (id, more = {}) => ({id, accountId: 'owner', shared: false, online: true, ...more})
  const machine = limitsMachine(
    {devices: () => [device('host'), device('paired'), device('other', {shared: true, accountId: 'guest'})]},
    () => 'host'
  )
  assert.deepEqual(machine('host'), {own: true, online: true, host: true})
  assert.deepEqual(machine('paired'), {own: true, online: true, host: false})
  assert.equal(machine('other').own, false)
  assert.equal(machine('gone'), null)
})

// ---------------------------------------------------------------- programs

// What run() of hub/agent-cli.js needs of a child, with no process behind it.
function child() {
  const made = Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), {write() {}, end() {}, destroy() {}}),
    stdout: Object.assign(new EventEmitter(), {destroy() {}})
  })
  setImmediate(() => made.emit('close', 0))
  return made
}

test('the reader of the codex limits: a program with no signature or a wrong one is never started, and a good one is started with sqlite_home and log_dir in a folder of its own that is gone afterwards', async t => {
  const home = tempFolder(t)
  const starts = []
  const read = (entry, signed) =>
    guardedCodexReader({
      find: async () => entry,
      probe: async () => ({help: '', signed}),
      start: (file, args, options) => {
        starts.push({file, args, options})
        return child()
      }
    })('machine').catch(() => {})
  const entry = {file: join(home, 'codex'), home, signature: 'requirement'}
  await read({...entry, signature: null}, true)
  await read(entry, false)
  await read(null, true)
  assert.equal(starts.length, 0)

  await read(entry, true)
  assert.equal(starts.length, 1)
  const [{args, options}] = starts
  const folder = JSON.stringify(options.cwd)
  assert.deepEqual(args.slice(-4), ['-c', 'sqlite_home=' + folder, '-c', 'log_dir=' + folder])
  assert.equal(existsSync(options.cwd), false)
})

test("every path given to find and start lies below the test's own folder, and no address but the fake server's is asked. A test without fetcher, scan or programs is not written", async t => {
  const dir = tempFolder(t)
  const paths = [],
    fake = server()
  const programs = {
    platform: 'darwin',
    find: async name => ({file: join(dir, 'bin', name), home: dir, stamp: '1', signature: 'requirement', script: null}),
    probe: async entry => {
      paths.push(entry.file, entry.home)
      return {help: '--print --output-format', signed: true}
    },
    start: (file, _args, options) => {
      paths.push(file, options?.env?.HOME ?? dir)
      return child()
    }
  }
  const scan = machineScan({
    states: Object.fromEntries(['codex', 'claude', 'gemini-cli'].map(name => [name, createProgram(name, programs)])),
    fetcher: fake.fetcher,
    think: null,
    connections: () => connectionsOf(providerStore(dir, keychain, 'ai').all(), todayHub().ai),
    clients: async () => []
  })
  await save(dir, 'openai', {model: 'm-1'})
  const h = await host(t, {dir, fetcher: fake.fetcher, scan, programs, limits: true})
  await h.agree('openai', 'm-1')
  await waited(h, h.ask())
  await h.call('providers.limits', {machine: h.own, provider: 'codex', refresh: true})

  assert.ok(paths.length)
  assert.ok(paths.every(path => path === dir || path.startsWith(dir + sep)))
  assert.ok(fake.seen.length)
  assert.ok(fake.seen.every(({url}) => /^(http:\/\/127\.0\.0\.1:|https:\/\/api\.openai\.com\/)/.test(url)))
})

// ---------------------------------------------------------------- what was found on the coordinator

test('detected is null until a look for installed skills and connectors has ended well, gives id, kind, name and via alone, and a look that fails leaves the rows of before', async t => {
  let fail = true
  const look = async () => {
    if (fail) throw Error('no look')
    return [{kind: 'skill', name: 'x', via: 'Codex', detail: 'not told'}]
  }
  const h = await host(t, {fetcher: server().fetcher, scan: emptyScan, look})
  const rescan = async () => {
    await h.ports.catalogue.refresh(h.own, {asked: true})
    return (await h.list()).detected
  }
  assert.equal(await rescan(), null)
  fail = false
  const found = await rescan()
  assert.deepEqual(
    found.map(({id, ...row}) => row),
    [{kind: 'skill', name: 'x', via: 'Codex'}]
  )
  assert.match(found[0].id, /^installed-[0-9a-f]{24}$/)
  fail = true
  assert.deepEqual(await rescan(), found)
})

// ---------------------------------------------------------------- after a choice

test('after a choice through the door that names a route that is missing, the machine is scanned again', async t => {
  let scans = 0
  const dir = tempFolder(t)
  await save(dir, 'openai', {model: 'm-1'})
  const found = savedScan(dir)
  const h = await host(t, {
    dir,
    fetcher: server().fetcher,
    scan: async () => {
      scans++
      return found()
    }
  })
  await h.agree('openai', 'm-1')
  await h.tick.advance(100)
  const before = scans
  const pin = {machine: h.own, provider: 'openai', model: 'gone', effort: null, mode: null}
  await assert.rejects(h.choose('route.role.reasoning-only', pin), {code: 'not_offered'})
  await h.tick.advance(100)
  assert.equal(scans, before + 1)
})

test("machine gives the account ID of the host for the own machine and for an owner's device, and the accountId of the row for a member's device", async t => {
  const base = todayHub()
  const row = (id, accountId, more = {}) => ({
    id,
    name: id,
    platform: 'macos',
    accountId,
    shared: false,
    online: true,
    ...more
  })
  const hub = {
    ...base,
    devices: () => [...base.devices(), row('far', 'owner'), row('guest', 'account-of-a-member', {shared: true})]
  }
  const h = await host(t, {hub})
  const account = id => h.ports.catalogue.machine(id).account
  assert.equal(account(h.own), ACCOUNT)
  assert.equal(account('far'), ACCOUNT)
  assert.equal(account('guest'), 'account-of-a-member')
})
