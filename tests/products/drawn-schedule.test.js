// Contract 5.18, 9: the switch DRAWN. drawnStart of hub/schedule-forms.js is handed to the kind, the keeper, the goals
// and the door of the graph world, over its real host, scripted clock, models and machines. With the switch off the
// same world refuses a drawn workflow at create, activate and start.
import assert from 'node:assert/strict'
import test from 'node:test'
import {sha} from '../../hub/engine-identity.js'
import {drawnStart} from '../../hub/schedule-forms.js'
import {drawnFrom} from '../../hub/workflow-definition.js'
import {graphWorld, hour, ids, iso} from '../support/graph-world.js'

const step = (title, machine, provider) => ({title, instructions: 'Do: ' + title, machine, provider})
const report = text => ({events: [{type: 'report', text, outcome: 'reported', files: []}]})
const key = n => 'cd000000-0000-4000-8000-' + String(n).padStart(12, '0')
// The input of the run is left out, so the template holds what the row makes of none.
const runs = (automation, revision = 1) => ({action: 'automations.run', input: {automation, revision}})
const timing = w => ({
  cadence: 'interval',
  firstAt: iso(w.clock.now() + hour),
  timeZone: 'UTC',
  minutes: 60
})
const create = (w, automation) => ({op: 'create', name: 'Run it', timing: timing(w), template: runs(automation)})
const fieldOf = result => result.data?.find(item => item.kind === 'field')?.value ?? null
const pinOf = (w, id) => {
  const row = w.row('automations', id)
  return {automation: id, revision: row.revision, digest: sha(row.body)}
}
// The last line of the history of a schedule: what became of its newest slot.
const last = (w, id) => {
  const [line] = w.marks(id).history
  return [line.what, line.code]
}

// One column in which the owner is asked before the step.
function withPerson() {
  const {nodes} = drawnFrom([step('Look', ids.desk, 'claude')])
  nodes.splice(2, 0, {id: 'ask', kind: 'human', x: 0, y: 0, text: 'Is this right?'})
  nodes.forEach((node, i) => {
    node.y = i * 160
  })
  return {nodes, edges: nodes.slice(1).map((n, i) => ({id: 'e' + i, from: nodes[i].id, to: n.id, label: ''}))}
}

// An action of a row, as the owner, on the revision that stands.
const change = (w, action, input, table, id) => w.start(action, input, {base: w.row(table, id).revision})

test('off: create, activate and start with a drawn workflow are refused with unsupported, and instructions alone go on as today', async t => {
  const w = await graphWorld(t)
  const flow = await w.workflow([step('Look', ids.desk, 'claude')])
  assert.equal(w.row('automations', flow).body.mode, 'drawn')

  // Create, of a schedule and of a goal.
  assert.equal((await w.start('schedules.change', create(w, flow))).problem, 'unsupported')
  assert.equal((await w.start('goals.change', {op: 'create', brief: 'Do', automation: flow})).problem, 'unsupported')
  assert.deepEqual([w.view.rows('schedules'), w.view.rows('goals')], [[], []])

  // Rows that stand all the same, as after a switch that was on: activate and each start refuse them.
  const held = await w.schedule({template: runs(flow), on: false})
  assert.equal(
    (await change(w, 'workflows.activate', {schedule: held, on: true}, 'schedules', held)).problem,
    'unsupported'
  )
  const plan = await w.schedule({template: runs(flow)})
  const tidy = await w.goal({automation: flow})
  assert.equal((await w.inApp('workflows.now', {schedule: plan, key: key(1)})).problem, 'unsupported')
  assert.equal((await w.inApp('workflows.goal', {goal: tidy, op: 'start'})).problem, 'unsupported')
  await w.advance(hour + 1000)
  assert.deepEqual(last(w, plan), ['refused', 'unsupported'])
  assert.deepEqual([w.view.runsAbout('schedule', plan), w.view.runsAbout('goal', tidy)], [[], []])
  assert.equal(w.machines.launches.length, 0)

  // A workflow of instructions alone is no drawing, and the switch is not asked.
  const words = (await w.keep('workflows.save', {name: 'Words', prompt: 'Water the plants'})).id
  assert.equal(w.row('automations', words).body.mode, 'instructions')
  const made = await w.start('schedules.change', create(w, words))
  assert.equal(made.problem, null)
  const [plain] = w.view.rows('schedules').filter(row => row.id !== held && row.id !== plan)
  assert.equal(
    (await change(w, 'workflows.activate', {schedule: plain.id, on: true}, 'schedules', plain.id)).problem,
    null
  )
  assert.equal(w.row('schedules', plain.id).body.status, 'active')
  assert.equal((await w.start('goals.change', {op: 'create', brief: 'Do', automation: words})).problem, null)
  // Its start goes to the engine, which names the step: nobody chose a provider for it in this world.
  const [goal] = w.view.rows('goals').filter(row => row.id !== tidy)
  const started = await w.inApp('workflows.goal', {goal: goal.id, op: 'start'})
  assert.deepEqual([started.problem, fieldOf(started)], ['invalid_input', 'step'])
  await w.advance(hour + 1000)
  assert.deepEqual(last(w, plain.id), ['refused', 'invalid_input'])
})

