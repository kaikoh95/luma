// The executing machine's side (Contract U), over the scripted store and clock and a provider written here.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {limits} from '../../hub/engine-contract.js'
import {createExecutor} from '../../hub/engine-executor.js'
import {clock as scripted} from '../support/clock.js'
import {admission, approver, launch as launchRecord} from '../support/journal-entries.js'
import {machines} from '../support/machines.js'
import {createStore} from '../support/store.js'

const skew = limits.clockSkewMs
const start = 1_000_000

// A promise that the test settles.
function held() {
  let resolve
  const promise = new Promise(done => {
    resolve = done
  })
  return {promise, resolve}
}

const done = () => ({outcome: 'done', proof: 'read_back', revision: 2, evidence: null, data: []})

// A machine and what it saw. `state` is what the test may turn: the effect, the provider and the coordinator.
function world({store} = {}) {
  const clock = scripted({at: start})
  const state = {
    epoch: 1,
    consented: true,
    installed: true,
    revision: 1,
    modes: ['default'],
    may: () => ({ok: true}),
    asked: 0,
    ready: () => null,
    perform: async () => done(),
    performed: [],
    runs: []
  }
  const kept = store ?? createStore({clock})
  const build = () =>
    createExecutor({
      machine: 'm-1',
      store: kept,
      clock,
      limits,
      perform: (command, tools) => {
        state.performed.push({command, may: tools.may})
        return state.perform(command, tools)
      },
      provider: {
        consented: () => state.consented,
        installed: () => ({ok: state.installed, reason: null}),
        revision: () => state.revision,
        modes: () => state.modes,
        start(order, {emit, signal, capability}) {
          const run = {order, emit, signal, capability, stops: 0, answers: []}
          state.runs.push(run)
          return {
            stop: () => {
              run.stops++
            },
            answer: given => run.answers.push(given)
          }
        }
      },
      authority: {
        epoch: () => state.epoch,
        may: command => {
          state.asked++
          return state.may(command)
        }
      },
      ready: command => state.ready(command)
    })
  const it = {
    clock,
    state,
    store: kept,
    executor: build(),
    // The machine stops and starts again over the same store.
    restart() {
      kept.crash()
      it.executor = build()
      return it.executor
    }
  }
  return it
}

const command = x => ({
  v: 1,
  operation: 'op_1',
  run: 'run_1',
  step: 0,
  action: 'commands.run',
  version: 1,
  target: {kind: 'machine', id: 'm-1', revision: null},
  digest: 'd1',
  input: {line: 'synthetic'},
  requester: {kind: 'coordinator', id: 'm-0'},
  actor: {kind: 'coordinator', id: 'm-0'},
  workspace: 'ws-1',
  base: null,
  policy: admission(),
  epoch: 1,
  deadline: start + 600_000,
  receiptId: 'rcpt_1',
  attempt: 1,
  needsApprover: false,
  approver: null,
  ...x
})
const order = x => launchRecord({deadline: start + 600_000, ...x})
const launching = (x, capability = null) => ({launch: order(x), capability})
const usage = x => ({type: 'usage', input: 5, output: 3, cached: 0, source: 'provider', ...x})
const prompt = {type: 'prompt', prompt: 'p1', text: 'synthetic?', choices: [], expires: start + 100_000}
const report = x => ({type: 'report', text: 'synthetic report', outcome: 'reported', files: [], ...x})
const no = code => ({ok: false, code})
const op = 'op_launch'

// A launch that started, and its provider.
async function launched(it = world(), x) {
  assert.deepEqual(await it.executor.launch(launching(x)), {ok: true, state: 'started'})
  return {...it, it, run: it.state.runs.at(-1)}
}

// A command that runs until the test lets it end. Its `may` is the one the effect got.
async function running(it = world(), x) {
  const gate = held(),
    entered = held()
  it.state.perform = () => {
    entered.resolve()
    return gate.promise
  }
  const reply = it.executor.do(command(x))
  await entered.promise
  return {it, reply, end: seen => gate.resolve(seen ?? done()), may: it.state.performed.at(-1).may}
}

// Whether a promise has settled, seen after all that could run has run.
async function watch(it, promise) {
  const seen = {settled: false, value: null}
  promise.then(value => Object.assign(seen, {settled: true, value}))
  await it.clock.advance(0)
  return seen
}

