// Contract 5.6 put together: hub/connector-door.js over a real host in a temporary folder, its channels in memory. The
// socket is a double that writes a route file and keeps what it was told, so no test opens a socket.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'
import {connect, pair} from '../../hub/connector-channel.js'
import * as shipped from '../../hub/connector-tools.js'
import {openEngine} from '../../hub/cutover.js'
import {limits} from '../../hub/engine-contract.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {run} from '../../hub/luma-mcp.js'
import {clock as scripted, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const account = '11111111-1111-4111-8111-111111111111',
  workspace = 'ws_1'
const peer = {pid: 1, uid: 501, path: '/agent', chain: [{pid: 1, path: '/agent'}]}
const none = {targets: 'none', providers: 'none', universes: 'none', automations: 'none'}
const grant = (scope, more = {}) => ({scope, ...none, ...more})

// What openSocket does to the folder, and what it was asked, with no socket.
function sockets({fail = null, closing = async () => {}} = {}) {
  const made = {syncs: [], closed: 0, serve: null, channelOf: null}
  made.open = ({dir, serve, channelOf}) => {
    made.serve = serve
    made.channelOf = channelOf
    const route = join(dir, 'connector-route.json')
    let wrote = false
    return {
      async sync(on, names) {
        if (fail) throw new Error(fail)
        made.syncs.push({on, names: structuredClone(names)})
        writeFileSync(route, JSON.stringify({state: on ? 'on' : 'off', door: made.id}))
        wrote = true
      },
      async close() {
        await closing()
        made.closed++
        if (wrote) rmSync(route, {force: true})
      }
    }
  }
  return made
}

async function world(t, {socket = sockets(), dir = tempFolder(t), signedIn = true} = {}) {
  const time = scripted({at: 1_800_000_000_000})
  const who = {signedIn, account: 'uaccount_1', registration: 'registration_1'}
  const logged = []
  const items = {u1: 'universe', a1: 'automation'}
  let machine = null
  const products = {
    item: (_, {kind, id}) =>
      items[id] === kind ? {kind, id, revision: 1, title: 'Item ' + id, body: {id, revision: 1, nodes: []}} : null,
    precheck: () => ({ok: true}),
    read: () => ({ok: false, code: 'not_found'}),
    change: () => ({ok: false, code: 'not_found'}),
    readBack: () => null,
    find: () => null
  }
  const catalogue = {
    list: () => [machine],
    machine: id => ({
      id,
      account,
      name: 'This Mac',
      online: true,
      platform: 'mac',
      load: null,
      actions: [],
      sessions: []
    }),
    consented: () => true,
    installed: () => ({ok: true}),
    routes: () => [
      {
        id: 'route_1',
        revision: 1,
        host: machine,
        provider: 'codex',
        model: 'undisclosed',
        type: 'local',
        holds: ['machine-run', 'reasoning-only'],
        allowed: 'yes',
        ready: 'yes',
        available: 'yes',
        takes: {images: false, audio: false},
        context: 100000,
        price: 'unpriced'
      }
    ]
  }
  // The portal's two ops of a grant challenge: it approves what it was started with.
  let started = null
  const send = async body => {
    if (body.op === 'startGrant') {
      started = body
      return {ok: true}
    }
    const {kind, grant, connection, revision, shown} = started
    return {ok: true, kind, grant, connection, revision, shown, signedInAt: time.now(), approvedAt: time.now()}
  }
  const press = new PassThrough()
  const opened = await openEngine({
    dir,
    log: code => logged.push(code),
    engine: {
      // One class at v1 that has no tool, so that each product's row is unmoved.
      classes: {references: 'v1'},
      account,
      workspace,
      program: 'test',
      press,
      ports: {products, catalogue, clock: time, random: random('door'), link: {}, models: {}, web: {}},
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)}),
      connector: {
        send,
        site: 'https://portal.example',
        identity: () => ({...who}),
        socket: socket.open,
        system: 'macos',
        results: {},
        launcher: () => ({node: '/app/node', script: '/app/luma-mcp.js'}),
        clock: time
      }
    }
  })
  t.after(() => opened?.close())
  machine = opened.host?.machine
  const {door, host} = opened

  const ask = async (entry, input = {}) => (await door.handle({surface: 'app', body: {entry, input}})).value
  const settle = async () => {
    for (let turn = 0; turn < 5; turn++) await time.advance(0)
  }
  // The press of the app, then the approval of the portal, for one open job.
  async function prove(state) {
    const card = await opened.card(state.id)
    if (state.waits.includes('os'))
      press.write(
        JSON.stringify({type: 'press', handoff: state.id, digest: card.digest, decision: 'approve', shown: []}) + '\n'
      )
    await time.advance(2200)
    await settle()
    return ask('agents.state', {id: state.id})
  }
  async function connectAgent(label, scopes = [grant('ask')]) {
    const state = await ask('agents.connect', {machine: host.machine, label, scopes, limits: null})
    const ended = await prove(state)
    assert.equal(ended.state, 'done', ended.code)
    return ended.value.id
  }
  const channel = () => socket.channelOf(peer)
  const dial = () => {
    const [hub, client] = pair({peerA: null, peerB: peer})
    socket.serve({channel: channel(), stream: hub, clock: time})
    return client
  }
  // The other end of one channel, after its hello.
  async function agent(label) {
    const client = connect({stream: dial(), clock: time})
    const hello = await client.hello({label, served: null})
    return {...client, hello, call: (tool, input = {}) => client.call(tool, input)}
  }
  const rows = () => host.view.activity()
  return {
    dir,
    opened,
    host,
    door,
    appChannel: () => ({
      ...channel(),
      via: 'app',
      peer: null,
      insideRun: null
    }),
    time,
    who,
    socket,
    logged,
    ask,
    prove,
    settle,
    connectAgent,
    agent,
    dial,
    rows,
    press
  }
}

