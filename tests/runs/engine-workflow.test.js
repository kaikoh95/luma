// Contract F: the shipped linear scheduler over definitions and journal views made of plain data.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {linearScheduler} from '../../hub/engine-workflow.js'
import {limits} from '../../hub/engine-contract.js'

const scheduler = linearScheduler()

const node = (id, kind, extra = {}) => ({
  id,
  kind,
  title: id,
  instructions: '',
  machine: null,
  provider: null,
  model: null,
  mode: null,
  needs: [],
  ...extra
})
const step = (id, extra = {}) =>
  node(id, 'step', {instructions: 'Do ' + id, machine: 'mac', provider: 'alpha', ...extra})
const person = id => node(id, 'human', {instructions: 'Ask ' + id})
const result = (id = 'end') => node(id, 'result')
const arrow = (from, to) => ({from, to})
const drawn = (nodes, arrows) => ({id: 'auto_1', revision: 1, nodes, arrows, lines: [], layout: {}})
const chain = nodes =>
  drawn(
    [...nodes, result()],
    nodes.map((from, i) => arrow(from.id, nodes[i + 1]?.id ?? 'end'))
  )

const refusal = definition => scheduler.compile(definition)

// What next reads of the journal for one run. add puts a step row in, with its report where there is one.
function flow(steps, {input = [], by = {kind: 'owner', id: 'account_1', label: 'none'}} = {}) {
  const texts = new Map([
    ['steps', {text: JSON.stringify(steps)}],
    ['input', {author: by, text: JSON.stringify({input})}]
  ])
  const rows = [],
    handoffs = new Map(),
    waiting = []
  const view = {
    run: () => ({automation: {steps: 'steps'}, operation: 'op_1', handoffs: [...handoffs.keys()]}),
    text: id => texts.get(id),
    steps: () => rows,
    operation: () => ({input: 'input'}),
    handoff: id => handoffs.get(id),
    waiting: () => waiting
  }
  const add = (index, state, {reason = null, report, required = true} = {}) => {
    let receipt = null
    if (report !== undefined) {
      texts.set('report_' + index, {author: {kind: 'provider', id: 'alpha', label: 'none'}, text: report})
      receipt = {evidence: {kind: 'report', ref: 'report_' + index}}
    } else if (state === 'done' || state === 'reported') receipt = {evidence: null}
    rows.push({index, required, state, reason, receipt})
  }
  const answer = (index, text) => {
    texts.set('answer_' + index, {author: {kind: 'owner', id: 'account_1', label: 'none'}, text})
    handoffs.set('hand_' + index, {step: index, state: 'answered', text: 'answer_' + index})
    add(index, 'done')
  }
  return {add, answer, waiting, next: () => scheduler.next(view, 'run_1')}
}
const sealed = nodes => scheduler.compile(chain(nodes)).steps
const goalOf = answer => JSON.parse(answer.do.input.goal)

test('A workflow with a fork is refused and names the node', () => {
  const definition = drawn(
    [step('a'), step('b'), step('c'), result()],
    [arrow('a', 'b'), arrow('a', 'c'), arrow('b', 'end')]
  )
  assert.deepEqual(refusal(definition), {refused: 'fork', at: ['a']})
})

test('A workflow with a join is refused and names the node', () => {
  const definition = drawn(
    [step('a'), step('b'), step('c'), result()],
    [arrow('a', 'c'), arrow('b', 'c'), arrow('c', 'end')]
  )
  assert.deepEqual(refusal(definition), {refused: 'join', at: ['c']})
})

test('A workflow with a loop is refused and names its nodes', () => {
  const definition = drawn([step('a'), step('b'), result()], [arrow('a', 'b'), arrow('b', 'a')])
  assert.deepEqual(refusal(definition), {refused: 'loop', at: ['a', 'b']})
})

test('A workflow without a step is refused with no-start', () => {
  assert.deepEqual(refusal(drawn([result()], [])), {refused: 'no-start', at: []})
})

test('A workflow without exactly one final result is refused with no-result', () => {
  assert.deepEqual(refusal(drawn([step('a')], [])), {refused: 'no-result', at: []})
  const two = drawn([step('a'), result('x'), result('y')], [arrow('a', 'x')])
  assert.deepEqual(refusal(two), {refused: 'no-result', at: ['x', 'y']})
  const onward = drawn([step('a'), result()], [arrow('end', 'a')])
  assert.deepEqual(refusal(onward), {refused: 'no-result', at: ['end']})
})

test('A step that no arrow connects is refused as detached', () => {
  const definition = drawn([step('a'), step('loose'), result()], [arrow('a', 'end')])
  assert.deepEqual(refusal(definition), {refused: 'detached', at: ['loose']})
})

test('A step without instructions, machine or provider is refused as missing-input', () => {
  for (const lack of [{instructions: ''}, {machine: null}, {provider: null}])
    assert.deepEqual(refusal(chain([step('a', lack)])), {refused: 'missing-input', at: ['a']})
})

