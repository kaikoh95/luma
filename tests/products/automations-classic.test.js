// Contract 5.18, 8: classic goals, Apple Shortcuts and classic schedules run on today's jobs from the new rows. The
// ADAPTER is a stand-in over three lists of frozen rows, so a change in place would throw.
import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {changeWorkflow, updateAgentGoal} from '../../hub/agent-goals.js'
import {invalidateSchedules} from '../../hub/agent-schedules.js'
import {launch, open} from '../../hub/automations-classic.js'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {Goals} from '../../hub/goals.js'
import {Schedules} from '../../hub/schedules.js'
import {tempFolder} from '../support/temp.js'

// 2026-12-25T00:00:00.000Z, and one second after the first slot.
const now = 1_798_156_800_000
const firstAt = '2026-12-26T08:00:00.000Z'
const keys = ['goals', 'schedules', 'workflows']

const frozen = value => {
  if (value && typeof value === 'object') for (const part of Object.values(Object.freeze(value))) frozen(part)
  return value
}
const stored = row => frozen(JSON.parse(JSON.stringify(row)))

function standIn(lists = {}) {
  const held = Object.fromEntries(keys.map(kind => [kind, (lists[kind] ?? []).map(stored)]))
  return {
    offline: false,
    refuse: false,
    puts: [],
    held,
    rows: (hub, kind) => Object.freeze([...held[kind]]),
    async put(hub, kind, row, was) {
      if (this.refuse) throw Object.assign(new Error('stale_revision'), {code: 'stale_revision', status: 409})
      this.puts.push([kind, row?.id ?? was.id])
      const at = was ? held[kind].findIndex(one => one.id === was.id) : -1
      if (was && at === -1) throw Object.assign(new Error('not_found'), {code: 'not_found', status: 404})
      if (!row) held[kind].splice(at, 1)
      else if (was) held[kind].splice(at, 1, stored(row))
      else held[kind].unshift(stored(row))
    },
    launch,
    open
  }
}

function world(t, {lists, folder = tempFolder(t), adapters} = {}) {
  const ran = []
  const hub = new Hub(folder, {
    hostPlatform: 'macos',
    execute: async call => {
      ran.push(call)
      return {ok: true, result: 'Done.'}
    }
  })
  // Luma intelligence is on, with a model of this computer.
  hub.providerLink = {
    state: () => ({on: true}),
    routed: () => ({name: 'Made-up model', provider: 'ollama', model: null, external: false})
  }
  // These hubs stand for a sender that makes classic goals and schedules.
  hub.canConfigure = () => false
  const way = standIn(lists)
  // The start of v1: none of the three changes of today's start runs.
  const goals = new Goals(hub, false)
  hub.goalRunner = goals
  const schedules = new Schedules(hub, false)
  // The engine's model, which writes the steps of a write goal.
  hub.helper = async () => ({ok: true, value: 'A short greeting.'})
  // The notes rows, where the last step of a write goal saves what it wrote.
  const notes = {save: async () => {}, localWork: async () => {}}
  hub.adapters = adapters ?? {workflows: way, notes}
  const row = (kind, id) => way.held[kind].find(one => one.id === id)
  // The owner says yes to what waits on this Mac, as the page does.
  const turn = async () => {
    await goals.tick()
    for (const job of hub.data.jobs.filter(one => one.status === 'pending'))
      await hub.resolve(baseId, job.id, {status: 'running'})
  }
  const finish = async id => {
    for (let n = 0; n < 12 && row('goals', id).state === 'active'; n++) await turn()
    return row('goals', id)
  }
  const plan = async (brief, mode = 'routine') => (await goals.handle({op: 'create', mode, brief})).goal
  const schedule = async (goal, name) => {
    await schedules.handle(
      {op: 'create', goalId: goal.id, name, firstAt, cadence: 'daily', timeZone: 'UTC'},
      baseId,
      now
    )
    return way.held.schedules[0]
  }
  const slot = (one, occurrence) =>
    launch(hub, {schedule: one.id, occurrence, template: {action: 'classic', today: one.template}})
  return {hub, way, goals, schedules, ran, row, turn, finish, plan, schedule, slot}
}

