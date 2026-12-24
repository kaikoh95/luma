// Steer, pause, continue, withdraw, recover and open of the shipped control part (Contract O). Where a title needs a
// card, a provider or a press, the whole engine of the world drives the run; else a run of run.js stands in the journal.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {bridgeOf, contractVersion} from '../../hub/engine-contract.js'
import {reserved, stepOpened} from '../support/journal-entries.js'
import {createRun} from '../support/run.js'
import {createWorld, ids} from '../support/world.js'

const lookTool = id => ({name: 'look_up', input: {kind: 'tool', id}})
const goal = {machine: ids.desk, provider: 'claude', goal: 'Run the checks.'}
const key = n => '4e700000-0000-4000-8000-' + String(900000 + n).padStart(12, '0')
const turn = (world, more = {}) => createRun(world, {action: 'luma.ask', input: {text: 'hello'}, ...more})

// Calls one function of control and puts what it answers into the journal.
async function act(world, run, name, requester = world.owner.requester, more = {}) {
  const answer = world.parts.control[name](world.view, {operation: run.operation, requester, ...more})
  if (answer.ok && (answer.entries.length || answer.changes.length)) await run.write(answer.entries, answer.changes)
  return answer
}
const types = answer => answer.entries.map(entry => entry.type)
const pausedBy = (world, run) => world.view.run(run.id).pausedBy
const device = owner => ({...owner, kind: 'device', id: 'device_1', machine: 'device_1'})
const schedule = owner => ({...owner, kind: 'schedule', id: 'schedule_1'})
const steered = world => world.entries('steered')
const carried = (world, marker) =>
  world.models.calls.map(call => call.parts.filter(part => part.text === marker).length)

// An ask that runs in the engine over these lines. It answers once a held call has kept it past the caller's wait.
function held(world, lines, {by, ...input} = {}) {
  world.models.script(...lines)
  return world.ask('Look this up.', {by, ...input})
}

test('A steer for a turn that still has a model call to make is marked for that call', async () => {
  const world = await createWorld()
  const asked = await held(world, [{hold: true, use: [lookTool('notes.search')]}, {text: 'Done.'}])
  await world.call('steer', {operation: asked.ids.operation, text: 'steer-marker', key: key(1)})
  assert.equal(steered(world)[0].applied, 'next')
  world.models.release()
  await world.settle()
  assert.deepEqual(carried(world, 'steer-marker'), [0, 1])
  await world.close()
})

test("A connection's steer on a question for this machine only is given to the next call", async () => {
  const world = await createWorld()
  const asked = await held(world, [{hold: true, use: [lookTool('notes.search')]}, {text: 'Done.'}], {
    by: world.agent,
    local_only: true
  })
  await world.call('steer', {operation: asked.ids.operation, text: 'steer-marker', key: key(2)}, {by: world.agent})
  assert.equal(steered(world)[0].applied, 'next')
  world.models.release()
  await world.settle()
  assert.equal(world.models.calls[1].route.type, 'local')
  assert.deepEqual(carried(world, 'steer-marker'), [0, 1])
  await world.close()
})

test('A steer for a machine run is held', async () => {
  const world = await createWorld()
  const run = await createRun(world)
  await run.prepare()
  const answer = await act(world, run, 'steer', world.owner.requester, {text: 'Hurry.', own: world.newId('op_')})
  assert.equal(answer.entries[0].applied, 'held')
  await world.close()
})

test("A connection's steer on a run that a press started is held", async () => {
  const world = await createWorld({
    lines: [{hold: true, use: [lookTool('notes.search')]}, {text: 'Done.'}]
  })
  const asked = await world.ask('Look this up.', {by: world.agent})
  assert.equal(asked.waiting.for, 'start')
  await world.answer(asked)
  await world.settle()
  await world.call('steer', {operation: asked.ids.operation, text: 'steer-marker', key: key(3)}, {by: world.agent})
  assert.equal(steered(world)[0].applied, 'held')
  world.models.release()
  await world.settle()
  assert.deepEqual(carried(world, 'steer-marker'), [0, 0])
  await world.close()
})

test('A steer after the last allowed call is held', async () => {
  const more = {use: [lookTool('notes.search')]}
  const world = await createWorld()
  const asked = await held(world, [more, more, more, more, more, {...more, hold: true}])
  assert.equal(world.models.calls.length, 6)
  await world.call('steer', {operation: asked.ids.operation, text: 'steer-marker', key: key(4)})
  assert.equal(steered(world)[0].applied, 'held')
  world.models.release()
  await world.settle()
  assert.equal(world.models.calls.length, 6)
  await world.close()
})