const events = async (it, after = 0) => (await it.executor.poll({operation: op, after})).events

test('A command sent again gets the stored receipt and has one effect', async () => {
  const it = world()
  const one = await it.executor.do(command())
  await it.clock.advance(1000)
  const two = await it.executor.do(command())
  assert.equal(one.receipt.outcome, 'done')
  assert.deepEqual(two, one)
  assert.equal(it.state.performed.length, 1)
})

test('A second delivery while the command runs is answered in hand', async () => {
  const {it, reply, end} = await running()
  assert.deepEqual(await it.executor.do(command()), {ok: true, state: 'in-hand'})
  assert.equal(it.state.performed.length, 1)
  end()
  assert.equal((await reply).ok, true)
})

test('An operation sent again with another digest is refused with key_reused', async () => {
  const it = world()
  await it.executor.do(command())
  assert.deepEqual(await it.executor.do(command({digest: 'd2'})), no('key_reused'))
  assert.equal(it.state.performed.length, 1)
})

test('A command that lacks a bound value is refused with invalid_input', async () => {
  const it = world()
  for (const x of [{digest: undefined}, {deadline: null}, {input: undefined}])
    assert.deepEqual(await it.executor.do(command(x)), no('invalid_input'))
  assert.equal(it.state.performed.length, 0)
  assert.equal(it.store.counts().appends, 0)
})

test('A command for another machine is refused with not_found', async () => {
  const it = world()
  const target = {kind: 'machine', id: 'm-2', revision: null}
  assert.deepEqual(await it.executor.do(command({target})), no('not_found'))
  assert.equal(it.state.performed.length, 0)
})

test('A tab command that names no machine is refused with invalid_input', async () => {
  const it = world()
  const target = {kind: 'tab', id: 'tab_1', revision: 1}
  assert.deepEqual(await it.executor.do(command({target})), no('invalid_input'))
  assert.equal(it.state.performed.length, 0)
})

test('A command of an old epoch is refused with coordinator_offline', async () => {
  const it = world()
  it.state.epoch = 2
  assert.deepEqual(await it.executor.do(command({epoch: 1})), no('coordinator_offline'))
  assert.equal(it.state.performed.length, 0)
})

test('A deadline counts as passed only after 60 seconds of clock skew', async () => {
  assert.equal(skew, 60_000)
  const it = world()
  const deadline = start + 10
  await it.clock.advance(10 + 60_000)
  assert.equal((await it.executor.do(command({deadline}))).ok, true)
  await it.clock.advance(1)
  assert.deepEqual(await it.executor.do(command({operation: 'op_2', deadline})), no('expired'))
})

test('A command that needs an approver and has none is refused with needs_person', async () => {
  const it = world()
  assert.deepEqual(await it.executor.do(command({needsApprover: true})), no('needs_person'))
  assert.equal(it.state.performed.length, 0)
  assert.equal((await it.executor.do(command({needsApprover: true, approver: approver()}))).ok, true)
})

// Contract 5.25, RECEIPT.approver: what the gate makes of a standing grant.
const standing = x => ({
  kind: 'standing',
  id: 'stand_AAAAAAAAAAAAAAAAAAAAAA',
  surface: 'none',
  proofClass: 'none',
  card: null,
  digest: 'sha256:' + 'a'.repeat(64),
  at: 8,
  ...x
})