const threeKeys = hub => {
  const text = readFileSync(hub.file, 'utf8')
  return keys.map(key => JSON.stringify(JSON.parse(text)[key]))
}
const refusedOffline = {status: 503, code: 'coordinator_offline', message: 'coordinator_offline'}

test('a routine goal, a write goal, an Apple Shortcut and a classic schedule run once for each slot, with the job ID of the occurrence. launch twice with one occurrence: one job', async t => {
  const w = world(t)
  const routine = await w.schedule(await w.plan('Set a 5 minute timer'), 'Timer')
  const shortcut = await w.schedule(await w.plan('Run shortcut Morning'), 'Shortcut')
  const write = await w.schedule(await w.plan('Write a short greeting', 'write'), 'Greeting')
  assert.deepEqual(routine.template.mode, 'routine')
  assert.deepEqual(write.template.mode, 'write')

  const ofSlots = []
  for (const [one, slots] of [
    [routine, ['occ_timer_1', 'occ_timer_2']],
    [shortcut, ['occ_shortcut_1', 'occ_shortcut_2']],
    [write, ['occ_write_1', 'occ_write_2']]
  ])
    for (const occurrence of slots) {
      assert.deepEqual(await w.slot(one, occurrence), {operation: occurrence})
      assert.deepEqual(await w.slot(one, occurrence), {operation: occurrence})
      const runs = w.way.held.goals.filter(goal => goal.id === occurrence)
      assert.equal(runs.length, 1)
      assert.equal(runs[0].scheduleId, one.id)
      assert.equal(runs[0].owner, baseId)
      assert.equal(open(w.hub, one.id), true)
      const done = await w.finish(occurrence)
      assert.equal(done.state, 'review')
      assert.equal(done.steps.at(-1).state, 'done')
      assert.equal(open(w.hub, one.id), false)
      if (one !== write) ofSlots.push(done.steps[0].jobId)
    }

  // One job of today for each slot of the two routines, and it is the job of that occurrence.
  const jobs = w.hub.data.jobs
  assert.equal(jobs.length, 4)
  assert.deepEqual(jobs.map(job => job.id).sort(), ofSlots.sort())
  assert.equal(
    jobs.every(job => job.status === 'done'),
    true
  )
  assert.equal(w.hub.data.timers.length, 2)
  assert.deepEqual(w.ran, [
    {action: 'shortcut', value: 'Morning'},
    {action: 'shortcut', value: 'Morning'}
  ])
  // The run of the slot before is let go as today, where the history does not hold it.
  assert.equal(w.row('goals', 'occ_write_1'), undefined)
  // The old lists are never written.
  assert.deepEqual(
    keys.map(key => w.hub.data[key] ?? []),
    [[], [], []]
  )
})

test('a routine that still waits on its job says open, and no second job is made', async t => {
  const w = world(t)
  const one = await w.schedule(await w.plan('Run shortcut Morning'), 'Shortcut')
  await w.slot(one, 'occ_1')
  for (let n = 0; n < 4; n++) await w.goals.tick()
  assert.equal(w.hub.data.jobs.length, 1)
  assert.equal(w.hub.data.jobs[0].status, 'pending')
  assert.equal(w.row('goals', 'occ_1').steps[0].jobId, w.hub.data.jobs[0].id)
  assert.equal(open(w.hub, one.id), true)
  assert.equal(w.ran.length, 0)
  await w.finish('occ_1')
  assert.equal(w.hub.data.jobs.length, 1)
  assert.equal(open(w.hub, one.id), false)
})