test('A steer changes no card and no approval', async () => {
  const world = await createWorld()
  const asked = await world.ask('Look this up.', {by: world.agent})
  const before = structuredClone(world.view.handoff(asked.waiting.handoff))
  const count = world.entries().length
  await world.call('steer', {operation: asked.ids.operation, text: 'steer-marker', key: key(5)})
  const added = world.entries().slice(count)
  assert.equal(steered(world).length, 1)
  assert.deepEqual(
    added.filter(entry => entry.type.startsWith('handoff.') || entry.type === 'state'),
    []
  )
  assert.deepEqual(world.view.handoff(asked.waiting.handoff), before)
  assert.equal(world.view.run(asked.ids.run).state, 'waiting')
  assert.equal(world.models.calls.length, 0)
  await world.close()
})

test('A steer key used again with other text is refused with key_reused', async () => {
  const world = await createWorld()
  const asked = await world.ask('Look this up.', {by: world.agent})
  const send = text => world.call('steer', {operation: asked.ids.operation, text, key: key(6)})
  await send('First.')
  const again = await send('Second.')
  assert.equal(again.problem, 'key_reused')
  assert.equal(steered(world).length, 1)
  await world.close()
})

test('A second pause of the same run changes nothing', async () => {
  const world = await createWorld()
  const run = await turn(world)
  assert.deepEqual(types(await act(world, run, 'pause')), ['paused'])
  const before = structuredClone(world.view.run(run.id))
  const second = await act(world, run, 'pause')
  assert.equal(second.ok, true)
  assert.deepEqual(second.entries, [])
  assert.deepEqual(world.view.run(run.id), before)
  await world.close()
})

test('A pause of a run that has ended writes nothing', async () => {
  const world = await createWorld({lines: [{text: 'Done.'}]})
  const asked = await world.ask('Say something.')
  assert.equal(asked.state, 'done')
  const count = world.entries('paused').length
  const answer = await world.call('pause', {operation: asked.ids.operation})
  assert.equal(answer.state, 'done')
  assert.equal(world.entries('paused').length, count)
  assert.equal(world.view.run(asked.ids.run).paused, false)
  await world.close()
})

test("The owner's pause by hand takes the place of a provider's pause", async () => {
  const world = await createWorld()
  const run = await turn(world)
  await act(world, run, 'pause', bridgeOf(world.owner.requester, run.id, 'claude'))
  assert.equal(pausedBy(world, run).kind, 'run')
  assert.deepEqual(types(await act(world, run, 'pause')), ['paused'])
  assert.equal(pausedBy(world, run).kind, 'coordinator')
  await world.close()
})

test("A provider in a run cannot lift the owner's pause and hears needs_person", async () => {
  const world = await createWorld()
  const run = await turn(world)
  await act(world, run, 'pause')
  const answer = await act(world, run, 'continue', bridgeOf(world.owner.requester, run.id, 'claude'))
  assert.deepEqual([answer.ok, answer.code, answer.entries], [false, 'needs_person', []])
  assert.ok(world.view.run(run.id).paused)
  await world.close()
})

test('A paired device of the owner lifts a pause that the app set', async () => {
  const world = await createWorld()
  const run = await turn(world)
  assert.equal(world.owner.requester.kind, 'coordinator')
  await act(world, run, 'pause')
  const answer = await act(world, run, 'continue', device(world.owner.requester))
  assert.deepEqual(types(answer), ['continued'])
  assert.ok(!world.view.run(run.id).paused)
  await world.close()
})

test('A connection lifts only a pause that it set itself', async () => {
  const world = await createWorld()
  const run = await turn(world, {by: world.agent})
  const agent = world.agent.requester
  await act(world, run, 'pause', agent)
  assert.deepEqual(types(await act(world, run, 'continue', agent)), ['continued'])
  await act(world, run, 'pause')
  const refused = await act(world, run, 'continue', agent)
  assert.deepEqual([refused.ok, refused.code], [false, 'needs_person'])
  assert.ok(world.view.run(run.id).paused)
  await world.close()
})

test('A schedule lifts only a pause that it set itself', async () => {
  const world = await createWorld()
  const run = await turn(world)
  const timer = schedule(world.owner.requester)
  await act(world, run, 'pause', timer)
  assert.deepEqual(types(await act(world, run, 'continue', timer)), ['continued'])
  await act(world, run, 'pause')
  const refused = await act(world, run, 'continue', timer)
  assert.deepEqual([refused.ok, refused.code], [false, 'needs_person'])
  assert.ok(world.view.run(run.id).paused)
  await world.close()
})

test('A withdrawal of a request that does not wait changes nothing', async () => {
  const world = await createWorld()
  const run = await turn(world)
  const answer = await act(world, run, 'withdraw')
  assert.deepEqual([answer.state, answer.entries, answer.changes], ['running', [], []])
  assert.equal(world.view.run(run.id).state, 'running')
  await world.close()
})

test('A withdrawal leaves a run whose provider waits for an answer to a stop', async () => {
  const world = await createWorld()
  world.machines.script({events: [{type: 'prompt', prompt: 'p1', text: 'Go on?', choices: [], expiresIn: 600000}]})
  const started = await world.start('tasks.run', goal)
  await world.settle()
  const card = world.view.waiting({run: started.ids.run}).find(one => one.class === 'provider-prompt')
  assert.ok(card)
  const operation = started.ids.operation
  const withdrawn = await world.call('withdraw', {operation})
  assert.equal(withdrawn.state, 'waiting')
  assert.equal(world.view.run(started.ids.run).state, 'waiting')
  assert.equal(world.view.waiting({run: started.ids.run}).length, 1)
  await world.call('stop', {operation})
  await world.settle()
  assert.equal(world.view.run(started.ids.run).state, 'stopped')
  await world.close()
})

