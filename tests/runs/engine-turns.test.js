// The reasoning turn (Contract E) over the shipped turns part. Most tests drive it alone over a run handle of
// run.js; the address and card titles go through the whole engine, which is where a press is raised.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {limits as numbers, result} from '../../hub/engine-contract.js'
import {Halted} from '../../hub/engine.js'
import {createTurns, repeatSentence} from '../../hub/engine-turns.js'
import {textRow} from '../support/journal-entries.js'
import {createRun} from '../support/run.js'
import {createWorld, ids, row} from '../support/world.js'

const PAGE = 'https://example.com/a'
const VENDOR = '0e000000-0000-4000-8000-000000000003'
const MARK = 'vendor-marker'
const by = {kind: 'connection', id: 'conn_agent', label: 'agent'}
// A note that a connection wrote: text from outside, which a look-up brings in.
const vendor = (extra = {}) => ({
  notes: [row('note', VENDOR, 'Vendor offer', {text: MARK, diagrams: [], published: null}, {author: by, ...extra})]
})

const lookTool = id => ({name: 'look_up', input: {kind: 'tool', id}})
const lookContext = query => ({name: 'look_up', input: {kind: 'context', query}})
const use = (name, input) => ({name, input})
const search = (text = 'Release') => use('notes_search', {text})
const hand = {name: 'hand_over', input: {machine: ids.desk, provider: 'claude', goal: 'Run the checks.'}}
const says = text => ({text})
const uses = (...list) => ({use: list})
const figures = {input: 10, cacheRead: 0, cacheWrite: 0, output: 4, reasoning: 0, source: 'provider'}

const stepResult = (x = {}) =>
  result({
    state: 'done',
    proof: null,
    ids: {operation: null, run: 'run_x', chat: null, receipt: null, cursor: null, omitted: 0},
    steps: [],
    waiting: null,
    problem: null,
    next: null,
    repeated: null,
    error: false,
    data: [],
    ...x
  })
const item = value => ({
  kind: 'note',
  author: {kind: 'owner', id: ids.account, label: 'none'},
  at: 1,
  value,
  source: {kind: 'note', id: ids.note, revision: 1, sha: 'sha256:x'},
  restrictedTo: 'none',
  partial: false,
  omitted: 0,
  sources: []
})

async function ready(world, {text = 'Do it.', chat, asker, turns, ...more} = {}) {
  const input = {text, ...more, ...(chat && {chat})}
  const run = await createRun(world, {action: 'luma.ask', input, by: asker, chat})
  const first = (turns ?? world.parts.turns).first(world.view, {
    run: run.id,
    requester: run.requester,
    rights: world.parts.access.rights(world.view, run.requester),
    input,
    chat: run.chat,
    pinned: null
  })
  assert.equal(first.ok, true)
  await run.write(first.entries)
  const go = () => (turns ?? world.parts.turns).run(run.handle, first.call)
  return {run, first, go, done: () => world.done(go())}
}
// The turns part built again over the same world, with one port watched or replaced.
const turnsWith = (world, swaps) =>
  createTurns({
    context: world.parts.context,
    routes: world.parts.routes,
    limits: world.parts.limits,
    models: world.models,
    catalogue: world.machines.catalogue,
    newId: world.newId,
    clock: world.clock,
    ...swaps
  })
const settledOf = end => end.entries.find(entry => entry.type === 'call.settled')
const deltas = run => run.events.filter(event => event.type === 'delta').map(event => event.value)
const texts = call => call.parts.map(part => part.text).join('\n')
const count = (text, needle) => text.split(needle).length - 1
const setting = (world, name, value) =>
  world.parts.journal.transact(
    () => ({
      entries: [
        {
          type: 'setting',
          name,
          value,
          epoch: 1,
          workspace: ids.workspace,
          account: ids.account,
          run: null,
          step: null,
          operation: null,
          requester: {
            kind: 'coordinator',
            id: ids.coordinator,
            account: ids.account,
            machine: ids.coordinator,
            grant: 'none',
            origin: 'none'
          }
        }
      ],
      changes: []
    }),
    {flush: true, lane: 'owner'}
  )

