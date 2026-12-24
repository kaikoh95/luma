// What a drawing says: a block of the grammar read into nodes, edges and the span of each row, and typed questions
// answered from its arrows. The source stays the truth and nothing here writes it. The reader is the grammar of
// web/diagram.js as it stood, frozen: a change there does not change what an old block means here. It imports nothing.

const header = '```luma-diagram',
  canvas = 'canvas 960 600',
  fence = '```',
  W = 960,
  H = 600
const nodeKinds = ['box', 'text', 'oval', 'circle', 'diamond', 'human', 'luma', 'machine', 'phase', 'result']
const platforms = ['macos', 'windows', 'linux', 'ios', 'ipados', 'android']
const idPattern = /^[A-Z][0-9]{0,2}$/
const validLabel = value =>
  typeof value === 'string' && value.length <= 140 && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)
const validInstructions = value =>
  typeof value === 'string' &&
  value.length <= 400 &&
  !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value.replaceAll('\n', ''))
const objectText = /^("(?:[^"\\]|\\.)*")(?: instructions ("(?:[^"\\]|\\.)*"))?[ \t]*$/
const isEdge = kind => kind === 'line' || kind === 'arrow'

// The lines of the block without the white space around it, each with its place in source.
function linesOf(source) {
  const text = source.trim(),
    base = source.length - source.trimStart().length
  const first = source.slice(0, base).split('\n').length
  const lines = [],
    ends = /\r?\n/g
  let at = 0,
    found
  do {
    found = ends.exec(text)
    const line = text.slice(at, found ? found.index : text.length)
    lines.push({text: line, number: first + lines.length, span: {start: base + at, end: base + at + line.length}})
    at = ends.lastIndex
  } while (found)
  return lines
}

// One row -> {own, kind, label, instructions, ...} with ends that still name own IDs, or null.
function readRow(line) {
  const start = line.indexOf('"')
  if (start < 1 || line[start - 1] !== ' ') return null
  const [own, kind, ...parts] = line.slice(0, start - 1).split(' ')
  const text = objectText.exec(line.slice(start))
  if (!idPattern.test(own) || !text) return null
  let label,
    instructions = null
  try {
    label = JSON.parse(text[1])
    if (text[2] !== undefined) {
      instructions = JSON.parse(text[2])
      if (!validInstructions(instructions)) return null
    }
  } catch {
    return null
  }
  if (!validLabel(label)) return null
  if (!isEdge(kind)) {
    const platform = kind === 'machine' && parts.length === 5 && platforms.includes(parts[4]) ? parts.pop() : null
    if (!nodeKinds.includes(kind) || parts.length !== 4 || !parts.every(p => /^\d{1,3}$/.test(p))) return null
    const [x, y, w, h] = parts.map(Number)
    if (w < 30 || h < 24 || x + w > W || y + h > H || (kind === 'circle' && w !== h)) return null
    return {own, kind, shape: kind, label, instructions, platform, x, y, w, h}
  }
  const point = p => {
    if (idPattern.test(p)) return p
    if (!/^\d{1,3},\d{1,3}$/.test(p)) return null
    const [x, y] = p.split(',').map(Number)
    return x <= W && y <= H ? [x, y] : null
  }
  let via = null
  if (parts.length === 5 && parts[3] === 'via') {
    via = point(parts[4])
    if (!Array.isArray(via)) return null
  } else if (parts.length !== 3) return null
  if (parts[1] !== (kind === 'arrow' ? '->' : '--')) return null
  const a = point(parts[0]),
    b = point(parts[2])
  if (!a || !b || String(a) === String(b)) return null
  return {own, kind, a, b, via, label, instructions}
}

