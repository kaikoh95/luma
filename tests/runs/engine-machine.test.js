// The coordinator's side of a machine run (Contract M), over the run handle, the world and its scripted machines.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {limits} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {approver} from '../support/journal-entries.js'
import {createRun} from '../support/run.js'
import {createWorld, ids, row} from '../support/world.js'

const report = (more = {}) => ({type: 'report', text: 'Done.', outcome: 'reported', files: [], ...more})
const prompt = (more = {}) => ({
  type: 'prompt',
  prompt: 'p1',
  text: 'May I run the checks?',
  choices: [],
  expiresIn: 60000,
  ...more
})
const usage = (input, output, more = {}) => ({type: 'usage', input, output, cached: 2, source: 'provider', ...more})
const failure = code => ({message: 'run.prepare: ' + code})
const note = (id, restrictedTo) =>
  row('note', id, 'Bound note', {text: 'Only some machines read this.', diagrams: [], published: null}, {restrictedTo})
const bound = '0e000000-0000-4000-8000-000000000009'

async function setup(t, options) {
  const world = await createWorld(options)
  t.after(() => world.close())
  return world
}
// A run with its launch journalled.
async function ready(world, {by, deadline, ...more} = {}) {
  const run = await createRun(world, {by, deadline})
  const launch = await run.prepare(more)
  return {run, launch}
}
// Dispatches and lets the driver work, time standing.
async function driving(world, {script, ...more} = {}) {
  if (script) world.machines.script(script)
  const {run, launch} = await ready(world, more)
  const going = world.parts.machine.dispatch(run.handle, launch)
  const seen = {run, launch, going, end: null}
  going.then(
    end => (seen.end = end),
    () => {}
  )
  await world.settle()
  return seen
}
const tick = async (world, ms) => {
  await world.clock.advance(ms)
  await world.settle()
}
const cardOf = (world, run) => {
  const [id] = world.view.run(run.id).handoffs
  assert.ok(id, 'a card was raised')
  return world.view.handoff(id)
}
// The owner's press, with the time standing: world.answer would wait for the run on the clock.
async function press(world, handoff, decision, choice = null) {
  const {channel, requester} = world.owner
  const {digest} = world.view.handoff(handoff)
  const input = {handoff, digest, decision, choice, text: null, shown: []}
  world.parts.contract.answer({channel, requester, input, signal: new AbortController().signal}).catch(() => {})
  await world.settle()
  assert.equal(world.view.handoff(handoff).state, 'answered')
}
const connectionRun = world => ({by: world.agent, needsApprover: true, approver: approver()})
// As the engine does it: the hold is written, and the signal of the run ends.
const pauseConnection = async (world, run) => {
  const record = world.view.connection('conn_agent')
  await run.write([{type: 'connection', record: {...record, holds: [{kind: 'pause', by: 'person', at: 1}]}}])
  await run.halt('held', 'paused')
}
const change = async (world, id, fields) => {
  Object.assign(world.machines.record(id), fields)
  await world.machines.catalogue.refresh(id)
}
const claude = world => world.machines.record(ids.desk).providers[0]

test("A launch without the owner's own request or press is refused with needs_person", async t => {
  const world = await setup(t)
  const theirs = await createRun(world, {by: world.agent})
  await assert.rejects(theirs.prepare(), failure('needs_person'))
  const mine = await createRun(world)
  await assert.rejects(mine.prepare({needsApprover: true}), failure('needs_person'))
  assert.equal(world.entries('launch.intended').length, 0)
  await mine.prepare({needsApprover: true, approver: approver()})
  await theirs.prepare({approver: approver()})
  assert.equal(world.entries('launch.intended').length, 2)
})

test('A phone, a shared machine or one that does not host is refused with unsupported', async t => {
  const world = await setup(t)
  const run = await createRun(world)
  const record = world.machines.record(ids.desk)
  for (const [field, bad, good] of [
    ['class', 'phone', 'desktop'],
    ['shared', true, false],
    ['hosts', false, true]
  ]) {
    record[field] = bad
    await assert.rejects(run.prepare(), failure('unsupported'), field)
    record[field] = good
  }
  await run.prepare()
})

test('A provider without consent on that machine is refused with target_not_granted', async t => {
  const world = await setup(t)
  const run = await createRun(world)
  claude(world).allowed = 'no'
  await world.machines.catalogue.refresh(ids.desk)
  await assert.rejects(run.prepare(), failure('target_not_granted'))
  assert.equal(world.entries('launch.intended').length, 0)
})