test('on: a schedule starts the pinned revision over two machines once for a slot', async t => {
  const w = await graphWorld(t, {drawn: drawnStart})
  const flow = await w.workflow([step('Research', ids.desk, 'claude'), step('Build', ids.laptop, 'codex')], 'Ship')
  const pin = pinOf(w, flow)
  w.machines.script(report('The research is done.'), report('Built.'))

  assert.equal((await w.start('schedules.change', create(w, flow))).problem, null)
  const [row] = w.view.rows('schedules')
  assert.deepEqual(row.body.automation, {id: flow, revision: 1, digest: pin.digest})
  assert.equal((await change(w, 'workflows.activate', {schedule: row.id, on: true}, 'schedules', row.id)).problem, null)
  assert.equal(w.machines.launches.length, 0)

  // The slot comes, and many ticks pass in it.
  await w.advance(hour + 1000)
  await w.advance(10000)
  const about = w.view.runsAbout('schedule', row.id)
  assert.equal(about.length, 1)
  const run = w.view.run(about[0])
  const {id, revision, digest} = run.automation
  assert.deepEqual([run.state, id, revision, digest], ['reported', flow, 1, pin.digest])
  assert.deepEqual(
    w.machines.launches.map(launch => [launch.machine, launch.launch.provider]),
    [
      [ids.desk, 'claude'],
      [ids.laptop, 'codex']
    ]
  )
  const {history, pending} = w.marks(row.id)
  assert.deepEqual(
    history.map(line => [line.what, line.operation]),
    [['ran', run.operation]]
  )
  assert.equal(pending, null)
})

test('a workflow with a person’s step is refused at create', async t => {
  const w = await graphWorld(t, {drawn: drawnStart})
  const flow = (await w.keep('workflows.save', {name: 'Ask me', drawn: JSON.stringify(withPerson())})).id
  const asks = w.row('automations', flow).body.nodes.filter(node => node.kind === 'human')
  assert.deepEqual(
    asks.map(node => node.id),
    ['ask']
  )
  assert.deepEqual(drawnStart(w.view, pinOf(w, flow)), {ok: false, code: 'invalid_input', at: 'ask'})

  const schedule = await w.start('schedules.change', create(w, flow))
  assert.deepEqual([schedule.problem, fieldOf(schedule)], ['invalid_input', 'ask'])
  const goal = await w.start('goals.change', {op: 'create', brief: 'Do', automation: flow})
  assert.deepEqual([goal.problem, fieldOf(goal)], ['invalid_input', 'ask'])
  assert.deepEqual([w.view.rows('schedules'), w.view.rows('goals')], [[], []])
})