// The launcher under run(), with its client's lines in memory.
async function launcher(t, w, label) {
  const lines = [],
    replies = new Map()
  let wake = () => {},
    ended = false,
    id = 0
  async function* stdin() {
    for (;;) {
      if (lines.length) yield lines.shift()
      else if (ended) return
      else
        await new Promise(resolve => {
          wake = resolve
        })
    }
  }
  const stdout = {
    write(line) {
      const message = JSON.parse(line)
      replies.get(message.id)?.(message)
    }
  }
  const request = (method, params = {}) =>
    new Promise(resolve => {
      replies.set(++id, resolve)
      lines.push(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n')
      wake()
    })
  const unused = () => {
    throw new Error('not used with a label')
  }
  const exit = run({
    argv: ['--as', label],
    env: {},
    stdin: stdin(),
    stdout,
    readFile: unused,
    readDescriptor: unused,
    unlink: unused,
    connect: async () => w.dial(),
    clock: w.time,
    tools: {
      ...shipped,
      // As the real ports read the names file that the door wrote last.
      get saved() {
        return w.socket.syncs.at(-1).names[label] ?? null
      },
      off: false
    }
  })
  t.after(async () => {
    ended = true
    wake()
    await exit
  })
  await request('initialize', {protocolVersion: '2025-11-25'})
  return {
    list: async () => (await request('tools/list')).result.tools.map(tool => tool.name),
    call: async name => (await request('tools/call', {name, arguments: {}})).result.structuredContent
  }
}

const rowOf = async (w, id) => (await w.ask('agents.list')).rows.find(row => row.connection === id)

test('watch has run before the socket opens, before a hello and before a call: signed out in between, the call answers signed_out', async t => {
  const dir = tempFolder(t)
  const first = await world(t, {dir})
  const id = await first.connectAgent('claude')
  const client = await first.agent('claude')
  assert.equal(client.hello.ok, true)

  first.who.signedIn = false
  const result = await client.call('luma_status')
  assert.equal(result.problem, 'signed_out')

  // Before a hello.
  first.who.signedIn = true
  await (await first.agent('claude')).call('luma_status')
  assert.deepEqual(first.host.view.connection(id).holds, [])
  first.who.signedIn = false
  await first.agent('claude')
  assert.equal(first.host.view.connection(id).holds[0].by, 'sign-out')
  await first.opened.close()

  // Before the socket opens: the first thing that is written for it already counts the sign-out.
  const again = sockets()
  const second = await world(t, {dir, socket: again, signedIn: false})
  assert.deepEqual(again.syncs[0], {on: true, names: {claude: []}})
  assert.equal(second.opened.fault, null)
})

test('the setting goes on: the route and the socket are there. Off: the route says off and open channels are closed', async t => {
  const w = await world(t)
  assert.equal(w.socket.syncs.at(-1).on, false)
  await w.connectAgent('claude')
  assert.equal(w.socket.syncs.at(-1).on, true)
  const client = await w.agent('claude')
  assert.equal(client.lost(), false)
  await w.ask('agents.setting', {on: false})
  await w.settle()
  assert.equal(w.socket.syncs.at(-1).on, false)
  assert.equal(client.lost(), true)
})

test('an unknown label: luma_status without any state, one admission bucket, no card', async t => {
  const w = await world(t)
  await w.connectAgent('claude')
  const one = await launcher(t, w, 'nobody'),
    two = await launcher(t, w, 'somebody')
  const status = await one.call('luma_status')
  await two.call('luma_status')
  assert.deepEqual(status.data, [])
  assert.equal(status.ids.operation, null)
  assert.deepEqual(await one.list(), ['luma_status'])
  assert.equal((await one.call('luma_pause')).problem, 'not_connected')
  await w.settle()
  // Both labels count into the one row of the day.
  const owner = w.host.stamp(w.appChannel()).requester
  assert.equal(w.host.parts.activity.list(w.host.view, owner).filter(row => row.connection === 'none').length, 1)
  assert.deepEqual(w.host.view.waiting({}), [])
})

test('the names file has only names of the live list and is written again after a change of access', async t => {
  const w = await world(t)
  const id = await w.connectAgent('claude', [grant('ask'), grant('notes:read')])
  const wide = w.socket.syncs.at(-1).names.claude
  const client = await w.agent('claude')
  assert.deepEqual(wide, (await client.list(null)).tools)
  assert.ok(wide.includes('notes_read'))

  await w.ask('agents.change', {connection: id, revision: 1, scopes: [grant('ask')], limits: null})
  const narrow = w.socket.syncs.at(-1).names.claude
  assert.deepEqual(narrow, (await client.list(null)).tools)
  assert.ok(!narrow.includes('notes_read'))

  // A change that no command of this door made is written at the next beat.
  await w.host.change({requester: 'host', change: {op: 'pause', id, record: null, by: 'idle', confirmed: null}})
  await w.time.advance(2000)
  await w.settle()
  assert.deepEqual(w.socket.syncs.at(-1).names, {claude: []})
})

// Each shipped tool: the class whose product it needs, or null for the engine's own.
const TOOLS = {
  luma_status: null,
  luma_check: null,
  luma_stop: null,
  luma_ask: null,
  luma_steer: null,
  luma_pause: null,
  luma_continue: null,
  chats_list: 'chat',
  chats_read: 'chat',
  files_list: 'chat',
  files_read: 'chat',
  files_search: 'chat',
  files_write: 'chat',
  files_edit: 'chat',
  files_verify: 'chat',
  math_calculate: null,
  data_query: null,
  machines_inspect: null,
  apps_search: null,
  shortcuts_list: null,
  devices_run: null,
  tasks_run: null,
  notes_search: 'notes',
  notes_read: 'notes',
  diagrams_query: 'diagrams',
  notes_draft: 'notes',
  notes_save: 'notes',
  media_read: 'media',
  web_read: 'browser',
  automations_list: 'workflows',
  automations_read: 'workflows',
  automations_draft: 'workflows',
  automations_check: 'workflows',
  automations_run: 'workflows',
  universe_search: 'knowledge',
  universe_read: 'knowledge'
}

test("each of the 36 tools gives its class or the engine's own, from a written table: the product tools answer not_migrated and status, asking, machines and tasks work", async t => {
  const w = await world(t)
  assert.deepEqual(
    Object.keys(TOOLS),
    shipped.tools.map(tool => tool.name)
  )
  assert.equal(Object.keys(TOOLS).length, 36)
  const named = scope =>
    ({
      'machines:read': {targets: [w.host.machine]},
      'devices:propose': {targets: [w.host.machine]},
      'interactive:propose': {targets: [w.host.machine]},
      'tasks:run': {providers: [{machine: w.host.machine, provider: 'codex'}]},
      'universe:read': {universes: ['u1']},
      'automation:read': {automations: ['a1']},
      'automation:draft': {automations: ['a1']},
      'automation:run': {automations: ['a1']}
    })[scope]
  const {offers} = await w.ask('agents.list')
  const id = await w.connectAgent(
    'claude',
    offers.map(({scope}) => grant(scope, named(scope)))
  )
  const client = await w.agent('claude')
  const answers = {}
  for (const tool of Object.keys(TOOLS)) {
    answers[tool] = await client.call(tool, {key: 'key-' + tool.padEnd(20, '0')})
    await w.time.advance(2000)
  }
  for (const [tool, kind] of Object.entries(TOOLS))
    if (kind) assert.equal(answers[tool].problem, 'not_migrated', tool)
    else assert.notEqual(answers[tool].problem, 'not_migrated', tool)
  assert.equal(answers.luma_status.error, false)
  assert.equal((await client.call('machines_inspect')).error, false)
  const asked = await client.call('luma_ask', {text: 'Hello', key: 'a'.repeat(22)})
  assert.ok(asked.ids.operation, asked.problem)
  const task = await client.call('tasks_run', {
    machine: w.host.machine,
    provider: 'codex',
    goal: 'Tidy up',
    key: 'b'.repeat(22)
  })
  assert.equal(task.state, 'waiting', task.problem)
  assert.equal(w.host.view.connection(id).base, 'active')
})

async function waitingTask(w) {
  await w.connectAgent('claude', [
    grant('tasks:run', {providers: [{machine: w.host.machine, provider: 'codex'}]}),
    grant('ask')
  ])
  const client = await w.agent('claude')
  const task = await client.call('tasks_run', {
    machine: w.host.machine,
    provider: 'codex',
    goal: 'Tidy up',
    key: 'c'.repeat(22)
  })
  assert.equal(task.state, 'waiting', task.problem)
  return w.host.view.waiting({})[0]
}
const press = (handoff, decision) => ({
  handoff: handoff.id,
  digest: handoff.digest,
  decision,
  choice: null,
  text: null,
  shown: []
})

test('the card route answers a card and a job', async t => {
  const w = await world(t)
  const handoff = await waitingTask(w)
  const card = await w.opened.card(handoff.id)
  assert.equal(card.handoff, handoff.id)
  assert.equal(card.digest, handoff.digest)

  const state = await w.ask('agents.press', press(handoff, 'approve'))
  const job = await w.opened.card(state.id)
  assert.equal(job.handoff, state.id)
  assert.equal(job.yes, 'Approve')
})

test('agents.state hands on the value of a press job as it is, and a decline shows as done', async t => {
  const w = await world(t)
  const handoff = await waitingTask(w)
  const ended = await w.prove(await w.ask('agents.press', press(handoff, 'decline')))
  assert.equal(ended.state, 'done', ended.code)
  assert.equal(ended.value.answered, 'decline')
  assert.ok(ended.value.result.problem)
})

test('a door that cannot open is a code in the log, and the hub and the engine go on', async t => {
  const w = await world(t, {socket: sockets({fail: 'door_taken'})})
  assert.equal(w.opened.fault, null)
  assert.deepEqual(w.logged, ['door_taken'])
  await w.time.advance(4000)
  assert.deepEqual(w.logged, ['door_taken'])
  assert.equal((await w.ask('agents.list')).setting, false)
  const described = await w.door.handle({surface: 'app', body: {entry: 'describe', input: {}}})
  assert.equal(described.result.error, false)
})

test('live equals the digest that the real run of hub/luma-mcp.js reports after a list, so the row says current. After a change of access it says old, and asking for it leaves no activity row', async t => {
  const w = await world(t)
  const id = await w.connectAgent('claude', [grant('ask'), grant('notes:read')])
  const agent = await launcher(t, w, 'claude')
  const listed = await agent.list()
  await w.settle()
  const current = await rowOf(w, id)
  assert.equal(current.tools, 'current')
  assert.equal(current.reached, true)
  assert.ok(listed.includes('notes_read'))

  await w.ask('agents.change', {connection: id, revision: 1, scopes: [grant('ask')], limits: null})
  const before = w.rows().length
  assert.equal((await rowOf(w, id)).tools, 'old')
  assert.equal(w.rows().length, before)
})

const refusals = (w, id) =>
  w
    .rows()
    .filter(entry => entry.kind === 'refused' && entry.row.connection === id)
    .reduce((total, entry) => total + entry.row.count, 0)

test('the beat of 2 s and the close of the door each write the refused calls that are still open, once', async t => {
  const w = await world(t)
  const id = await w.connectAgent('claude')
  const client = await w.agent('claude')
  const over = async more => {
    for (let n = 0; n < limits.callsPerMinute.local + more; n++) await client.call('luma_status')
  }
  await over(4)
  // The first refusal has its row, and the other three are still open.
  assert.equal(refusals(w, id), 1)
  await w.time.advance(62_000)
  await w.settle()
  assert.equal(refusals(w, id), 4)
  await w.time.advance(4000)
  assert.equal(refusals(w, id), 4)

  // Within 60 s of that row nothing more is written until the close.
  await over(3)
  assert.equal(refusals(w, id), 4)
  await w.opened.close()
  assert.equal(refusals(w, id), 7)
  await w.opened.close()
  assert.equal(refusals(w, id), 7)
})

test('close ends the door before the host: while the first hub holds the folder a second one gets writer_held, opens no door and leaves the route file alone, and once the first has closed the second has a door and a route of its own', async t => {
  const dir = tempFolder(t)
  const second = sockets()
  const during = []
  const first = sockets({
    closing: async () => {
      // The host still holds the folder while its door closes.
      const late = await world(t, {dir, socket: sockets()})
      during.push(late.opened.fault)
    }
  })
  first.id = 'first'
  second.id = 'second'
  const w = await world(t, {dir, socket: first})
  const route = () => readFileSync(join(dir, 'connector-route.json'), 'utf8')
  const own = route()
  const held = await world(t, {dir, socket: second})
  assert.equal(held.opened.fault, 'writer_held')
  assert.equal(second.serve, null)
  assert.equal(route(), own)

  await w.opened.close()
  assert.deepEqual(during, ['writer_held'])
  assert.equal(first.closed, 1)
  assert.equal(existsSync(join(dir, 'connector-route.json')), false)
  const after = await world(t, {dir, socket: second})
  assert.equal(after.opened.fault, null)
  assert.match(route(), /second/)
})