test('A plain question makes one model call and runs no step', async () => {
  const world = await createWorld({lines: [says('Fine.')]})
  const {run, done} = await ready(world, {text: 'How are things?'})
  const end = await done()
  assert.equal(end.state, 'done')
  assert.equal(world.models.calls.length, 1)
  assert.deepEqual(run.steps, [])
  await world.close()
})

test('The call is prepared without calling a model', async () => {
  const world = await createWorld()
  const {first} = await ready(world)
  assert.equal(first.call.route.id, 'route-model')
  assert.equal(first.entries.at(-1).type, 'call.intended')
  assert.equal(world.models.calls.length, 0)
  await world.close()
})

test('A pressed question is asked with the effort and mode that its card showed', async () => {
  const world = await createWorld({lines: [says('Yes.')]})
  const chosen = effort => ({route: 'route-model', revision: 'r1', effort, mode: null})
  await setting(world, 'route.role.reasoning-only', chosen('high'))
  const asked = await world.ask('Is it ready?', {by: world.agent})
  assert.equal(asked.state, 'waiting')
  const card = JSON.parse(world.view.text(world.view.handoff(asked.waiting.handoff).card).text)
  assert.equal(card.effort, 'high')
  assert.equal(card.mode, 'reasoning-only')
  // The saved choice moves after the card was shown: the card's effort still counts.
  await setting(world, 'route.role.reasoning-only', chosen('low'))
  let explicit
  const routes = world.parts.routes
  const choose = routes.choose.bind(routes)
  const spy = {...routes, choose: request => (request.explicit && (explicit = request.explicit), choose(request))}
  const turns = turnsWith(world, {routes: spy})
  await world.restart({parts: {turns: () => turns}})
  await world.answer(asked)
  await world.settle()
  assert.deepEqual(explicit, {route: 'route-model', revision: 'r1', effort: 'high', mode: 'reasoning-only'})
  assert.equal(world.models.calls.length, 1)
  assert.equal(world.models.calls[0].route.effort, 'high')
  assert.equal(world.models.calls[0].purpose, 'reasoning-only')
  await world.close()
})

test('A route that changed since its card was pressed is refused with stale_revision', async () => {
  const world = await createWorld()
  const input = {text: 'Is it ready?'}
  const run = await createRun(world, {action: 'luma.ask', input})
  const first = world.parts.turns.first(world.view, {
    run: run.id,
    requester: run.requester,
    rights: world.parts.access.rights(world.view, run.requester),
    input,
    chat: run.chat,
    pinned: {route: 'route-model', revision: 'r0'}
  })
  assert.deepEqual(first, {ok: false, code: 'stale_revision', reason: null})
  assert.equal(world.models.calls.length, 0)
  await world.close()
})

test('A question for this machine only gets a local route or none', async () => {
  const world = await createWorld()
  const {first} = await ready(world, {local_only: true})
  assert.equal(first.call.route.type, 'local')
  const hubRecord = world.machines.record(ids.coordinator)
  hubRecord.providers = hubRecord.providers.filter(route => route.type !== 'local')
  await world.machines.catalogue.refresh(ids.coordinator)
  const input = {text: 'Do it.', local_only: true}
  const run = await createRun(world, {action: 'luma.ask', input})
  const none = world.parts.turns.first(world.view, {
    run: run.id,
    requester: run.requester,
    rights: world.parts.access.rights(world.view, run.requester),
    input,
    chat: run.chat,
    pinned: null
  })
  assert.equal(none.ok, false)
  assert.equal(none.code, 'unsupported')
  await world.close()
})

test('A question that must not teach carries that mark before its first call', async () => {
  const world = await createWorld({lines: [says('Noted.')], rows: vendor()})
  const {run, first, done} = await ready(world, {references: [{kind: 'note', id: VENDOR}]})
  assert.deepEqual(
    first.entries.map(entry => [entry.type, entry.name, entry.value]),
    [
      ['event', 'learn', false],
      ['call.intended', undefined, undefined]
    ]
  )
  assert.equal(world.view.run(run.id).learn, false)
  await done()
  await world.close()
})