test('an edit or a deletion of the workflow holds the schedule until a review', async t => {
  const w = await graphWorld(t, {drawn: drawnStart})
  const edited = await w.workflow([step('Look', ids.desk, 'claude')], 'Edited')
  const deleted = await w.workflow([step('Look', ids.desk, 'claude')], 'Deleted')
  const first = await w.schedule({template: runs(edited)})
  const second = await w.schedule({template: runs(deleted)})

  const other = JSON.stringify(drawnFrom([step('Look twice', ids.desk, 'claude')]))
  await w.keep('workflows.save', {automation: edited, name: 'Edited', drawn: other}, 1)
  await w.keep('workflows.save', {automation: deleted, remove: true}, 1)

  await w.advance(hour + 1000)
  const state = id => [w.row('schedules', id).body.status, w.row('schedules', id).body.reason]
  assert.deepEqual(state(first), ['paused', 'automation_changed'])
  assert.deepEqual(state(second), ['paused', 'automation_deleted'])
  assert.deepEqual([w.view.runsAbout('schedule', first), w.view.runsAbout('schedule', second)], [[], []])
  assert.equal(w.machines.launches.length, 0)
  // The hold stands for as long as nobody looks.
  await w.advance(hour)
  assert.deepEqual(state(first), ['paused', 'automation_changed'])
  assert.deepEqual((await w.inApp('workflows.schedules', {})).items.map(item => item.hold).sort(), [
    'automation_changed',
    'automation_deleted'
  ])

  const review = (id, hold) =>
    w.keep('schedules.change', {schedule: id, op: 'review', hold}, w.row('schedules', id).revision)
  await review(first, 'automation_changed')
  await review(second, 'automation_deleted')
  assert.deepEqual(
    [state(first), state(second)],
    [
      ['active', null],
      ['active', null]
    ]
  )
  assert.deepEqual(
    (await w.inApp('workflows.schedules', {})).items.map(item => item.hold),
    [null, null]
  )
})

test('a start by hand is refused while an occurrence runs', async t => {
  const w = await graphWorld(t, {drawn: drawnStart})
  const flow = await w.workflow([step('Look', ids.desk, 'claude')])
  const plan = await w.schedule({template: runs(flow)})
  // Nothing is scripted, so the provider of the step says nothing and the occurrence stays open.
  await w.advance(hour + 1000)
  const about = w.view.runsAbout('schedule', plan)
  assert.deepEqual(
    about.map(id => w.view.run(id).state),
    ['running']
  )

  const beside = await w.inApp('workflows.now', {schedule: plan, key: key(1)})
  assert.deepEqual([beside.problem, fieldOf(beside), beside.ids.operation], ['limit_reached', 'schedule', null])
  const direct = await w.start(
    'automations.run',
    {automation: flow, revision: 1, input: []},
    {about: {kind: 'schedule', id: plan}}
  )
  assert.deepEqual([direct.problem, fieldOf(direct)], ['limit_reached', 'schedule'])
  assert.deepEqual(w.view.runsAbout('schedule', plan), about)
  assert.equal(w.machines.launches.length, 1)
})

test('the pin of another revision, of another digest or of a deleted workflow starts nothing', async t => {
  const w = await graphWorld(t, {drawn: drawnStart, attach: false})
  const flow = await w.workflow([step('Look', ids.desk, 'claude')])
  const pin = pinOf(w, flow)
  assert.deepEqual(drawnStart(w.view, pin), {ok: true})
  assert.deepEqual(drawnStart(w.view, {...pin, digest: sha('other')}), {
    ok: false,
    code: 'stale_revision',
    at: 'automation'
  })

  const other = JSON.stringify(drawnFrom([step('Look twice', ids.desk, 'claude')]))
  await w.keep('workflows.save', {automation: flow, name: 'Workflow', drawn: other}, 1)
  assert.deepEqual(drawnStart(w.view, pin), {ok: false, code: 'stale_revision', at: 'automation'})
  assert.deepEqual(drawnStart(w.view, pinOf(w, flow)), {ok: true})

  await w.keep('workflows.save', {automation: flow, remove: true}, 2)
  assert.deepEqual(drawnStart(w.view, pin), {ok: false, code: 'not_found', at: 'automation'})
  assert.deepEqual(drawnStart(w.view, {...pin, automation: 'none'}), {ok: false, code: 'not_found', at: 'automation'})
})