test('A step that needs a result from outside its path is refused as missing-input', () => {
  // A later step and a node that is not there.
  for (const needs of [['b'], ['nowhere']])
    assert.deepEqual(refusal(chain([step('a', {needs}), step('b')])), {refused: 'missing-input', at: ['a']})
  assert.equal(refusal(chain([step('a'), step('b', {needs: ['a']})])).steps.length, 2)
})

test('An unknown kind of node is refused as unsupported-step', () => {
  assert.deepEqual(refusal(chain([step('a'), node('odd', 'timer')])), {refused: 'unsupported-step', at: ['odd']})
})

test('Moving nodes and drawing plain lines changes no step', () => {
  const plain = chain([step('a'), step('b')])
  const moved = {
    ...plain,
    layout: {a: {x: 40, y: 2}},
    lines: [{from: 'b', to: 'a'}],
    nodes: [...plain.nodes].reverse().concat(node('box', 'shape')),
    arrows: [...plain.arrows, arrow('box', 'a'), arrow('b', 'box')]
  }
  assert.deepEqual(scheduler.compile(moved).steps, scheduler.compile(plain).steps)
})

test('Reading a workflow never changes its drawing', () => {
  const definition = chain([step('a'), person('b')])
  const before = structuredClone(definition)
  const freeze = value => {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze)
      Object.freeze(value)
    }
    return value
  }
  scheduler.compile(freeze(definition))
  assert.deepEqual(definition, before)
})

test('The digest of a workflow covers its whole definition, the revision too', () => {
  const definition = chain([step('a')])
  const {digest, revision} = scheduler.compile(definition)
  assert.equal(revision, 1)
  assert.equal(scheduler.compile(structuredClone(definition)).digest, digest)
  for (const other of [{revision: 2}, {layout: {a: {x: 1}}}, {lines: [{from: 'a', to: 'end'}]}])
    assert.notEqual(scheduler.compile({...definition, ...other}).digest, digest)
})

test('The next step starts after a done or reported step', () => {
  for (const state of ['done', 'reported']) {
    const run = flow(sealed([step('a'), step('b')]))
    assert.equal(run.next().do.index, 0)
    run.add(0, state)
    assert.equal(run.next().do.index, 1)
  }
})

test('No step starts while a required step waits or runs', () => {
  const steps = sealed([step('a'), step('b')])
  const waits = flow(steps)
  waits.add(0, 'waiting')
  waits.waiting.push({id: 'hand_1', step: 0})
  assert.deepEqual(waits.next(), {wait: 'hand_1'})
  for (const state of ['requested', 'running']) {
    const run = flow(steps)
    run.add(0, state)
    assert.deepEqual(run.next(), {wait: null})
  }
})

test('A workflow whose provider left a Save open waits for that card before it ends', () => {
  const run = flow(sealed([step('a')]))
  run.add(0, 'reported')
  // The step of a bridge call, behind the definition's own.
  run.add(1, 'waiting')
  run.waiting.push({id: 'hand_save', step: 1})
  assert.deepEqual(run.next(), {wait: 'hand_save'})
})

test('A step that ends in any other state ends the workflow with its state and reason', () => {
  const steps = sealed([step('a'), step('b')])
  for (const state of ['unknown', 'blocked', 'denied', 'unavailable', 'failed', 'stopped']) {
    const run = flow(steps)
    run.add(0, state, {reason: 'declined'})
    assert.deepEqual(run.next(), {end: {state, code: 'declined'}})
  }
})

test('A machine step gets exactly its machine, provider, goal, model and mode', () => {
  const full = flow(sealed([step('a', {model: 'm1', mode: 'plan'})])).next().do
  assert.equal(full.action, 'tasks.run')
  assert.deepEqual(Object.keys(full.input).sort(), ['goal', 'machine', 'mode', 'model', 'provider'])
  assert.deepEqual(
    [full.input.machine, full.input.provider, full.input.model, full.input.mode],
    ['mac', 'alpha', 'm1', 'plan']
  )
  const bare = flow(sealed([step('a')])).next().do
  assert.deepEqual(Object.keys(bare.input).sort(), ['goal', 'machine', 'provider'])
})

test("A step never sees another step's instructions, machine or provider", () => {
  const steps = sealed([
    step('a', {instructions: 'first-words', machine: 'machine-a', provider: 'provider-a'}),
    step('b', {instructions: 'second-words', machine: 'machine-b', provider: 'provider-b'})
  ])
  const run = flow(steps)
  const first = JSON.stringify(run.next().do)
  run.add(0, 'done')
  const second = JSON.stringify(run.next().do)
  for (const word of ['second-words', 'machine-b', 'provider-b']) assert.equal(first.includes(word), false, word)
  for (const word of ['first-words', 'machine-a', 'provider-a']) assert.equal(second.includes(word), false, word)
})

test('The previous report is handed on as data with its author', () => {
  const run = flow(sealed([step('a'), step('b')]))
  run.add(0, 'reported', {report: 'All green.'})
  assert.deepEqual(goalOf(run.next()).previous, {
    author: {kind: 'provider', id: 'alpha', label: 'none'},
    text: 'All green.'
  })
})

