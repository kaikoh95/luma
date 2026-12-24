import {test} from 'node:test'
import assert from 'node:assert/strict'
import {origin, resultsOf, sourcesOf} from '../../hub/chat-cards.js'

// A view of one run, turn and all: only what the cards of these tests ask of the journal.
function viewOf({receipts = [], steps = [], launches = {}, inputs = {}, rows = {}, intents = []} = {}) {
  const run = {
    id: 'run_1',
    workspace: 'ws_1',
    turn: null,
    chat: 'chat_1',
    parent: null,
    children: [],
    handoffs: [],
    launches: Object.keys(launches)
  }
  const texts = new Map()
  const keep = (id, value) => {
    texts.set(id, {id, text: JSON.stringify(value)})
    return id
  }
  const operations = new Map(Object.entries(inputs).map(([id, input]) => [id, {input: keep(`in_${id}`, input)}]))
  const kept = steps.map(({items, ...step}) => ({
    state: 'done',
    required: false,
    data: items ? keep(`data_${step.index}`, items) : null,
    ...step
  }))
  return {
    run: id => (id === run.id ? run : null),
    steps: () => kept,
    receipts: () => receipts,
    launch: key => launches[key],
    operation: id => operations.get(id),
    text: id => texts.get(id),
    row: (table, id) => rows[table]?.[id] ?? null,
    intents: () => intents.map(type => ({type})),
    draft: () => null,
    waiting: () => []
  }
}

const receiptOf = (more = {}) => ({
  id: 'receipt_1',
  operation: 'op_1',
  action: 'files.read',
  outcome: 'done',
  target: {kind: 'file', id: 'file_1'},
  revision: 3,
  executor: {machine: 'machine_1'},
  evidence: null,
  ...more
})

const atOf = view => sourcesOf(view, 'run_1')[0].at

test('a citation of a read has the range that its step kept, before that of the stored input', () => {
  const receipt = receiptOf()
  const view = viewOf({
    receipts: [receipt],
    steps: [{index: 0, receipt, range: {from: 10, to: null}}],
    inputs: {op_1: {from: 1, to: 2}}
  })
  assert.deepEqual(atOf(view), {range: [10, null]})
})

test('a citation of a read whose step has no range has that of the stored input, from 0 where only to was given', () => {
  const receipt = receiptOf()
  const view = viewOf({receipts: [receipt], steps: [{index: 0, receipt}], inputs: {op_1: {to: 20}}})
  assert.deepEqual(atOf(view), {range: [0, 20]})
})

test('a stored input whose to names a node gives no place', () => {
  const receipt = receiptOf({action: 'diagrams.query', target: {kind: 'note', id: 'note_1'}})
  const view = viewOf({receipts: [receipt], steps: [{index: 0, receipt, range: null}], inputs: {op_1: {to: 'node_2'}}})
  assert.equal(atOf(view), null)
})

// The one card of the turn and where it came from.
const fromOf = (view, turn) => origin(view, {turn, id: resultsOf(view, turn)[0].id})

test('the origin of a file that a step wrote names that file and the revision of the receipt', () => {
  const view = viewOf({
    receipts: [receiptOf({action: 'files.write'})],
    intents: ['effect.intended'],
    rows: {files: {file_1: {revision: 4, body: {name: 'a.txt', text: 'abc', sha: 'sha256:aa'}}}}
  })
  assert.deepEqual(fromOf(view, 'run_1').file, {id: 'file_1', revision: 3})
})

test('the origin of a file of a launch names no file row', () => {
  const view = viewOf({
    launches: {
      launch_1: {launch: {machine: 'machine_1'}, settled: {files: [{name: 'a.txt', bytes: 3, sha: 'sha256:aa'}]}}
    }
  })
  assert.equal(fromOf(view, 'run_1').file, null)
})

test('the origin of a file of an OLD turn names no file row', () => {
  const turn = {turn: 'turn_1', was: {files: [{name: 'a.txt', size: 3}]}}
  assert.equal(fromOf(viewOf(), turn).file, null)
})

test('a diagram answer whose note is not there or is deleted shows that it is not available, and no item of it', () => {
  const receipt = receiptOf({action: 'diagrams.query', target: {kind: 'note', id: 'note_1'}})
  const item = {
    kind: 'diagram',
    source: {id: 'note_1', revision: 2},
    value: {diagram: {id: 'diagram_1', title: 'Plan'}},
    partial: true,
    omitted: 5
  }
  const card = rows =>
    resultsOf(viewOf({receipts: [receipt], steps: [{index: 0, receipt, items: [item]}], rows}), 'run_1')[0]
  const gone = {
    kind: 'block',
    name: 'diagram',
    id: 'receipt_1',
    title: 'This item is not available',
    value: {
      reference: {
        v: 1,
        kind: 'diagram',
        workspace: 'ws_1',
        id: 'diagram_1',
        universe: null,
        revision: 2,
        sub: null,
        label: null
      },
      revision: 2,
      items: [],
      partial: false,
      omitted: 0,
      moved: false
    }
  }
  assert.deepEqual(card({}), gone)
  assert.deepEqual(card({notes: {note_1: {revision: 9, status: 'deleted'}}}), gone)
})
