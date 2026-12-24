// The work of a second machine (Contract 5.24, 5): both ends of hub/machine-far.js over a scripted clock. The pair
// joins them by a way that copies as JSON, takes its time and can be made to fail. The executor and the guard of
// the far end are the shipped ones, over a scripted store.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {limits} from '../../hub/engine-contract.js'
import {createExecutor} from '../../hub/engine-executor.js'
import {fencedLink, guard} from '../../hub/engine-fence.js'
import {canonical, sha} from '../../hub/engine-identity.js'
import {createFar, createFarEnd} from '../../hub/machine-far.js'
import {clock as scripted} from '../support/clock.js'
import * as make from '../support/journal-entries.js'
import {createStore} from '../support/store.js'

const start = 1_000_000
const second = 'm-2'
const third = 'm-3'

const yes = {ok: true}
const offline = {ok: false, state: 'blocked', code: 'coordinator_offline'}
const unknown = {ok: false, state: 'blocked', code: 'not_found'}
const revoked = {ok: false, state: 'blocked', code: 'target_not_granted'}

const copy = value => JSON.parse(JSON.stringify(value))
const bytesOf = part => Buffer.from(part.data, 'base64')
const done = (data = []) => ({outcome: 'done', proof: 'read_back', revision: 2, evidence: null, data})
const stopped = () => ({outcome: 'stopped', proof: 'accepted_by_os', revision: null, evidence: null, data: []})

const command = x => ({
  v: 1,
  operation: 'op_1',
  run: 'run_1',
  step: 0,
  action: 'browser.act',
  version: 1,
  target: {kind: 'machine', id: second, revision: null},
  digest: 'd1',
  input: {line: 'synthetic'},
  requester: {kind: 'coordinator', id: 'm-1'},
  actor: {kind: 'coordinator', id: 'm-1'},
  workspace: 'ws-1',
  base: null,
  policy: make.admission(),
  epoch: 1,
  deadline: start + 600_000,
  receiptId: 'rcpt_1',
  attempt: 1,
  needsApprover: false,
  approver: null,
  ...x
})

const launch = x =>
  make.launch({
    operation: 'op_launch',
    machine: second,
    target: {kind: 'machine', id: second, revision: null},
    deadline: start + 600_000,
    ...x
  })

let sent = 0
const message = (op, body) => ({id: 'msg_' + ++sent, op, body})
const workcall = x => ({op: 'engineWork', epoch: 1, replies: [], asks: [], more: false, got: null, ...x})
const workanswer = x => ({epoch: 1, messages: [], words: {}, more: false, got: null, ...x})
// What got says of a part that was taken.
const named = part => ({id: part.id, n: part.n})
// The parts of a value, as either side cuts them.
function partsOf(id, value) {
  const bytes = Buffer.from(canonical(value))
  const of = Math.ceil(bytes.length / 11_000)
  return Array.from({length: of}, (_, i) => ({
    id,
    n: i + 1,
    of,
    sha: sha(bytes),
    data: bytes.subarray(i * 11_000, (i + 1) * 11_000).toString('base64')
  }))
}

// The link as the host makes it: every message gets its epoch.
const hostLink = far =>
  fencedLink({link: far.link, epoch: () => 1, statement: () => null, privateKey: null, fence: false})

// The coordinator's side alone. The test makes the calls of the far machines by hand.
function coordinator() {
  const clock = scripted({at: start})
  const says = new Map()
  const far = createFar({clock, may: operation => says.get(operation), machines: () => [second, third]})
  return {
    clock,
    says,
    far,
    link: hostLink(far),
    // One call of a machine. answer stays null while the coordinator holds it.
    call(machine, x) {
      const call = {answer: null}
      far.work(machine, workcall(x)).then(answer => {
        call.answer = answer
      })
      return call
    },
    // A send whose end is seen without waiting: 'waiting', the reply, or the message of its error.
    send(machine, body) {
      const sending = {end: 'waiting'}
      this.link.send(machine, body).then(
        reply => {
          sending.end = reply
        },
        error => {
          sending.end = error.message
        }
      )
      return sending
    }
  }
}