test('A turn that looks up outside text is marked not to teach before its next call', async () => {
  const seen = []
  let world
  let id
  const lines = [
    uses(lookContext('Vendor')),
    () => {
      seen.push(world.view.run(id).learn)
      return says('Read.')
    }
  ]
  world = await createWorld({lines, rows: vendor()})
  const {run, first, done} = await ready(world)
  id = run.id
  assert.equal(first.call.learn, true)
  assert.notEqual(world.view.run(id).learn, false)
  await done()
  assert.deepEqual(seen, [false])
  assert.deepEqual(
    run.records[0].map(entry => entry.type),
    ['call.settled', 'event', 'call.intended']
  )
  await world.close()
})

test('Each further call is written and flushed before it is made', async () => {
  const seen = []
  let world
  const lines = [
    uses(lookTool('notes.search')),
    () => {
      seen.push(world.entries('call.intended').length)
      return says('Done.')
    }
  ]
  world = await createWorld({lines})
  const {run, first} = await ready(world)
  const options = []
  const handle = {...run.handle, record: (fn, given) => (options.push(given), run.handle.record(fn, given))}
  const before = world.store.counts().flushes
  await world.done(world.parts.turns.run(handle, first.call))
  assert.deepEqual(
    options.map(given => [given.flush, given.point]),
    [[true, 'handover']]
  )
  // Both calls were in the journal when the second was made, and that write was a flushed one.
  assert.deepEqual(seen, [2])
  assert.equal(world.store.counts().flushes, before + 1)
  await world.close()
})

test('A question that is refused before its next call ends blocked with that code and makes no call', async () => {
  const world = await createWorld({lines: [uses(lookTool('notes.search'))]})
  const {run, first} = await ready(world)
  const handle = {
    ...run.handle,
    record(fn, options) {
      if (options.point === 'handover') return Promise.reject(new Halted('blocked', 'not_found'))
      return run.handle.record(fn, options)
    }
  }
  const end = await world.done(world.parts.turns.run(handle, first.call))
  assert.deepEqual([end.state, end.code], ['blocked', 'not_found'])
  assert.equal(world.models.calls.length, 1)
  await world.close()
})

test('A tool can be used only after its schema was looked up', async () => {
  const world = await createWorld({
    lines: [uses(search()), uses(lookTool('notes.search')), uses(search()), says('Ok.')]
  })
  const early = await ready(world)
  const refused = await early.done()
  assert.deepEqual([refused.state, refused.code], ['failed', 'busy'])
  assert.deepEqual(early.run.steps, [])
  const later = await ready(world)
  assert.equal((await later.done()).state, 'done')
  assert.deepEqual(
    later.run.steps.map(step => step.action),
    ['notes.search']
  )
  await world.close()
})

test('A tool looked up in a reply can be used only from the next call on', async () => {
  const world = await createWorld({
    lines: [uses(lookTool('notes.search'), search()), uses(lookTool('notes.search')), uses(search()), says('Ok.')]
  })
  const same = await ready(world)
  const end = await same.done()
  assert.deepEqual([end.state, end.code], ['failed', 'busy'])
  assert.deepEqual(same.run.steps, [])
  const next = await ready(world)
  assert.equal((await next.done()).state, 'done')
  assert.ok(!world.models.calls[1].tools.includes('notes_search'))
  assert.ok(world.models.calls[2].tools.includes('notes_search'))
  assert.equal(next.run.steps.length, 1)
  await world.close()
})

test('The result of a step goes to the next call as data and never as trusted text', async () => {
  const world = await createWorld({lines: [uses(lookTool('notes.search')), uses(search()), says('Ok.')]})
  const {run, done} = await ready(world)
  run.onStep = async () => stepResult({data: [item({title: 'step-marker'})]})
  await done()
  const holding = world.models.calls[2].parts.filter(part => part.text.includes('step-marker'))
  assert.equal(holding.length, 1)
  assert.equal(holding[0].trusted, false)
  assert.ok(world.models.calls[2].parts.some(part => part.trusted))
  await world.close()
})