test('an approver of kind standing without id, without digest or with needsApprover false: needs_person, and nothing is reserved. A whole one passes, and every other approver is judged as before', async () => {
  const it = world()
  const {id, digest, ...bare} = standing()
  const bad = [
    {needsApprover: true, approver: {...bare, digest}},
    {needsApprover: true, approver: {...bare, id}},
    {needsApprover: true, approver: standing({id: null})},
    {needsApprover: true, approver: standing({id: ''})},
    {needsApprover: true, approver: standing({digest: null})},
    {needsApprover: true, approver: standing({digest: ''})},
    {needsApprover: false, approver: standing()}
  ]
  for (const x of bad) {
    assert.deepEqual(await it.executor.do(command(x)), no('needs_person'))
    assert.deepEqual(await it.executor.look(command(x)), no('needs_person'))
    assert.deepEqual(await it.executor.launch(launching(x)), no('needs_person'))
  }
  assert.equal(it.store.counts().appends, 0)
  assert.equal(it.state.performed.length, 0)
  assert.equal(it.state.runs.length, 0)
  assert.equal((await it.executor.lookup({operation: 'op_1'})).found, 'none')
  assert.equal((await it.executor.lookup({operation: op})).found, 'none')

  // A whole one passes, and the receipt names the grant in place of a person.
  const whole = {needsApprover: true, approver: standing()}
  const ran = await it.executor.do(command(whole))
  assert.equal(ran.ok, true)
  assert.deepEqual(ran.receipt.approver, standing())
  assert.deepEqual(await it.executor.launch(launching(whole)), {ok: true, state: 'started'})

  // Every other approver as before: a person's with or without the need, and none where none is needed.
  const others = [
    {needsApprover: true, approver: approver()},
    {needsApprover: false, approver: approver()},
    {needsApprover: false, approver: null}
  ]
  for (const [n, x] of others.entries())
    assert.equal((await it.executor.do(command({operation: 'op_other_' + n, ...x}))).ok, true)
  assert.deepEqual(await it.executor.do(command({operation: 'op_none', needsApprover: true})), no('needs_person'))
})

test('A command that the target is not ready for is refused and reserves nothing', async () => {
  const it = world()
  it.state.ready = () => 'stale_revision'
  assert.deepEqual(await it.executor.do(command()), no('stale_revision'))
  assert.equal(it.state.performed.length, 0)
  assert.equal(it.store.counts().appends, 0)
  assert.equal((await it.executor.lookup({operation: 'op_1'})).found, 'none')
})

test('A readiness check that throws refuses with unsupported', async () => {
  const it = world()
  it.state.ready = () => {
    throw new Error('synthetic')
  }
  assert.deepEqual(await it.executor.do(command()), no('unsupported'))
  assert.equal(it.state.performed.length, 0)
})

test('A known command is answered without asking whether the target is ready', async () => {
  const it = world()
  const one = await it.executor.do(command())
  let asked = 0
  it.state.ready = () => {
    asked++
    return 'stale_revision'
  }
  assert.deepEqual(await it.executor.do(command()), one)
  assert.equal(asked, 0)
})

test('A machine that stops after the reservation never runs the command again', async () => {
  const {it} = await running()
  const again = it.restart()
  assert.deepEqual(await again.do(command()), no('unknown_outcome'))
  assert.equal((await again.lookup({operation: 'op_1'})).found, 'reserved')
  assert.equal(it.state.performed.length, 1)
})

test('An effect that throws is answered unknown_outcome and not run again', async () => {
  const it = world()
  it.state.perform = async () => {
    throw new Error('synthetic')
  }
  assert.deepEqual(await it.executor.do(command()), no('unknown_outcome'))
  assert.deepEqual(await it.executor.do(command()), no('unknown_outcome'))
  assert.equal(it.state.performed.length, 1)
})

test('A receipt claims no more proof than the effect gave', async () => {
  const it = world()
  it.state.perform = async () => ({outcome: 'done', proof: 'accepted', data: []})
  const {receipt} = await it.executor.do(command())
  assert.deepEqual([receipt.proof, receipt.revision, receipt.evidence], ['accepted', null, null])
  it.state.perform = async () => ({outcome: 'done', proof: null, data: []})
  assert.deepEqual(await it.executor.do(command({operation: 'op_2'})), no('unknown_outcome'))
})

test('A stopped command that sent nothing has a receipt without proof', async () => {
  const it = world()
  it.state.perform = async () => ({outcome: 'stopped', proof: null, data: []})
  const {ok, receipt} = await it.executor.do(command())
  assert.deepEqual([ok, receipt.outcome, receipt.proof], [true, 'stopped', null])
})

test('A running command is asked first for its deadline, then its epoch, then the coordinator', async () => {
  const coordinator = {ok: false, state: 'stopped', code: 'ended'}
  const asked = async turn => {
    const {it, may} = await running(world(), {deadline: start + 10})
    it.state.may = () => coordinator
    await turn(it)
    return [may(), it.state.asked]
  }
  const late = await asked(async it => {
    it.state.epoch = 2
    await it.clock.advance(11 + skew)
  })
  assert.deepEqual(late, [{ok: false, state: 'blocked', code: 'expired'}, 0])
  const moved = await asked(it => {
    it.state.epoch = 2
  })
  assert.deepEqual(moved, [{ok: false, state: 'unavailable', code: 'coordinator_offline'}, 0])
  assert.deepEqual(await asked(() => {}), [coordinator, 1])
})