test('A provider that is not installed there is refused with unsupported', async t => {
  const world = await setup(t)
  const run = await createRun(world)
  claude(world).found = 'no'
  await world.machines.catalogue.refresh(ids.desk)
  await assert.rejects(run.prepare(), failure('unsupported'))
  assert.equal(world.entries('launch.intended').length, 0)
})

test('A chosen route with another revision is refused with stale_revision before a launch is made', async t => {
  const world = await setup(t)
  const run = await createRun(world)
  const choice = {route: 'route-claude', revision: 'r0', effort: null, mode: null}
  await assert.rejects(run.prepare({choice}), failure('stale_revision'))
  assert.equal(world.entries('launch.intended').length, 0)
  assert.equal(world.machines.sent('launch').length, 0)
  await run.prepare({choice: {...choice, revision: 'r1'}})
})

test('A reference that the machine may not read is refused with not_found', async t => {
  const world = await setup(t, {rows: {notes: [note(bound, [ids.coordinator])]}})
  const run = await createRun(world)
  await assert.rejects(run.prepare({references: [{kind: 'note', id: bound}]}), failure('not_found'))
  assert.equal(world.entries('launch.intended').length, 0)
})

test('A launch for a machine that is away is refused with machine_offline', async t => {
  const world = await setup(t)
  const run = await createRun(world)
  world.machines.away(ids.desk)
  await assert.rejects(run.prepare(), failure('machine_offline'))
  assert.equal(world.entries('launch.intended').length, 0)
  assert.equal(world.machines.sent().length, 0)
})

test('When several launch checks fail the first one in their order is named', async t => {
  const world = await setup(t, {rows: {notes: [note(bound, [ids.coordinator])]}})
  const run = await createRun(world)
  const record = world.machines.record(ids.desk)
  record.shared = true
  claude(world).allowed = 'no'
  claude(world).found = 'no'
  await world.machines.catalogue.refresh(ids.desk)
  world.machines.away(ids.desk)
  const request = {
    requester: world.agent.requester,
    choice: {route: 'route-claude', revision: 'r0', effort: null, mode: null},
    references: [{kind: 'note', id: bound}]
  }
  const next = async (code, mend) => {
    await assert.rejects(run.prepare(request), failure(code))
    await mend()
    await world.machines.catalogue.refresh(ids.desk)
  }
  await next('needs_person', () => (request.requester = world.owner.requester))
  await next('unsupported', () => (record.shared = false))
  await next('target_not_granted', () => (claude(world).allowed = 'yes'))
  await next('unsupported', () => (claude(world).found = 'yes'))
  await next('stale_revision', () => (request.choice.revision = 'r1'))
  await next('not_found', () => (request.references = []))
  await next('machine_offline', () => world.machines.away(ids.desk, false))
  await run.prepare(request)
})

test('A mode that the route does not offer is refused before the launch', async t => {
  const world = await setup(t)
  const run = await createRun(world)
  const choice = {machine: ids.desk, provider: 'claude', model: null, effort: null, mode: 'free'}
  await assert.rejects(run.prepare({choice}), failure('unsupported'))
  assert.equal(world.entries('launch.intended').length, 0)
  assert.equal(world.machines.sent().length, 0)
})

test('A task that names no mode runs in the default one', async t => {
  const world = await setup(t)
  const {launch} = await ready(world)
  assert.equal(launch.mode, 'default')
  assert.equal(launch.permission, 'default')
})

test('A task is never moved to another machine or provider', async t => {
  const world = await setup(t)
  const laptop = world.machines.record(ids.laptop)
  await change(world, ids.laptop, {
    providers: [...laptop.providers, {...claude(world), id: 'route-claude-laptop', host: ids.laptop}]
  })
  const run = await createRun(world)
  // Desk's route cannot hold the goal, though the same provider on Laptop could.
  claude(world).context = 1
  await world.machines.catalogue.refresh(ids.desk)
  await assert.rejects(run.prepare(), failure('unsupported'))
  claude(world).context = 100000
  await world.machines.catalogue.refresh(ids.desk)
  world.machines.away(ids.desk)
  await assert.rejects(run.prepare(), failure('machine_offline'))
  assert.equal(world.entries('launch.intended').length, 0)
  world.machines.away(ids.desk, false)
  const launch = await run.prepare()
  assert.deepEqual([launch.machine, launch.provider], [ids.desk, 'claude'])
})

