import {test} from 'node:test'
import assert from 'node:assert/strict'
import {project} from '../../web/diagram-model.js'
import {compare, nextId, patchDiagram, rebase, renumber} from '../../web/diagram-patch.js'

const drawing = (...rows) => ['```luma-diagram', 'canvas 960 600', ...rows, '```'].join('\n')
const read = (source, mark = 0) => project(source, {id: 'd', revision: 1, mark})
const patch = (source, op, mark = 0) => patchDiagram({source, id: 'd', revision: 1, mark}, op)
const split = (edge, more = {}) => ({op: 'split-edge', edge, node: {label: 'QA'}, keep: 'first', ...more})
const rows = source => source.split('\n').slice(2, -1)

const release = drawing(
  'A box 40 40 132 64 "Build"',
  'B box 600 40 132 64 "Ship"',
  'C arrow A -> B "Approved" instructions "Only when green"',
  'D box 40 400 132 64 "Notes"  '
)

test('split the arrow with the label Approved: its label, ID and instructions stay on the source side, the new half has none, and every other row is byte for byte the same', () => {
  const made = patch(release, split('d.C'))
  assert.equal(made.ok, true)
  assert.deepEqual(made.made, {node: 'd.E', edge: 'd.F'})
  assert.equal(made.crossing, false)
  const after = rows(made.source)
  assert.deepEqual([after[0], after[1], after[3]], [rows(release)[0], rows(release)[1], rows(release)[3]])
  assert.equal(after[2], 'C arrow A -> E "Approved" instructions "Only when green"')
  assert.match(after[4], /^E box \d+ \d+ 132 64 "QA"$/)
  assert.equal(after[5], 'F arrow E -> B ""')
  assert.equal(made.mark, 6)
})

test('keep second leaves the label and ID on the half that reaches the target', () => {
  const made = patch(release, split('C', {keep: 'second'}))
  const after = rows(made.source)
  assert.equal(after[2], 'C arrow E -> B "Approved" instructions "Only when green"')
  assert.equal(after[5], 'F arrow A -> E ""')
})

test('line ends and the space around the block are kept', () => {
  const source = release.replaceAll('\n', '\r\n') + '\r\n'
  const made = patch(source, split('C'))
  assert.ok(made.source.endsWith('\r\n```\r\n'))
  assert.equal(made.source.split('\r\n').length, source.split('\r\n').length + 2)
  assert.doesNotMatch(made.source.replaceAll('\r\n', ''), /[\r\n]/)
})

test('a node in the way: one bend, or crossing true. No other node moves. A full canvas: invalid_input at space', () => {
  const source = drawing(
    'A box 0 260 100 60 "a"',
    'B box 860 260 100 60 "b"',
    'C box 230 250 80 80 "wall"',
    'D arrow A -> B ""'
  )
  const made = patch(source, split('D'))
  const after = read(made.source)
  assert.deepEqual(rows(made.source).slice(0, 3), rows(source).slice(0, 3))
  const bent = after.edges.filter(edge => edge.via)
  assert.ok(made.crossing || bent.length === 1)
  const full = []
  for (let y = 0; y + 90 <= 600; y += 100) for (let x = 0; x + 120 <= 960; x += 120) full.push([x, y])
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const packed = drawing(
    ...full.map(([x, y], i) => `${letters[i % 26]}${i > 25 ? 1 : ''} box ${x} ${y} 120 90 ""`),
    'Z9 arrow A -> B ""'
  )
  assert.deepEqual(patch(packed, split('Z9')), {ok: false, code: 'invalid_input', at: 'space'})
})

test('a bend of the old arrow stays with the half on whose side it lies', () => {
  // The middle of this arrow is its bend, which a node covers, so the new node goes beside it.
  const source = drawing(
    'A box 0 0 100 60 "a"',
    'B box 860 0 100 60 "b"',
    'C box 400 270 160 60 "c"',
    'D arrow A -> B via 480,300 ""'
  )
  const made = patch(source, split('D'))
  assert.equal(made.ok, true)
  assert.equal(read(made.source).edges.filter(edge => edge.via?.join() === '480,300').length, 1)
})

test('the new ID is above every ID that was ever there, also after the highest row was deleted. After Z99 null', () => {
  const made = patch(release, split('C'), 20)
  assert.deepEqual(made.made, {node: 'd.U', edge: 'd.V'})
  assert.deepEqual(patch(release, split('C', {node: {id: 'd.B', label: ''}})).made, {node: 'd.E', edge: 'd.F'})
  assert.deepEqual(patch(release, split('C', {node: {id: 'K', label: ''}})).made, {node: 'd.K', edge: 'd.L'})
  assert.deepEqual(nextId(26), {own: 'A0', mark: 27})
  assert.deepEqual(nextId(2625), {own: 'Z99', mark: 2626})
  assert.equal(nextId(2626), null)
  assert.deepEqual(patch(release, split('C'), 2625), {ok: false, code: 'invalid_input', at: 'ids'})
})