test('A coordinator that gives no answer counts as a no', async () => {
  const answered = async may => {
    const it = world()
    it.state.may = may
    return (await running(it)).may()
  }
  const refused = {ok: false, state: 'blocked', code: 'not_found'}
  assert.deepEqual(await answered(() => undefined), refused)
  assert.deepEqual(
    await answered(() => {
      throw new Error('synthetic')
    }),
    refused
  )
  assert.deepEqual(await answered(() => ({})), refused)
})

test('A command that heard no once hears no from then on', async () => {
  const {it, may} = await running()
  const refused = {ok: false, state: 'stopped', code: 'ended'}
  it.state.may = () => refused
  assert.deepEqual(may(), refused)
  it.state.may = () => ({ok: true})
  assert.deepEqual(may(), refused)
})

test('A look passes the checks of a command, readiness among them, before it looks', async () => {
  const it = world()
  const elsewhere = {kind: 'machine', id: 'm-2', revision: null}
  assert.deepEqual(await it.executor.look(command({digest: undefined})), no('invalid_input'))
  assert.deepEqual(await it.executor.look(command({target: elsewhere})), no('not_found'))
  assert.deepEqual(await it.executor.look(command({needsApprover: true})), no('needs_person'))
  assert.deepEqual(await it.executor.look(command({deadline: start - skew - 1})), no('expired'))
  it.state.epoch = 2
  assert.deepEqual(await it.executor.look(command()), no('coordinator_offline'))
  it.state.epoch = 1
  it.state.ready = () => 'stale_revision'
  assert.deepEqual(await it.executor.look(command()), no('stale_revision'))
  assert.equal(it.state.performed.length, 0)
})

test('A look goes by the deadline and the epoch and does not ask the coordinator', async () => {
  const it = world()
  it.state.may = () => ({ok: false, state: 'stopped', code: 'ended'})
  const answers = []
  it.state.perform = async (_, {may}) => {
    answers.push(may())
    it.state.epoch = 2
    answers.push(may())
    return done()
  }
  await it.executor.look(command())
  assert.deepEqual(answers, [{ok: true}, {ok: false, state: 'unavailable', code: 'coordinator_offline'}])
  it.state.epoch = 1
  it.state.perform = async (_, {may}) => {
    await it.clock.advance(600_001 + skew)
    answers.push(may())
    return done()
  }
  await it.executor.look(command())
  assert.deepEqual(answers.at(-1), {ok: false, state: 'blocked', code: 'expired'})
  assert.equal(it.state.asked, 0)
})

test('A look stores nothing and looks again when it is repeated', async () => {
  const it = world()
  it.state.perform = async () => ({...done(), data: [{id: 'synthetic'}]})
  const one = await it.executor.look(command())
  const two = await it.executor.look(command())
  assert.deepEqual([one.ok, one.data], [true, [{id: 'synthetic'}]])
  assert.deepEqual(two, one)
  assert.equal(it.state.performed.length, 2)
  assert.equal(it.store.counts().appends, 0)
  assert.equal((await it.executor.lookup({operation: 'op_1'})).found, 'none')
})

test('A look that finds nothing answers not_found or the code of the effect', async () => {
  const it = world()
  it.state.perform = async () => ({outcome: 'failed', proof: null, data: []})
  assert.deepEqual(await it.executor.look(command()), no('not_found'))
  it.state.perform = async () => ({outcome: 'failed', code: 'stale_revision', proof: null, data: []})
  assert.deepEqual(await it.executor.look(command()), no('stale_revision'))
})

test('A launch delivered twice starts the provider once', async () => {
  const it = world()
  const replies = await Promise.all([it.executor.launch(launching()), it.executor.launch(launching())])
  assert.deepEqual(replies, [
    {ok: true, state: 'started'},
    {ok: true, state: 'known'}
  ])
  assert.equal(it.state.runs.length, 1)
})

test('A launch delivered again after a restart of the machine starts nothing', async () => {
  const {it} = await launched()
  assert.deepEqual(await it.restart().launch(launching()), {ok: true, state: 'known'})
  assert.equal(it.state.runs.length, 1)
})