test('A launch ends no later than the deadline of its request', async t => {
  const world = await setup(t)
  const soon = world.clock.now() + 1000
  const {launch} = await ready(world, {deadline: soon})
  assert.equal(launch.deadline, soon)
  const late = await ready(world, {deadline: world.clock.now() + limits.dispatch.wallMs * 3})
  assert.equal(late.launch.deadline, world.clock.now() + limits.dispatch.wallMs)
})

test('The time of a launch counts from its hand-over and not from the request', async t => {
  const world = await setup(t)
  const run = await createRun(world)
  const asked = world.clock.now()
  await tick(world, 100000)
  const launch = await run.prepare()
  assert.equal(launch.deadline, asked + 100000 + limits.dispatch.wallMs)
})

test('A launch carries the budget with the hold of its route', async t => {
  const world = await setup(t)
  const {calls, wallMs, outputBytes} = limits.dispatch
  for (const [cap, hold] of [
    ['enforced', 'hard'],
    ['bounded', 'soft'],
    ['metered', 'none']
  ]) {
    claude(world).cap = cap
    await world.machines.catalogue.refresh(ids.desk)
    const {launch} = await ready(world)
    assert.deepEqual(launch.budget, {calls, wallMs, outputBytes, hold})
  }
})

test('A launch carries the text, revision and checksum of each reference', async t => {
  const world = await setup(t)
  const references = [ids.note, ids.other].map(id => ({kind: 'note', id}))
  const {launch} = await ready(world, {references})
  const expected = [ids.note, ids.other].map(id => {
    const held = world.view.row('notes', id)
    return {id, revision: held.revision, sha: sha(held.body), name: held.title, text: held.body.text}
  })
  assert.deepEqual(launch.inputs, expected)
})

test('A restricted reference that is handed to a launch restricts its run too', async t => {
  const world = await setup(t, {rows: {notes: [note(bound, [ids.desk])]}})
  const run = await createRun(world)
  assert.equal(world.view.run(run.id).restrictedTo, 'none')
  await run.prepare({references: [{kind: 'note', id: bound}]})
  assert.deepEqual(world.entries('launch.intended')[0].restrictedTo, [ids.desk])
  assert.deepEqual(world.view.run(run.id).restrictedTo, [ids.desk])
})

test('A launch entry keeps the goal and inputs as sealed texts and never in the open', async t => {
  const world = await setup(t)
  const goal = 'A goal that must stay sealed.'
  await ready(world, {goal, references: [{kind: 'note', id: ids.note}]})
  const [entry] = world.entries('launch.intended')
  const written = JSON.stringify(entry)
  assert.ok(!written.includes(goal))
  assert.ok(!written.includes('after QA'))
  assert.equal(world.view.text(entry.launch.goal).text, goal)
  assert.equal(world.view.text(entry.launch.inputs[0].text).text, 'The release goes out after QA.')
})

test('A launch entry holds the price of its route, or unpriced', async t => {
  const world = await setup(t)
  await ready(world)
  const price = {currency: 'USD', source: 'list', at: 1, input: 3, cacheRead: 1, cacheWrite: 4, output: 15}
  claude(world).price = price
  await world.machines.catalogue.refresh(ids.desk)
  await ready(world)
  assert.deepEqual(
    world.entries('launch.intended').map(entry => entry.price),
    ['unpriced', price]
  )
})

test('The capability of a launch goes to the machine and stands in no journal entry', async t => {
  const world = await setup(t)
  await driving(world)
  const [sent] = world.machines.sent('launch')
  const {capability} = sent.body
  assert.ok(capability.length > 20)
  assert.equal(world.machines.launches[0].capability, capability)
  assert.ok(!world.store.bytes().toString().includes(capability))
})

test('A launch that is not in the journal is not sent', async t => {
  const world = await setup(t)
  const {run, launch} = await ready(world)
  const other = {...launch, operation: 'op_never_journalled'}
  await assert.rejects(world.parts.machine.dispatch(run.handle, other), {message: 'launch.intended is not journalled'})
  assert.equal(world.machines.sent().length, 0)
})

test('The provider gets the whole goal once', async t => {
  const world = await setup(t)
  const goal = 'Check every part of the release. '.repeat(200) + 'The end.'
  const {going} = await driving(world, {goal, script: {events: [report()]}})
  await world.done(going)
  assert.equal(world.machines.sent('launch').length, 1)
  assert.equal(world.machines.launches.length, 1)
  assert.equal(world.machines.launches[0].launch.goal, goal)
  assert.equal(world.machines.launches[0].launch.continuity, null)
})