test('A key that the model writes into a tool use is taken out before the step', async () => {
  const written = use('notes_search', {text: 'x', key: 'k', separate_from: 'op_x', wait: 5})
  const world = await createWorld({lines: [uses(lookTool('notes.search')), uses(written), says('Ok.')]})
  const {run, done} = await ready(world)
  await done()
  assert.deepEqual(run.steps[0].input, {text: 'x'})
  await world.close()
})

test('A turn ends blocked with limit_reached at its bound of calls', async () => {
  const lines = Array.from({length: numbers.turnCalls + 1}, () => uses(lookTool('notes.search')))
  const world = await createWorld({lines})
  const {done} = await ready(world)
  const end = await done()
  assert.deepEqual([end.state, end.code], ['blocked', 'limit_reached'])
  assert.equal(world.models.calls.length, numbers.turnCalls)
  await world.close()
})

test('A turn past its time, counted from its first call, ends blocked with limit_reached', async () => {
  const wall = numbers.dispatch.wallMs
  const world = await createWorld({
    lines: [{ms: wall - 1000, use: [lookTool('notes.search')]}, {hold: true}]
  })
  const {go} = await ready(world)
  let end
  const running = go().then(value => (end = value))
  await world.clock.advance(wall - 1000)
  await world.settle()
  assert.equal(world.models.calls.length, 2)
  await world.clock.advance(999)
  await world.settle()
  assert.equal(end, undefined)
  await world.clock.advance(1)
  await running
  assert.deepEqual([end.state, end.code], ['blocked', 'limit_reached'])
  await world.close()
})

const refusal = (more = {}) => ({answer: 'refused', retryAfter: 1000, ...more})

test('A call refused with a wait is tried at most twice more, each after that wait', async () => {
  const world = await createWorld({lines: [refusal(), refusal(), says('Ok.')]})
  const {go} = await ready(world)
  const running = go()
  await world.settle()
  for (const tried of [1, 2]) {
    assert.equal(world.models.calls.length, tried)
    await world.clock.advance(999)
    assert.equal(world.models.calls.length, tried)
    await world.clock.advance(1)
    await world.settle()
  }
  assert.equal((await running).state, 'done')
  assert.equal(world.models.calls.length, 3)
  await world.close()
})

test('A call that is still refused after two more tries blocks the turn with limit_reached', async () => {
  const world = await createWorld({lines: [refusal(), refusal(), refusal(), says('Never.')]})
  const {done} = await ready(world)
  const end = await done()
  assert.deepEqual([end.state, end.code], ['blocked', 'limit_reached'])
  assert.equal(world.models.calls.length, 3)
  await world.close()
})

test('A wait of more than two minutes blocks the turn and says until when', async () => {
  const world = await createWorld({lines: [refusal({retryAfter: 120001}), says('Never.')]})
  const {run, done} = await ready(world)
  const now = world.clock.now()
  const end = await done()
  assert.deepEqual([end.state, end.code], ['blocked', 'limit_reached'])
  assert.deepEqual(run.events, [{type: 'progress', value: {until: now + 120001}}])
  assert.equal(world.models.calls.length, 1)
  await world.close()
})

test('A refusal that names no wait fails the turn with busy', async () => {
  const world = await createWorld({lines: [refusal({retryAfter: null}), says('Never.')]})
  const {done} = await ready(world)
  const end = await done()
  assert.deepEqual([end.state, end.code], ['failed', 'busy'])
  assert.equal(world.models.calls.length, 1)
  await world.close()
})

test('A refusal that already used tokens is not tried again', async () => {
  const world = await createWorld({lines: [refusal({usage: figures}), says('Never.')]})
  const {done} = await ready(world)
  const end = await done()
  assert.deepEqual([end.state, end.code], ['failed', 'busy'])
  assert.equal(world.models.calls.length, 1)
  assert.equal(settledOf(end).usage.input, 10)
  await world.close()
})