test('A launch passes the same machine, coordinator, deadline and approver checks as a command', async () => {
  const it = world()
  const send = x => it.executor.launch(launching(x))
  assert.deepEqual(await send({machine: 'm-2'}), no('not_found'))
  assert.deepEqual(await send({deadline: start - skew - 1}), no('expired'))
  assert.deepEqual(await send({needsApprover: true}), no('needs_person'))
  it.state.epoch = 2
  assert.deepEqual(await send(), no('coordinator_offline'))
  assert.equal(it.state.runs.length, 0)
})

test('A launch that lacks a bound value is refused with invalid_input', async () => {
  const it = world()
  const whole = order()
  for (const x of [{goal: undefined}, {model: null}, {budget: {...whole.budget, hold: undefined}}, {resultTo: {}}])
    assert.deepEqual(await it.executor.launch(launching(x)), no('invalid_input'))
  assert.equal(it.state.runs.length, 0)
  assert.equal(it.store.counts().appends, 0)
})

// A launch that one fact of this machine refuses: nothing starts and nothing is reserved.
async function launchRefused(turn, code, x) {
  const it = world()
  Object.assign(it.state, turn)
  assert.deepEqual(await it.executor.launch(launching(x)), no(code))
  assert.equal(it.state.runs.length, 0)
  assert.equal((await it.executor.lookup({operation: op})).found, 'none')
}

test('A launch without consent on this machine is refused with target_not_granted', () =>
  launchRefused({consented: false}, 'target_not_granted'))

test('A launch of a provider that is not installed is refused with unsupported', () =>
  launchRefused({installed: false}, 'unsupported'))

test('A launch with another route revision is refused with stale_revision', () =>
  launchRefused({revision: 2}, 'stale_revision'))

test('A launch in a mode that the model does not offer is refused with unsupported', () =>
  launchRefused({}, 'unsupported', {mode: 'plan'}))

test('The capability reaches the provider and stands in no store and no reply', async () => {
  const it = world()
  const capability = 'synthetic-capability-value'
  const first = await it.executor.launch({launch: order(), capability})
  const run = it.state.runs[0]
  assert.equal(run.capability, capability)
  await run.emit(report())
  const replies = [
    first,
    await it.executor.launch({launch: order(), capability}),
    await it.executor.poll({operation: op, after: 0}),
    await it.executor.lookup({operation: op})
  ]
  assert.ok(!JSON.stringify(replies).includes(capability))
  assert.ok(!it.store.bytes().toString().includes(capability))
})

test('Events are numbered from one and can be read again from any number', async () => {
  const {it, run} = await launched()
  for (const text of ['one', 'two', 'three']) await run.emit({type: 'progress', text})
  const read = async after => (await events(it, after)).map(one => [one.seq, one.text])
  const all = [
    [1, 'one'],
    [2, 'two'],
    [3, 'three']
  ]
  assert.deepEqual(await read(0), all)
  assert.deepEqual(await read(2), all.slice(2))
  assert.deepEqual(await read(1), all.slice(1))
  assert.deepEqual(await read(0), all)
})

test('A usage figure that the provider left out stands in no event and in no lookup', async () => {
  const {it, run} = await launched()
  await run.emit(usage())
  await run.emit(report())
  const [event] = await events(it)
  const {value} = await it.executor.lookup({operation: op})
  assert.deepEqual(value.usage, {input: 5, output: 3, cached: 0, source: 'provider'})
  for (const figures of [event, value.usage]) {
    assert.equal(Object.hasOwn(figures, 'cacheWrite'), false)
    assert.equal(Object.hasOwn(figures, 'cost'), false)
  }
})

test('A held poll is answered at the first new event', async () => {
  const {it, run} = await launched()
  const poll = await watch(it, it.executor.poll({operation: op, after: 0, wait: 25_000}))
  assert.equal(poll.settled, false)
  await run.emit({type: 'progress', text: 'one'})
  await it.clock.advance(0)
  assert.equal(poll.settled, true)
  assert.deepEqual(
    poll.value.events.map(one => one.text),
    ['one']
  )
  assert.equal(it.clock.now(), start)
})