const newNote = {title: 'Refs', content: 'A line.'}
const draftOf = operation => 'draft_' + operation.slice(3)

test("A withdrawal closes the owner's own draft together with its card", async () => {
  const world = await createWorld()
  const asked = await world.start('notes.draft.new', newNote, {review: true})
  assert.equal(asked.waiting.for, 'save')
  const {operation} = asked.ids
  assert.ok(world.view.draft(draftOf(operation)))
  const answer = await world.call('withdraw', {operation})
  assert.equal(answer.state, 'stopped')
  assert.equal(world.view.draft(draftOf(operation)).closed, 'discarded')
  assert.equal(world.view.row('drafts', draftOf(operation)), null)
  assert.deepEqual(world.view.waiting({run: asked.ids.run}), [])
  assert.equal(world.entries('draft.closed')[0].how, 'discarded')
  await world.close()
})

// The connection drafts a note and asks to save it: that request waits on the card of its draft.
async function askToSave(world) {
  const drafted = await world.start('notes.draft.new', newNote, {by: world.agent})
  const draft = draftOf(drafted.ids.operation)
  const asked = await world.start('notes.save', {draft}, {by: world.agent})
  assert.equal(asked.state, 'waiting')
  return {draft, asked, card: world.view.waiting({operation: drafted.ids.operation})[0]}
}

test("A withdrawal leaves a connection's draft and its card", async () => {
  const world = await createWorld()
  const {draft, asked, card} = await askToSave(world)
  const answer = await world.call('withdraw', {operation: asked.ids.operation}, {by: world.agent})
  assert.equal(answer.state, 'stopped')
  assert.equal(world.view.draft(draft).closed, null)
  assert.ok(world.view.row('drafts', draft))
  assert.deepEqual(
    world.view.waiting({operation: card.operation}).map(one => one.id),
    [card.id]
  )
  await world.close()
})

test('Recovery names each running run once, either to reconcile or to resume', async () => {
  const world = await createWorld()
  // A machine run whose launch is open, and a command of which nothing is open.
  const launched = await createRun(world)
  await launched.prepare()
  const idle = await createRun(world)
  // A second operation of the same run: still one name.
  const operation = world.newId('op_')
  await idle.write([
    {...reserved({action: 'tasks.run', input: 'text_x', origin: 'client'}), ...idle.head, operation, step: 1},
    {...stepOpened({action: 'tasks.run'}, 1), ...idle.head, operation, step: 1}
  ])
  // A run that waits on a card does not stand at running: neither list names it.
  await world.ask('Look this up.', {by: world.agent})
  const {reconcile, resume} = world.parts.control.recover(world.view)
  assert.deepEqual(reconcile, [launched.operation])
  assert.deepEqual(resume, [idle.id])
  await world.close()
})

test('Every run that runs or waits is listed with its epoch, card and draft', async () => {
  const world = await createWorld({lines: [{text: 'Done.'}]})
  const done = await world.ask('Say something.')
  assert.equal(done.state, 'done')
  const saving = await askToSave(world)
  const carded = await world.ask('Look this up.', {by: world.agent})
  const running = await turn(world)
  const listed = world.parts.control.open(world.view)
  const of = id => listed.find(row => row.run === id)
  assert.deepEqual(listed.map(row => row.run).sort(), [saving.asked.ids.run, carded.ids.run, running.id].sort())
  assert.deepEqual(of(running.id), {
    run: running.id,
    operation: running.operation,
    epoch: 1,
    state: 'running',
    handoff: null,
    draft: null,
    connection: null
  })
  assert.deepEqual(of(saving.asked.ids.run), {
    run: saving.asked.ids.run,
    operation: saving.asked.ids.operation,
    epoch: 1,
    state: 'waiting',
    handoff: saving.card.id,
    draft: saving.draft,
    connection: 'conn_agent'
  })
  assert.deepEqual([of(carded.ids.run).handoff, of(carded.ids.run).draft], [carded.waiting.handoff, null])
  await world.close()
})

test('A run of an earlier contract version is still listed and can still go on', async () => {
  const world = await createWorld({lines: [{text: 'Done.'}]})
  const run = await turn(world, {contract: contractVersion - 1})
  assert.equal(world.view.run(run.id).contract, contractVersion - 1)
  assert.deepEqual(
    world.parts.control.open(world.view).map(row => row.run),
    [run.id]
  )
  // The next engine takes it up.
  await world.restart()
  await world.settle()
  assert.equal(world.models.calls.length, 1)
  assert.equal(world.view.run(run.id).state, 'done')
  await world.close()
})