const profile = () => {
  const step = {
    kind: 'action',
    title: 'Run Apple Shortcut',
    action: 'shortcut',
    value: 'Morning',
    text: 'Run shortcut Morning'
  }
  const routine = {
    id: 'g-routine',
    owner: baseId,
    mode: 'routine',
    brief: 'Run shortcut Morning',
    target: baseId,
    steps: [{...step, state: 'queued', detail: ''}],
    index: 0,
    state: 'planned',
    createdAt: '2026-12-01T00:00:00.000Z'
  }
  // A stop left this one between the step and its job.
  const running = {...routine, id: 'g-running', state: 'active', steps: [{...step, state: 'running', detail: ''}]}
  const schedule = {
    id: 's-classic',
    owner: baseId,
    goalId: routine.id,
    template: {brief: routine.brief, mode: 'routine', target: baseId, steps: routine.steps},
    name: 'Morning',
    firstAt,
    cadence: 'daily',
    timeZone: 'UTC',
    minutes: 0,
    autoRun: false,
    status: 'active',
    nextAt: firstAt,
    lastAt: '',
    lastResult: '',
    lastGoalId: '',
    history: []
  }
  // Today's start would pause this one and ask again.
  const agent = {
    ...schedule,
    id: 's-agent',
    template: {mode: 'agent', brief: 'Look', target: baseId, steps: [], agent: {}}
  }
  return {
    devices: [],
    jobs: [],
    notes: [],
    timers: [],
    profile: {name: 'Owner', intelligence: true},
    network: null,
    goals: [routine, running],
    schedules: [schedule, agent],
    workflows: [{id: 'w-1', name: 'Plan', prompt: 'Do it', version: 'v-1'}]
  }
}

test('a hub at v1 with a stand-in ADAPTER and a profile with classic rows of the owner and a goal with a running step: the three keys of luma.json are byte for byte as before', async t => {
  const folder = tempFolder(t)
  const data = profile()
  writeFileSync(join(folder, 'luma.json'), JSON.stringify(data))
  const before = keys.map(key => JSON.stringify(data[key]))
  const w = world(t, {folder, lists: data})

  // The first tick looks at what a stop left: the step is never run a second time.
  await w.turn()
  assert.equal(w.row('goals', 'g-running').state, 'blocked')
  assert.equal(w.hub.data.jobs.length, 0)

  await w.goals.handle({op: 'start', id: 'g-routine'})
  await w.finish('g-routine')
  assert.equal(w.row('goals', 'g-routine').state, 'review')
  await w.schedules.handle({op: 'pause', id: 's-classic'}, baseId, now)
  assert.equal(w.row('schedules', 's-classic').status, 'paused')
  await w.schedules.handle({op: 'remove', id: 's-classic'}, baseId, now)
  assert.equal(w.row('schedules', 's-classic'), undefined)
  w.hub.save()

  assert.deepEqual(threeKeys(w.hub), before)
  assert.deepEqual(
    keys.map(key => JSON.stringify(w.hub.data[key])),
    before
  )
})

test('a put that is refused leaves no change in any row in memory', async t => {
  const data = profile()
  const w = world(t, {lists: data})
  const before = JSON.stringify(w.way.held)
  const old = JSON.stringify(keys.map(key => w.hub.data[key] ?? []))
  w.way.refuse = true
  const refused = {code: 'stale_revision'}

  await assert.rejects(
    async () => w.goals.handle({op: 'create', mode: 'routine', brief: 'Set a 5 minute timer'}),
    refused
  )
  await assert.rejects(async () => w.goals.handle({op: 'start', id: 'g-routine'}), refused)
  await assert.rejects(async () => w.goals.handle({op: 'cancel', id: 'g-running'}), refused)
  await assert.rejects(async () => w.schedules.handle({op: 'pause', id: 's-classic'}, baseId, now), refused)
  await assert.rejects(async () => w.schedules.handle({op: 'run', id: 's-classic'}, baseId, now), refused)
  await assert.rejects(async () => w.schedules.handle({op: 'remove', id: 's-classic'}, baseId, now), refused)
  await assert.rejects(w.slot(data.schedules[0], 'occ_1'), refused)
  await assert.rejects(w.goals.tick(), refused)

  assert.equal(JSON.stringify(w.way.held), before)
  assert.equal(JSON.stringify(keys.map(key => w.hub.data[key] ?? [])), old)
  assert.deepEqual(w.way.puts, [])
})