test('A held poll is answered when its wait is over, at most after 25 seconds', async () => {
  const {it} = await launched()
  const short = await watch(it, it.executor.poll({operation: op, after: 0, wait: 1000}))
  const long = await watch(it, it.executor.poll({operation: op, after: 0, wait: 60_000}))
  await it.clock.advance(999)
  assert.equal(short.settled, false)
  await it.clock.advance(1)
  assert.deepEqual(short.value, {ok: true, state: 'running', events: []})
  await it.clock.advance(23_999)
  assert.equal(long.settled, false)
  await it.clock.advance(1)
  assert.deepEqual(long.value, {ok: true, state: 'running', events: []})
})

test('A held poll is answered when the launch is told to stop', async () => {
  const {it} = await launched()
  const poll = await watch(it, it.executor.poll({operation: op, after: 0, wait: 25_000}))
  await it.executor.stop({operation: op})
  await it.clock.advance(0)
  assert.deepEqual(poll.value, {ok: true, state: 'stopping', events: []})
  assert.equal(it.clock.now(), start)
})

test('A held poll holds up no other call', async () => {
  const {it} = await launched()
  const poll = await watch(it, it.executor.poll({operation: op, after: 0, wait: 25_000}))
  assert.equal((await it.executor.do(command())).ok, true)
  assert.equal((await it.executor.lookup({operation: op})).found, 'running')
  assert.equal((await it.executor.poll({operation: op, after: 0})).state, 'running')
  assert.equal(poll.settled, false)
  assert.equal(it.clock.now(), start)
})

test('A poll for an unknown operation is refused with not_found and starts nothing', async () => {
  const it = world()
  assert.deepEqual(await it.executor.poll({operation: 'op_none', after: 0, wait: 25_000}), no('not_found'))
  assert.equal(it.state.runs.length, 0)
  assert.equal(it.store.counts().appends, 0)
})

test('An event that could not be stored is stored later and in its order', async () => {
  const {it, run} = await launched()
  it.store.fault({when: 'before'})
  await run.emit({type: 'progress', text: 'first-text'})
  assert.ok(!it.store.bytes().toString().includes('first-text'))
  await run.emit({type: 'progress', text: 'second-text'})
  assert.deepEqual(
    (await events(it)).map(one => [one.seq, one.text]),
    [
      [1, 'first-text'],
      [2, 'second-text']
    ]
  )
  assert.ok(it.store.bytes().toString().includes('first-text'))
})

test('A held poll is answered with the event whose first append the store refused, with no wait', async () => {
  const {it, run} = await launched()
  const poll = await watch(it, it.executor.poll({operation: op, after: 0, wait: 25_000}))
  it.store.fault({when: 'before'})
  await run.emit({type: 'progress', text: 'kept'})
  await it.clock.advance(0)
  assert.equal(poll.settled, true)
  assert.deepEqual(
    poll.value.events.map(one => [one.seq, one.text]),
    [[1, 'kept']]
  )
  assert.equal(it.clock.now(), start)
})

test('The simulated provider answers revision and modes for the route of provider and model, and for the first route where the launch names no model', async () => {
  const clock = scripted({at: start})
  const route = (model, revision, permissions) => ({
    provider: 'synthetic',
    model,
    revision,
    permissions,
    holds: ['machine-run'],
    allowed: 'yes',
    found: 'yes'
  })
  const fleet = machines([{id: 'm-1', providers: [route('model-a', 1, ['default']), route('model-b', 2, ['free'])]}], {
    clock
  })
  let n = 0
  const send = x =>
    fleet.link.send('m-1', {op: 'launch', body: launching({operation: 'op_model_' + ++n, epoch: 1, ...x})})
  const started = {ok: true, state: 'started'}
  assert.deepEqual(await send({model: 'model-a', routeRevision: 1, mode: 'default'}), started)
  assert.deepEqual(await send({model: 'model-b', routeRevision: 2, mode: 'free'}), started)
  assert.deepEqual(await send({model: 'model-b', routeRevision: 1, mode: 'free'}), no('stale_revision'))
  assert.deepEqual(await send({model: 'model-b', routeRevision: 2, mode: 'default'}), no('unsupported'))
  assert.deepEqual(await send({model: 'model-c', routeRevision: 1, mode: 'default'}), no('stale_revision'))
  assert.deepEqual(await send({model: 'undisclosed', routeRevision: 1, mode: 'default'}), started)
  assert.equal(fleet.launches.length, 3)
})