test('A route without a bridge is launched without a capability', async t => {
  const world = await setup(t)
  const choice = {machine: ids.laptop, provider: 'codex', model: null, effort: null, mode: null}
  const {launch} = await driving(world, {choice})
  assert.equal(launch.bridge, 'none')
  assert.equal(world.machines.sent('launch')[0].body.capability, null)
  assert.equal(world.machines.launches[0].capability, null)
})

test("A launch that its machine refuses is withdrawn and blocked with the machine's own code", async t => {
  const world = await setup(t)
  const {run, launch} = await ready(world)
  claude(world).revision = 'r2'
  const end = await world.done(world.parts.machine.dispatch(run.handle, launch))
  assert.deepEqual([end.state, end.code], ['blocked', 'stale_revision'])
  assert.equal(world.machines.sent('withdraw').length, 1)
  assert.equal(world.machines.launches.length, 0)
  const [entry] = world.entries('withdrawn')
  assert.deepEqual([entry.launch, entry.reason], [launch.operation, 'stale_revision'])
})

test('A lost launch reply is looked up and never sent again', async t => {
  const world = await setup(t)
  world.machines.fault('launch', 'drop-reply')
  const {going} = await driving(world, {script: {events: [report()]}})
  const end = await world.done(going)
  assert.equal(end.state, 'reported')
  assert.equal(world.machines.sent('launch').length, 1)
  assert.ok(world.machines.sent('lookup').length >= 1)
  assert.equal(world.machines.launches.length, 1)
})

test('A launch that never arrived is withdrawn and blocked with machine_offline', async t => {
  const world = await setup(t)
  world.machines.fault('launch', 'drop-request')
  const {going, launch} = await driving(world)
  const end = await world.done(going)
  assert.deepEqual([end.state, end.code], ['blocked', 'machine_offline'])
  assert.equal(world.machines.sent('launch').length, 1)
  assert.equal(world.machines.sent('withdraw').length, 1)
  assert.equal(world.machines.launches.length, 0)
  assert.equal(world.entries('withdrawn')[0].launch, launch.operation)
})

test('A launch that its machine may have reserved stays unknown', async t => {
  const world = await setup(t)
  const {run, launch} = await ready(world)
  // The machine took a copy and restarted, so it holds the reservation and nothing runs.
  await world.machines.link.send(ids.desk, {id: 'msg_first', op: 'launch', body: {launch, capability: null}})
  world.machines.restart(ids.desk)
  world.machines.fault('launch', 'drop-request')
  const end = await world.done(world.parts.machine.dispatch(run.handle, launch))
  assert.deepEqual([end.state, end.code], ['unknown', 'unknown_outcome'])
  assert.equal(world.machines.sent('withdraw').length, 0)
  assert.equal(world.entries('withdrawn').length, 0)
  assert.equal(world.machines.launches.length, 1)
})

test('A run that ended without a report is looked up and not launched again', async t => {
  const world = await setup(t)
  const {run, launch} = await ready(world)
  const send = (op, body) => world.machines.link.send(ids.desk, {id: 'msg_' + op, op, body})
  // The run ended and the machine no longer keeps its events, so a poll shows the end and nothing else.
  world.machines.script({events: [report()]})
  await send('launch', {launch, capability: null})
  await world.settle()
  await send('acknowledge', {operation: launch.operation})
  const end = await world.done(world.parts.machine.follow(run.handle, launch, 0))
  assert.equal(end.state, 'unknown')
  assert.equal(world.machines.sent('lookup').length, 1)
  assert.equal(world.machines.sent('launch').length, 1)
  assert.equal(world.machines.launches.length, 1)
})

test('The machine may drop its output only after the report was stored', async t => {
  const world = await setup(t)
  const {run, launch} = await ready(world)
  world.machines.script({events: [report()]})
  let taken = false
  const handle = {
    ...run.handle,
    record: (fn, options) =>
      run.handle.record(view => {
        const made = fn(view)
        if (!taken && made.entries.some(entry => entry.type === 'launch.settled')) throw new Error('store_down')
        return made
      }, options)
  }
  await assert.rejects(world.done(world.parts.machine.dispatch(handle, launch)), {message: 'store_down'})
  assert.equal(world.machines.sent('acknowledge').length, 0)
  taken = true
  const end = await world.done(world.parts.machine.follow(handle, launch, 0))
  assert.equal(end.state, 'reported')
  assert.equal(world.entries('launch.settled').length, 1)
  assert.equal(world.machines.sent('acknowledge').length, 1)
})

