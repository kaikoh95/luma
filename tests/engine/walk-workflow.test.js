import {test} from 'node:test'
import assert from 'node:assert/strict'
import {automationsKind} from '../../hub/products-automations.js'
import {answerReceipt} from '../../hub/engine-contract.js'
import {createWorld, ids, machineList, workflow, stepNode, personNode, resultNode} from '../support/world.js'

const id = 'f1000000-0000-4000-8000-000000000007'
const flow = (...nodes) => ({...workflow(id, [...nodes, resultNode('z')]), title: 'Kestrel report'})
const plain = flow(stepNode('a', ids.desk, 'claude'))
const asked = 'Make the kestrel report'
const report = text => ({events: [{type: 'report', text, outcome: 'reported', files: []}]})
const picks = {
  events: [
    {type: 'tool', tool: 'automations_run', input: {automation: id, revision: 1, input: [], key: 'k'.repeat(22)}},
    {type: 'report', text: 'picked', outcome: 'reported', files: []}
  ]
}

// whole: the program on the desk takes a message whole. Else an API model answers it.
async function open(t, row = plain, {whole = true, ...more} = {}) {
  const [hub, desk, laptop] = machineList()
  const both = {...desk.providers[0], holds: ['reasoning-only', 'machine-run']}
  const world = await createWorld({
    machines: whole ? [{...desk, providers: [both]}, hub, laptop] : [hub, desk, laptop],
    rows: {automations: [row]},
    ...more
  })
  t.after(() => world.close())
  return world
}
const children = world =>
  world
    .entries('run.opened')
    .filter(entry => entry.kind === 'workflow')
    .map(entry => entry.run)
const answer = (world, run) => world.view.text(answerReceipt(world.view, world.view.run(run.ids.run)).evidence.ref).text
const inputs = launch => JSON.stringify(launch.launch.inputs)
test('an API chat that picks an offered workflow runs it once, and its result is the answer', async t => {
  const world = await open(t, plain, {
    whole: false,
    lines: [{use: [{name: 'automations_run', input: {automation: id}}]}]
  })
  world.machines.script(report('the plan'))
  const run = await world.ask(asked)
  await world.settle()
  assert.ok(world.models.calls[0].tools.includes('automations_run'))
  assert.equal(world.models.calls.length, 1)
  assert.equal(children(world).length, 1)
  assert.equal(world.machines.launches.length, 1)
  assert.equal(answer(world, run), 'the plan')
})

test('a whole message that picks one runs it once after the program has ended', async t => {
  const world = await open(t)
  world.machines.script(picks, report('the plan'))
  const run = await world.ask(asked)
  await world.settle()
  assert.match(inputs(world.machines.launches[0]), /Kestrel report/)
  assert.equal(children(world).length, 1)
  assert.equal(world.machines.launches.length, 2)
  assert.equal(answer(world, run), 'the plan')
})

test('a workflow that is not picked opens nothing', async t => {
  const world = await open(t)
  world.machines.script(report('no need'))
  await world.ask(asked)
  await world.settle()
  assert.equal(children(world).length, 0)
  assert.equal(world.machines.launches.length, 1)
})

test('one with a step of a connection, or switched off, is not offered, and a step is offered none', async t => {
  for (const row of [
    {...plain, stepMarks: {a: {writer: 'connection:conn_agent', full: false}}},
    {...plain, byItself: false}
  ]) {
    const world = await open(t, row)
    world.machines.script(picks)
    await world.ask(asked)
    await world.settle()
    assert.doesNotMatch(inputs(world.machines.launches[0]), /Kestrel report/)
    assert.equal(children(world).length, 0)
  }
  const world = await open(t)
  world.machines.script(report('the plan'))
  await world.done(world.start('automations.run', {automation: id, revision: 1}))
  assert.equal(inputs(world.machines.launches[0]), '[]')
})

test('a workflow that asks the person, picked by a whole message, has the program launched once', async t => {
  const world = await open(t, flow(personNode('p'), stepNode('a', ids.desk, 'claude')))
  world.machines.script(picks, report('the plan'))
  const run = await world.ask(asked)
  await world.settle()
  assert.equal(world.machines.launches.length, 1)
  const [card] = world.view.waiting({run: children(world)[0]})
  await world.answer(card.id, 'answer', {text: 'yes'})
  await world.settle()
  assert.equal(world.machines.launches.length, 2)
  assert.equal(children(world).length, 1)
  assert.equal(world.view.run(run.ids.run).state, 'done')
})

test('the switch of a workflow is a mark of its row: the revision stays, and it is not offered', async t => {
  const world = await open(t, plain, {kinds: clock => [automationsKind({clock, offered: []})]})
  await world.done(world.start('workflows.choose', {automation: id, on: false}, {base: 1}))
  const row = world.view.row('automations', id)
  assert.deepEqual([row.byItself, row.revision], [false, 1])
  world.machines.script(picks)
  await world.ask(asked)
  await world.settle()
  assert.equal(children(world).length, 0)
})

test('a restart while the program still runs after it picked one runs it once', async t => {
  const world = await open(t)
  const [pick, end] = picks.events
  world.machines.script({events: [pick]}, {events: []})
  const run = await world.ask(asked)
  await world.settle()
  await world.restart()
  await world.settle()
  await world.machines.launches[0].emit(end)
  await world.settle()
  assert.equal(children(world).length, 1)
  // Once more while the workflow's step is out: it is neither lost nor opened again.
  await world.restart()
  await world.settle()
  await world.machines.launches[1].emit(report('the plan').events[0])
  await world.settle()
  assert.equal(children(world).length, 1)
  assert.equal(world.machines.launches.length, 2)
  assert.equal(answer(world, run), 'the plan')
})

test('Stop ends a workflow that was picked', async t => {
  const world = await open(t)
  world.machines.script(picks, {events: []})
  const run = await world.ask(asked)
  await world.settle()
  const [child] = children(world)
  await world.call('stop', {operation: run.ids.operation})
  await world.clock.advance(60000)
  await world.settle()
  assert.equal(world.view.run(child).state, 'stopped')
  assert.equal(world.view.run(run.ids.run).state, 'stopped')
  assert.equal(world.machines.launches.length, 2)
})