test('mark 0 beside A and B gives C, and an empty drawing gives A', () => {
  assert.equal(nextId(2).own, 'C')
  assert.equal(nextId(0).own, 'A')
  const two = drawing('A box 0 0 100 60 ""', 'B line 0,300 -- 90,300 ""')
  assert.equal(patch(two, {op: 'set-label', node: 'A', label: 'x'}).mark, 2)
})

test('set-label rewrites the label alone, of a node or an edge', () => {
  const made = patch(release, {op: 'set-label', node: 'd.C', label: 'Say "yes"'})
  assert.deepEqual(made.made, null)
  assert.equal(rows(made.source)[2], 'C arrow A -> B "Say \\"yes\\"" instructions "Only when green"')
  assert.equal(rows(patch(release, {op: 'set-label', node: 'D', label: ''}).source)[3], 'D box 40 400 132 64 ""  ')
})

test('an op on an unsupported block: unsupported', () => {
  const made = patch(drawing('A hexagon 0 0 100 60 ""'), {op: 'set-label', node: 'A', label: ''})
  assert.equal(made.code, 'unsupported')
})

test('a wrong edge, shape, label or keep is refused with its place', () => {
  const at = op => patch(release, op).at
  assert.equal(at(split('A')), 'edge')
  assert.equal(at(split('C', {keep: 'both'})), 'keep')
  assert.equal(at(split('C', {node: {label: 'x\ny'}})), 'label')
  assert.equal(at({op: 'set-label', node: 'Q', label: ''}), 'node')
  assert.equal(at({op: 'move'}), 'op')
})

test('81 rows, 8,001 characters: refused with the place', () => {
  const refused = {ok: false, code: 'invalid_input', at: 'size'}
  const many = n => drawing(...Array.from({length: n}, (_, i) => `A${i} box 0 0 100 60 ""`))
  assert.deepEqual(patch(many(81), split('C')), refused)
  assert.deepEqual(patch(release + ' '.repeat(8001 - release.length), split('C')), refused)
  const nearly = drawing(...rows(release), ...Array.from({length: 75}, (_, i) => `E${i} line 0,590 -- 9,590 ""`))
  assert.deepEqual(patch(nearly, split('C')), refused)
})

test('compare finds an arrow that was turned, a label that changed and a node that moved beside the op', () => {
  const op = split('d.C')
  const before = read(release)
  const after = patch(release, op).source
  assert.deepEqual(compare(before, read(after), [op]), {ok: true})
  const found = (from, to) => compare(before, read(after.replace(from, to)), [op])
  assert.deepEqual(found('E -> B', 'B -> E'), {ok: false, at: 'd.F'})
  assert.deepEqual(found('"Build"', '"Built"'), {ok: false, at: 'd.A'})
  assert.deepEqual(found('A box 40 40', 'A box 41 40'), {ok: false, at: 'd.A'})
  assert.deepEqual(compare(before, before, [op]), {ok: false, at: 'd.E'})
})

test('rebase: another node was added or this one moved, good. Label, end or existence changed, stale_revision', () => {
  const base = read(release)
  const judge = (now, op = split('d.C')) => rebase({base, now: read(now)}, [op])
  assert.deepEqual(judge(release.replace('A box 40', 'A box 50')), {ok: true})
  assert.deepEqual(judge(drawing(...rows(release), 'E box 300 300 100 60 "new"')), {ok: true})
  const stale = {ok: false, code: 'stale_revision', at: 'd.C'}
  assert.deepEqual(judge(release.replace('"Approved"', '"Rejected"')), stale)
  assert.deepEqual(judge(release.replace('A -> B', 'A -> D')), stale)
  assert.deepEqual(judge(drawing(...rows(release).filter(row => !row.startsWith('C ')))), stale)
  assert.deepEqual(judge(release.replace('"Build"', '"Test"')), {ok: false, code: 'stale_revision', at: 'd.A'})
  assert.deepEqual(judge(release.replace('"Notes"', '"x"'), {op: 'set-label', node: 'D', label: 'y'}), {
    ok: false,
    code: 'stale_revision',
    at: 'd.D'
  })
})

test('renumber of a drawing with Z99: IDs from A on, and every arrow has its ends', () => {
  const source = drawing('Z99 box 0 0 100 60 "Z99"', 'Q7 box 200 0 100 60 ""', 'B arrow Z99 -> Q7 via 150,90 "Z99"')
  assert.equal(
    renumber(source),
    drawing('A box 0 0 100 60 "Z99"', 'B box 200 0 100 60 ""', 'C arrow A -> B via 150,90 "Z99"')
  )
})

test('a split with the shape circle gives a node of 112 by 112 that the grammar reads, 12 away from every node', () => {
  const made = patch(release, split('C', {node: {label: 'QA', shape: 'circle'}}))
  assert.equal(made.ok, true)
  const after = read(made.source)
  const circle = after.nodes.find(node => node.id === made.made.node)
  assert.deepEqual([circle.shape, circle.w, circle.h], ['circle', 112, 112])
  for (const node of after.nodes.filter(node => node !== circle))
    assert.ok(
      circle.x + circle.w + 12 <= node.x ||
        node.x + node.w + 12 <= circle.x ||
        circle.y + circle.h + 12 <= node.y ||
        node.y + node.h + 12 <= circle.y
    )
})