test('A report is stored with its files, its last usage and the cost that the program told', async t => {
  const world = await setup(t)
  const files = [{name: 'out.txt', bytes: 5, sha: 'sha256:' + 'a'.repeat(64)}]
  const cost = {currency: 'USD', amount: 4200}
  const events = [usage(10, 3), usage(40, 9, {cacheWrite: 7, cost}), report({text: 'All checks pass.', files})]
  const {going} = await driving(world, {script: {events}})
  await world.done(going)
  const [entry] = world.entries('launch.settled')
  assert.deepEqual(entry.files, files)
  assert.deepEqual(entry.usage, {
    input: 40,
    cacheRead: 2,
    cacheWrite: 7,
    output: 9,
    reasoning: 'unknown',
    source: 'provider',
    cost
  })
  assert.equal(world.view.text(entry.report).text, 'All checks pass.')
})

test('A report that the store did not take is written once more', async t => {
  const world = await setup(t)
  const {run, launch} = await ready(world)
  world.machines.script({events: [report()]})
  world.store.fault({when: 'before', holds: 'texts'})
  const end = await world.done(world.parts.machine.dispatch(run.handle, launch))
  assert.equal(end.state, 'reported')
  const attempts = run.records.filter(entries => entries.some(entry => entry.type === 'launch.settled'))
  assert.equal(attempts.length, 2)
  assert.equal(world.entries('launch.settled').length, 1)
})

test('The capability of a launch closes when that launch is settled', async t => {
  const world = await setup(t)
  const {going} = await driving(world)
  const [{capability, peer, emit}] = world.machines.launches
  assert.equal(world.parts.bridge.find(capability, peer).ok, true)
  await emit(report())
  await world.done(going)
  assert.deepEqual(world.parts.bridge.find(capability, peer).code, 'not_connected')
})

test("A provider's prompt becomes a card for the owner and moves the step to waiting", async t => {
  const world = await setup(t)
  const {run} = await driving(world, {script: {events: [prompt()]}})
  await tick(world, 2000)
  const card = cardOf(world, run)
  assert.equal(card.class, 'provider-prompt')
  assert.equal(card.state, 'open')
  assert.equal(card.answerers, 'owner')
  assert.equal(card.prompt, 'p1')
  assert.equal(world.view.steps(run.id)[0].state, 'waiting')
})

test("A provider's prompt that nobody answers gets no answer before its time is over", async t => {
  const world = await setup(t)
  await driving(world, {script: {events: [prompt()]}})
  await tick(world, 59000)
  assert.equal(world.machines.sent('answer').length, 0)
  assert.equal(world.machines.launches[0].answers.length, 0)
  await tick(world, 3000)
  assert.deepEqual(world.machines.launches[0].answers, [
    {prompt: 'p1', decision: 'decline', choice: null, expired: true}
  ])
})

test("The owner's answer is given on to the provider once and as given", async t => {
  const world = await setup(t)
  const choices = [
    {id: 'yes', label: 'Yes'},
    {id: 'no', label: 'No'}
  ]
  const {run} = await driving(world, {script: {events: [prompt({choices})]}})
  await tick(world, 2000)
  await press(world, cardOf(world, run).id, 'choose', 'no')
  await tick(world, 5000)
  assert.deepEqual(world.machines.launches[0].answers, [
    {prompt: 'p1', decision: 'choose', choice: 'no', expired: false}
  ])
  assert.equal(world.machines.sent('answer').length, 1)
})

test('A prompt that cannot be displayed is declined', async t => {
  const world = await setup(t)
  const {run} = await driving(world, {script: {events: [prompt({text: 'Run this \u202e now?'})]}})
  await tick(world, 3000)
  assert.equal(world.view.run(run.id).handoffs.length, 0)
  assert.deepEqual(world.machines.launches[0].answers, [
    {prompt: 'p1', decision: 'decline', choice: null, expired: false}
  ])
})

test('A declined prompt stops the provider and blocks the step with declined', async t => {
  const world = await setup(t)
  const driven = await driving(world, {script: {events: [prompt()]}})
  await tick(world, 2000)
  await press(world, cardOf(world, driven.run).id, 'decline')
  const end = await world.done(driven.going)
  assert.deepEqual([end.state, end.code], ['blocked', 'declined'])
  assert.equal(world.machines.launches[0].stops, 1)
})