export function project(source, {id, revision, mark = 0}) {
  const unsupported = line => ({ok: false, code: 'unsupported', line, source})
  if (typeof source !== 'string' || source.length > 8000) return unsupported(1)
  const rows = linesOf(source)
  if (rows[0].text !== header) return unsupported(rows[0].number)
  if (rows[1]?.text !== canvas) return unsupported((rows[1] ?? rows[0]).number)
  const last = rows.at(-1)
  if (rows.length < 4 || last.text !== fence) return unsupported(last.number)
  const body = rows.slice(2, -1)
  if (body.length > 80) return unsupported(body[80].number)
  const full = own => id + '.' + own
  const read = new Map()
  for (const {text, number, span} of body) {
    const row = readRow(text)
    if (!row || read.has(row.own)) return unsupported(number)
    read.set(row.own, {row, number, span})
  }
  const nodes = [],
    edges = [],
    order = []
  for (const {row, number, span} of read.values()) {
    const {own, a, b, ...rest} = row
    order.push(full(own))
    if (!isEdge(row.kind)) {
      nodes.push({id: full(own), own, ...rest, span})
      continue
    }
    const ends = []
    for (const p of [a, b]) {
      if (Array.isArray(p)) {
        ends.push({node: null, point: p})
        continue
      }
      const target = read.get(p)
      if (!target || isEdge(target.row.kind)) return unsupported(number)
      ends.push({node: full(p), point: null})
    }
    edges.push({
      id: full(own),
      own,
      kind: rest.kind,
      from: ends[0],
      to: ends[1],
      via: rest.via,
      label: rest.label,
      instructions: rest.instructions,
      span
    })
  }
  return {ok: true, id, revision, source, nodes, edges, order, mark, groups: [], ports: []}
}

// Each shape as one string under its own ID, so that neither the order of rows nor the ID of the block counts.
function shapes(projection, geometry) {
  const own = new Map(projection.nodes.map(node => [node.id, node.own]))
  const made = new Map()
  for (const n of projection.nodes)
    made.set(
      n.own,
      JSON.stringify([n.kind, n.label, n.instructions, n.platform, ...(geometry ? [n.x, n.y, n.w, n.h] : [])])
    )
  for (const e of projection.edges) {
    // a point is geometry: without it, all that is left of such an end is that it names no node
    const ends = [e.from, e.to].map(end =>
      JSON.stringify(end.node === null ? [geometry ? end.point : null] : own.get(end.node))
    )
    // a line has no direction
    if (e.kind === 'line') ends.sort()
    made.set(e.own, JSON.stringify([e.kind, e.label, e.instructions, ends, ...(geometry ? [e.via] : [])]))
  }
  return made
}
const equal = (a, b, geometry) => {
  const one = shapes(a, geometry),
    two = shapes(b, geometry)
  return one.size === two.size && [...one].every(([own, shape]) => two.get(own) === shape)
}
export const same = (a, b) => equal(a, b, false)
export const sameDrawing = (a, b) => equal(a, b, true)

// ---- the arrows
const indexes = new WeakMap()
// An arrow with a node at both ends is the one thing that says an order. A line, a point and a place say none.
export function adjacency(projection) {
  let made = indexes.get(projection)
  if (made) return made
  made = {out: new Map(), in: new Map()}
  const add = (map, id, edge) => (map.has(id) ? map.get(id).push(edge) : map.set(id, [edge]))
  for (const edge of projection.edges) {
    if (edge.kind !== 'arrow' || edge.from.node === null || edge.to.node === null) continue
    add(made.out, edge.from.node, edge)
    add(made.in, edge.to.node, edge)
  }
  indexes.set(projection, made)
  return made
}
const arrows = diagram => [...adjacency(diagram).out.values()].flat().sort((a, b) => a.span.start - b.span.start)

// ---- the questions
const queries = ['find', 'after', 'before', 'branches', 'path', 'reachable']
const keptWays = 100

class Refused extends Error {
  constructor(code, at = null, candidates = []) {
    super(code)
    this.answer = {ok: false, code, at, candidates}
  }
}
const refuse = (code, at, candidates) => {
  throw new Refused(code, at, candidates)
}

// The nodes that a name fits, in each diagram: a whole ID, or else in each diagram its own ID, or else its label.
// double: a label that fits several nodes of one diagram, or an own ID that stands in several diagrams.
function resolve(diagrams, name, required = true) {
  if (name === undefined) return {matches: diagrams.map(diagram => ({diagram, nodes: []})), double: false}
  const whole = diagrams.map(diagram => ({diagram, nodes: diagram.nodes.filter(node => node.id === name)}))
  if (whole.some(match => match.nodes.length)) return {matches: whole, double: false}
  let owns = 0,
    labels = false
  const matches = diagrams.map(diagram => {
    let nodes = diagram.nodes.filter(node => node.own === name)
    if (nodes.length) owns++
    else {
      nodes = diagram.nodes.filter(node => node.label === name)
      labels ||= nodes.length > 1
    }
    return {diagram, nodes}
  })
  if (required && !matches.some(match => match.nodes.length)) refuse('not_found')
  return {matches, double: owns > 1 || labels}
}