// The far side alone. answer(WORKCALL) gives what the coordinator says to a call: an answer, a throw, or nothing,
// which is a call that never comes back. The clock of this machine is its own.
function farEnd({answer, skew = 0}) {
  const base = scripted({at: start})
  const clock = base.skew(skew)
  const calls = []
  const received = []
  const end = createFarEnd({
    async call(call) {
      calls.push(copy(call))
      const said = await answer(call, calls.length)
      return said ?? new Promise(() => {})
    },
    async receive(message) {
      received.push(message)
      return {ok: true}
    },
    epoch: () => 1,
    clock
  })
  return {base, clock, calls, received, end}
}

// Both ends and the way between them, with the first call of the machine waiting. way is the time there and back,
// in ms.
async function pair({way = 0} = {}) {
  const clock = scripted({at: start})
  const says = new Map()
  const far = createFar({clock, may: operation => says.get(operation), machines: () => [second]})
  const it = {
    clock,
    says,
    far,
    link: hostLink(far),
    // The ops that reached the far machine, the parts that carried them, and what the machine did.
    ops: [],
    parts: [],
    performed: [],
    inputs: [],
    starts: [],
    stops: 0,
    answers: [],
    emit: null,
    perform: async (_command, {may}) => {
      if (!may().ok) return stopped()
      it.inputs.push('one')
      return done()
    }
  }
  let held = null
  const provider = {
    consented: () => true,
    installed: () => ({ok: true, reason: null}),
    revision: () => 1,
    modes: () => ['default'],
    start(order, {emit}) {
      it.starts.push(order)
      it.emit = emit
      return {
        stop() {
          it.stops++
          emit({type: 'stopped'})
        },
        answer: said => void it.answers.push(said)
      }
    }
  }
  const executor = createExecutor({
    machine: second,
    store: createStore({clock}),
    clock,
    limits,
    provider,
    // open before perform: the first input waits for the first word.
    async perform(order, tools) {
      await end.open(order.operation)
      try {
        it.performed.push(order.operation)
        return await it.perform(order, tools)
      } finally {
        end.closed(order.operation)
      }
    },
    authority: {epoch: () => fence.epoch(), may: order => end.may(order)}
  })
  const fence = guard({
    machine: second,
    workspace: 'ws-1',
    fence: false,
    root: null,
    load: () => held,
    save(value) {
      held = value
    },
    executor
  })
  const end = createFarEnd({
    async call(call, signal) {
      if (way) await clock.sleep(way / 2)
      const answer = copy(await far.work(second, copy(call), signal))
      if (way) await clock.sleep(way / 2)
      it.parts.push(...answer.messages)
      return answer
    },
    receive(order) {
      it.ops.push(order.op)
      return fence.receive(order, {authenticated: true})
    },
    epoch: () => fence.epoch(),
    clock
  })
  it.end = end
  end.start()
  await clock.advance(way)
  return it
}

test('with the real createExecutor and guard at the far end and the simulated clock: do, launch, stop, answer and look come once each and each reply goes back', async () => {
  const p = await pair()
  p.says.set('op_do', yes)

  const did = await p.link.send(second, message('do', command({operation: 'op_do'})))
  assert.equal(did.ok, true)
  assert.equal(did.receipt.outcome, 'done')
  assert.equal(did.receipt.executor.machine, second)
  assert.deepEqual(p.inputs, ['one'])

  const started = await p.link.send(second, message('launch', {launch: launch(), capability: null}))
  assert.deepEqual(started, {ok: true, state: 'started'})

  await p.emit({
    type: 'prompt',
    prompt: 'pr_1',
    text: 'Go on?',
    choices: [{id: 'a', label: 'A'}],
    expires: start + 60_000
  })
  const choice = {operation: 'op_launch', prompt: 'pr_1', decision: 'approve', choice: null, expired: false}
  assert.deepEqual(await p.link.send(second, message('answer', choice)), {ok: true, repeated: false})

  assert.deepEqual(await p.link.send(second, message('stop', {operation: 'op_launch'})), {ok: true, state: 'stopping'})

  p.perform = async () => done([{id: 'row-1'}])
  const looked = await p.link.send(second, message('look', command({operation: 'op_look', receiptId: 'rcpt_2'})))
  assert.equal(looked.ok, true)
  assert.deepEqual(looked.data, [{id: 'row-1'}])

  assert.deepEqual(p.ops, ['do', 'launch', 'answer', 'stop', 'look'])
  assert.deepEqual(p.performed, ['op_do', 'op_look'])
  assert.equal(p.starts.length, 1)
  assert.equal(p.stops, 1)
  assert.deepEqual(p.answers, [choice])
})