test('A report that comes after a declined prompt is stored and leaves the step blocked', async t => {
  const world = await setup(t)
  const driven = await driving(world, {script: {events: [prompt()], silent: true}})
  await tick(world, 2000)
  await press(world, cardOf(world, driven.run).id, 'decline')
  await tick(world, 3000)
  await world.machines.launches[0].emit(report({text: 'I did it anyway.'}))
  const end = await world.done(driven.going)
  assert.deepEqual([end.state, end.code], ['blocked', 'declined'])
  const [entry] = world.entries('launch.settled')
  assert.equal(entry.receipt.outcome, 'stopped')
  assert.equal(world.view.text(entry.report).text, 'I did it anyway.')
})

test('A declined prompt whose stop is never confirmed is unknown at the deadline', async t => {
  const world = await setup(t)
  const driven = await driving(world, {script: {events: [prompt()], silent: true}})
  await tick(world, 2000)
  await press(world, cardOf(world, driven.run).id, 'decline')
  await tick(world, limits.dispatch.wallMs - 10000)
  assert.equal(driven.end, null)
  await tick(world, 20000)
  assert.deepEqual([driven.end?.state, driven.end?.code], ['unknown', 'unknown_outcome'])
})

test('A prompt past its time stops the provider and blocks the step with expired', async t => {
  const world = await setup(t)
  const driven = await driving(world, {script: {events: [prompt({expiresIn: 5000})]}})
  await tick(world, 10000)
  assert.deepEqual([driven.end?.state, driven.end?.code], ['blocked', 'expired'])
  assert.equal(world.machines.launches[0].stops, 1)
  assert.equal(cardOf(world, driven.run).state, 'expired')
})

test('When a provider ends before its prompt was answered the card is withdrawn', async t => {
  const world = await setup(t)
  const driven = await driving(world, {script: {events: [prompt()]}})
  await tick(world, 2000)
  assert.equal(cardOf(world, driven.run).state, 'open')
  await world.machines.launches[0].emit(report())
  const end = await world.done(driven.going)
  assert.equal(end.state, 'reported')
  assert.equal(cardOf(world, driven.run).state, 'withdrawn')
  assert.equal(world.view.steps(driven.run.id)[0].state, 'running')
})

test('A prompt that comes while the run is paused is raised after continue', async t => {
  const world = await setup(t)
  const {run, launch} = await ready(world)
  await run.halt('blocked')
  world.machines.script({events: [prompt()]})
  world.parts.machine.dispatch(run.handle, launch).catch(() => {})
  await tick(world, 5000)
  assert.equal(world.view.run(run.id).handoffs.length, 0)
  await run.lift()
  await tick(world, 5000)
  assert.equal(cardOf(world, run).state, 'open')
})

test('An approval is not given on once the connection is paused', async t => {
  const world = await setup(t)
  const driven = await driving(world, {...connectionRun(world), script: {events: [prompt()]}})
  await tick(world, 2000)
  await press(world, cardOf(world, driven.run).id, 'approve')
  await pauseConnection(world, driven.run)
  const end = await world.done(driven.going)
  assert.deepEqual([end.state, end.code], ['blocked', 'paused'])
  assert.equal(world.machines.sent('answer').length, 0)
  assert.deepEqual(world.machines.launches[0].answers, [])
})

test('A stop is repeated until the machine confirms it, and only then is the run stopped', async t => {
  const world = await setup(t)
  const driven = await driving(world, {script: {events: [], silent: true}})
  await driven.run.halt('stopped')
  await tick(world, 5000)
  assert.ok(world.machines.sent('stop').length >= 3)
  assert.equal(world.machines.launches[0].stops, 1)
  assert.equal(driven.end, null)
  assert.equal(world.entries('launch.settled').length, 0)
  await world.machines.launches[0].emit({type: 'stopped'})
  const end = await world.done(driven.going)
  assert.equal(end.state, 'stopped')
  assert.equal(world.entries('stop.confirmed').length, 1)
})

test("A report that comes after a stop is stored as the provider's claim", async t => {
  const world = await setup(t)
  const driven = await driving(world, {script: {events: [], silent: true}})
  await driven.run.halt('stopped')
  await tick(world, 2000)
  await world.machines.launches[0].emit(report({text: 'Everything is done.'}))
  const end = await world.done(driven.going)
  assert.equal(end.state, 'stopped')
  const [entry] = world.entries('launch.settled')
  assert.equal(entry.receipt.outcome, 'stopped')
  assert.equal(entry.receipt.proof, 'dispatched')
  assert.equal(entry.receipt.evidence, null)
  const stored = world.view.text(entry.report)
  assert.deepEqual([stored.text, stored.author.kind], ['Everything is done.', 'provider'])
})

