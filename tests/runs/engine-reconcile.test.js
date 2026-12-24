// What happened after a lost reply, read from the far end (Contract M, RECONCILER), over the world and its machines.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {contractVersion} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {admission, callIntended, intended} from '../support/journal-entries.js'
import {createRun} from '../support/run.js'
import {createWorld, ids} from '../support/world.js'

const report = (more = {}) => ({type: 'report', text: 'Done.', outcome: 'reported', files: [], ...more})

async function setup(t, options) {
  const world = await createWorld(options)
  t.after(() => world.close())
  return world
}
const send = (world, machine, op, body) => world.machines.link.send(machine, {id: 'msg_' + op, op, body})
const digestOf = (world, run) => world.view.operation(run.operation).digest

// Gathers and settles, as the engine does, and says what both found.
async function reconciled(world, run) {
  const found = await world.parts.reconcile.gather(world.view, run.operation)
  return {found, answer: world.parts.reconcile.settle(world.view, found)}
}

// A journalled launch. `deliver` hands it to its machine, where the provider plays the next script.
async function launched(world, {deliver = false, script} = {}) {
  const run = await createRun(world)
  const launch = await run.prepare()
  if (script) world.machines.script(script)
  if (deliver) {
    await send(world, ids.desk, 'launch', {launch, capability: null})
    await world.settle()
  }
  return {run, launch}
}

// A command as announced by effect.intended. `deliver` hands it to its machine, under a receipt ID of its own.
async function commanded(world, {deliver = false, digest} = {}) {
  const run = await createRun(world)
  const announced = digestOf(world, run)
  const target = {kind: 'machine', id: ids.desk, revision: null}
  await run.write([
    intended({
      ...run.head,
      step: 0,
      receiptId: 'rcpt_announced',
      digest: announced,
      target,
      executor: {kind: 'machine', machine: ids.desk},
      deadline: world.clock.now() + 60000
    })
  ])
  const {requester, action} = world.view.operation(run.operation)
  const command = {
    v: contractVersion,
    operation: run.operation,
    run: run.id,
    step: 0,
    action,
    version: 1,
    target,
    digest: digest ?? announced,
    input: {machine: ids.desk},
    requester,
    actor: requester,
    workspace: ids.workspace,
    base: null,
    policy: admission(),
    epoch: 1,
    deadline: world.clock.now() + 60000,
    receiptId: 'rcpt_machine',
    attempt: 1,
    needsApprover: false,
    approver: null
  }
  if (deliver) assert.equal((await send(world, ids.desk, 'do', command)).ok, true)
  return {run, target}
}

// A change of a note on the coordinator, announced and made, whose receipt was never written.
async function changed(world, {stored} = {}) {
  const run = await createRun(world)
  const digest = digestOf(world, run)
  const held = world.view.row('notes', ids.note)
  const target = {kind: 'note', id: ids.note, revision: held.revision}
  const value = {
    ...held,
    revision: held.revision + 1,
    body: {...held.body, text: 'Changed.'},
    operation: run.operation,
    digest: stored ?? digest
  }
  await run.write(
    [intended({...run.head, step: 0, receiptId: 'rcpt_announced', digest, target, deadline: 9e12})],
    [{table: 'notes', id: ids.note, value}]
  )
  return {run, target, value}
}

// A model call that was announced. With a line, the model answered it and kept the answer.
async function called(world, line) {
  const run = await createRun(world, {action: 'luma.ask'})
  const route = {
    connection: 'pc-model',
    provider: 'model',
    type: 'api',
    model: 'model-model',
    effort: null,
    host: ids.coordinator,
    revision: 'r1'
  }
  await run.write([callIntended({...run.head, step: 0, call: 'call_lost', route})])
  if (line) {
    world.models.script(line)
    const request = {call: 'call_lost', purpose: 'turn', route, instructions: '', parts: [], tools: []}
    for await (const event of world.models.call(request)) assert.ok(event)
  }
  return {run}
}

test('A reconcile sends a machine nothing but a lookup', async t => {
  const world = await setup(t)
  const runs = [
    await launched(world, {deliver: true}),
    await launched(world),
    await commanded(world, {deliver: true}),
    await commanded(world)
  ]
  const before = world.machines.sent().length
  for (const {run} of runs) await reconciled(world, run)
  assert.deepEqual(
    world.machines
      .sent()
      .slice(before)
      .map(message => message.op),
    ['lookup', 'lookup', 'lookup', 'lookup']
  )
})

test('The second attempt of a machine task is looked up by its own launch ID', async t => {
  const world = await setup(t)
  const {run, launch: first} = await launched(world)
  await run.write([{type: 'withdrawn', launch: first.operation, reason: 'machine_offline', step: 0}])
  const second = await run.prepare({attempt: 2, launchId: world.newId('op_')})
  await reconciled(world, run)
  assert.notEqual(second.operation, first.operation)
  assert.notEqual(second.operation, run.operation)
  assert.deepEqual(
    world.machines.sent('lookup').map(message => message.body),
    [{operation: second.operation}]
  )
})

test('A changed row found without its receipt gets one from the read-back', async t => {
  const world = await setup(t)
  const {run, target, value} = await changed(world)
  const {found, answer} = await reconciled(world, run)
  assert.equal(found.by, 'product-row')
  assert.equal(answer.state, 'done')
  const [entry] = answer.entries
  assert.equal(entry.type, 'effect.settled')
  const {receipt} = entry
  assert.deepEqual(
    [receipt.id, receipt.outcome, receipt.proof, receipt.revision, receipt.target],
    ['rcpt_announced', 'done', 'read_back', value.revision, target]
  )
  assert.equal(receipt.evidence.sha, sha(value.body))
  await run.write(answer.entries, answer.changes)
  assert.equal(world.view.intents(run.operation).at(-1).settled !== null, true)
})

