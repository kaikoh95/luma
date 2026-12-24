// Contract L, OVER THE RATE, through a real host in a temporary folder: what an agent that does not stop stores.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createContract, createOver} from '../../hub/connector.js'
import {createGates} from '../../hub/connector-gates.js'
import {agentRows} from '../../hub/connector-rows.js'
import {limits} from '../../hub/engine-contract.js'
import {startHost} from '../../hub/engine-host.js'
import {createPresence} from '../../hub/engine-press.js'
import {clock, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const account = '11111111-1111-4111-8111-111111111111',
  workspace = 'ws_1',
  constellation = 'constellation_1'

// A real host with made-up ports and a record for each of three connections.
async function world(t) {
  const time = clock({at: 1_767_614_400_000})
  const stored = new Map()
  const products = {
    item: () => null,
    precheck: () => ({ok: true}),
    read: () => ({ok: false, code: 'not_found'}),
    change: () => ({ok: false, code: 'not_found'}),
    readBack: () => null,
    find: () => null
  }
  const catalogue = {machine: id => ({id, account}), routes: () => []}
  const host = await startHost({
    dir: tempFolder(t),
    secrets: {get: async name => stored.get(name) ?? null, set: async (name, value) => void stored.set(name, value)},
    portal: null,
    fence: false,
    program: 'program_1',
    account,
    workspace,
    ports: {
      clock: time,
      random: random('flood'),
      link: {},
      models: {},
      products,
      web: {},
      catalogue,
      presence: createPresence()
    }
  })
  t.after(() => host.close())
  const record = id => ({
    v: 1,
    id,
    account,
    confirmedBy: account,
    constellation,
    door: id === 'conn_3' ? 'paired' : 'local',
    device: host.machine,
    label: id === 'conn_2' ? 'other' : 'claude',
    reportedName: 'agent',
    registryRevision: 1,
    grantRevision: 1,
    base: 'active',
    lastUse: null,
    scopes: [],
    limits: {},
    switches: {
      version: 2,
      reasoning_start: 'press',
      task_and_workflow_start: 'press',
      device_action: 'press',
      own_note_save: 'press',
      web_address: 'press'
    },
    approved: null,
    holds: []
  })
  const owner = {kind: 'coordinator', id: host.machine, account, machine: host.machine, grant: 'none', origin: 'none'}
  const head = {epoch: host.epoch(), workspace, account, requester: owner, run: null, step: null, operation: null}
  await host.parts.journal.transact(() => ({
    entries: ['conn_1', 'conn_2', 'conn_3'].map(id => ({...head, type: 'connection', record: record(id)}))
  }))
  const over = createOver({
    parts: host.parts,
    ports: {clock: time, authority: {epoch: host.epoch}, machineId: host.machine}
  })

  const agent = (id = 'conn_1', via = 'local') => {
    const requester = {
      kind: 'connection',
      id,
      account: {id: account, standing: 'owner'},
      constellation,
      workspace,
      machine: host.machine,
      grant: 1,
      origin: {connection: id, grant: 1},
      author: {kind: 'connection', id, label: 'none'}
    }
    const channel = {
      via,
      account: {id: account, standing: 'owner'},
      constellation,
      workspace,
      machine: host.machine,
      label: 'claude'
    }
    const call = (name, input) => host.contract[name]({channel, requester, input, signal: new AbortController().signal})
    return {call, describe: () => call('describe', {})}
  }
  // The stored rows of refusals, of one connection, and the counts of those that a limit made.
  const rows = (id = 'conn_1') =>
    host.view.activity().filter(entry => entry.kind === 'refused' && entry.row.connection === id)
  const limited = id => rows(id).filter(entry => entry.row.code === 'limit_reached')
  const sum = id => limited(id).reduce((total, entry) => total + entry.row.count, 0)
  // The beat of the door, and a turn of the journal so that what it appended stands.
  const beat = async options => {
    await over(options)
    await host.parts.journal.transact(() => ({}), {lane: 'background'})
  }
  const spend = async (calls = limits.callsPerMinute.local, from = agent()) => {
    for (let n = 0; n < calls; n++) await from.describe()
  }
  // What the owner's page of connections counts as refused for one connection.
  const hits = id => {
    const [row] = agentRows({
      view: {...host.view, connections: () => [host.view.connection(id)]},
      access: host.parts.access,
      now: time.now(),
      machines: [{id: host.machine, name: 'This Mac', here: true}],
      served: {},
      seen: {},
      live: {},
      launcher: () => ({node: '/app/node', script: '/app/luma-agent.js'}),
      gates: createGates({system: 'macos', results: {}}),
      signedIn: true,
      titles: () => ''
    }).rows
    return row.hits.reduce((total, hit) => total + hit.count, 0)
  }
  return {host, time, agent, rows, limited, sum, beat, spend, hits}
}

test('10,000 calls of one connection over its rate in ten minutes of the made-up clock: at most one refused row in 60 s, the counts add up to the calls that were refused, and each call is still answered limit_reached', async t => {
  const w = await world(t)
  const agent = w.agent()
  let refused = 0
  for (let n = 0; n < 10_000; n++) {
    const answer = await agent.describe()
    if (answer.problem === 'limit_reached') refused++
    else assert.equal(answer.problem, 'not_connected')
    await w.time.advance(60)
    if (n % 33 === 32) await w.beat()
  }
  assert.ok(refused > 9_000, String(refused))
  const at = w.limited().map(entry => entry.at)
  assert.ok(at.length <= 11, String(at.length))
  for (let n = 1; n < at.length; n++) assert.ok(at[n] - at[n - 1] >= 60_000, String(at[n] - at[n - 1]))
  await w.beat({all: true})
  assert.equal(w.sum(), refused)
})

test('what was refused after the last row is written once by the next beat after its 60 s, and nothing is written where nothing is open', async t => {
  const w = await world(t)
  await w.spend()
  for (let n = 0; n < 5; n++) await w.agent().describe()
  assert.equal(w.sum(), 1)
  await w.time.advance(59_999)
  await w.beat()
  assert.equal(w.limited().length, 1)
  await w.time.advance(1)
  await w.beat()
  assert.deepEqual(
    w.limited().map(entry => entry.row.count),
    [1, 4]
  )
  await w.time.advance(120_000)
  const before = w.host.view.activity().length
  await w.beat()
  await w.beat({all: true})
  assert.equal(w.host.view.activity().length, before)
})

test('every other refusal, and one of another connection, has its row as before', async t => {
  const w = await world(t)
  await w.spend()
  await w.agent().describe()
  await w.agent().describe()
  assert.equal(w.limited().length, 1)
  await w.spend(2, w.agent('conn_2'))
  assert.equal(w.rows('conn_2').length, 2)
  await w.time.advance(60_000)
  const before = w.rows().length
  await w.spend(3)
  assert.equal(w.rows().length, before + 3)
})

test('a start and a typed read over the rate add no row beyond that one either, and the hits of agentRows show the whole count', async t => {
  const w = await world(t)
  const agent = w.agent()
  await w.spend()
  await agent.describe()
  const stored = w.host.view.activity().length
  const start = await agent.call('start', {action: 'notes.draft.new', input: {text: 'a'}})
  const read = await agent.call('start', {action: 'notes.search', input: {query: 'a'}})
  const check = await agent.call('inspect', {operation: null, key: null, cursor: null})
  for (const answer of [start, read, check]) assert.equal(answer.problem, 'limit_reached')
  assert.equal(w.host.view.activity().length, stored)
  await w.beat({all: true})
  assert.equal(w.hits('conn_1'), 4)
})

test('a paired connection over its rate is answered not_connected, and its rows of the gate and of over both have limit_reached, so the hits of agentRows show the whole count', async t => {
  const w = await world(t)
  const phone = w.agent('conn_3', 'paired')
  await w.spend(limits.callsPerMinute.paired, phone)
  for (let n = 0; n < 5; n++) assert.equal((await phone.describe()).problem, 'not_connected')
  await w.beat({all: true})
  assert.deepEqual(
    w.limited('conn_3').map(entry => entry.row.count),
    [1, 4]
  )
  assert.equal(w.hits('conn_3'), 5)
})

// The smallest view and journal that a held read of one run needs.
function heldRead() {
  const time = clock({at: 1_000_000})
  const entries = [],
    waiting = []
  const step = {
    index: 0,
    action: 'notes.read',
    title: 'Read a note',
    required: true,
    state: 'running',
    reason: null,
    receipt: null
  }
  const op = {operation: 'op_1', run: 'run_1', step: 0, origin: 'tool', commit: null, account}
  const view = {
    operation: () => ({...op, requester: {kind: 'coordinator', id: 'surface_app', account, origin: 'none'}}),
    run: () => ({id: 'run_1', seq: 0, state: 'running', reason: null, operations: ['op_1'], chat: null}),
    steps: () => [step],
    receipts: () => [],
    waiting: () => [],
    draft: () => null,
    handoff: () => null,
    text: () => null
  }
  const journal = {
    view,
    transact: async fn => fn(view).value,
    after: (_, seq) => entries.filter(entry => entry.seq > seq),
    changed: (_, signal) =>
      new Promise((resolve, reject) => {
        waiting.push(resolve)
        signal.addEventListener('abort', () => reject(signal.reason), {once: true})
      })
  }
  const contract = createContract({
    engine: {},
    parts: {
      journal,
      gate: {check: () => ({ok: true, entries: []})},
      access: {may: requester => requester.kind === 'coordinator'},
      limits: {hold: () => ({ok: true, release() {}})},
      activity: {log() {}},
      operations: {delivered: () => ({entries: []})}
    },
    ports: {clock: time, secret: Buffer.alloc(32, 7)}
  })
  const read = (via, kind, id) => {
    const answer = {value: null}
    const requester = {
      kind,
      id,
      account: {id: account},
      workspace,
      origin: kind === 'connection' ? {connection: id} : 'none'
    }
    contract
      .inspect({
        channel: {via},
        requester,
        input: {operation: 'op_1', cursor: 'start', wait: 20},
        signal: new AbortController().signal
      })
      .then(value => (answer.value = value))
    return answer
  }
  const openStep = () => {
    entries.push({seq: 1, at: time.now(), type: 'step.opened', index: 1, step: 1})
    for (const wake of waiting.splice(0)) wake()
  }
  return {time, read, openStep}
}

test("a step that opens ends a held read of the owner's page and gives a connection no event", async () => {
  const w = heldRead()
  const page = w.read('app', 'coordinator', 'surface_app'),
    agent = w.read('local', 'connection', 'conn_1')
  await w.time.advance(0)
  assert.equal(page.value, null)
  w.openStep()
  await w.time.advance(0)
  const events = answer => answer.data.filter(item => item.kind === 'event').map(item => item.value.type)
  assert.deepEqual(events(page.value), ['state'])
  assert.equal(agent.value, null)
  await w.time.advance(20_000)
  assert.deepEqual(events(agent.value), [])
})
