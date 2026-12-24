// @ts-check
// The checked change of a drawing: split an arrow or set a label, rewriting the rows that the op names and no other
// byte. It also gives the IDs of new shapes, which no row of that drawing ever had. Pure.
import {project, same} from './diagram-model.js'

const W = 960,
  H = 600,
  NODE_W = 132,
  NODE_H = 64,
  CIRCLE = 112,
  GAP = 12,
  ROWS = 80,
  LENGTH = 8000,
  HIGHEST = 26 * 101 // Z99
const shapes = ['box', 'text', 'oval', 'circle', 'diamond', 'human', 'luma', 'machine', 'phase', 'result']
const entities = ['human', 'luma', 'machine', 'phase', 'result']
const idPattern = /^[A-Z][0-9]{0,2}$/
const validLabel = value =>
  typeof value === 'string' && value.length <= 140 && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)

const rankOf = own => 26 * (own.length > 1 ? Number(own.slice(1)) + 1 : 0) + own.charCodeAt(0) - 64
const highest = (projection, mark) =>
  [...projection.nodes, ...projection.edges].reduce((most, shape) => Math.max(most, rankOf(shape.own)), mark)

export function nextId(mark) {
  const rank = mark + 1
  if (rank > HIGHEST) return null
  const number = Math.floor((rank - 1) / 26) - 1
  return {own: String.fromCharCode(65 + ((rank - 1) % 26)) + (number < 0 ? '' : number), mark: rank}
}

// The row in its parts: the words before the label, and everything from the space before the label on.
function parts(row) {
  const at = row.indexOf('"') - 1
  return {head: row.slice(0, at).split(' '), tail: row.slice(at)}
}
const relabelled = (row, label) => row.replace(/"(?:[^"\\]|\\.)*"/, () => JSON.stringify(label)) // the first string of a row is its label

export function renumber(source) {
  const projection = project(source, {id: 'd', revision: 0})
  if (!projection.ok) return source
  const listed = [...projection.nodes, ...projection.edges].sort((a, b) => a.span.start - b.span.start)
  const given = new Map(listed.map((shape, i) => [shape.own, nextId(i)?.own]))
  let made = '',
    at = 0
  for (const {span} of listed) {
    const {head, tail} = parts(source.slice(span.start, span.end))
    const edge = head[1] === 'arrow' || head[1] === 'line'
    for (const i of edge ? [0, 2, 4] : [0]) head[i] = given.get(head[i]) ?? head[i]
    made += source.slice(at, span.start) + head.join(' ') + tail
    at = span.end
  }
  return made + source.slice(at)
}

// ---- geometry
// Where a line meets a node: the middle of its box, or of the figure that stands over the name of an entity.
function anchor({kind, x, y, w, h}) {
  const height = entities.includes(kind) ? h - Math.min(h * 0.4, 44) : h
  return [x + w / 2, y + height / 2]
}
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])

// Whether the segment from a to b touches the box.
function touches(a, b, {x, y, w, h}) {
  let low = 0,
    high = 1
  for (const [start, step, min, max] of [
    [a[0], b[0] - a[0], x, x + w],
    [a[1], b[1] - a[1], y, y + h]
  ]) {
    if (step === 0) {
      if (start < min || start > max) return false
      continue
    }
    const one = (min - start) / step,
      two = (max - start) / step
    low = Math.max(low, Math.min(one, two))
    high = Math.min(high, Math.max(one, two))
  }
  return low <= high
}

// The nodes that a half from one node to another runs over, the two ends aside. A bent half must not turn back
// through either end.
function crosses(from, to, via, nodes) {
  const a = anchor(from),
    b = anchor(to)
  if (!via) return nodes.some(node => node !== from && node !== to && touches(a, b, node))
  return nodes.some(node => (node !== from && touches(a, via, node)) || (node !== to && touches(via, b, node)))
}

// The shortest bend on a grid of 10 with which the half crosses nothing, or null.
function bend(from, to, nodes) {
  const a = anchor(from),
    b = anchor(to)
  let best = /** @type {number[] | null} */ (null),
    length = Infinity
  for (let y = 0; y <= H; y += 10)
    for (let x = 0; x <= W; x += 10) {
      const via = [x, y],
        long = distance(a, via) + distance(via, b)
      if (long >= length || nodes.some(node => touches(via, via, node)) || crosses(from, to, via, nodes)) continue
      best = via
      length = long
    }
  return best
}