test('a goal of 60,000 characters comes whole in parts. A lost, doubled or changed part gives no reply and no act', async () => {
  const goal = 'synthetic goal '.repeat(4000)
  const p = await pair()
  const started = await p.link.send(second, message('launch', {launch: launch({goal}), capability: null}))
  assert.deepEqual(started, {ok: true, state: 'started'})
  assert.equal(p.starts[0].goal, goal)

  const parts = p.parts
  assert.equal(parts.length, 6)
  assert.deepEqual(
    parts.map(part => part.n),
    [1, 2, 3, 4, 5, 6]
  )
  assert.ok(parts.every(part => part.of === 6 && part.sha === parts[0].sha && bytesOf(part).length <= 11_000))

  // The same parts, handed to a far end one for each call, in the order given.
  async function carried(order) {
    const f = farEnd({answer: (_call, nth) => order[nth - 1] && workanswer({messages: [order[nth - 1]]})})
    f.end.start()
    await f.base.advance(0)
    return {acts: f.received.length, replies: f.calls.filter(call => call.replies.length).length}
  }
  const changed = {...parts[2], data: Buffer.alloc(bytesOf(parts[2]).length, 'x').toString('base64')}
  assert.deepEqual(await carried(parts), {acts: 1, replies: 1})
  assert.deepEqual(await carried(parts.toSpliced(2, 1)), {acts: 0, replies: 0})
  assert.deepEqual(await carried(parts.toSpliced(3, 0, parts[1])), {acts: 0, replies: 0})
  assert.deepEqual(await carried(parts.toSpliced(2, 1, changed)), {acts: 0, replies: 0})

  // A reply whose part was changed on its way back is no reply.
  const c = coordinator()
  const waiting = c.call(second)
  const sending = c.send(second, message('stop', {operation: 'op_launch'}))
  await c.clock.advance(0)
  const [part] = waiting.answer.messages
  const reply = {...part, data: Buffer.from('{"ok":false}').toString('base64')}
  c.call(second, {replies: [reply]})
  await c.clock.advance(0)
  assert.equal(sending.end, 'no_reply')
})

test('the word: yes for 5,000 ms from the moment the call was sent, and no at 5,001. Silence, an old epoch, a call that throws and an operation that was not asked for: no', async () => {
  const order = command()
  // What the coordinator says to the first call that asks for the operation. Every other call stays out.
  const asking = (said, skew) =>
    farEnd({skew, answer: (call, nth) => (call.asks.includes('op_1') && nth === 1 ? said() : null)})

  // The answer takes 3,000 ms. The word counts from the sending, on this machine's own clock.
  const f = asking(async () => {
    await f.base.sleep(3000)
    return workanswer({words: {op_1: yes, op_9: yes}})
  }, 3_600_000)
  f.end.open('op_1')
  f.end.start()
  await f.base.advance(2999)
  assert.deepEqual(f.end.may(order), offline)
  await f.base.advance(1)
  assert.deepEqual(f.end.may(order), yes)
  assert.deepEqual(f.end.may(command({operation: 'op_9'})), offline)
  await f.base.advance(2000)
  assert.deepEqual(f.end.may(order), yes)
  await f.base.advance(1)
  assert.deepEqual(f.end.may(order), offline)

  const silent = asking(() => null)
  silent.end.open('op_1')
  silent.end.start()
  await silent.base.advance(0)
  assert.equal(silent.calls.length, 1)
  assert.deepEqual(silent.end.may(order), offline)
  await silent.base.advance(5000)
  assert.deepEqual(silent.end.may(order), offline)

  const old = asking(() => workanswer({words: {op_1: yes}}))
  old.end.open('op_1')
  old.end.start()
  await old.base.advance(0)
  assert.deepEqual(old.end.may(command({epoch: 2})), offline)
  assert.deepEqual(old.end.may(order), yes)

  const thrown = asking(() => {
    throw new Error('no_reply')
  })
  thrown.end.open('op_1')
  thrown.end.start()
  await thrown.base.advance(0)
  assert.equal(thrown.calls.length, 1)
  assert.deepEqual(thrown.end.may(order), offline)
})