test('A stored change whose content is not the one that was intended settles nothing', async t => {
  const world = await setup(t)
  const {run} = await changed(world, {stored: 'sha256:' + 'b'.repeat(64)})
  const {found, answer} = await reconciled(world, run)
  assert.deepEqual([found.by, found.state], ['nothing', 'unknown'])
  assert.deepEqual([answer.state, answer.entries, answer.changes], ['unknown', [], []])
})

test('A receipt that the machine kept settles the command under the announced receipt ID', async t => {
  const world = await setup(t)
  const {run} = await commanded(world, {deliver: true})
  const {found, answer} = await reconciled(world, run)
  assert.equal(found.receipt.id, 'rcpt_machine')
  assert.equal(answer.state, 'done')
  assert.equal(answer.entries[0].receipt.id, 'rcpt_announced')
  await run.write(answer.entries, answer.changes)
  assert.equal(world.view.receipt('rcpt_announced').outcome, 'done')
})

test('A kept receipt that says failed or stopped gives the step that outcome', async t => {
  const world = await setup(t)
  for (const outcome of ['failed', 'stopped']) {
    world.machines.effect(async () => ({outcome, proof: 'accepted_by_os'}))
    const {run} = await commanded(world, {deliver: true})
    const {answer} = await reconciled(world, run)
    assert.equal(answer.state, outcome)
    assert.equal(answer.entries[0].receipt.outcome, outcome)
  }
})

test('A kept receipt with another digest leaves the command unknown', async t => {
  const world = await setup(t)
  const {run} = await commanded(world, {deliver: true, digest: 'sha256:' + 'c'.repeat(64)})
  const {found, answer} = await reconciled(world, run)
  assert.deepEqual([found.by, answer.state, answer.entries], ['nothing', 'unknown', []])
})

test('A report that the machine kept settles the launch as reported', async t => {
  const world = await setup(t)
  const {run, launch} = await launched(world, {deliver: true, script: {events: [report({text: 'All pass.'})]}})
  const {found, answer} = await reconciled(world, run)
  assert.equal(found.by, 'report')
  assert.equal(answer.state, 'reported')
  const [entry] = answer.entries
  assert.equal(entry.type, 'launch.settled')
  assert.equal(entry.receipt.outcome, 'reported')
  await run.write(answer.entries, answer.changes)
  assert.equal(world.view.launch(launch.operation).settled.receipt.outcome, 'reported')
  assert.equal(world.view.text(entry.report).text, 'All pass.')
})

test('A kept report without a cache-write figure is stored with that figure unknown', async t => {
  const world = await setup(t)
  const usage = {type: 'usage', input: 10, output: 4, cached: 2, source: 'provider'}
  const {run} = await launched(world, {deliver: true, script: {events: [usage, report()]}})
  const {answer} = await reconciled(world, run)
  assert.equal(answer.entries[0].usage.cacheWrite, 'unknown')
  assert.deepEqual([answer.entries[0].usage.input, answer.entries[0].usage.cacheRead], [10, 2])
  await run.write(answer.entries, answer.changes)
})

test('A model answer that was kept settles its call', async t => {
  const world = await setup(t)
  const {run} = await called(world, {text: 'Kept words.', kept: true})
  const {found, answer} = await reconciled(world, run)
  assert.deepEqual([found.by, answer.state], ['reply', 'done'])
  const [entry] = answer.entries
  assert.deepEqual([entry.type, entry.call, entry.outcome, entry.kept], ['call.settled', 'call_lost', 'answered', true])
  await run.write(answer.entries, answer.changes)
  assert.equal(world.view.text(answer.reply).text, 'Kept words.')
  assert.equal(world.view.intents(run.operation).at(-1).settled !== null, true)
})

test('A model answer that nobody kept leaves the call unknown', async t => {
  const world = await setup(t)
  const {run} = await called(world)
  const {found, answer} = await reconciled(world, run)
  assert.deepEqual([found.by, found.state], ['nothing', 'unknown'])
  assert.deepEqual([answer.state, answer.entries, answer.changes], ['unknown', [], []])
})

test('A kept answer that asks for a tool settles the call and is no answer', async t => {
  const world = await setup(t)
  const {run} = await called(world, {use: [{name: 'look_up', input: {}}], kept: true})
  const {answer} = await reconciled(world, run)
  assert.deepEqual([answer.state, answer.code, answer.reply], ['blocked', null, null])
  assert.deepEqual(answer.changes, [])
  const [entry] = answer.entries
  assert.deepEqual([entry.type, entry.kept, entry.reply], ['call.settled', true, null])
  await run.write(answer.entries, answer.changes)
})

test('A machine that does not answer leaves the outcome unknown and writes nothing', async t => {
  const world = await setup(t)
  const runs = [await launched(world, {deliver: true}), await commanded(world, {deliver: true})]
  world.machines.away(ids.desk)
  const appends = world.store.counts().appends
  for (const {run} of runs) {
    const {found, answer} = await reconciled(world, run)
    assert.deepEqual([found.by, found.state], ['nothing', 'unknown'])
    assert.deepEqual([answer.state, answer.entries, answer.changes], ['unknown', [], []])
  }
  assert.equal(world.store.counts().appends, appends)
})

test('A run that still goes on is told apart from one that its machine never heard of', async t => {
  const world = await setup(t)
  const going = await launched(world, {deliver: true})
  const unheard = await launched(world)
  const running = await reconciled(world, going.run)
  const none = await reconciled(world, unheard.run)
  assert.deepEqual([running.found.by, running.answer.state, running.answer.entries], ['running', 'running', []])
  assert.deepEqual([none.found.by, none.answer.state, none.answer.entries], ['none', 'unknown', []])
})