test('An invalid answer fails the turn, keeps its usage and is not tried again', async () => {
  const world = await createWorld({lines: [{answer: 'invalid', usage: figures}, says('Never.')]})
  const {done} = await ready(world)
  const end = await done()
  assert.deepEqual([end.state, end.code], ['failed', 'busy'])
  const settled = settledOf(end)
  assert.deepEqual([settled.outcome, settled.usage.input, settled.usage.output], ['invalid', 10, 4])
  assert.equal(world.models.calls.length, 1)
  await world.close()
})

test('A lost answer that the model kept is used and not paid for twice', async () => {
  const world = await createWorld({
    lines: [{answer: 'lost', kept: true, text: 'Kept answer.', usage: figures}, says('Never.')]
  })
  const {done} = await ready(world)
  const end = await done()
  assert.equal(end.state, 'done')
  const settled = settledOf(end)
  assert.deepEqual([settled.outcome, settled.kept, settled.usage.input], ['answered', true, 10])
  assert.ok(end.changes.some(change => change.value.text === 'Kept answer.'))
  assert.equal(world.models.calls.length, 1)
  await world.close()
})

test('A lost answer that nobody kept leaves the turn unknown and calls nothing', async () => {
  const world = await createWorld({lines: [{answer: 'lost'}, says('Never.')]})
  const {done} = await ready(world)
  const end = await done()
  assert.deepEqual([end.state, end.code], ['unknown', 'unknown_outcome'])
  assert.equal(settledOf(end).outcome, 'lost')
  assert.equal(world.models.calls.length, 1)
  await world.close()
})

test('A turn that is stopped runs no tool of a partial answer', async () => {
  const world = await createWorld({lines: [{deltas: ['Handing'], hold: true, use: [hand]}]})
  const {run, go} = await ready(world)
  const running = go()
  await world.settle()
  await run.halt('stopped')
  const end = await world.done(running)
  assert.equal(end.state, 'stopped')
  assert.equal(settledOf(end).partial, true)
  assert.deepEqual(run.steps, [])
  await world.close()
})

test('A stopped call keeps the newest usage that the provider had reported', async () => {
  const world = await createWorld({
    lines: [{usage: figures, spent: {...figures, input: 25}, hold: true}]
  })
  const {run, go} = await ready(world)
  const running = go()
  await world.settle()
  await run.halt('stopped')
  const end = await world.done(running)
  assert.deepEqual([settledOf(end).outcome, settledOf(end).usage.input], ['cancelled', 25])
  await world.close()
})

test('Usage figures that the model did not give are stored as unknown', async () => {
  const world = await createWorld({lines: [{text: 'Ok.', usage: {input: 7}}]})
  const {done} = await ready(world)
  const {usage} = settledOf(await done())
  assert.deepEqual(usage, {
    input: 7,
    cacheRead: 'unknown',
    cacheWrite: 'unknown',
    output: 'unknown',
    reasoning: 'unknown',
    source: 'unknown'
  })
  await world.close()
})

test('A turn stopped while it waits for its place calls no model', async () => {
  const world = await createWorld()
  const {run, go} = await ready(world)
  const release = await world.parts.limits.turn(run.chat, new AbortController().signal)
  const running = go()
  await world.settle()
  await run.halt('stopped')
  assert.equal((await world.done(running)).state, 'stopped')
  assert.equal(world.models.calls.length, 0)
  release()
  await world.close()
})

test('A turn gives its place in the chat back when it ends, also after a fault', async () => {
  const world = await createWorld({lines: [{hold: true}, uses(lookTool('notes.search')), uses(search())]})
  const taken = chat => {
    const state = {got: false}
    world.parts.limits.turn(chat, new AbortController().signal).then(release => {
      state.got = true
      release()
    })
    return state
  }
  const first = await ready(world)
  const running = first.go()
  await world.settle()
  const during = taken(first.run.chat)
  await world.settle()
  assert.equal(during.got, false)
  world.models.release()
  await world.done(running)
  await world.settle()
  assert.equal(during.got, true)

  const second = await ready(world)
  second.run.onStep = async () => {
    throw new Error('fault')
  }
  await assert.rejects(world.done(second.go()), /fault/)
  const after = taken(second.run.chat)
  await world.settle()
  assert.equal(after.got, true)
  await world.close()
})