test('A malformed event is dropped and does not disturb the provider', async () => {
  const {it, run} = await launched()
  // emit neither throws nor rejects.
  await run.emit(null)
  await run.emit(undefined)
  await run.emit({type: 'no-such-type', text: 'x'})
  await run.emit({type: 'progress', text: () => {}})
  await run.emit({type: 'progress', text: 'good'})
  assert.deepEqual(
    (await events(it)).map(one => [one.seq, one.text]),
    [[1, 'good']]
  )
  assert.equal(run.stops, 0)
  assert.equal(run.signal.aborted, false)
})

const approve = {operation: op, prompt: 'p1', decision: 'approve', choice: null, expired: false}

test('An answer to a prompt reaches the provider once however often it is sent', async () => {
  const {it, run} = await launched()
  await run.emit(prompt)
  const replies = await Promise.all([it.executor.answer(approve), it.executor.answer(approve)])
  replies.push(await it.executor.answer(approve))
  assert.deepEqual(
    replies.map(reply => reply.repeated),
    [false, true, true]
  )
  assert.deepEqual(run.answers, [approve])
})

test('Another answer to an answered prompt is refused with card_changed', async () => {
  const {it, run} = await launched()
  await run.emit(prompt)
  await it.executor.answer(approve)
  assert.deepEqual(await it.executor.answer({...approve, decision: 'decline'}), no('card_changed'))
  assert.deepEqual(run.answers, [approve])
})

test('A prompt gets no answer from the machine itself when nobody polls any more', async () => {
  const {it, run} = await launched()
  await run.emit(prompt)
  await it.clock.advance(2 * order().lostContactMs)
  assert.deepEqual(run.answers, [])
  assert.equal((await it.executor.poll({operation: op, after: 0})).state, 'running')
})

test('A stopped launch stays stopping until the provider confirms it', async () => {
  const {it, run} = await launched()
  assert.deepEqual(await it.executor.stop({operation: op}), {ok: true, state: 'stopping'})
  await it.clock.advance(100_000)
  assert.equal((await it.executor.poll({operation: op, after: 0})).state, 'stopping')
  await run.emit({type: 'stopped'})
  assert.equal((await it.executor.poll({operation: op, after: 0})).state, 'ended')
  assert.deepEqual(await it.executor.stop({operation: op}), {ok: true, state: 'ended'})
})

test('A repeated stop reaches the provider once', async () => {
  const {it, run} = await launched()
  const one = await it.executor.stop({operation: op})
  const appends = it.store.counts().appends
  assert.deepEqual(await it.executor.stop({operation: op}), one)
  assert.equal(run.stops, 1)
  assert.equal(it.store.counts().appends, appends)
})

test('A stop of an unknown launch answers none, and of one that has ended answers ended', async () => {
  const {it, run} = await launched()
  assert.deepEqual(await it.executor.stop({operation: 'op_none'}), {ok: true, state: 'none'})
  await run.emit(report())
  assert.deepEqual(await it.executor.stop({operation: op}), {ok: true, state: 'ended'})
  assert.equal(run.stops, 0)
})

test('A provider past its deadline is told to stop', async () => {
  const {it, run} = await launched()
  await it.clock.advance(600_000 + skew)
  assert.equal(run.stops, 0)
  await it.clock.advance(1)
  await it.executor.lookup({operation: op})
  assert.equal(run.stops, 1)
})

test('A withdrawn command is refused when it arrives late', async () => {
  const it = world()
  assert.deepEqual(await it.executor.withdraw({operation: 'op_1'}), {ok: true, state: 'withdrawn'})
  assert.deepEqual(await it.executor.do(command()), no('expired'))
  assert.deepEqual(await it.restart().do(command()), no('expired'))
  assert.equal(it.state.performed.length, 0)
})

test('A command that was reserved can no longer be withdrawn', async () => {
  const {it, reply, end} = await running()
  assert.deepEqual(await it.executor.withdraw({operation: 'op_1'}), {ok: true, state: 'too-late'})
  end()
  await reply
  assert.deepEqual(await it.executor.withdraw({operation: 'op_1'}), {ok: true, state: 'too-late'})
})