// The first free place in rings of 20 around the middle, the nearest of a ring first.
function place([mx, my], w, h, nodes) {
  const left = Math.round(mx - w / 2),
    top = Math.round(my - h / 2)
  const free = (x, y) =>
    x >= 0 &&
    y >= 0 &&
    x + w <= W &&
    y + h <= H &&
    nodes.every(n => x + w + GAP <= n.x || n.x + n.w + GAP <= x || y + h + GAP <= n.y || n.y + n.h + GAP <= y)
  for (let ring = 0; ring <= W / 20 + 1; ring++) {
    const steps = []
    for (let i = -ring; i <= ring; i++)
      for (let j = -ring; j <= ring; j++) if (Math.max(Math.abs(i), Math.abs(j)) === ring) steps.push([i * 20, j * 20])
    steps.sort((a, b) => Math.hypot(...a) - Math.hypot(...b) || b[1] - a[1] || b[0] - a[0])
    for (const [dx, dy] of steps) if (free(left + dx, top + dy)) return {x: left + dx, y: top + dy, w, h}
  }
  return null
}

// How far a point lies from the segment from a to b.
function away(point, a, b) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1]
  const along = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)))
  return distance(point, [a[0] + along * dx, a[1] + along * dy])
}

// ---- the ops
const refused = (at, code = 'invalid_input') => ({ok: false, code, at})
const ownName = (name, id) => (typeof name === 'string' && name.startsWith(id + '.') ? name.slice(id.length + 1) : name)

function setLabel(source, projection, op) {
  const own = ownName(op.node, projection.id)
  const shape = [...projection.nodes, ...projection.edges].find(found => found.own === own)
  if (!shape) return refused('node')
  if (!validLabel(op.label)) return refused('label')
  const {start, end} = shape.span
  return {
    ok: true,
    source: source.slice(0, start) + relabelled(source.slice(start, end), op.label) + source.slice(end),
    made: null,
    crossing: false
  }
}

function splitEdge(source, projection, op, mark) {
  const own = ownName(op.edge, projection.id)
  const edge = projection.edges.find(found => found.own === own)
  if (edge?.kind !== 'arrow' || edge.from.node === null || edge.to.node === null) return refused('edge')
  const shape = op.node?.shape ?? 'box'
  if (!shapes.includes(shape)) return refused('shape')
  const label = op.node?.label
  if (!validLabel(label)) return refused('label')
  if (op.keep !== 'first' && op.keep !== 'second') return refused('keep')

  const asked = ownName(op.node.id, projection.id)
  const node =
    typeof asked === 'string' && idPattern.test(asked) && rankOf(asked) > mark
      ? {own: asked, mark: rankOf(asked)}
      : nextId(mark)
  const half = node && nextId(node.mark)
  if (!node || !half) return refused('ids')

  const from = projection.nodes.find(found => found.id === edge.from.node),
    to = projection.nodes.find(found => found.id === edge.to.node)
  const a = anchor(from),
    b = anchor(to),
    old = edge.via
  // the grammar holds a circle as wide as it is high
  const [width, height] = shape === 'circle' ? [CIRCLE, CIRCLE] : [NODE_W, NODE_H]
  const box = place(old ?? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], width, height, projection.nodes)
  if (!box) return refused('space')
  const added = {kind: shape, ...box}
  const nodes = [...projection.nodes, added]
  // The old bend lies beyond the new node, as seen from the leg of the old arrow that the node is nearer to.
  const kept =
    old && !touches(old, old, added) ? (away(anchor(added), a, old) <= away(anchor(added), old, b) ? 1 : 0) : -1
  let crossing = false
  const [first, second] = [
    [from, added],
    [added, to]
  ].map(([start, end], i) => {
    if (i === kept) {
      crossing ||= crosses(start, end, old, nodes)
      return old
    }
    if (!crosses(start, end, null, nodes)) return null
    const via = bend(start, end, nodes)
    crossing ||= !via
    return via
  })

  const {span} = edge
  const {tail} = parts(source.slice(span.start, span.end))
  const row = (id, source, target, via, rest) =>
    [id, 'arrow', source, '->', target, ...(via ? ['via', via.join(',')] : [])].join(' ') + rest
  const keeps = op.keep === 'first'
  const stays = keeps ? row(edge.own, from.own, node.own, first, tail) : row(edge.own, node.own, to.own, second, tail)
  const fresh = keeps ? row(half.own, node.own, to.own, second, ' ""') : row(half.own, from.own, node.own, first, ' ""')
  const drawn = [node.own, shape, box.x, box.y, box.w, box.h, JSON.stringify(label)].join(' ')

  // the two new rows go behind the last row, in its line end
  const last = Math.max(...[...projection.nodes, ...projection.edges].map(found => found.span.end))
  const eol = source.startsWith('\r\n', last) ? '\r\n' : '\n'
  const at = last + eol.length
  return {
    ok: true,
    source:
      source.slice(0, span.start) + stays + source.slice(span.end, at) + drawn + eol + fresh + eol + source.slice(at),
    made: {node: projection.id + '.' + node.own, edge: projection.id + '.' + half.own},
    crossing
  }
}