test('a no that comes while a perform waits: the next input does not go out', async () => {
  const p = await pair()
  p.says.set('op_1', yes)
  let refusal = null
  p.perform = async (_order, {may}) => {
    for (const input of ['one', 'two', 'three']) {
      const word = may()
      if (!word.ok) {
        refusal = word
        return stopped()
      }
      p.inputs.push(input)
      await p.clock.sleep(3000)
    }
    return done()
  }
  const sending = p.link.send(second, message('do', command()))
  await p.clock.advance(1000)
  assert.deepEqual(p.inputs, ['one'])
  p.says.set('op_1', revoked)
  await p.clock.advance(2000)
  const reply = await sending
  assert.deepEqual(p.inputs, ['one'])
  assert.deepEqual(refusal, revoked)
  assert.equal(reply.receipt.outcome, 'stopped')
})

test('no call waiting for 35 s: no_reply. A message that was sent then is not given to a later call', async () => {
  const c = coordinator()
  const stop = () => message('stop', {operation: 'op_1'})
  // A machine that never called.
  await assert.rejects(c.link.send(second, stop()), /^Error: no_reply$/)

  const first = c.call(second)
  await c.clock.advance(25_000)
  assert.deepEqual(first.answer.messages, [])

  // Ten seconds after that call a message is sent. It waits for the next call, which does not come.
  await c.clock.advance(10_000)
  const sending = c.send(second, stop())
  await c.clock.advance(24_999)
  assert.equal(sending.end, 'waiting')
  await c.clock.advance(1)
  assert.equal(sending.end, 'no_reply')
  await assert.rejects(c.link.send(second, stop()), /^Error: no_reply$/)

  const later = c.call(second)
  await c.clock.advance(25_000)
  assert.deepEqual(later.answer, workanswer())
})

test('two machines never see a message or a word of each other. The ID is that of the pairing and never that of the body', async () => {
  const c = coordinator()
  c.says.set('op_a', yes)
  const mine = c.call(second)
  const other = c.call(third)
  // The body names the third machine. The message goes to the pairing it was sent to.
  const order = command({operation: 'op_a', target: {kind: 'machine', id: third, revision: null}})
  c.send(second, message('do', order))
  await c.clock.advance(0)
  assert.equal(mine.answer.messages.length, 1)
  assert.equal(JSON.parse(bytesOf(mine.answer.messages[0]).toString()).body.operation, 'op_a')
  assert.equal(other.answer, null)

  const asked = c.call(second, {asks: ['op_a']})
  const pried = c.call(third, {asks: ['op_a']})
  await c.clock.advance(0)
  assert.deepEqual(asked.answer.words, {op_a: yes})
  assert.deepEqual(pried.answer, workanswer({words: {op_a: unknown}}))
  assert.deepEqual(other.answer, workanswer())
})

