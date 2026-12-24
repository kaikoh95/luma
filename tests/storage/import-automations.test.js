// Contract 5.18, 10: today's workflows, goals and schedules become rows. All data is made up.
import assert from 'node:assert/strict'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import test from 'node:test'
import {Temporal} from '@js-temporal/polyfill'
import {AgentRuntime} from '../../hub/agent.js'
import {agentTools} from '../../hub/agent-tools.js'
import {consentSha, grantOf, holdOf} from '../../hub/automation-holds.js'
import {openStore} from '../../hub/engine-store.js'
import * as automations from '../../hub/import-automations.js'
import {validate} from '../../hub/planner.js'
import {proveMigration} from '../../hub/migration-proof.js'
import {due, occurrenceOf} from '../../hub/schedule-times.js'
import {importWorkspace, readToday, sha} from '../../hub/workspace-import.js'
import {deviceKeys, newKey} from '../../web/workspace-crypto.js'
import {workflowPlan} from '../../web/workflow-plan.js'
import {random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const {read, todayOfGoal, todayOfSchedule, todayOfWorkflow} = automations

const AT = Temporal.Instant.from('2026-12-24T12:00:00.000Z').epochMilliseconds
const uid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const MEMBER = 'member-1'
const MEMBER_PHONE = uid(900)
const PC = uid(901)
const SERVER = uid(950)

const node = (id, kind, y, text, extra) => ({id, kind, x: 0, y, text, ...extra})
const line = (id, from, to) => ({id, from, to, label: ''})
const graph = {
  nodes: [
    node('A', 'human', 0, ''),
    node('B', 'luma', 160, ''),
    node('C', 'rectangle', 320, 'Do it', {instructions: 'Do the thing'}),
    node('H', 'human', 480, 'Is it done?'),
    node('E', 'rectangle', 640, 'Finish', {instructions: 'Finish it'}),
    node('D', 'result', 800, '')
  ],
  edges: [line('1', 'A', 'B'), line('2', 'B', 'C'), line('3', 'C', 'H'), line('4', 'H', 'E'), line('5', 'E', 'D')]
}
// A drawing with two starts, which the plan of today refuses.
const refused = {nodes: [node('X', 'human', 0, ''), node('Y', 'human', 100, 'x')], edges: []}

const storedTools = [
  'files.list',
  'files.read',
  'data.query',
  'machines.inspect',
  'machines.act',
  'notes.search',
  'mcp.abc.search',
  'nobody.knows'
]
const agentSnapshot = (tools = storedTools) => ({
  name: 'Agent X',
  external: true,
  autoSteps: true,
  modelLed: true,
  tools
})
const agentTemplate = extra => ({
  mode: 'agent',
  brief: 'Set volume to 40',
  target: PC,
  steps: [],
  agent: agentSnapshot(),
  ...extra
})
const schedule = (id, extra) => ({
  id: uid(id),
  owner: 'mac',
  name: 'Schedule ' + id,
  firstAt: '2026-12-01T09:00:00.000Z',
  cadence: 'daily',
  timeZone: 'UTC',
  minutes: 0,
  autoRun: false,
  status: 'active',
  nextAt: '2026-12-25T09:00:00.000Z',
  lastAt: '2026-12-24T09:00:00.000Z',
  lastResult: 'Completed',
  lastGoalId: uid(id + 500),
  history: [
    {
      id: uid(id + 500),
      at: '2026-12-24T09:00:00.000Z',
      result: 'Completed',
      scheduledAt: '2026-12-24T09:00:00.000Z',
      chatId: uid(id + 600)
    }
  ],
  template: agentTemplate(),
  needsConsent: false,
  ...extra
})
const routine = {
  mode: 'routine',
  brief: 'Start a timer for 5 minutes',
  target: 'mac',
  steps: [{kind: 'action', title: 'Timer', action: 'timer', value: '300', text: 'timer 5 minutes'}]
}

const goal = (id, extra) => ({
  id: uid(id),
  owner: 'mac',
  brief: 'Goal ' + id + '\nsecond line',
  createdAt: '2026-12-20T10:00:00.000Z',
  target: PC,
  index: 0,
  steps: [],
  ...extra
})
const agentGoal = (id, state) =>
  goal(id, {mode: 'agent', state, requestId: uid(id + 100), chatId: uid(id + 200), turnId: uid(id + 100)})

const data = () => ({
  profile: {aiProvider: 'openai', name: 'Me'},
  devices: [
    {id: MEMBER_PHONE, accountId: MEMBER, platform: 'web'},
    {id: PC, accountId: 'owner', platform: 'windows'}
  ],
  accounts: [{id: 'owner'}, {id: MEMBER}],
  agentSettings: {
    enabled: true,
    provider: 'current',
    name: 'Agent X',
    tools: ['files.list', 'mcp.abc.search'],
    connectors: {'mcp.abc.search': 'server-1'}
  },
  agentConnectors: [{id: 'server-1', name: 'Docs', endpoint: 'http://127.0.0.1:1'}],
  timers: [{id: uid(70), title: 'Tea', endsAt: '2026-12-24T12:05:00.000Z'}],
  cloud: {localWork: {workflowIds: [uid(1)], goalIds: [uid(30)], scheduleIds: [uid(10)]}},
  workflows: [
    {id: uid(1), name: 'Drawn', prompt: 'Shared words', version: uid(101), graph},
    {id: uid(2), name: 'Words', prompt: 'Just do it', version: uid(102)},
    {id: uid(3), name: 'Broken', prompt: 'x', version: uid(103), graph: refused}
  ],
  schedules: [
    schedule(10, {
      skippedSlot: '2026-12-25T09:00:00.000Z',
      nextAt: '2026-12-26T09:00:00.000Z',
      template: agentTemplate({useDevicePolicy: true, nativeSchedule: 'claude'})
    }),
    schedule(11, {status: 'paused'}),
    schedule(12, {status: 'paused', needsConsent: true}),
    schedule(13, {template: agentTemplate({agent: agentSnapshot(['files.list', 'mcp.gone.search'])})}),
    schedule(14, {template: routine}),
    schedule(15, {owner: MEMBER_PHONE, template: routine}),
    schedule(16, {cadence: 'once', status: 'finished', nextAt: ''}),
    schedule(17, {
      cadence: 'interval',
      minutes: 60,
      nextAt: '2026-12-24T08:00:00.000Z',
      template: agentTemplate({agent: agentSnapshot(['files.list', 'mcp.abc.search'])})
    })
  ],
  goals: [
    agentGoal(30, 'active'),
    agentGoal(31, 'complete'),
    agentGoal(32, 'cancelled'),
    agentGoal(33, 'blocked'),
    goal(34, {mode: 'routine', state: 'planned', steps: routine.steps}),
    goal(35, {mode: 'write', state: 'review'}),
    goal(36, {owner: MEMBER_PHONE, mode: 'routine', state: 'active'})
  ]
})

async function imported(t, change = d => d) {
  t.mock.timers.enable({apis: ['Date'], now: AT})
  const today = change(data())
  const got = await read({data: today, machine: SERVER, account: 'owner', workspace: 'w'})
  const bodies = new Map(got.rows.map(row => [row.table + ' ' + row.id, JSON.parse(row.text)]))
  const row = (table, id) => bodies.get(table + ' ' + uid(id))
  const marks = id => JSON.parse(bodies.get('texts timing_' + uid(id)).text)
  return {today, got, row, marks}
}

test('workflows of both kinds, schedules with history, skipped slot, consent and native schedule, goals of each state, classic rows of the owner and of a member, marks of local work: read back by ID, number and hash', async t => {
  t.mock.timers.enable({apis: ['Date'], now: AT})
  const from = tempFolder(t),
    scratch = tempFolder(t),
    folder = join(tempFolder(t), 'engine')
  await writeFile(join(from, 'luma.json'), JSON.stringify(data()))
  const source = await readToday({dir: from, machine: SERVER, account: 'owner', workspace: 'w'})
  const mine = source.rows.filter(row => ['automations', 'schedules', 'goals', 'texts'].includes(row.table))
  const count = table => mine.filter(row => row.table === table && !['text_usage', 'text_choices'].includes(row.id))
  assert.deepEqual(
    ['automations', 'schedules', 'goals', 'texts'].map(table => count(table).length),
    [3, 8, 7, 8]
  )
  assert.ok(mine.every(row => row.table === 'texts' || row.revision === 1))

  const store = openStore({
    file: join(folder, 'engine.db'),
    key: random('store')(32),
    id: uid(960),
    machine: SERVER,
    program: 'test',
    random: random('nonce')
  })
  const transport = await deviceKeys()
  const key = {key: await newKey(), version: 1}
  // importWorkspace flushes this folder also where no file made it (hub/workspace-import.js).
  await mkdir(join(folder, 'chunks'), {recursive: true})
  await importWorkspace({
    from,
    machine: SERVER,
    account: 'owner',
    workspace: 'w',
    store,
    folder,
    key,
    transport,
    scratch
  })
  await store.open()
  const stored = new Map(
    (await store.snapshot()).items.map(row => [row.table + ' ' + row.id, sha(Buffer.from(row.text))])
  )
  await store.close()
  for (const row of mine) assert.equal(stored.get(row.table + ' ' + row.id), sha(Buffer.from(row.text)), row.id)

  const proof = await proveMigration({
    importers: [automations],
    from,
    scratch: join(scratch, 'proof'),
    today: async () => ({prune: async () => {}})
  })
  const named = name => proof.proofs.find(one => one.name === name)
  assert.deepEqual(named('read-back').places, [])
  assert.deepEqual(named('unresolved').places, [])

  const got = await read({data: data(), machine: SERVER, account: 'owner', workspace: 'w'})
  const row = (table, id) => JSON.parse(got.rows.find(r => r.table === table && r.id === uid(id)).text)
  assert.equal(row('automations', 1).withheld, true)
  assert.equal(row('automations', 2).withheld, false)
  assert.equal(row('schedules', 10).withheld, true)
  assert.equal(row('goals', 30).withheld, true)
  assert.equal(row('schedules', 15).account, MEMBER)
  assert.equal(row('goals', 36).account, MEMBER)
  assert.equal(row('goals', 36).author.kind, 'member')
  assert.equal(row('schedules', 14).body.template.action, 'classic')
  assert.deepEqual(row('schedules', 14).body.template.today, routine)
  assert.deepEqual(row('goals', 34).body.classic, data().goals[4])
  assert.equal(row('goals', 30).body.was.requestId, uid(130))
  assert.deepEqual(
    [30, 31, 32, 33, 34, 35, 36].map(id => row('goals', id).body.status),
    ['active', 'accepted', 'cancelled', 'stopped', 'planned', 'active', 'active']
  )
  assert.equal(row('goals', 30).title, 'Goal 30')
  assert.equal(row('goals', 30).body.chat, uid(230))

  const marks = JSON.parse(got.rows.find(r => r.id === 'timing_' + uid(10)).text)
  const kept = JSON.parse(marks.text)
  assert.deepEqual(kept.cancelled, ['2026-12-25T09:00:00.000Z'])
  assert.deepEqual(kept.history, [
    {
      occurrence: occurrenceOf(uid(10), '2026-12-24T09:00:00.000Z'),
      slot: '2026-12-24T09:00:00.000Z',
      at: '2026-12-24T09:00:00.000Z',
      operation: null,
      what: 'ran',
      code: null
    }
  ])
  const imported10 = row('schedules', 10).body
  assert.deepEqual(imported10.consent.today, agentSnapshot())
  assert.equal(imported10.consent.grant, null)
  assert.equal(imported10.consent.sha, consentSha({body: imported10}))
})

test('each imported drawing gives the steps that today’s plan gives', async t => {
  const {row} = await imported(t)
  const body = row('automations', 1).body
  const steps = body.nodes.filter(n => n.kind === 'step' || n.kind === 'human')
  assert.deepEqual(
    steps.map(n => n.id),
    workflowPlan(graph).steps.map(s => s.id)
  )
  assert.deepEqual(body.drawn, graph)
  assert.equal(body.shared, 'Shared words')
  assert.equal(row('automations', 2).body.nodes[0].instructions, 'Just do it')
  assert.deepEqual(body.was, {createdAt: null, updatedAt: null, version: uid(101)})
})

test('a schedule stays active or paused as it was, and is paused where the move of today pauses it or where its snapshot differs from the profile', async t => {
  const {row} = await imported(t)
  const state = id => {
    const {status, reason, consent} = row('schedules', id).body
    return [status, reason, !!consent]
  }
  assert.deepEqual(state(10), ['active', null, true])
  assert.deepEqual(state(11), ['paused', null, true])
  assert.deepEqual(state(12), ['paused', 'consent', false])
  assert.deepEqual(state(13), ['paused', 'consent', false])
  assert.deepEqual(state(14), ['active', null, false])
  assert.deepEqual(state(16), ['done', null, true])
  assert.deepEqual(state(17), ['active', null, true])

  for (const [change, what] of [
    [d => (d.agentSettings.name = 'Another'), 'name'],
    [d => (d.profile.aiProvider = 'ollama'), 'external'],
    [d => (d.schedules[1].template.agent.autoSteps = false), 'autoSteps'],
    [d => (d.schedules[1].template.agent.modelLed = false), 'modelLed'],
    [d => (d.agentConnectors = []), 'a connector'],
    [d => (d.agentSettings.enabled = false), 'the agent is off'],
    [
      d => (delete d.agentSettings, (d.schedules[1].template.agent.tools = ['files.list'])),
      'the agent was never set up'
    ],
    [d => (d.schedules[1].autoRun = true), 'autoRun']
  ]) {
    t.mock.timers.reset()
    const next = await imported(t, d => (change(d), d))
    const body = next.row('schedules', what === 'a connector' ? 17 : 11).body
    assert.deepEqual([body.status, body.reason, body.consent], ['paused', 'consent', null], what)
  }
})

test('a drawing that the plan refuses comes over and does not run', async t => {
  const {row} = await imported(t)
  const body = row('automations', 3).body
  assert.equal(body.mode, 'drawn')
  assert.deepEqual(body.drawn, refused)
  assert.deepEqual([body.nodes, body.arrows, body.route], [[], [], null])
  assert.throws(() => workflowPlan(body.drawn))
})

test('timers are byte for byte the same after there and back', async t => {
  t.mock.timers.enable({apis: ['Date'], now: AT})
  const from = tempFolder(t)
  const path = join(from, 'luma.json')
  await writeFile(path, JSON.stringify(data()))
  const before = await readFile(path)
  const source = await readToday({dir: from})
  assert.deepEqual(await readFile(path), before)
  assert.ok(!source.rows.some(row => row.table === 'timers' || row.text.includes('Tea')))
  assert.equal(automations.write, null)
})

const TWELVE = [
  'devices.run.timer',
  'devices.run.launch',
  'devices.run.volume',
  'devices.run.window',
  'devices.run.open_url',
  'devices.run.browse',
  'devices.run.maps',
  'devices.run.clipboard',
  'devices.run.reminder',
  'devices.run.shortcut',
  'devices.run.ask_ai',
  'notes.draft.new'
]
const SAME = [
  'files.list',
  'files.read',
  'files.search',
  'files.write',
  'files.edit',
  'files.verify',
  'math.calculate',
  'data.query',
  'apps.search',
  'shortcuts.list',
  'notes.search'
]

test('an Agent schedule comes over with its ceiling: each tool of today by the closed list, machines.act as its twelve actions with the target as device, mcp and an unknown one named in left, a native one with its program, a paused one too. A classic one has none', async t => {
  const {row} = await imported(t, d => {
    d.schedules[1].template.agent.tools = [...SAME, 'machines.inspect', 'machines.act', 'mcp.x.y', 'other']
    delete d.schedules[2].template.agent.tools
    return d
  })
  const {actions, ...rest} = row('schedules', 11).body.ceiling
  assert.deepEqual(
    actions.toSorted(),
    [...SAME, 'data.save', 'machines.inspect', 'machines.inspect.providers', ...TWELVE].sort()
  )
  assert.deepEqual(rest, {
    device: PC,
    task: null,
    left: ['mcp.x.y', 'other']
  })
  assert.deepEqual(row('schedules', 10).body.ceiling.task, {provider: 'claude'})
  assert.deepEqual(row('schedules', 10).body.ceiling.left, ['mcp.abc.search', 'nobody.knows'])
  assert.deepEqual(row('schedules', 12).body.ceiling, {actions: [], device: null, task: null, left: []})
  assert.equal(row('schedules', 13).body.ceiling.device, null)
  assert.equal(row('schedules', 14).body.ceiling, null)
  assert.equal(row('schedules', 15).body.ceiling, null)
})

test("every built-in tool ID that today's agent offers stands in the list of the ceiling or in the test's own list of those that go into left", async t => {
  const tools = agentTools(tempFolder(t))
  const offered = AgentRuntime.prototype.catalog.call({tools, hub: {hostPlatform: 'macos'}}, []).map(tool => tool.id)
  const {row} = await imported(t, d => {
    d.schedules[1].template.agent.tools = offered
    return d
  })
  const LEFT = ['schedules.list']
  const {actions, left} = row('schedules', 11).body.ceiling
  for (const id of offered) assert.ok(actions.includes(id) || id === 'machines.act' || LEFT.includes(id), id)
  assert.deepEqual(left, LEFT)
})

test("there and back with a ceiling: today's form has the stored tools as they stood", async t => {
  const {row, marks, today} = await imported(t)
  for (const id of [10, 11, 12, 13]) {
    const back = todayOfSchedule(row('schedules', id), marks(id))
    assert.deepEqual(back.template.agent, today.schedules.find(s => s.id === uid(id)).template.agent)
  }
})

test("every action type that today's planner can give stands in the ceiling as its devices.run row, and note as notes.draft.new", async t => {
  const types = [
    'ask_ai',
    'timer',
    'volume',
    'window',
    'launch',
    'browse',
    'shortcut',
    'open_url',
    'note',
    'reminder',
    'clipboard',
    'maps'
  ]
  const device = {name: 'x', capabilities: types, apps: [], browsers: [], platform: 'macos'}
  for (const type of types) assert.ok(!validate(type, 'x', device).reply?.includes('isn’t supported'), type)
  const {row} = await imported(t)
  const {actions} = row('schedules', 10).body.ceiling
  for (const type of types)
    assert.ok(actions.includes(type === 'note' ? 'notes.draft.new' : 'devices.run.' + type), type)
})

test('exact comes only from an Agent schedule with the device policy and machines.act. One without either, a classic one and one made in v1 have null, and the way back gives useDevicePolicy only where exact stands', async t => {
  const {row, marks} = await imported(t, d => {
    d.schedules[1].template.useDevicePolicy = true
    d.schedules[1].template.agent.tools = ['files.list']
    d.schedules[4].template = {...routine, useDevicePolicy: true}
    return d
  })
  assert.deepEqual(row('schedules', 10).body.exact, {device: PC})
  for (const id of [11, 12, 14]) assert.equal(row('schedules', id).body.exact, null, String(id))
  assert.equal(todayOfSchedule(row('schedules', 10), marks(10)).template.useDevicePolicy, true)
  assert.equal(todayOfSchedule(row('schedules', 11), marks(11)).template.useDevicePolicy, undefined)
  const made = row('schedules', 10)
  made.body = {...made.body, was: null, exact: null}
  assert.equal(todayOfSchedule(made, marks(10)).template.useDevicePolicy, undefined)
})

test('every imported row has reviewed with the time of the import, holds empty and automation null, so a pause of before the import holds nothing', async t => {
  const {got, row, marks} = await imported(t)
  for (const entry of got.rows.filter(r => ['schedules', 'goals'].includes(r.table))) {
    const {reviewed, removed} = JSON.parse(entry.text).body
    assert.deepEqual([reviewed.at, reviewed.line, reviewed.holds, reviewed.automation], [AT, 'first', [], null])
    assert.equal(removed, null)
  }
  const imported10 = row('schedules', 10)
  const template = imported10.body.template
  const texts = new Map()
  const view = {
    row: () => null,
    text: id => texts.get(id) ?? null,
    setting: id => (id === 'machine_removed.' + PC ? {at: AT - 1} : null),
    lastHeld: () => AT - 1,
    connection: () => ({base: 'paused'})
  }
  const offered = ['luma.ask']
  texts.set('timing_' + imported10.id, {
    text: JSON.stringify({...marks(10), grant: grantOf(view, template, offered)})
  })
  imported10.draftedBy = {kind: 'connection', id: 'c-1'}
  assert.equal(holdOf(view, imported10, {now: AT, offered}), null)
})

test('an imported schedule has from null, so the newest slot that passed while Luma was closed for the update still runs once', async t => {
  const {row, marks} = await imported(t)
  const {timing} = row('schedules', 17).body
  const kept = marks(17)
  assert.equal(kept.from, null)
  const next = due(timing, kept, AT, 'latest', uid(17))
  assert.equal(next.slot, '2026-12-24T12:00:00.000Z')
  assert.equal(next.missed.length, 4)
  // What ran before the update does not run again.
  assert.equal(due(row('schedules', 10).body.timing, marks(10), AT, 'latest', uid(10)), null)
})

test('the row of today of an imported workflow, goal and schedule is the one that today had', async t => {
  const {today, row, marks} = await imported(t)
  for (const w of today.workflows) assert.deepEqual(todayOfWorkflow(row('automations', Number(w.id.slice(-2)))), w)
  for (const g of today.goals) assert.deepEqual(todayOfGoal(row('goals', Number(g.id.slice(-2)))), g)
  // A schedule that the import paused asks for consent in today's form too.
  for (const s of today.schedules.filter(s => s.id !== uid(13))) {
    const id = Number(s.id.slice(-2))
    assert.deepEqual(todayOfSchedule(row('schedules', id), marks(id)), s)
  }
  assert.equal(todayOfSchedule(row('schedules', 13), marks(13)).needsConsent, true)
})