const tooLarge = source => source.length > LENGTH || source.trim().split(/\r?\n/).length > ROWS + 3

export function patchDiagram({source, id, revision, mark = 0}, op) {
  if (op?.op !== 'split-edge' && op?.op !== 'set-label') return refused('op')
  if (tooLarge(source)) return refused('size')
  const projection = project(source, {id, revision, mark})
  if (!projection.ok) return refused('source', 'unsupported')
  const above = highest(projection, mark)
  const made = op.op === 'set-label' ? setLabel(source, projection, op) : splitEdge(source, projection, op, above)
  if (!made.ok) return made
  if (tooLarge(made.source)) return refused('size')
  const after = project(made.source, {id, revision})
  if (!after.ok) return refused('source')
  return {...made, mark: highest(after, above)}
}

// ---- judging a change
// A shape as one string. A line has no direction, and without geometry a point says only that it names no node.
function described(shape, geometry) {
  if (!shape.from) {
    const {kind, label, instructions, platform, x, y, w, h} = shape
    return JSON.stringify([kind, label, instructions, platform, ...(geometry ? [x, y, w, h] : [])])
  }
  const ends = [shape.from, shape.to].map(end => JSON.stringify(end.node ?? (geometry ? end.point : null)))
  if (shape.kind === 'line') ends.sort()
  return JSON.stringify([shape.kind, shape.label, shape.instructions, ends, ...(geometry ? [shape.via] : [])])
}
const byId = projection => new Map([...projection.nodes, ...projection.edges].map(shape => [shape.id, shape]))
const namedBy = (op, id) => id + '.' + ownName(op.op === 'split-edge' ? op.edge : op.node, id)

// after is good where it is before with the ops applied: by meaning everywhere, and in place for every shape that
// no op names.
export function compare(before, after, ops) {
  let {source, mark} = before
  for (const op of ops) {
    const made = patchDiagram({source, id: before.id, revision: before.revision, mark}, op)
    if (!made.ok) return {ok: false, at: made.at}
    ;({source, mark} = made)
  }
  const wanted = project(source, before)
  if (!wanted.ok || !after.ok) return {ok: false, at: before.id}
  const named = new Set(ops.map(op => namedBy(op, before.id)))
  const old = byId(before),
    expected = byId(wanted),
    found = byId(after)
  for (const id of new Set([...expected.keys(), ...found.keys()])) {
    const one = expected.get(id),
      two = found.get(id),
      held = old.get(id)
    if (!one || !two || described(one, false) !== described(two, false)) return {ok: false, at: id}
    // an end of an unnamed row is a node ID or a point, so this reads its own geometry alone
    if (held && !named.has(id) && described(held, true) !== described(two, true)) return {ok: false, at: id}
  }
  return same(wanted, after) ? {ok: true} : {ok: false, at: before.id}
}

// The ops made on base may be made on now, where everything that they name still says what it said.
export function rebase({base, now}, ops) {
  if (base.source === now.source && base.mark === now.mark) return {ok: true}
  const old = byId(base),
    present = byId(now)
  for (const op of ops) {
    const name = namedBy(op, base.id)
    const shape = old.get(name)
    for (const id of [name, shape?.from?.node, shape?.to?.node]) {
      if (!id) continue
      const one = old.get(id),
        two = present.get(id)
      // a point that was moved is another end; a node that was moved is the same node
      const says = found =>
        described(found, false) + (found.from ? JSON.stringify([found.from.point, found.to.point]) : '')
      if (!one || !two || says(one) !== says(two)) return {ok: false, code: 'stale_revision', at: id}
    }
  }
  return {ok: true}
}