test('hold: 1 s with an open operation, 25 s without, and at once for a message or a changed word', async () => {
  const c = coordinator()
  c.says.set('op_1', yes)
  const asks = ['op_1']

  let call = c.call(second)
  await c.clock.advance(24_999)
  assert.equal(call.answer, null)
  await c.clock.advance(1)
  // No message was sent yet, so the coordinator has no epoch to name.
  assert.deepEqual(call.answer, workanswer({epoch: 0}))

  // A message for a call that waits.
  call = c.call(second)
  c.send(second, message('do', command()))
  await c.clock.advance(0)
  assert.equal(call.answer.messages.length, 1)

  // The first word of an operation is a changed one.
  call = c.call(second, {asks, got: named(call.answer.messages[0])})
  await c.clock.advance(0)
  assert.deepEqual(call.answer, workanswer({words: {op_1: yes}}))

  call = c.call(second, {asks})
  await c.clock.advance(999)
  assert.equal(call.answer, null)
  await c.clock.advance(1)
  assert.deepEqual(call.answer, workanswer({words: {op_1: yes}}))

  c.says.set('op_1', revoked)
  call = c.call(second, {asks})
  await c.clock.advance(0)
  assert.deepEqual(call.answer, workanswer({words: {op_1: revoked}}))

  call = c.call(second, {asks})
  await c.clock.advance(500)
  assert.equal(call.answer, null)
  c.send(second, message('stop', {operation: 'op_1'}))
  await c.clock.advance(0)
  assert.equal(call.answer.messages.length, 1)
  assert.deepEqual(call.answer.words, {op_1: revoked})
})

test('a slow way: with 1.2 s for the way there and back may stays yes for 60 s of the simulated clock, and with 1.6 s it says no', async () => {
  // A task that hands over an input every 100 ms for 60 s, and asks before each.
  async function task(way) {
    const p = await pair({way})
    p.says.set('op_1', yes)
    p.perform = async (_order, {may}) => {
      const until = p.clock.now() + 60_000
      while (p.clock.now() < until) {
        if (!may().ok) return stopped()
        p.inputs.push(p.clock.now())
        await p.clock.sleep(100)
      }
      return done()
    }
    const sending = p.link.send(second, message('do', command()))
    await p.clock.advance(70_000)
    return {outcome: (await sending).receipt.outcome, inputs: p.inputs.length}
  }
  assert.deepEqual(await task(1200), {outcome: 'done', inputs: 600})
  assert.equal((await task(1600)).outcome, 'stopped')
})

test('a call that fails loses no part: the part goes again until got names it, and a part that is taken twice counts once', async () => {
  // The coordinator's side. The answer that carries the message is lost on its way.
  const c = coordinator()
  const first = c.call(second)
  const sending = c.send(second, message('stop', {operation: 'op_1'}))
  await c.clock.advance(0)
  const [part] = first.answer.messages
  assert.equal(first.answer.got, null)
  const again = c.call(second)
  await c.clock.advance(0)
  assert.deepEqual(again.answer.messages, [part])

  // The reply has two parts. The call with the first comes twice, since its answer was lost too.
  const reply = {ok: true, state: 'stopping', text: 'synthetic '.repeat(1500)}
  const [one, two] = partsOf(part.id, reply)
  for (const _ of [1, 2]) {
    const call = c.call(second, {got: named(part), replies: [one], more: true})
    await c.clock.advance(0)
    assert.deepEqual(call.answer, workanswer({got: named(one)}))
  }
  const last = c.call(second, {got: named(part), replies: [two]})
  await c.clock.advance(0)
  assert.deepEqual(sending.end, reply)
  assert.deepEqual(last.answer.got, named(two))

  // The far side. The coordinator gives the message twice, the first call with the reply fails, and the answer
  // to the second names nothing.
  const [order] = partsOf('part_9', message('stop', {operation: 'op_1'}))
  let gave = 0
  let carried = 0
  const f = farEnd({
    answer(call) {
      if (gave < 2) {
        gave++
        return workanswer({messages: [order]})
      }
      if (!call.replies.length) return null
      carried++
      if (carried === 1) throw new Error('no_reply')
      return workanswer({got: carried === 2 ? null : named(call.replies[0])})
    }
  })
  f.end.start()
  await f.base.advance(1000)
  assert.equal(f.received.length, 1)
  assert.deepEqual(f.calls[0].got, null)
  assert.deepEqual(f.calls.at(-1).got, named(order))
  assert.equal(carried, 3)
  const replies = f.calls.flatMap(call => call.replies)
  assert.ok(replies.every(sentPart => sentPart.id === 'part_9' && sentPart.n === 1))
  assert.deepEqual(f.calls.at(-1).replies, [])
})