test('A turn gives its model slot back after each call', async () => {
  const world = await createWorld({lines: [uses(lookTool('notes.search')), uses(search()), says('Ok.')]})
  const log = []
  const real = world.parts.limits
  const limits = {
    turn: real.turn,
    async enter(connection, lane, signal) {
      const give = await real.enter(connection, lane, signal)
      log.push('enter')
      return () => {
        log.push('give')
        give?.()
      }
    }
  }
  const turns = turnsWith(world, {limits})
  const {run, done} = await ready(world, {turns})
  run.onStep = async () => {
    log.push('step')
    return stepResult()
  }
  assert.equal((await done()).state, 'done')
  assert.deepEqual(log, ['enter', 'give', 'enter', 'give', 'step', 'enter', 'give'])
  await world.close()
})

test('The first piece of an answer is shown at once and later pieces within 150 ms', async () => {
  const world = await createWorld({lines: [{deltas: ['One', ' two', ' three'], hold: true}]})
  const {run, go} = await ready(world)
  const running = go()
  await world.settle()
  assert.deepEqual(deltas(run), ['One'])
  await world.clock.advance(149)
  assert.deepEqual(deltas(run), ['One'])
  await world.clock.advance(1)
  await world.settle()
  assert.deepEqual(deltas(run), ['One', ' two three'])
  world.models.release()
  await world.done(running)
  await world.close()
})

test('Joined text goes out when 4,096 characters are held, and no character is lost', async () => {
  const pieces = ['x', 'y'.repeat(3000), 'z'.repeat(1096), 'w']
  const world = await createWorld({lines: [{deltas: pieces, hold: true}]})
  const {run, go} = await ready(world)
  const running = go()
  await world.settle()
  assert.deepEqual(
    deltas(run).map(value => value.length),
    [1, 4096]
  )
  world.models.release()
  await world.done(running)
  assert.equal(deltas(run).join(''), pieces.join(''))
  await world.close()
})

test('Held text goes out before the answer, a refusal or a stop', async () => {
  const world = await createWorld({
    lines: [
      {deltas: ['a', 'b'], text: 'ab'},
      {deltas: ['c', 'd'], answer: 'refused'},
      {deltas: ['e', 'f'], hold: true}
    ]
  })
  // The clock never reaches the 150 ms, so only what follows the pieces can send them.
  for (const [state, expected] of [
    ['done', ['a', 'b']],
    ['failed', ['c', 'd']]
  ]) {
    const {run, go} = await ready(world)
    const running = go()
    await world.settle()
    assert.equal((await running).state, state)
    assert.deepEqual(deltas(run), expected)
  }
  const {run, go} = await ready(world)
  const running = go()
  await world.settle()
  assert.deepEqual(deltas(run), ['e'])
  await run.halt('stopped')
  await world.settle()
  assert.equal((await running).state, 'stopped')
  assert.deepEqual(deltas(run), ['e', 'f'])
  await world.close()
})

const steerText = 'steer-marker'
async function steer(world, run) {
  const own = world.newId('op_')
  const made = world.parts.control.steer(world.view, {
    operation: run.operation,
    requester: world.owner.requester,
    text: steerText,
    own
  })
  await run.write(made.entries, made.changes)
  return made
}

test("An owner's steer is given to the next call once", async () => {
  const world = await createWorld({
    lines: [{hold: true, use: [lookTool('notes.search')]}, uses(lookTool('web.read')), says('Ok.')]
  })
  const {run, go} = await ready(world)
  const running = go()
  await world.settle()
  assert.equal((await steer(world, run)).entries[0].applied, 'next')
  world.models.release()
  await world.done(running)
  const [first, second, third] = world.models.calls.map(texts)
  assert.deepEqual(
    [first, second, third].map(text => count(text, steerText)),
    [0, 1, 1]
  )
  await world.close()
})

