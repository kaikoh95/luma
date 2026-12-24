// Contract 5.18, 8: today's clients over the rows of saved workflows, goals and schedules, with a real host in a
// temporary folder. Nothing listens: the clients are the functions of the hub that their requests reach.
import assert from 'node:assert/strict'
import {readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {AgentRuntime} from '../../hub/agent.js'
import {changeWorkflow} from '../../hub/agent-goals.js'
import {automationsToday} from '../../hub/automations-today.js'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {Goals} from '../../hub/goals.js'
import {localInventory, localWorkStatus, visibleWorkflows} from '../../hub/local-work.js'
import {readiness} from '../../hub/move-coordinator.js'
import {account, notesWorld, workspace} from '../support/notes-world.js'
import {tempFolder} from '../support/temp.js'

const far = '2099-01-01T08:00:00.000Z',
  next = '2099-01-02T08:00:00.000Z',
  third = '2099-01-03T08:00:00.000Z'
const member = '33333333-3333-4333-8333-333333333333'
// Every device counts as online: it was seen in 2099.
const seenAt = 4_070_908_800_000
const keys = ['goals', 'schedules', 'workflows']
const device = (id, platform, more = {}) => ({
  id,
  name: id,
  platform,
  accountId: 'owner',
  capabilities: ['note', 'timer'],
  ...more
})
const windows = device('d-windows', 'windows'),
  android = device('d-android', 'android'),
  ios = device('d-ios', 'ios'),
  theirs = device('d-member', 'android', {accountId: member}),
  portal = device('d-portal', 'web', {cloudPin: 'pin', expiresAt: far, capabilities: []})
const emptyWork = () => ({chatIds: [], noteIds: [], workflowIds: [], goalIds: [], scheduleIds: [], reviewed: true})
const refusedOffline = {status: 503, code: 'coordinator_offline'}

function newHub(t, {data = null, folder = tempFolder(t)} = {}) {
  if (data) writeFileSync(join(folder, 'luma.json'), JSON.stringify(data))
  const hub = new Hub(folder, {hostPlatform: 'macos', execute: async () => ({ok: true, result: 'Done.'})})
  if (!data) {
    hub.data.devices = [windows, android, ios, theirs, portal].map(one => ({...one}))
    hub.data.accounts.push({id: member, role: 'member', name: 'Member'})
    hub.data.cloud = {machineId: 'machine', expires: 4_070_908_800_000, localWork: emptyWork()}
    hub.save()
  }
  for (const one of hub.data.devices) hub.seen.set(one.id, seenAt)
  // The start of v1: nothing of today's start runs.
  hub.goalRunner = new Goals(hub, false)
  return hub
}

async function setup(t, {host = world => world.host} = {}) {
  const world = await notesWorld(t)
  const way = automationsToday({host: host(world), clock: world.clock})
  const hub = newHub(t)
  hub.adapters = {workflows: way}
  const ask = (self, kind, data) => way.handle(hub, self, {kind, ...data})
  const timer = self => ask(self, 'goals', {op: 'create', mode: 'routine', brief: 'Set a 5 minute timer', target: self})
  const daily = (self, goalId, name = 'Morning') =>
    ask(self, 'schedules', {op: 'create', goalId, name, firstAt: far, cadence: 'daily', timeZone: 'UTC'})
  const live = table => world.host.view.rows(table).filter(row => row.status !== 'deleted')
  return {world, way, hub, ask, timer, daily, live}
}

const stored = hub => {
  const data = JSON.parse(readFileSync(hub.file, 'utf8'))
  return keys.map(key => JSON.stringify(data[key]))
}

test('the requests of Windows, Android and iOS recorded in the tests get the same answers with the adapter', async t => {
  const {hub, ask, timer, daily} = await setup(t)
  const before = stored(hub)
  for (const {id: self} of [windows, android, ios]) {
    // /v1/goals {op:'create', mode, brief, target}
    const {goal} = await timer(self)
    const {id, createdAt, ...made} = goal
    assert.match(id, /^[0-9a-f-]{36}$/)
    assert.match(createdAt, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/)
    assert.deepEqual(made, {
      owner: self,
      mode: 'routine',
      brief: 'Set a 5 minute timer',
      target: self,
      steps: [
        {
          kind: 'action',
          title: made.steps[0].title,
          action: 'timer',
          value: '300',
          text: 'Set a 5 minute timer',
          state: 'queued',
          detail: ''
        }
      ],
      index: 0,
      state: 'planned'
    })
    assert.deepEqual(hub.state(self).goals, [goal])

    // /v1/schedules {op:'create', goalId, name, firstAt, cadence, timeZone}
    assert.deepEqual(await daily(self, id), {ok: true})
    const [schedule] = hub.state(self).schedules
    assert.deepEqual(schedule, {
      id: schedule.id,
      owner: self,
      name: 'Morning',
      firstAt: far,
      cadence: 'daily',
      timeZone: 'UTC',
      minutes: 0,
      autoRun: false,
      status: 'active',
      nextAt: far,
      lastAt: '',
      lastResult: '',
      lastGoalId: '',
      history: [],
      template: {brief: goal.brief, mode: 'routine', target: self, steps: goal.steps},
      needsConsent: false
    })

    // /v1/schedules {op, id}: skip, pause, resume, remove
    const command = (op, more = {}) => ask(self, 'schedules', {op, id: schedule.id, ...more})
    assert.deepEqual(await command('skip', {expectedNextAt: far, expectedFollowingAt: next}), {ok: true})
    assert.deepEqual((({nextAt, skippedSlot}) => ({nextAt, skippedSlot}))(hub.state(self).schedules[0]), {
      nextAt: next,
      skippedSlot: far
    })
    assert.deepEqual(await command('pause'), {ok: true})
    assert.equal(hub.state(self).schedules[0].status, 'paused')
    assert.deepEqual(await command('resume'), {ok: true})
    assert.deepEqual((({status, nextAt}) => ({status, nextAt}))(hub.state(self).schedules[0]), {
      status: 'active',
      nextAt: next
    })
    await assert.rejects(command('skip', {expectedNextAt: far, expectedFollowingAt: third}), {status: 409})
    assert.deepEqual(await command('remove'), {ok: true})
    assert.deepEqual(hub.state(self).schedules, [])

    // /v1/goals {op, id}: start, cancel, remove
    assert.equal((await ask(self, 'goals', {op: 'start', id})).goal.state, 'active')
    assert.equal(hub.state(self).goals[0].state, 'active')
    assert.equal((await ask(self, 'goals', {op: 'cancel', id})).goal.state, 'cancelled')
    await assert.rejects(ask(self, 'goals', {op: 'start', id}), {status: 409})
    await ask(self, 'goals', {op: 'remove', id})
    assert.deepEqual(hub.state(self).goals, [])
    await assert.rejects(ask(self, 'goals', {op: 'start', id}), {status: 404})
  }
  // No client sees the rows of another, and the lists of luma.json were never written.
  const {goal} = await timer(windows.id)
  assert.deepEqual(hub.state(android.id).goals, [])
  assert.deepEqual(hub.state(theirs.id).goals, [])
  assert.deepEqual(hub.state(windows.id).goals, [goal])
  hub.save()
  assert.deepEqual(stored(hub), before)
})

test('a list of every file in hub/ that names data.goals, data.schedules or data.workflows, made with grep -l: each asks the adapter or stands in the test with its reason', () => {
  const folder = new URL('../../hub/', import.meta.url)
  const names = /data\.(goals|schedules|workflows)\b/
  // Where a file asks: the key of hub.adapters, or one of the two functions that read it.
  const asks = /adapters\?\.workflows|\bplans\(|\btable\(/
  const reasons = {
    // recordRun is called only where there is no adapter (hub/goals.js). With one, the result of a run is made from
    // its goal when the schedule is read.
    'run-history.js': 'never called with the adapter',
    // readiness, which asks the adapter, stands in hub/portable.js. What is left reads the file of a closed hub.
    'move-coordinator.js': 'resetHost works on the file of a closed hub'
  }
  const found = readdirSync(folder)
    .filter(name => name.endsWith('.js'))
    .filter(name => names.test(readFileSync(new URL(name, folder), 'utf8')))
  assert.deepEqual(found.sort(), [
    'agent-schedules.js',
    'core.js',
    'goals.js',
    'metrics.js',
    'move-coordinator.js',
    'run-history.js',
    'sessions.js'
  ])
  for (const name of found)
    assert.equal(asks.test(readFileSync(new URL(name, folder), 'utf8')) || Object.hasOwn(reasons, name), true, name)
  // Those that read the three kinds through a function of another file name none of the keys.
  for (const name of ['agent.js', 'intelligence.js', 'local-work.js', 'schedules.js'])
    assert.equal(asks.test(readFileSync(new URL(name, folder), 'utf8')), true, name)
})

test('a write that cannot be stored is refused, and state never shows it', async t => {
  let fails = true
  const {hub, timer, daily, way} = await setup(t, {
    host: world => ({
      ...world.host,
      workspace: {
        ...world.host.workspace,
        keep: input => (fails ? Promise.resolve({ok: false, code: 'stale_revision'}) : world.host.workspace.keep(input))
      }
    })
  })
  const refused = {status: 409, code: 'stale_revision'}
  await assert.rejects(timer(ios.id), refused)
  assert.deepEqual(hub.state(ios.id).goals, [])
  fails = false
  const {goal} = await timer(ios.id)
  await daily(ios.id, goal.id)
  fails = true
  const [schedule] = hub.state(ios.id).schedules
  await assert.rejects(way.handle(hub, ios.id, {kind: 'goals', op: 'start', id: goal.id}), refused)
  await assert.rejects(way.handle(hub, ios.id, {kind: 'schedules', op: 'pause', id: schedule.id}), refused)
  await assert.rejects(way.handle(hub, ios.id, {kind: 'schedules', op: 'remove', id: schedule.id}), refused)
  assert.deepEqual(hub.state(ios.id).goals, [goal])
  assert.deepEqual(hub.state(ios.id).schedules, [schedule])
})

test('the check before a move counts the active goals and schedules of the new rows, and Luma’s own list of schedules shows them', async t => {
  const {hub, ask, timer, daily} = await setup(t)
  const {goal} = await timer(baseId)
  await daily(baseId, goal.id)
  await ask(baseId, 'goals', {op: 'start', id: goal.id})
  assert.deepEqual(hub.data.goals, [])
  assert.deepEqual(hub.data.schedules, [])

  const {ready, checks} = readiness(hub.data, {hub})
  assert.equal(ready, false)
  assert.equal(checks[0].ok, false)
  assert.deepEqual(checks[1], {ok: false, label: 'Pause active schedules (1).'})
  // Without the hub among its options it counts the lists of the file, which stand still.
  assert.equal(readiness(hub.data).ready, true)

  const runtime = {hub, tools: {catalog: []}}
  const listed = await AgentRuntime.prototype.perform.call(
    runtime,
    {self: baseId, chatId: 'c-1'},
    {},
    'schedules.list',
    {},
    () => {},
    undefined,
    {},
    new Set(),
    4000
  )
  assert.deepEqual(JSON.parse(listed.text).schedules, [{brief: 'Set a 5 minute timer', next: far, status: 'active'}])
})

test('a removed device: its goals and schedules are gone for every client, stand in the kept list with body and marks, and never start. Its chats stay. A removed member’s rows go', async t => {
  const {world, hub, way, ask, timer, daily, live} = await setup(t)
  const {view} = world.host
  const {goal} = await timer(ios.id)
  await daily(ios.id, goal.id)
  const [schedule] = hub.state(ios.id).schedules
  await ask(ios.id, 'schedules', {op: 'skip', id: schedule.id, expectedNextAt: far, expectedFollowingAt: next})
  const other = (await timer(android.id)).goal
  const before = {goal: view.row('goals', goal.id), schedule: view.row('schedules', schedule.id)}
  const marks = view.text('timing_' + schedule.id).text
  assert.deepEqual(JSON.parse(marks).cancelled, [far])

  // The chats of the device are let go by the way of the chats, which keeps them.
  const letGo = []
  hub.sessions = {remove: async id => void letGo.push(id)}
  assert.deepEqual(await hub.unpair(ios.id), {ok: true})
  assert.deepEqual(letGo, [ios.id])
  delete hub.sessions

  for (const kind of ['goals', 'schedules'])
    assert.deepEqual(
      way.rows(hub, kind, null).map(row => row.id),
      kind === 'goals' ? [other.id] : []
    )
  assert.deepEqual(hub.state(android.id).goals, [other])
  for (const [table, was] of [
    ['goals', before.goal],
    ['schedules', before.schedule]
  ]) {
    const kept = view.row(table, was.id)
    assert.equal(kept.status, 'deleted')
    assert.deepEqual(kept.body.removed, {device: ios.id, at: world.clock.now()})
    assert.deepEqual({...kept.body, removed: null}, was.body)
  }
  assert.equal(view.text('timing_' + schedule.id).text, marks)
  // Nothing starts them: a slot of the schedule finds no row, and no goal is made.
  await assert.rejects(
    way.launch(hub, {schedule: schedule.id, occurrence: 'occ_1', template: before.schedule.body.template}),
    {status: 404}
  )
  assert.equal(way.open(hub, schedule.id), false)
  assert.deepEqual(
    way.rows(hub, 'goals', null).map(row => row.id),
    [other.id]
  )

  // A member: the rows go, with the timing of each schedule.
  const own = (await timer(theirs.id)).goal
  await daily(theirs.id, own.id)
  const [timed] = hub.state(theirs.id).schedules
  assert.equal(view.row('goals', own.id).account, member)
  assert.notEqual(view.text('timing_' + timed.id), null)
  assert.deepEqual(await hub.manage({op: 'remove', accountId: member}), {ok: true})
  for (const table of ['goals', 'schedules'])
    assert.deepEqual(
      view.rows(table).filter(row => row.account === member),
      []
    )
  assert.equal(view.text('timing_' + timed.id), null)
  assert.deepEqual(
    live('goals').map(row => row.id),
    [other.id]
  )
})

test('local work is hidden from the portal as before, also what the page wrote while signed out', async t => {
  const {world, hub, way} = await setup(t)
  hub.agent = {canConfigure: () => true, state: () => ({})}
  const names = self => visibleWorkflows(hub, self).map(row => row.name)
  await changeWorkflow(hub, baseId, {op: 'saveWorkflow', name: 'Shared', prompt: 'Do it'})
  assert.deepEqual(names(portal.id), ['Shared'])

  // The owner signs out on this Mac: what is saved from then on is held back.
  hub.data.cloud.signedOut = true
  hub.save()
  await changeWorkflow(hub, baseId, {op: 'saveWorkflow', name: 'Held', prompt: 'Do that'})
  const held = way.rows(hub, 'workflows', null).find(row => row.name === 'Held')
  assert.deepEqual(hub.data.cloud.localWork.workflowIds, [held.id])
  assert.equal(world.host.view.row('automations', held.id).withheld, true)
  assert.deepEqual(names(baseId), ['Held', 'Shared'])
  assert.deepEqual(names(portal.id), ['Shared'])
  assert.equal(hub.state(portal.id).localWorkflowCount, 1)

  // The page saves by the door, which knows no sign-in. The next save of the hub holds it back.
  const requester = world.host.view.row('automations', held.id).body
  assert.equal(requester.mode, 'instructions')
  const kept = await world.host.workspace.keep({
    account,
    self: 'app-1',
    command: {
      operation: 'op_page_1',
      requester: {workspace, author: {kind: 'owner', id: account, label: 'none'}},
      account,
      action: 'workflows.save',
      input: {name: 'From the page', prompt: 'Do more'},
      base: null,
      at: world.clock.now()
    }
  })
  assert.equal(kept.ok, true)
  hub.save()
  assert.deepEqual(hub.data.cloud.localWork.workflowIds, [held.id, kept.id])
  assert.equal(hub.data.cloud.localWork.reviewed, false)
  await way.localWork(hub)
  assert.equal(world.host.view.row('automations', kept.id).withheld, true)
  assert.deepEqual(names(portal.id), ['Shared'])
  assert.deepEqual(names(baseId), ['From the page', 'Held', 'Shared'])
  assert.equal(localWorkStatus(hub, 'pool').workflows, 2)

  // The owner shares it again: the row follows the list.
  hub.data.cloud.localWork = {...emptyWork(), workflowIds: [held.id]}
  hub.save()
  await way.localWork(hub)
  assert.equal(world.host.view.row('automations', kept.id).withheld, false)
  assert.deepEqual(names(portal.id), ['From the page', 'Shared'])
})

test('a sessions.remove and a sessions.clearHistory that fail are told to the caller, and local work still counts the chats of the chat adapter', async t => {
  const {hub} = await setup(t)
  const failure = Object.assign(new Error('coordinator_offline'), {status: 503, code: 'coordinator_offline'})
  hub.sessions = {remove: () => Promise.reject(failure), clearHistory: () => Promise.reject(failure)}
  hub.data.jobs = [{id: 'j-1', from: baseId, target: baseId, status: 'done'}]
  await assert.rejects(async () => hub.unpair(ios.id), refusedOffline)
  await assert.rejects(async () => hub.edit({kind: 'history'}), refusedOffline)
  // Nothing else was cleared.
  assert.equal(hub.data.jobs.length, 1)
  hub.sessions.clearHistory = () => Promise.resolve()
  assert.deepEqual(await hub.edit({kind: 'history'}), {ok: true})
  assert.equal(hub.data.jobs.length, 0)

  hub.adapters = {...hub.adapters, chat: {localChats: () => [{chatId: 'c-1', turns: 2}], gone: () => false}}
  assert.deepEqual(localInventory(hub).chatIds, ['c-1'])
  hub.data.cloud.localWork = {...emptyWork(), chatIds: ['c-1']}
  assert.equal(localWorkStatus(hub, 'pool').chats, 1)
})

test('hub.adapters with workflows null: every place of the list of files reads no old row and writes none, a request is refused with 503 coordinator_offline, and state has no goals, schedules and workflows', async t => {
  const old = {
    goals: [
      {id: 'g-old', owner: baseId, mode: 'write', brief: 'Old', target: baseId, steps: [], index: 0, state: 'active'}
    ],
    schedules: [{id: 's-old', owner: baseId, name: 'Old', status: 'active', template: {brief: 'Old', mode: 'routine'}}],
    workflows: [{id: 'w-old', name: 'Old', prompt: 'Do it', version: 'v-1'}]
  }
  const data = {
    devices: [{...ios}, {...theirs}, {...portal}],
    accounts: [
      {id: 'owner', role: 'owner', name: 'Owner'},
      {id: member, role: 'member', name: 'Member'}
    ],
    jobs: [],
    notes: [],
    timers: [],
    profile: {name: 'Owner', intelligence: true},
    network: null,
    ...old
  }
  for (const workflows of [null, automationsToday({host: null})]) {
    const hub = newHub(t, {data: structuredClone(data)})
    const before = stored(hub)
    hub.adapters = {workflows}
    hub.agent = {canConfigure: () => true, state: () => ({})}
    hub.data.devices.find(one => one.id === portal.id).expiresAt = '2020-01-01T00:00:00.000Z'

    // hub/core.js and hub/local-work.js
    const state = hub.state(baseId)
    assert.deepEqual([state.goals, state.schedules, state.workflows], [[], [], []])
    assert.deepEqual(visibleWorkflows(hub, baseId), [])
    const previous = {...emptyWork(), workflowIds: ['w-1'], goalIds: ['g-1'], scheduleIds: ['s-1']}
    const kept = localInventory(hub, previous)
    assert.deepEqual([kept.workflowIds, kept.goalIds, kept.scheduleIds], [['w-1'], ['g-1'], ['s-1']])
    // A browser that ran out stays while its rows cannot be let go.
    assert.equal(
      hub.data.devices.some(one => one.id === portal.id),
      true
    )
    // hub/move-coordinator.js counts no old row.
    assert.deepEqual(
      readiness(hub.data, {hub})
        .checks.slice(0, 2)
        .map(check => check.ok),
      [true, true]
    )
    // hub/agent.js: Luma's own list.
    const listed = await AgentRuntime.prototype.perform.call(
      {hub, tools: {catalog: []}},
      {self: baseId, chatId: 'c-1'},
      {},
      'schedules.list',
      {},
      () => {},
      undefined,
      {},
      new Set(),
      4000
    )
    assert.deepEqual(JSON.parse(listed.text).schedules, [])

    const goals = hub.goalRunner
    delete hub.agent
    await assert.rejects(
      async () => goals.handle({op: 'create', mode: 'routine', brief: 'Set a 5 minute timer'}),
      refusedOffline
    )
    await assert.rejects(async () => goals.handle({op: 'cancel', id: 'g-old'}), refusedOffline)
    await assert.rejects(async () => hub.unpair(ios.id), refusedOffline)
    await assert.rejects(async () => hub.manage({op: 'remove', accountId: member}), refusedOffline)
    if (workflows) {
      await assert.rejects(workflows.put(hub, 'goals', old.goals[0], null), refusedOffline)
      await assert.rejects(workflows.forget(hub, ios.id), refusedOffline)
      await assert.rejects(workflows.launch(hub, {schedule: 's-old', occurrence: 'o', template: {}}), refusedOffline)
      assert.deepEqual(workflows.rows(hub, 'goals', null), [])
      assert.equal(workflows.open(hub, 's-old'), false)
      assert.equal(workflows.written(0), null)
    }
    hub.save()
    assert.deepEqual(stored(hub), before)
    assert.deepEqual(
      keys.map(key => JSON.stringify(hub.data[key])),
      before
    )
  }
})
