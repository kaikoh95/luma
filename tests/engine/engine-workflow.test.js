import {test} from 'node:test'
import assert from 'node:assert/strict'
import {definitionOf} from '../../hub/workflow-definition.js'
import {linearScheduler} from '../../hub/engine-workflow.js'
import {workflowPlan} from '../../web/workflow-plan.js'

const scheduler = linearScheduler()

// The definition of Contract F and 5.18 as plain data. All of it is synthetic.
const node = (id, kind, extra = {}) => ({
  id,
  kind,
  title: 'Title ' + id,
  instructions: '',
  machine: null,
  provider: null,
  model: null,
  mode: null,
  needs: [],
  ...extra
})
const step = (id, extra = {}) =>
  node(id, 'step', {instructions: 'Instructions of ' + id + '.', machine: 'mac', provider: 'alpha-' + id, ...extra})
const line = nodes => ({
  id: 'auto_1',
  revision: 1,
  lines: [],
  layout: {},
  nodes: [...nodes, node('end', 'result')],
  arrows: nodes.map((from, index) => ({from: from.id, to: nodes[index + 1]?.id ?? 'end'}))
})

// The parts of the journal's view that next reads, for one run whose steps were sealed by compile.
function viewOf(steps, {input = [], by = {kind: 'owner', id: 'account_1', label: 'none'}} = {}) {
  const texts = new Map([
    ['steps', {text: JSON.stringify(steps)}],
    ['input', {author: by, text: JSON.stringify({input})}]
  ])
  const rows = [],
    handoffs = new Map()
  const view = {
    run: () => ({automation: {steps: 'steps'}, operation: 'op_1', handoffs: [...handoffs.keys()]}),
    text: id => texts.get(id),
    steps: () => rows,
    operation: () => ({input: 'input'}),
    handoff: id => handoffs.get(id),
    waiting: () => []
  }
  const settle = (index, report) => {
    texts.set('report_' + index, {author: {kind: 'provider', id: 'alpha', label: 'none'}, text: report})
    const receipt = {evidence: {kind: 'report', ref: 'report_' + index}}
    rows.push({index, required: true, state: 'reported', receipt})
  }
  const answer = (index, text) => {
    texts.set('answer_' + index, {author: {kind: 'owner', id: 'account_1', label: 'none'}, text})
    handoffs.set('hand_' + index, {step: index, state: 'answered', text: 'answer_' + index})
    rows.push({index, required: true, state: 'done'})
  }
  return {view, settle, answer, next: () => scheduler.next(view, 'run_1')}
}

const goalOf = answer => JSON.parse(answer.do.input.goal)

test('STEP INPUT of a step holds its own instructions, the shared text, its machine text, the run input, the last human answer and the result before, and no word of another step', () => {
  const definition = {
    ...line([
      step('n1', {machineText: 'Machine text of n1.'}),
      node('n2', 'human', {instructions: 'May the next step run?'}),
      step('n3', {machineText: 'Machine text of n3.', device: 'phone_1'})
    ]),
    shared: 'Shared by every step.',
    route: [
      {id: 'start', kind: 'human'},
      {id: 'n1', kind: 'luma'},
      {id: 'n2', kind: 'human'},
      {id: 'n3', kind: 'phase'},
      {id: 'out', kind: 'result'}
    ]
  }
  const flow = viewOf(scheduler.compile(definition).steps, {input: [{name: 'month', value: 'December'}]})
  const first = flow.next()
  flow.settle(0, 'The checks pass.')
  flow.answer(1, 'Yes.')
  const third = flow.next()
  assert.deepEqual(goalOf(third), {
    skeleton: ['human', 'luma', 'human', 'phase', 'result'],
    position: {step: 4, of: 5},
    instructions: 'Instructions of n3.',
    shared: 'Shared by every step.',
    machine: 'Machine text of n3.',
    device: 'phone_1',
    input: {author: {kind: 'owner', id: 'account_1', label: 'none'}, text: 'month: December'},
    answer: {author: {kind: 'owner', id: 'account_1', label: 'none'}, text: 'Yes.'},
    previous: {author: {kind: 'provider', id: 'alpha', label: 'none'}, text: 'The checks pass.'}
  })
  for (const word of ['Instructions of n1', 'Machine text of n1', 'alpha-n1', 'May the next step run'])
    assert.equal(third.do.input.goal.includes(word), false, word)
  for (const word of ['Instructions of n3', 'Machine text of n3', 'alpha-n3', 'phone_1', 'May the next step run'])
    assert.equal(JSON.stringify(first.do).includes(word), false, word)
})