test('A lookup answers none only for what was never reserved or was withdrawn', async () => {
  const it = world()
  const found = async operation => (await it.executor.lookup({operation})).found
  assert.equal(await found('op_1'), 'none')
  await it.executor.withdraw({operation: 'op_2'})
  assert.equal(await found('op_2'), 'none')
  it.state.perform = async () => {
    throw new Error('synthetic')
  }
  await it.executor.do(command())
  assert.equal(await found('op_1'), 'reserved')
})

test('A lookup tells a running operation, one that was cut off and a finished one apart', async () => {
  const {it, reply, end} = await running()
  const found = async operation => (await it.executor.lookup({operation})).found
  assert.equal(await found('op_1'), 'running')
  end()
  const {receipt} = await reply
  assert.deepEqual(await it.executor.lookup({operation: 'op_1'}), {ok: true, found: 'receipt', value: receipt})
  await launched(it)
  assert.equal(await found(op), 'running')
  it.restart()
  assert.equal(await found(op), 'reserved')
  const other = await launched(world())
  await other.run.emit(report())
  assert.equal((await other.it.executor.lookup({operation: op})).found, 'report')
})

test('A lookup returns the kept report with its files and last usage', async () => {
  const {it, run} = await launched()
  const files = [{name: 'synthetic.txt', bytes: 3, sha: 's'}]
  const cost = {currency: 'USD', amount: 7}
  await run.emit(usage())
  await run.emit(usage({input: 9, cacheWrite: 2, cost}))
  await it.clock.advance(500)
  await run.emit(report({files}))
  assert.deepEqual(await it.restart().lookup({operation: op}), {
    ok: true,
    found: 'report',
    value: {
      text: 'synthetic report',
      outcome: 'reported',
      files,
      usage: {input: 9, output: 3, cached: 0, source: 'provider', cacheWrite: 2, cost},
      at: start + 500
    }
  })
})

test('The output is kept until it is acknowledged', async () => {
  const {it, run} = await launched()
  await run.emit({type: 'progress', text: 'kept-text'})
  await run.emit(report())
  await it.clock.advance(24 * 3_600_000)
  assert.equal((await events(it)).length, 2)
  assert.equal((await it.executor.lookup({operation: op})).found, 'report')
  assert.deepEqual(await it.executor.acknowledge({operation: op}), {ok: true})
  assert.deepEqual(await events(it), [])
  assert.equal((await it.executor.lookup({operation: op})).value, null)
})

test('An acknowledgement of a launch that still runs drops nothing', async () => {
  const {it, run} = await launched()
  await run.emit({type: 'progress', text: 'one'})
  assert.deepEqual(await it.executor.acknowledge({operation: op}), {ok: true})
  assert.equal((await events(it)).length, 1)
  await run.emit(report())
  assert.equal((await events(it)).length, 2)
})

test('A launch whose output was dropped is still known and is not started again', async () => {
  const {it, run} = await launched()
  await run.emit(report())
  await it.executor.acknowledge({operation: op})
  const again = it.restart()
  assert.deepEqual(await again.lookup({operation: op}), {ok: true, found: 'reserved', value: null})
  assert.deepEqual(await again.launch(launching()), {ok: true, state: 'known'})
  assert.equal(it.state.runs.length, 1)
})

test('While the machine cannot read its store it gives no answer', async () => {
  const inner = createStore({clock: scripted({at: start})})
  let unreadable = false
  const store = {
    ...inner,
    open() {
      if (unreadable) throw new Error('unreadable')
      return inner.open()
    }
  }
  const it = world({store})
  await it.executor.do(command())
  unreadable = true
  store.fault({when: 'before'})
  await assert.rejects(it.executor.do(command({operation: 'op_2'})))
  await assert.rejects(it.executor.lookup({operation: 'op_1'}))
  await assert.rejects(it.executor.lookup({operation: 'op_none'}))
  unreadable = false
  assert.equal((await it.executor.lookup({operation: 'op_1'})).found, 'receipt')
})

test('A message with an unknown operation name is refused with unsupported', async () => {
  const it = world()
  for (const name of ['erase', 'toString'])
    assert.deepEqual(await it.executor.receive({id: 'msg_1', op: name, body: command()}), no('unsupported'))
  assert.equal(it.state.performed.length, 0)
})