test('A held steer enters no call', async () => {
  const world = await createWorld({lines: [{hold: true, use: [lookTool('notes.search')]}, says('Ok.')]})
  const {run, go} = await ready(world)
  const running = go()
  await world.settle()
  const textId = world.newId('text_')
  await run.write(
    [{type: 'steered', run: run.id, operation: run.operation, text: textId, applied: 'held'}],
    [textRow(textId, steerText, {author: world.owner.requester.author})]
  )
  assert.equal(world.view.run(run.id).steers.length, 1)
  world.models.release()
  await world.done(running)
  assert.equal(world.models.calls.length, 2)
  assert.ok(world.models.calls.every(call => !texts(call).includes(steerText)))
  await world.close()
})

async function toolTurn(answer) {
  const world = await createWorld({lines: [uses(lookTool('notes.search')), uses(search()), says('Ok.')]})
  const turn = await ready(world)
  turn.run.onStep = async () => stepResult(answer)
  const end = await turn.done()
  return {world, ...turn, end}
}

test('A step that waits for a person ends the turn with no further call', async () => {
  const {world, end} = await toolTurn({state: 'waiting'})
  assert.equal(end.state, 'waiting')
  assert.equal(world.models.calls.length, 2)
  await world.close()
})

test('A step whose outcome is unknown ends the turn as unknown', async () => {
  const {world, end} = await toolTurn({state: 'unknown', problem: 'unknown_outcome'})
  assert.deepEqual([end.state, end.code], ['unknown', 'unknown_outcome'])
  assert.equal(world.models.calls.length, 2)
  await world.close()
})

test('A handed-over machine task is the answer and no call follows it', async () => {
  const world = await createWorld({lines: [uses(hand), says('Never.')]})
  const {run, done} = await ready(world)
  run.onStep = async () => stepResult({state: 'reported', proof: 'reported_by_provider'})
  const end = await done()
  assert.deepEqual([end.state, end.reply], ['done', null])
  assert.deepEqual(
    run.steps.map(step => step.action),
    ['tasks.run']
  )
  assert.equal(world.models.calls.length, 1)
  await world.close()
})

test('A step that was already asked for is marked as a repeat for the model', async () => {
  const {world} = await toolTurn({repeated: {at: 1}})
  assert.ok(texts(world.models.calls[2]).includes(repeatSentence))
  await world.close()
})

test("After outside text came in every later step of the owner's turn asks for review", async () => {
  const world = await createWorld({
    lines: [uses(lookContext('Vendor'), lookTool('notes.search')), uses(search()), uses(search(), hand)],
    rows: vendor()
  })
  const {run, done} = await ready(world)
  await done()
  assert.deepEqual(
    run.steps.map(step => [step.action, step.review]),
    [
      ['notes.search', true],
      ['notes.search', true],
      ['tasks.run', true]
    ]
  )
  await world.close()
})

test('Outside text that a reply brings in counts from the next reply on', async () => {
  const world = await createWorld({
    lines: [uses(lookTool('notes.search')), uses(lookContext('Vendor'), search()), uses(search()), says('Ok.')],
    rows: vendor()
  })
  const {run, done} = await ready(world)
  await done()
  assert.deepEqual(
    run.steps.map(step => step.review),
    [undefined, true]
  )
  await world.close()
})

test("Outside text that stands only in the chat's history asks for no review", async () => {
  const chat = 'c4a70000-0000-4000-8000-000000000002'
  const world = await createWorld({
    lines: [uses(lookTool('notes.search')), uses(search()), says('Ok.')],
    rows: {chats: [row('chat', chat, 'Earlier', {rows: [{author: by, text: 'history-marker'}]})]}
  })
  const {run, done} = await ready(world, {chat})
  await done()
  assert.ok(texts(world.models.calls[0]).includes('history-marker'))
  assert.deepEqual(
    run.steps.map(step => step.review),
    [undefined]
  )
  await world.close()
})

// ---- addresses, through the engine

