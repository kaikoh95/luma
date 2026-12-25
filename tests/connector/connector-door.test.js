// Contract 5.6 put together: hub/connector-door.js over a real host in a temporary folder, its channels in memory. The
// socket is a double that writes a route file and keeps what it was told, so no test opens a socket.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'
import {createAsked} from '../../hub/connector-asked.js'
import {connect, pair, serve} from '../../hub/connector-channel.js'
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
async function launcher(t, w, label, {capabilities = {}, answer = null, dial = w.dial} = {}) {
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
  const told = []
  const stdout = {
    write(line) {
      const message = JSON.parse(line)
      if (message.method === 'elicitation/create') {
        // No reply of answer: the person has not answered in the program.
        const result = answer(message.params)
        if (result === undefined) return
        lines.push(JSON.stringify({jsonrpc: '2.0', id: message.id, result}) + '\n')
        wake()
      } else if (message.method) told.push(message.method)
      else replies.get(message.id)?.(message)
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
    connect: async () => dial(),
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
  await request('initialize', {protocolVersion: '2025-11-25', capabilities})
  return {
    told,
    request,
    list: async () => (await request('tools/list')).result.tools.map(tool => tool.name),
    call: async (name, input = {}) => (await request('tools/call', {name, arguments: input})).result.structuredContent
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
  // Open before the first connection, so that a program can ask.
  assert.equal(w.socket.syncs.at(-1).on, true)
  await w.connectAgent('claude')
  assert.equal(w.socket.syncs.at(-1).on, true)
  const client = await w.agent('claude')
  assert.equal(client.lost(), false)
  await w.ask('agents.setting', {on: false})
  await w.settle()
  assert.equal(w.socket.syncs.at(-1).on, false)
  assert.equal(client.lost(), true)
})

test('with Connections off the door is open while a run may come back, to no label, and shuts with its capability', async t => {
  const w = await world(t)
  await w.connectAgent('claude')
  await w.ask('agents.setting', {on: false})
  await w.settle()
  assert.equal(w.socket.syncs.at(-1).on, false)

  w.host.parts.bridge.open({run: 'run_1', launch: 'launch_1', epoch: 1, connection: null})
  await w.settle()
  assert.equal(w.socket.syncs.at(-1).on, true)
  assert.equal((await w.agent('claude')).hello.code, 'not_connected')

  w.host.parts.bridge.close({launch: 'launch_1'}, 'settled')
  await w.settle()
  assert.equal(w.socket.syncs.at(-1).on, false)
})

test('a program that was not allowed: luma_status without any state, no other tool, no card', async t => {
  const w = await world(t)
  await w.connectAgent('claude')
  await w.agent('nobody')
  const row = (await w.ask('agents.list')).rows.find(one => one.asked)
  await w.ask('agents.refuse', {connection: row.connection})
  const one = await launcher(t, w, 'nobody')
  const status = await one.call('luma_status')
  assert.deepEqual(status.data, [])
  assert.equal(status.ids.operation, null)
  assert.deepEqual(await one.list(), ['luma_status'])
  assert.equal((await one.call('luma_pause')).problem, 'not_connected')
  await w.settle()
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

// Every shipped tool.
const TOOLS = [
  'luma_status',
  'luma_check',
  'luma_stop',
  'luma_ask',
  'luma_steer',
  'luma_pause',
  'luma_continue',
  'chats_list',
  'chats_read',
  'files_list',
  'files_read',
  'files_search',
  'files_write',
  'files_edit',
  'files_verify',
  'math_calculate',
  'data_query',
  'machines_inspect',
  'apps_search',
  'shortcuts_list',
  'devices_run',
  'tasks_run',
  'notes_search',
  'notes_read',
  'diagrams_query',
  'notes_draft',
  'notes_save',
  'media_read',
  'web_read',
  'automations_list',
  'automations_read',
  'automations_draft',
  'automations_check',
  'automations_run',
  'goals_list',
  'schedules_list',
  'devices_list',
  'devices_unpair',
  'universe_search',
  'universe_read'
]

test('the 40 tools are the shipped ones, and status, asking, machines and tasks work', async t => {
  const w = await world(t)
  assert.deepEqual(
    TOOLS,
    shipped.tools.map(tool => tool.name)
  )
  assert.equal(TOOLS.length, 40)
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
  assert.equal((await client.call('luma_status')).error, false)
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

const cards = (w, id) => w.host.view.waiting({connection: id})

test('an unknown program raises one request and gets nothing until Allow, then acts with no card', async t => {
  const w = await world(t)
  const first = await w.agent('claude')
  const second = await w.agent('claude')
  assert.equal(first.hello.code, 'asked')
  assert.equal(second.hello.code, 'asked')
  const [row, ...more] = (await w.ask('agents.list')).rows
  assert.equal(more.length, 0)
  assert.equal(row.asked.refused, false)
  assert.equal((await first.call('tasks_run', {})).problem, 'not_connected')

  const ended = await w.prove(await w.ask('agents.allow', {connection: row.connection}))
  assert.equal(ended.state, 'done', ended.code)
  assert.equal(w.host.view.connection(row.connection).access, 'all')
  const allowed = await w.agent('claude')
  assert.equal(allowed.hello.ok, true)
  const task = {goal: 'List the folder', machine: w.host.machine, provider: 'codex'}
  const result = await allowed.call('tasks_run', task)
  assert.equal(result.waiting, null, result.problem)
  assert.deepEqual(cards(w, row.connection), [])
})

test('a No is kept: the program is not asked about again and gets nothing', async t => {
  const w = await world(t)
  await w.agent('claude')
  const [row] = (await w.ask('agents.list')).rows
  await w.ask('agents.refuse', {connection: row.connection})
  const again = await w.agent('claude')
  assert.equal(again.hello.code, 'not_allowed')
  assert.equal((await again.call('luma_status')).problem, 'not_connected')
  assert.equal((await w.ask('agents.list')).rows.length, 1)
  assert.deepEqual(
    w.host.parts.access.rights(w.host.view, {account: {id: account}, origin: {connection: row.connection}}).actions,
    new Set()
  )
})

test('the launcher holds a call while Luma asks, and goes on with it after Allow', async t => {
  const w = await world(t)
  const client = await launcher(t, w, 'claude')
  const held = client.call('luma_status')
  await w.settle()
  const [row] = (await w.ask('agents.list')).rows
  await w.prove(await w.ask('agents.allow', {connection: row.connection}))
  for (let turn = 0; turn < 3; turn++) await w.time.advance(1000)
  assert.equal((await held).problem, null)
})

// What the program shows in its own window (mender-77).
const forms = {elicitation: {}}
const taskOf = (w, key) => ({machine: w.host.machine, provider: 'codex', goal: 'Tidy up', key: key.repeat(22)})
// The door's own parts, over a view in which the record has access 'all' (hub/connections.js of mender-75 writes it).
const allowAll = w => () => {
  const {host, time} = w
  const channel = w.socket.channelOf(peer)
  const view = {connection: id => ({...host.view.connection(id), access: 'all'})}
  const owner = {
    via: 'app',
    account: channel.account,
    constellation: channel.constellation,
    workspace: channel.workspace,
    machine: host.machine,
    shares: 0
  }
  const asked = createAsked({contract: host.contract, view, stamp: host.stamp, owner, clock: time})
  const [hub, client] = pair({peerA: null, peerB: peer})
  serve(
    {contract: host.contract, stamp: host.stamp, toolCall: host.toolCall, asked},
    {channel, stream: hub, clock: time}
  )
  return client
}
const tasksOnly = w =>
  w.connectAgent('claude', [grant('tasks:run', {providers: [{machine: w.host.machine, provider: 'codex'}]})])

test('a connection that the owner limited is asked nothing for a press, and can answer no card it was not asked', async t => {
  const w = await world(t)
  await tasksOnly(w)
  const asked = []
  const client = await launcher(t, w, 'claude', {capabilities: forms, answer: params => asked.push(params)})
  const task = await client.call('tasks_run', taskOf(w, 'd'))
  assert.equal(task.state, 'waiting', task.problem)
  const [handoff] = w.host.view.waiting({})
  const other = await w.agent('claude')
  const tried = await other.answer({handoff: handoff.id, digest: handoff.digest, decision: 'approve', choice: null})
  assert.equal(tried.problem, 'not_found')
  assert.equal(asked.length, 0)
  assert.equal(w.host.view.handoff(handoff.id).state, 'open')
})

test('with all allowed the card is asked in the program, and the No there closes it, is recorded and is not remembered', async t => {
  const w = await world(t)
  const id = await tasksOnly(w)
  const asked = []
  const answer = params => (asked.push(params), {action: 'decline'})
  const client = await launcher(t, w, 'claude', {capabilities: forms, answer, dial: allowAll(w)})
  const task = await client.call('tasks_run', taskOf(w, 'e'))
  assert.equal(task.state, 'denied', task.problem)
  assert.deepEqual(asked[0].requestedSchema.properties.answer.enum, ['Allow once', 'No'])
  assert.equal(w.host.view.waiting({}).length, 0)
  assert.equal(w.host.view.connection(id).base, 'active')
  // The same content again is asked again: no decline is kept from the program's window.
  assert.equal((await client.call('tasks_run', taskOf(w, 'f'))).state, 'denied')
  assert.equal(asked.length, 2)
})

test('a client of 2026-07-28 gets the question in the result, and its yes there is the owner’s', async t => {
  const w = await world(t)
  await tasksOnly(w)
  const client = await launcher(t, w, 'claude', {dial: allowAll(w)})
  const meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': forms
  }
  const params = {name: 'tasks_run', arguments: taskOf(w, 'g'), _meta: meta}
  const first = (await client.request('tools/call', params)).result
  assert.equal(first.resultType, 'input_required')
  const [handoff] = w.host.view.waiting({})
  const inputResponses = {luma: {action: 'accept', content: {answer: 'Allow once'}}}
  await client.request('tools/call', {...params, requestState: first.requestState, inputResponses})
  const answered = w.host.view.handoff(handoff.id)
  assert.equal(answered.decision, 'approve')
  assert.equal(answered.answeredIn, 'Claude Code')
})

test('the card answered in Luma first takes the question in the program back, and the call goes on', async t => {
  const w = await world(t)
  await tasksOnly(w)
  let put
  const shown = new Promise(resolve => {
    put = resolve
  })
  const answer = () => put()
  const client = await launcher(t, w, 'claude', {capabilities: forms, answer, dial: allowAll(w)})
  const call = client.call('tasks_run', taskOf(w, 'h'))
  await shown
  const [handoff] = w.host.view.waiting({})
  await w.prove(await w.ask('agents.press', press(handoff, 'decline')))
  assert.equal((await call).state, 'denied')
  assert.deepEqual(client.told, ['notifications/cancelled'])
})