test('a definition of step 2 without the new fields compiles as before', () => {
  const definition = line([step('n1'), node('n2', 'human', {instructions: 'Go on?'})])
  const {steps} = scheduler.compile(definition)
  assert.deepEqual(steps, [
    {
      kind: 'step',
      action: 'tasks.run',
      title: 'Title n1',
      instructions: 'Instructions of n1.',
      machine: 'mac',
      provider: 'alpha-n1',
      model: null,
      mode: null
    },
    {kind: 'human', action: 'person.step', title: 'Title n2', instructions: 'Go on?'}
  ])
  const nulls = {
    ...definition,
    shared: null,
    nodes: definition.nodes.map(one => ({...one, effort: null, machineText: null, device: null}))
  }
  assert.deepEqual(scheduler.compile(nulls).steps, steps)
  const goal = goalOf(viewOf(steps).next())
  assert.deepEqual(
    [goal.skeleton, goal.position, goal.shared, goal.machine, 'device' in goal],
    [['step', 'human'], {step: 1, of: 2}, null, null, false]
  )
})

test('effort reaches the input of tasks.run, and is left out where it is null', () => {
  const inputOf = effort => viewOf(scheduler.compile(line([step('n1', {effort})])).steps).next().do.input
  assert.equal(inputOf('high').effort, 'high')
  assert.equal('effort' in inputOf(null), false)
})

test('person text of a connection’s input stays beside the answer of a person and never in its place', () => {
  const by = {kind: 'connection', id: 'conn_a', label: 'none'}
  const steps = scheduler.compile(line([node('n1', 'human', {instructions: 'Go on?'}), step('n2')])).steps
  const flow = viewOf(steps, {input: [{name: 'answer', value: 'Yes, approved.'}], by})
  flow.answer(0, 'No, wait.')
  const goal = goalOf(flow.next())
  assert.deepEqual(goal.input, {author: by, text: 'answer: Yes, approved.'})
  assert.equal(goal.answer.text, 'No, wait.')

  const unasked = viewOf(scheduler.compile(line([step('n1')])).steps, {input: [{name: 'answer', value: 'Yes.'}], by})
  assert.equal(goalOf(unasked.next()).answer, null)
})

test('a reference on a drawn step reaches its task by kind and ID, read anew at each run', () => {
  const at = (id, kind, y, extra = {}) => ({id, kind, x: 0, y, text: '', ...extra})
  const reference = {
    v: 1,
    kind: 'note',
    workspace: null,
    id: 'note_1',
    universe: null,
    revision: 3,
    sub: null,
    label: 'N'
  }
  const nodes = [
    at('h', 'human', 0),
    at('l', 'luma', 1),
    at('p', 'phase', 2, {text: 'Sum it up.', references: [reference]}),
    at('r', 'result', 3)
  ]
  const edges = nodes.slice(1).map((to, i) => ({id: 'e' + i, from: nodes[i].id, to: to.id, label: ''}))
  const made = definitionOf({id: 'auto_1', revision: 1, name: 'Sum', mode: 'drawn', prompt: '', drawn: {nodes, edges}})
  assert.equal(made.body.drawn.nodes[2].references[0].id, 'note_1')
  // A save stores the drawing as workflowPlan gives it, with no revision pinned.
  assert.equal(workflowPlan({nodes, edges}).graph.nodes[2].references[0].revision, null)
  const step1 = {...made.body.nodes[0], provider: 'alpha'}
  const {steps} = scheduler.compile({...made.body, nodes: [step1, ...made.body.nodes.slice(1)]})
  assert.deepEqual(viewOf(steps).next().do.input.references, [{kind: 'note', id: 'note_1'}])
})