test("What was typed at the start keeps its author and is never the person's answer", () => {
  const by = {kind: 'connection', id: 'conn_1', label: 'none'}
  const run = flow(sealed([step('a')]), {input: [{name: 'answer', value: 'Yes.'}], by})
  const goal = goalOf(run.next())
  assert.deepEqual(goal.input, {author: by, text: 'answer: Yes.'})
  assert.equal(goal.answer, null)
})

test('The latest answer of a person goes to every later machine step', () => {
  const run = flow(sealed([person('a'), step('b'), person('c'), step('d'), step('e')]))
  run.answer(0, 'first answer')
  assert.equal(goalOf(run.next()).answer.text, 'first answer')
  run.add(1, 'done')
  run.answer(2, 'second answer')
  assert.equal(goalOf(run.next()).answer.text, 'second answer')
  run.add(3, 'done')
  assert.equal(goalOf(run.next()).answer.text, 'second answer')
})

const afterReport = report => {
  const run = flow(sealed([step('a'), step('b')]))
  run.add(0, 'reported', {report})
  return run.next()
}

test('A report that looks like a credential is not handed on and blocks the workflow with invalid_input', () => {
  assert.deepEqual(afterReport('The password is hunter2.'), {end: {state: 'blocked', code: 'invalid_input'}})
})

test('A report over 24,000 bytes is not cut and blocks the workflow with invalid_input', () => {
  assert.equal(limits.reportBytes, 24_000)
  // Two bytes each, so that bytes are counted and not characters.
  const whole = 'é '.repeat(8000)
  assert.equal(Buffer.byteLength(whole), 24_000)
  assert.equal(goalOf(afterReport(whole)).previous.text, whole)
  assert.deepEqual(afterReport(whole + 'x'), {end: {state: 'blocked', code: 'invalid_input'}})
})

test('A run keeps the steps it was started with when the workflow is edited', () => {
  const definition = chain([step('a'), step('b')])
  const run = flow(scheduler.compile(definition).steps)
  definition.nodes[1].instructions = 'edited'
  definition.nodes[1].provider = 'beta'
  run.add(0, 'done')
  const {input} = run.next().do
  assert.equal(input.provider, 'alpha')
  assert.equal(JSON.parse(input.goal).instructions, 'Do b')
})

const reserved = {runs: 1, dispatches: 1, calls: 8, wallMs: 1000, outputBytes: 500, money: 9}
// The parts of the view that child reads. above is the chain of parents of the run, nearest first.
function family({above = [], children = []} = {}) {
  const head = {
    requester: {
      kind: 'coordinator',
      id: 'surface_app',
      account: '00000000-0000-4000-8000-000000000001',
      machine: 'none',
      grant: 'none',
      origin: 'none'
    },
    workspace: 'ws_1'
  }
  const runs = [{id: 'run_0', children}, ...above].map((more, i) => ({
    ...head,
    kind: i < above.length ? 'child' : 'ask',
    parent: 'run_' + (i + 1),
    operation: 'op_1',
    deadline: 5000,
    children: [],
    ...more,
    id: 'run_' + i
  }))
  return {
    run: id => runs.find(run => run.id === id),
    operation: () => ({admission: {standing: 'owner', constellation: 'constellation_1'}}),
    reservations: () => [reserved]
  }
}
const childOfRun = (view, more = {}) =>
  scheduler.child(view, {
    run: 'run_0',
    rights: {scopes: new Set(['notes:read'])},
    budget: {...reserved},
    expiry: null,
    scopes: [],
    ...more
  })

test('A child run gets no scope that its parent lacks', () => {
  const held = childOfRun(family(), {scopes: ['notes:read']})
  assert.deepEqual(held.scopes, ['notes:read'])
  const more = childOfRun(family(), {scopes: ['notes:read', 'media:read']})
  assert.deepEqual(more, {ok: false, code: 'scope_needed', at: null, entries: []})
})

test('A child run gets no larger budget and no later deadline than its parent', () => {
  const big = {runs: 5, dispatches: 5, calls: 50, wallMs: 9000, outputBytes: 9000, money: 100}
  const given = childOfRun(family(), {budget: big, expiry: 9000})
  for (const [field, most] of Object.entries(reserved)) assert.equal(given.ask[field], most, field)
  assert.equal(given.deadline, 5000)
  const small = childOfRun(family(), {budget: {...reserved, calls: 2, money: 3}, expiry: 100})
  assert.deepEqual([small.ask.calls, small.ask.money, small.deadline], [2, 3, 100])
})

test('A child run too deep or past the number allowed is refused with limit_reached', () => {
  const parents = count => Array.from({length: count}, () => ({}))
  assert.equal(childOfRun(family({above: parents(limits.childDepth - 1)})).ok, true)
  assert.equal(childOfRun(family({above: parents(limits.childDepth)})).code, 'limit_reached')
  const others = count => Array.from({length: count}, (_, i) => 'child_' + i)
  assert.equal(childOfRun(family({children: others(limits.childFanOut - 1)})).ok, true)
  assert.equal(childOfRun(family({children: others(limits.childFanOut)})).code, 'limit_reached')
})