const pages = {
  [PAGE]: {text: 'More at https://example.com/b'},
  'https://example.com/b': {text: 'B'},
  'https://example.com/c': {text: 'C'},
  'https://example.com/d': {text: 'D'}
}
const outside = [lookContext('Vendor'), lookTool('web.read')]
const read = address => uses(use('web_read', {address}))
const webWorld = lines => createWorld({lines, rows: vendor(), pages})

test('After outside text a page address that the model composed needs a press of its own', async () => {
  const world = await webWorld([uses(...outside), read(PAGE)])
  const answer = await world.ask('Look at the vendor page.')
  assert.equal(answer.state, 'waiting')
  assert.equal(answer.waiting.for, 'approval')
  assert.deepEqual(world.web.fetched, [])
  await world.close()
})

test('A page address that the owner typed needs no press after outside text', async () => {
  const world = await webWorld([uses(...outside), read(PAGE), says('Read.')])
  const answer = await world.ask('Read ' + PAGE + ' please.')
  assert.equal(answer.state, 'done')
  assert.deepEqual(world.web.fetched, [PAGE])
  await world.close()
})

test('An address that stands on a page the turn has read needs no press of its own', async () => {
  const world = await webWorld([uses(...outside), read(PAGE), read('https://example.com/b'), says('Read.')])
  const answer = await world.ask('Read ' + PAGE + ' and what it links to.')
  assert.equal(answer.state, 'done')
  assert.deepEqual(world.web.fetched, [PAGE, 'https://example.com/b'])
  await world.close()
})

test('An address from an earlier model answer still counts as composed', async () => {
  const address = 'https://example.com/c'
  const world = await webWorld([says('Try ' + address + ' for that.'), uses(...outside), read(address)])
  const first = await world.ask('Where can I look?')
  const answer = await world.ask('Read that one.', {chat: first.ids.chat})
  assert.equal(answer.state, 'waiting')
  assert.equal(answer.waiting.for, 'approval')
  assert.deepEqual(world.web.fetched, [])
  await world.close()
})

test('An address in an item that the same run wrote still counts as composed', async () => {
  const address = 'https://example.com/d'
  const world = await webWorld([
    uses(lookTool('notes.draft.new'), lookTool('notes.search'), lookTool('web.read')),
    uses(use('notes_draft', {title: 'Refs', content: 'See ' + address})),
    uses(lookContext('Vendor')),
    uses(search('Refs')),
    read(address)
  ])
  const answer = await world.ask('Keep a reference and read it.')
  assert.ok(texts(world.models.calls[4]).includes(address))
  assert.equal(answer.state, 'waiting')
  assert.equal(answer.waiting.for, 'approval')
  assert.deepEqual(world.web.fetched, [])
  await world.close()
})

test('What a look-up brought narrows which machines may read the later calls', async () => {
  const only = [ids.coordinator, ids.desk]
  const world = await createWorld({
    lines: [uses(lookContext('Vendor')), says('Ok.')],
    rows: vendor({restrictedTo: only})
  })
  const {done} = await ready(world)
  await done()
  assert.deepEqual(
    world.entries('call.intended').map(entry => entry.restrictedTo),
    ['none', only]
  )
  await world.close()
})

test('the machine that the input names goes to build and to look_up as target, and null where it names none', async () => {
  for (const [more, target] of [
    [{machine: ids.desk}, ids.desk],
    [{}, null]
  ]) {
    const world = await createWorld({lines: [uses(lookContext('release')), says('Done.')]})
    const context = world.parts.context
    const seen = []
    const watched = {
      ...context,
      build: (view, asked) => (seen.push(['build', asked.target]), context.build(view, asked)),
      lookUp: (view, asked) => (seen.push(['lookUp', asked.target]), context.lookUp(view, asked))
    }
    const {done} = await ready(world, {...more, turns: turnsWith(world, {context: watched})})
    assert.equal((await done()).state, 'done')
    assert.deepEqual(seen, [
      ['build', target],
      ['lookUp', target]
    ])
    await world.close()
  }
})