const title = diagram => ({id: diagram.id, title: ''})
const candidate = (diagram, edge, partial) => {
  const end = ({node}) => ({id: node, label: diagram.nodes.find(found => found.id === node).label})
  return {id: edge.id, diagram: title(diagram), from: end(edge.from), to: end(edge.to), label: edge.label, partial}
}

// The nodes from which one of the ends can be reached, the ends among them.
function leading(diagram, ends) {
  const into = adjacency(diagram).in
  const found = new Set(ends)
  for (const node of found) for (const edge of into.get(node) ?? []) found.add(edge.from.node)
  return found
}

// The simple ways from the starts to one of the ends, a hundred of each diagram at most. The visited set is that of the way walked so far. An arrow into
// a node that no end can be reached from is not walked. search.cut: a bound left an arrow untried.
function ways(diagram, starts, ends, label, search) {
  const out = adjacency(diagram).out,
    viable = leading(diagram, ends),
    found = []
  const walk = (node, edges, visited) => {
    for (const edge of out.get(node) ?? []) {
      const to = edge.to.node
      if (!viable.has(to) || visited.has(to) || (!edges.length && label !== undefined && edge.label !== label)) continue
      if (found.length >= keptWays || search.steps <= 0) {
        search.cut = true
        return
      }
      search.steps--
      const next = [...edges, edge]
      if (ends.has(to)) {
        found.push({diagram, edges: next})
        continue
      }
      visited.add(to)
      walk(to, next, visited)
      visited.delete(to)
    }
  }
  for (const start of starts) walk(start.id, [], new Set([start.id]))
  return found
}

// Everything that can be reached, breadth first. A node is taken up once, so a loop is walked once.
function reach(diagram, starts) {
  const out = adjacency(diagram).out,
    visited = new Set(starts),
    queue = [...visited],
    edges = []
  for (let next = 0; next < queue.length; next++) {
    for (const edge of out.get(queue[next]) ?? []) {
      edges.push(edge)
      if (!visited.has(edge.to.node)) {
        visited.add(edge.to.node)
        queue.push(edge.to.node)
      }
    }
  }
  return {ids: queue, edges}
}

// One way is wanted: two that fit give a choice between the first arrows in which the ways differ. A cut search
// cannot say that there is no way, so it never answers not_found or stale_revision.
function oneWay(all, choice, cut = false) {
  const none = code => refuse(cut ? 'limit_reached' : code)
  if (!all.length) none(choice === null ? 'not_found' : 'stale_revision')
  let fit = all
  if (choice !== null) {
    fit = all.filter(way => way.edges.some(edge => edge.id === choice))
    if (!fit.length) none('stale_revision')
    const order = way => way.edges.map(edge => edge.id).join(' ')
    fit = [fit.toSorted((a, b) => a.edges.length - b.edges.length || (order(a) < order(b) ? -1 : 1))[0]]
  }
  if (fit.length > 1) {
    let at = 0
    while (fit.every(way => way.edges[at]?.id === fit[0].edges[at]?.id)) at++
    const first = new Map(fit.map(way => [way.edges[at].id, candidate(way.diagram, way.edges[at], cut)]))
    refuse('ambiguous', null, [...first.values()])
  }
  const [{diagram, edges}] = fit
  return {found: [{diagram, ids: [edges[0].from.node, ...edges.map(edge => edge.to.node)], edges}], cut}
}