test('A provider of a paused connection is stopped before the step is blocked', async t => {
  const world = await setup(t)
  const driven = await driving(world, {...connectionRun(world), script: {events: [], silent: true}})
  await pauseConnection(world, driven.run)
  await tick(world, 25000)
  assert.equal(world.machines.launches[0].stops, 1)
  assert.equal(driven.end, null)
  await world.machines.launches[0].emit({type: 'stopped'})
  const end = await world.done(driven.going)
  assert.deepEqual([end.state, end.code], ['blocked', 'paused'])
})

test('A machine that stays silent is told to stop at the deadline, and the run is unknown', async t => {
  const world = await setup(t)
  const driven = await driving(world)
  world.machines.away(ids.desk)
  await tick(world, limits.dispatch.wallMs - 5000)
  assert.equal(world.machines.sent('stop').length, 0)
  assert.equal(driven.end, null)
  await tick(world, 10000)
  assert.ok(world.machines.sent('stop').length >= 1)
  assert.deepEqual([driven.end?.state, driven.end?.code], ['unknown', 'unknown_outcome'])
})

test('A poll waits up to 20 seconds, and one second while a prompt is open', async t => {
  const world = await setup(t)
  const {launch} = await driving(world)
  assert.equal(world.machines.sent('poll')[0].body.wait, 20000)
  await world.machines.launches[0].emit(prompt())
  await tick(world, 100)
  assert.equal(world.machines.sent('poll').at(-1).body.wait, 1000)
  assert.ok(launch.deadline - world.clock.now() > 20000)
})

test('A poll never waits past the deadline of its launch', async t => {
  const world = await setup(t)
  await driving(world, {deadline: world.clock.now() + 5000})
  assert.equal(world.machines.sent('poll')[0].body.wait, 5000)
})

test('A machine that ignores the wait is asked once a second', async t => {
  const world = await setup(t)
  world.machines.record(ids.desk).ignoresWait = true
  await driving(world)
  assert.equal(world.machines.sent('poll').length, 1)
  await tick(world, 10000)
  assert.equal(world.machines.sent('poll').length, 11)
})

test('A lost poll reply is asked again from the same event, and no event is taken twice', async t => {
  const world = await setup(t)
  world.machines.fault('poll', 'drop-reply')
  const events = [
    {type: 'progress', text: 'first'},
    {type: 'progress', text: 'second', afterMs: 5000},
    report({afterMs: 5000})
  ]
  const driven = await driving(world, {script: {events}})
  await world.done(driven.going)
  const afters = world.machines.sent('poll').map(message => message.body.after)
  assert.deepEqual(afters.slice(0, 2), [0, 0])
  const texts = driven.run.events.filter(event => event.type === 'progress').map(event => event.value.text)
  assert.deepEqual(texts, ['first', 'second'])
  assert.equal(driven.run.events.filter(event => event.type === 'report').length, 1)
})

// The first driver ends as at a close, and a second one follows from the start, as after a restart.
async function followAgain(world, driven) {
  await driven.run.halt('closed')
  await world.done(driven.going)
  await driven.run.lift()
  const going = world.parts.machine.follow(driven.run.handle, driven.launch, 0)
  await tick(world, 3000)
  return going
}

test('After a restart a prompt that has a card is not raised again', async t => {
  const world = await setup(t)
  const driven = await driving(world, {script: {events: [prompt()]}})
  await tick(world, 2000)
  const card = cardOf(world, driven.run)
  followAgain(world, driven).catch(() => {})
  await tick(world, 5000)
  assert.deepEqual(world.view.run(driven.run.id).handoffs, [card.id])
  assert.equal(world.view.handoff(card.id).state, 'open')
})

test('After a restart an answered prompt is given on again', async t => {
  const world = await setup(t)
  const driven = await driving(world, {script: {events: [prompt()]}})
  await tick(world, 2000)
  await press(world, cardOf(world, driven.run).id, 'approve')
  await tick(world, 2000)
  assert.equal(world.machines.sent('answer').length, 1)
  followAgain(world, driven).catch(() => {})
  await tick(world, 5000)
  const sent = world.machines.sent('answer').map(message => message.body)
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1], sent[0])
  assert.equal(world.machines.launches[0].answers.length, 1)
})

test('After the engine closed no message goes to a machine', async t => {
  const world = await setup(t)
  const driven = await driving(world, {script: {events: [prompt()]}})
  await tick(world, 2000)
  await driven.run.halt('closed')
  const sent = world.machines.sent().length
  await world.done(driven.going)
  await world.machines.launches[0].emit(report())
  await tick(world, 70000)
  await world.done(world.parts.machine.follow(driven.run.handle, driven.launch, 0))
  assert.equal(world.machines.sent().length, sent)
  assert.equal(world.entries('launch.settled').length, 0)
  assert.equal(cardOf(world, driven.run).state, 'open')
})