test('hub.adapters with workflows null: a write to a goal or a schedule is refused with 503 coordinator_offline, and the three keys of luma.json keep their bytes', async t => {
  for (const workflows of [null, {...standIn(), offline: true}]) {
    const folder = tempFolder(t)
    const data = profile()
    writeFileSync(join(folder, 'luma.json'), JSON.stringify(data))
    const before = keys.map(key => JSON.stringify(data[key]))
    const w = world(t, {folder, adapters: {workflows}})

    await assert.rejects(
      async () => w.goals.handle({op: 'create', mode: 'routine', brief: 'Set a 5 minute timer'}),
      refusedOffline
    )
    await assert.rejects(async () => w.goals.handle({op: 'start', id: 'g-routine'}), refusedOffline)
    await assert.rejects(async () => w.goals.handle({op: 'saveWorkflow', prompt: 'Do it again'}), {status: 403})
    w.hub.canConfigure = () => true
    await assert.rejects(
      async () => changeWorkflow(w.hub, baseId, {op: 'saveWorkflow', prompt: 'Do it again'}),
      refusedOffline
    )
    w.hub.canConfigure = () => false
    await assert.rejects(async () => w.schedules.handle({op: 'pause', id: 's-classic'}, baseId, now), refusedOffline)
    await assert.rejects(
      launch(w.hub, {
        schedule: 's-classic',
        occurrence: 'occ_1',
        template: {action: 'classic', today: data.schedules[0].template}
      }),
      refusedOffline
    )
    assert.equal(open(w.hub, 's-classic'), false)
    // No tick of today reads or runs an old row.
    await w.goals.tick()
    w.hub.save()

    assert.deepEqual(threeKeys(w.hub), before)
    assert.equal(w.hub.data.jobs.length, 0)
  }
})

test('a saved workflow is put as a whole row, and the answer goes out after put resolved', async t => {
  const w = world(t)
  w.hub.canConfigure = () => true
  let resolved = false
  const put = w.way.put
  w.way.put = async function (...args) {
    await put.apply(this, args)
    resolved = true
  }
  const answer = changeWorkflow(w.hub, baseId, {op: 'saveWorkflow', name: 'Plan', prompt: 'Do it'})
  assert.equal(resolved, false)
  await answer
  assert.equal(resolved, true)
  assert.deepEqual(
    w.way.held.workflows.map(({name, prompt}) => ({name, prompt})),
    [{name: 'Plan', prompt: 'Do it'}]
  )
  assert.equal(w.hub.data.workflows, undefined)
})

test('what nobody waits for is handed back as a whole row too: the progress of an Agent goal and the pause of an Agent schedule', async t => {
  const data = profile()
  const goal = {
    id: 'g-agent',
    mode: 'agent',
    owner: baseId,
    chatId: 'c-1',
    turnId: 't-1',
    index: 0,
    state: 'active',
    steps: [{kind: 'agent', title: 'Agent', state: 'running', detail: ''}]
  }
  const w = world(t, {lists: {...data, goals: [goal]}})
  await updateAgentGoal(w.hub, {
    agentGoalId: 'g-agent',
    self: baseId,
    chatId: 'c-1',
    turnId: 't-1',
    state: 'complete',
    detail: 'Done'
  })
  assert.deepEqual((({state, index, steps}) => ({state, index, steps}))(w.row('goals', 'g-agent')), {
    state: 'complete',
    index: 1,
    steps: [{kind: 'agent', title: 'Agent', state: 'done', detail: 'Done'}]
  })
  await invalidateSchedules(w.hub)
  assert.deepEqual(
    w.way.held.schedules.map(({id, status, needsConsent}) => ({id, status, needsConsent})),
    [
      {id: 's-classic', status: 'active', needsConsent: undefined},
      {id: 's-agent', status: 'paused', needsConsent: true}
    ]
  )
  assert.deepEqual(w.way.puts, [
    ['goals', 'g-agent'],
    ['schedules', 's-agent']
  ])
})