// -> {found:[{diagram, ids, edges}], cut}
function answer(diagrams, {query, node, to, label}, choice, steps) {
  const {matches, double} = resolve(diagrams, node)
  const here = matches.filter(match => match.nodes.length)
  const labelled = edge => label === undefined || edge.label === label

  if (query === 'path') {
    const ends = resolve(diagrams, to, false).matches
    const search = {steps, cut: false}
    const all = matches.flatMap(({diagram, nodes}, i) =>
      nodes.length && ends[i].nodes.length
        ? ways(diagram, nodes, new Set(ends[i].nodes.map(found => found.id)), label, search)
        : []
    )
    return oneWay(all, choice, search.cut)
  }
  if (query === 'after' && label !== undefined) {
    return oneWay(
      here.flatMap(({diagram, nodes}) =>
        nodes
          .flatMap(start => adjacency(diagram).out.get(start.id) ?? [])
          .filter(labelled)
          .sort((a, b) => a.span.start - b.span.start)
          .map(edge => ({diagram, edges: [edge]}))
      ),
      choice
    )
  }
  if (query === 'find') {
    return {
      found: matches
        .map(({diagram, nodes}) => {
          const edges =
            label === undefined ? (node === undefined ? arrows(diagram) : []) : arrows(diagram).filter(labelled)
          const ids =
            node !== undefined
              ? nodes.map(found => found.id)
              : label === undefined
                ? diagram.nodes.map(found => found.id)
                : edges.flatMap(edge => [edge.from.node, edge.to.node])
          return {diagram, ids, edges}
        })
        .filter(found => found.ids.length || found.edges.length)
    }
  }
  // the side of an arrow that the named node is on
  const [near, far] = query === 'before' ? ['to', 'from'] : ['from', 'to']
  const touching = (diagram, ids) =>
    arrows(diagram).filter(edge => ids.includes(edge[near].node) && (query === 'reachable' || labelled(edge)))
  let asked = here.map(({diagram, nodes}) => ({diagram, ids: nodes.map(found => found.id)}))
  if (double) {
    const offered = asked.flatMap(({diagram, ids}) => touching(diagram, ids).map(edge => ({diagram, edge})))
    // where no arrow touches them there is nothing to choose between, and the nodes are listed
    if (offered.length) {
      if (choice === null)
        refuse(
          'ambiguous',
          null,
          offered.map(({diagram, edge}) => candidate(diagram, edge, false))
        )
      const chosen = offered.find(({edge}) => edge.id === choice)
      if (!chosen) refuse('stale_revision')
      asked = [{diagram: chosen.diagram, ids: [chosen.edge[near].node]}]
    }
  }
  return {
    found: asked.map(({diagram, ids}) => {
      if (query === 'reachable') return {diagram, ...reach(diagram, ids)}
      const edges = touching(diagram, ids)
      return {diagram, ids: [...ids, ...edges.map(edge => edge[far].node)], edges}
    })
  }
}

// FNV-1a, so that a cursor tells one question from another and names no content.
function mark32(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(16)
}

// One page of what was found: limit counts nodes and edges together, item by item, its nodes first.
function page(found, start, limit) {
  let at = 0
  const taken = list => {
    const part = list.slice(Math.max(0, start - at), Math.max(0, start + limit - at))
    at += list.length
    return part
  }
  const items = []
  for (const {diagram, ids, edges} of found) {
    const byId = new Map(diagram.nodes.map(node => [node.id, node]))
    const nodes = taken([...new Set(ids)]).map(id => {
      const {label, shape} = byId.get(id)
      return {id, label, shape}
    })
    const drawn = taken(edges).map(({id, from, to, label}) => ({id, from: from.node, to: to.node, label}))
    if (nodes.length || drawn.length) items.push({diagram: title(diagram), nodes, edges: drawn})
  }
  return {items, omitted: Math.max(0, at - start - limit)}
}

export function ask(projections, question, {limit = 50, steps = 20000, cursor} = {}) {
  const {query, node, to, label, choice = null} = question
  try {
    if (!queries.includes(query)) refuse('invalid_input', 'query')
    if (!Number.isInteger(limit) || limit < 1) refuse('invalid_input', 'limit')
    const diagrams = projections.filter(projection => projection.ok)
    if (!diagrams.length) refuse('not_found')
    if (query !== 'find' && node === undefined) refuse('invalid_input', 'node')
    if (query === 'path' && to === undefined) refuse('invalid_input', 'to')
    const bound =
      diagrams.map(diagram => encodeURIComponent(diagram.revision)).join(',') +
      '.' +
      mark32(JSON.stringify([diagrams.map(diagram => diagram.id), query, node, to, label, choice]))
    let start = 0
    if (cursor !== undefined && cursor !== null) {
      const form = /^d1\.(\d{1,9})\.(.+)$/.exec(cursor)
      if (!form) refuse('invalid_input', 'cursor')
      if (form[2] !== bound) refuse('stale_revision')
      start = Number(form[1])
    }
    const {found, cut = false} = answer(diagrams, question, choice, steps)
    const {items, omitted} = page(found, start, limit)
    return {
      ok: true,
      items,
      partial: cut || omitted > 0,
      omitted,
      cursor: omitted ? 'd1.' + (start + limit) + '.' + bound : null
    }
  } catch (error) {
    if (error instanceof Refused) return error.answer
    throw error
  }
}
