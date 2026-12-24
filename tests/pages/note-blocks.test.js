import {test} from 'node:test'
import assert from 'node:assert/strict'
import {diagrams, indexBlocks, patchText, reindex} from '../../web/note-blocks.js'
import {patchDiagram} from '../../web/diagram-patch.js'

const drawing = (...rows) => ['```luma-diagram', 'canvas 960 600', ...rows, '```', ''].join('\n')
const flow = drawing('A box 0 0 132 64 "a"', 'B box 600 0 132 64 "b"', 'C arrow A -> B "ok"')
const other = drawing('A box 0 0 132 64 "x"')
const words = 'A paragraph. '.repeat(20) + '\n\n'

const ids = () => {
  let n = 0
  return () => 'k' + ++n
}
function note(text) {
  const newId = ids()
  const index = indexBlocks(text, {newId, revision: 1})
  return {
    text,
    index,
    drawn: diagrams(text, index),
    edit: after => {
      const next = reindex(index, text, after, {newId, revision: 2})
      return {index: next, drawings: next.blocks.filter(block => block.kind === 'diagram')}
    }
  }
}

test('a drawing moved in one edit keeps ID, revision and mark. The second paste and a paste in another note get a new ID with from', () => {
  const held = note(flow + words)
  const [first] = held.index.blocks
  const before = [{...held.drawn[0], mark: 9}]
  const moved = held.edit(words + flow)
  assert.deepEqual(
    moved.drawings.map(block => [block.id, block.revision]),
    [[first.id, 1]]
  )
  assert.equal(diagrams(words + flow, moved.index, before)[0].mark, 9)

  const from = {kind: 'note', owner: 'n1', diagram: first.id, revision: 1}
  const find = source => (source === flow.trimEnd() ? from : null)
  const twice = words + flow + words + flow
  const pasted = diagrams(twice, held.edit(twice).index, before, find)
  assert.equal(pasted[0].id, first.id)
  assert.notEqual(pasted[1].id, first.id)
  assert.deepEqual(
    pasted.map(one => one.from),
    [null, from]
  )
  const elsewhere = note(words + flow)
  assert.deepEqual(diagrams(elsewhere.text, elsewhere.index, [], find)[0].from, from)
})

test('edit and move in one edit keep the ID', () => {
  const held = note(flow + words + 'end\n')
  const after = 'start\n\n' + words + flow + 'the end\n'
  assert.equal(held.edit(after).drawings[0].id, held.index.blocks[0].id)
})

test('one edit is a move, everything else a copy', () => {
  const held = note(flow + words + other)
  const swapped = held.edit(other + words + flow)
  const [a, b] = held.drawn.map(one => one.id)
  assert.deepEqual(
    swapped.drawings.map(block => block.id),
    [b, a]
  )
})

test('a later paste has a new ID', () => {
  const newId = ids()
  const start = flow + words
  const index = indexBlocks(start, {newId, revision: 1})
  const cut = reindex(index, start, words, {newId, revision: 2})
  const pasted = reindex(cut, words, words + flow, {newId, revision: 3})
  assert.notEqual(pasted.blocks.at(-1).id, index.blocks[0].id)
})

test('a new drawing gets the mark of its rows, and a row without a mark gets it too', () => {
  const held = note(flow)
  assert.deepEqual(held.drawn, [{id: 'k1', title: '', mark: 3, from: null}])
  assert.equal(diagrams(flow, held.index, [{id: 'k1', title: ''}])[0].mark, 3)
})

const apply = (held, ops, more = {}) =>
  patchText(held.text, held.index, ops, {diagram: patchDiagram, diagrams: held.drawn, ...more})

test('two drawings in one note: an op with a bare ID that both have is refused', () => {
  const held = note(flow + words + other)
  const label = node => apply(held, [{op: 'set-label', node, label: 'z'}])
  assert.deepEqual(label('A'), {ok: false, code: 'invalid_input', at: 'node'})
  assert.equal(label('C').ok, true)
  const [, second] = held.drawn
  const named = label(second.id + '.A')
  assert.equal(named.text, held.text.replace('"x"', '"z"'))
  assert.deepEqual(named.touched, [second.id])
  assert.deepEqual(label('nothing.A'), {ok: false, code: 'invalid_input', at: 'node'})
})

test('patchText hands the mark of the block to diagram: the ID of a deleted highest shape is not given again', () => {
  const held = note(words + flow)
  const block = held.index.blocks.at(-1).id
  const op = {op: 'split-edge', edge: 'C', node: {label: 'q'}, keep: 'first'}
  const made = apply(held, [op, {op: 'set-label', node: block + '.J', label: 'r'}], {
    diagrams: [{id: block, mark: 9}]
  })
  assert.equal(made.ok, true)
  assert.match(made.text, /\nJ box \d+ \d+ 132 64 "r"\nK arrow J -> B ""\n/)
})

test('a caller without a diagram function gets unsupported', () => {
  const held = note(flow)
  const made = patchText(held.text, held.index, [{op: 'set-label', node: 'A', label: ''}], {diagram: null})
  assert.equal(made.code, 'unsupported')
})