const inspect = (world, {by = world.owner, action = 'machines.inspect', input = {}, via = 'app'} = {}) =>
  world.parts.machine.inspect(world.view, {
    action,
    input,
    requester: by.requester,
    rights: world.parts.access.rights(world.view, by.requester),
    via
  })
const listed = answer => answer.data.map(item => item.source.id)

test("The list of machines holds only the requester's own that the grant names", async t => {
  const world = await setup(t)
  assert.deepEqual(listed(inspect(world)), [ids.coordinator, ids.desk, ids.laptop])
  assert.deepEqual(listed(inspect(world, {by: world.agent})), [ids.desk, ids.laptop])
  world.machines.record(ids.laptop).account = 'another-account'
  assert.deepEqual(listed(inspect(world)), [ids.coordinator, ids.desk])
  assert.deepEqual(listed(inspect(world, {by: world.agent})), [ids.desk])
  assert.equal(inspect(world, {input: {machine: ids.laptop}}).code, 'not_found')
  assert.equal(inspect(world, {by: world.agent, input: {machine: ids.coordinator}}).code, 'target_not_granted')
})

test('A hosted connection sees only name, online state and actions of a machine', async t => {
  const world = await setup(t)
  const answer = inspect(world, {by: world.agent, via: 'hosted'})
  assert.equal(answer.data.length, 2)
  for (const item of answer.data) assert.deepEqual(Object.keys(item.value), ['name', 'online', 'actions'])
})

test('A machine is listed with the number of its sessions, and what is not known of it is empty', async t => {
  const world = await setup(t)
  Object.assign(world.machines.record(ids.desk), {sessions: 3, seenAt: world.clock.now() - 5000})
  const [hub, desk] = inspect(world).data
  assert.equal(desk.value.sessions, 3)
  assert.equal(desk.value.age, 5000)
  assert.deepEqual([desk.value.platform, desk.value.load], [null, null])
  assert.deepEqual([hub.value.sessions, hub.value.age, hub.value.platform, hub.value.load], [null, null, null, null])
})

test('Two machines with one name are listed apart by their IDs', async t => {
  const world = await setup(t)
  world.machines.record(ids.laptop).name = 'Desk'
  const named = inspect(world).data.filter(item => item.value.name === 'Desk')
  assert.deepEqual(
    named.map(item => item.source.id),
    [ids.desk, ids.laptop]
  )
})

test('Each provider of a machine is listed with the reason why it is not available', async t => {
  const world = await setup(t)
  const laptop = world.machines.record(ids.laptop)
  const good = {...claude(world)}
  const other = (host, name) => ({...good, id: 'route-' + name, provider: name, host})
  await change(world, ids.desk, {providers: [{...claude(world), found: 'no'}, other(ids.desk, 'open')]})
  await change(world, ids.laptop, {
    providers: [{...laptop.providers[0], allowed: 'no'}, other(ids.laptop, 'away')]
  })
  const reasons = () =>
    Object.fromEntries(
      inspect(world, {action: 'machines.inspect.providers'})
        .data.filter(item => item.kind === 'provider')
        .map(item => [item.source.id, [item.value.available, item.value.reason]])
    )
  const hub = ids.coordinator + '/'
  const before = reasons()
  assert.deepEqual(before[hub + 'model'], [false, 'unsupported'])
  assert.deepEqual(before[hub + 'local'], [false, 'unsupported'])
  assert.deepEqual(before[ids.desk + '/claude'], [false, 'unsupported'])
  assert.deepEqual(before[ids.desk + '/open'], [true, null])
  assert.deepEqual(before[ids.laptop + '/codex'], [false, 'target_not_granted'])
  world.machines.away(ids.laptop)
  assert.deepEqual(reasons()[ids.laptop + '/away'], [false, 'machine_offline'])
})

test('A list of machines goes on behind its cursor, and a malformed cursor is refused', async t => {
  const world = await setup(t)
  const rest = inspect(world, {input: {cursor: 'p1.1'}})
  assert.deepEqual(listed(rest), [ids.desk, ids.laptop])
  for (const cursor of ['1', 'p2.1', 'p1.', 'p1.x']) {
    const answer = inspect(world, {input: {cursor}})
    assert.deepEqual([answer.ok, answer.code, answer.at], [false, 'invalid_input', 'cursor'], cursor)
  }
})
