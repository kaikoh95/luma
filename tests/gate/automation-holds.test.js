import {test} from 'node:test'
import assert from 'node:assert/strict'
import {leftOf} from '../../hub/automation-holds.js'

const goal = budget => ({kind: 'goal', id: 'goal_1', body: {budget}})
const used = (input, output) => ({usage: {input, output}})

function view() {
  const runs = {
    // Goes on: two calls made, five reserved.
    top: {state: 'running', reason: null, calls: ['c1'], launches: [], children: ['child'], operations: ['op_top']},
    child: {state: 'done', reason: null, calls: [], launches: ['l1'], children: [], operations: ['op_child']},
    // Over: what it made counts, and its open reservation does not.
    over: {state: 'done', reason: null, calls: ['c2', 'c3'], launches: [], children: [], operations: ['op_over']}
  }
  const calls = {c1: used(100, 'unknown'), c2: used(10, 20), c3: null}
  const launches = {l1: used(1, 2)}
  return {
    runsAbout: (kind, id) => (kind === 'goal' && id === 'goal_1' ? ['top', 'over'] : []),
    run: id => runs[id] ?? null,
    call: id => ({settled: calls[id]}),
    launch: id => ({settled: launches[id]}),
    reservations: op =>
      op === 'op_top'
        ? [{parent: null, calls: 5}]
        : op === 'op_child'
          ? [{parent: 'reservation_top', calls: 3}]
          : [{parent: null, calls: 8}]
  }
}

test("leftOf counts one for each call and launch of the goal's runs and of the runs below them, the reservation of a run that goes on where it is more, and the tokens of what is settled. Without a budget it is null, a field without a limit is null, and an unknown figure is not counted", () => {
  // top: max(2 made, 5 reserved) = 5, over: 2 made
  assert.deepEqual(leftOf(view(), goal({calls: 20, input: 500, output: 30})), {calls: 13, input: 389, output: 8})
  assert.deepEqual(leftOf(view(), goal({calls: null, input: 111, output: 0})), {calls: null, input: 0, output: 0})
  assert.equal(leftOf(view(), goal(null)), null)
})
