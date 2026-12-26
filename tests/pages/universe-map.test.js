import assert from 'node:assert/strict'
import test from 'node:test'
import {newUniverse, universeClient} from '../../web/universe-client.js'
import {openUniverseGraph, sealUniverseGraph, universeKey} from '../../web/universe-crypto.js'
import {fakeDocument} from './dom.js'

const {createUniverseMap, universeMap} = await import('../../web/universe-map.js')

const recovery = 'A'.repeat(43)
const scope = 'luma-local:10000000-0000-4000-8000-000000000001'
const ids = {
  a: '20000000-0000-4000-8000-00000000000a',
  b: '20000000-0000-4000-8000-00000000000b',
  c: '20000000-0000-4000-8000-00000000000c',
  d: '20000000-0000-4000-8000-00000000000d',
  one: '30000000-0000-4000-8000-000000000001',
  two: '30000000-0000-4000-8000-000000000002',
  three: '30000000-0000-4000-8000-000000000003',
  arrow: '50000000-0000-4000-8000-000000000001',
  line: '50000000-0000-4000-8000-000000000002',
  held: '50000000-0000-4000-8000-000000000003'
}
const theme = name => 'theme:' + ids[name]
const words = /\p{L}{3,} \p{L}+/u

const entry = (id, title, themes = [], design = 'amber') => ({
  id,
  kind: 'Note',
  title,
  text: 'Text of ' + title,
  source: '',
  tags: [],
  machine: '',
  themes,
  related: [],
  use: 'reference',
  apply: '',
  scope: '',
  design,
  createdAt: '2026-11-01T00:00:00.000Z'
})

// Alpha is in One. Shared is in One and Two, and Two is held to the desk. Free and Other are in no theme. An arrow
// with a label and a bend leads from Free to Other, and a line from Free to Intelligence.
const graphOf = () => ({
  ...newUniverse(),
  entries: [
    entry(ids.a, 'Alpha', [ids.one], 'azure'),
    entry(ids.b, 'Shared', [ids.one, ids.two]),
    entry(ids.c, 'Free', [], 'sage'),
    entry(ids.d, 'Other')
  ],
  themes: [
    {id: ids.one, title: 'One'},
    {id: ids.two, title: 'Two'},
    {id: ids.three, title: 'Three'}
  ],
  machines: [{id: 'desk', name: 'Desk'}],
  edges: [
    {id: ids.arrow, from: ids.c, to: ids.d, kind: 'arrow', label: 'feeds', bend: [10, -6]},
    {id: ids.line, from: ids.c, to: 'intelligence', kind: 'line'},
    {id: ids.held, from: theme('two'), to: 'machine:desk', kind: 'line', scope: true}
  ],
  layout: {[ids.a]: [5, 5], 'machine:desk': [0, 0]},
  sizes: {[theme('one')]: [150, 130]}
})
// Where each item stands on the canvas before its translate: left, top, width, height.
const placesOf = () =>
  new Map([
    ['system', [40, 20, 40, 40]],
    ['intelligence', [140, 20, 60, 60]],
    [theme('one'), [10, 120, 140, 120]],
    [theme('two'), [170, 120, 140, 120]],
    [theme('three'), [10, 280, 140, 120]],
    [ids.a, [30, 160, 60, 50]],
    [ids.b, [230, 40, 60, 50]],
    [ids.c, [180, 300, 60, 50]],
    [ids.d, [250, 360, 60, 50]],
    ['machine:desk', [180, 400, 60, 50]]
  ])

const numbers = text =>
  text
    ? String(text)
        .match(/-?\d+(\.\d+)?(e-?\d+)?/g)
        .map(Number)
    : [0, 0]
const has = (node, name) => node.classList.contains(name)

// A page 320 px wide: a viewport of 320 by 480 over a canvas of 600 by `tall`.
function page(places, tall = 900) {
  const document = fakeDocument({markup: true})
  const frames = new Map()
  const listeners = []
  let frameId = 0
  const window = {
    addEventListener: (type, run) => listeners.push({type, run}),
    removeEventListener: (type, run) => {
      const at = listeners.findIndex(one => one.type === type && one.run === run)
      if (at >= 0) listeners.splice(at, 1)
    },
    requestAnimationFrame: run => {
      frames.set(++frameId, run)
      return frameId
    },
    cancelAnimationFrame: id => frames.delete(id)
  }
  document.defaultView = window

  // An item on its canvas, in pixels of the canvas.
  function local(node, zoom) {
    if (has(node, 'universe-end')) {
      if (node.style.display === 'none') return null
      return [(node.attributes.cx - 7) / zoom, (node.attributes.cy - 7) / zoom, 14 / zoom, 14 / zoom]
    }
    if (has(node, 'universe-edge-hit')) {
      const at = node.attributes.d && numbers(node.attributes.d)
      if (!at) return null
      const [x, y] =
        at.length === 6
          ? [(at[0] + 2 * at[2] + at[4]) / 4, (at[1] + 2 * at[3] + at[5]) / 4]
          : [(at[0] + at[2]) / 2, (at[1] + at[3]) / 2]
      return [(x - 6) / zoom, (y - 6) / zoom, 12 / zoom, 12 / zoom]
    }
    if (has(node, 'universe-glyph')) return local(node.parentNode, zoom)
    const frame =
      has(node, 'universe-grip') || has(node, 'universe-cluster-title') ? local(node.parentNode, zoom) : null
    if (has(node, 'universe-grip')) return frame && [frame[0] + frame[2] - 20, frame[1] + frame[3] - 20, 20, 20]
    if (has(node, 'universe-cluster-title')) return frame && [frame[0], frame[1], frame[2], 24]
    // The grid of many entries stands below the frames, and a node in it at its place in the grid.
    if (has(node, 'universe-flock')) return [0, 200, 448, parseFloat(node.style.height) || 0]
    if (node.parentNode && has(node.parentNode, 'universe-flock')) {
      const [x, y] = numbers(node.style.translate)
      return [parseFloat(node.style.left) + x, 200 + parseFloat(node.style.top) + y, parseFloat(node.style.width), 96]
    }
    const base = places.get(node.dataset.point)
    if (!base) return null
    const [x, y] = numbers(node.style.translate)
    const cluster = node.parentNode?.parentNode
    // What stands in a frame of a theme, or in the middle of the Workflows layer, moves with it.
    const moving = [node.parentNode, cluster].find(
      up => up && (has(up, 'universe-cluster') || has(up, 'universe-heart'))
    )
    const [cx, cy] = moving ? numbers(moving.style.translate) : [0, 0]
    return [
      base[0] + x + cx,
      base[1] + y + cy,
      parseFloat(node.style.width) || base[2],
      parseFloat(node.style.minHeight) || base[3]
    ]
  }
  const rect = (left, top, width, height) => ({left, top, width, height, right: left + width, bottom: top + height})
  function box(node) {
    if (has(node, 'universe-viewport')) return rect(0, 0, 320, 480)
    const canvas = node.closest('.universe-canvas')
    if (!canvas) return rect(0, 0, 0, 0)
    const [x, y] = numbers(canvas.style.translate),
      zoom = parseFloat(canvas.style.scale) || 1
    if (node === canvas) return rect(x, y, 600 * zoom, tall * zoom)
    const at = local(node, zoom)
    return at ? rect(x + at[0] * zoom, y + at[1] * zoom, at[2] * zoom, at[3] * zoom) : rect(0, 0, 0, 0)
  }
  const geometry = node => {
    node.getBoundingClientRect = () => box(node)
    Object.assign(node, {clientLeft: 0, clientTop: 0})
    Object.assign(node, {setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false})
    node.style.removeProperty = name => delete node.style[name]
    Object.defineProperty(node, 'clientWidth', {get: () => box(node).width})
    Object.defineProperty(node, 'clientHeight', {get: () => box(node).height})
    Object.defineProperty(node, 'offsetWidth', {
      get: () => (node.closest('.universe-canvas') === node ? 600 : (local(node, 1)?.[2] ?? 0))
    })
    Object.defineProperty(node, 'offsetHeight', {
      get: () => (node.closest('.universe-canvas') === node ? tall : (local(node, 1)?.[3] ?? 0))
    })
    return node
  }
  const {createElement, createElementNS} = document
  document.createElement = tag => geometry(createElement(tag))
  document.createElementNS = (space, tag) => geometry(createElementNS(space, tag))

  // What lies on top at a point of the page: an end, a grip, a planet, a title, a line, a frame, then the viewport.
  const order = [
    node => has(node, 'universe-end') && !has(node, 'moving'),
    node => has(node, 'universe-grip'),
    node => has(node, 'universe-node') && !has(node, 'universe-culled'),
    node => has(node, 'universe-cluster-title'),
    node => has(node, 'universe-edge-hit'),
    node => has(node, 'universe-cluster')
  ]
  document.elementFromPoint = (x, y) => {
    const viewport = document.body.querySelector('.universe-viewport')
    if (x < 0 || x > 320 || y < 0 || y > 480) return document.body
    const all = viewport.all().filter(node => {
      const r = box(node)
      return r.width && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    })
    for (const fits of order) {
      const found = all.findLast(fits)
      if (found) return found
    }
    return viewport
  }
  globalThis.document = document
  globalThis.requestAnimationFrame = window.requestAnimationFrame
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }

  const viewport = () => document.body.querySelector('.universe-viewport')
  // One pointer event: what the window hears first, then the viewport.
  const send = (
    type,
    {id = 1, x = 0, y = 0, kind = 'touch', shiftKey = false, at = type === 'pointerdown' ? 0 : 500} = {}
  ) => {
    const e = {
      type,
      pointerId: id,
      pointerType: kind,
      clientX: x,
      clientY: y,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      timeStamp: at,
      shiftKey,
      target: document.elementFromPoint(x, y),
      preventDefault() {},
      stopImmediatePropagation() {}
    }
    for (const one of [...listeners]) if (one.type === type) one.run(e)
    for (const run of viewport().listeners[type] ?? []) run(e)
  }
  const frame = () => {
    const waiting = [...frames.values()]
    frames.clear()
    for (const run of waiting) run()
  }
  return {document, send, frame, box, viewport}
}

const turn = () => new Promise(done => setImmediate(done))
async function until(check, what) {
  for (let turns = 0; turns < 20000; turns++) {
    if (check()) return
    await turn()
  }
  assert.fail('It never came: ' + what)
}

// The map on a page that reads the graph again whenever the map says that it changed, as the Universe page does.
async function mount(graph = graphOf(), {mode = 'edit', answer = true, places = placesOf(), tall} = {}) {
  const on = page(places, tall)
  const events = []
  const store = {
    versions: ['70000000-0000-4000-8000-000000000001'],
    row: null,
    gate: null,
    read: async () => ({scope, row: store.row}),
    async write({version, expected, ciphertext}) {
      events.push('write begins')
      await store.gate
      if (store.row.version !== expected) throw Object.assign(Error('stale'), {status: 409})
      store.row = {version, ciphertext}
      store.versions.push(version)
      events.push('write')
    }
  }
  const key = await universeKey(recovery, scope)
  store.row = {version: store.versions[0], ciphertext: await sealUniverseGraph(key, store.versions[0], graph)}
  const client = universeClient(store)
  await client.unlock(recovery)
  const host = on.document.createElement('div')
  on.document.body.append(host)
  let draws = 0
  const draw = async () => {
    map.draw(await client.snapshot())
    draws++
    on.frame()
  }
  const map = createUniverseMap({
    host,
    client,
    universe: null,
    mode,
    devices: () => [{id: 'desk', name: 'Desk'}],
    open: (kind, id) => events.push('open: ' + kind + ' ' + id),
    say: text => events.push('say: ' + text),
    ask: async text => {
      events.push('ask: ' + text)
      return answer
    },
    changed: () => {
      events.push('changed')
      draw()
    }
  })
  await draw()

  const count = name => events.filter(event => event === name).length
  const said = () => events.filter(event => event.startsWith('say: ')).map(event => event.slice(5))
  const item = id => host.all().find(node => has(node, 'universe-node') && node.dataset.point === id)
  const frameOf = name => host.all().find(node => has(node, 'universe-cluster') && node.dataset.point === theme(name))
  const title = name => frameOf(name).querySelector('.universe-cluster-title')
  const hitOf = id => host.all().find(node => node.dataset.connection === id || node.dataset.member === id)
  const lineOf = id => hitOf(id).previousSibling
  const end = which => host.all().find(node => has(node, 'universe-end') && node.dataset.end === which)
  const centre = node => {
    const r = on.box(node)
    return {x: r.left + r.width / 2, y: r.top + r.height / 2}
  }
  const tap = (at, kind = 'touch') => {
    on.send('pointerdown', {...at, kind})
    on.send('pointerup', {...at, kind})
    on.frame()
  }
  const drag = (from, to, kind = 'touch') => {
    on.send('pointerdown', {...from, kind})
    on.send('pointermove', {...to, kind})
    on.frame()
    on.send('pointerup', {...to, kind})
  }
  // A key on a button is a click that no pointer made.
  const press = node => {
    const event = {detail: 0, target: node, stopPropagation() {}, preventDefault() {}}
    for (const run of host.querySelector('.universe-graph').listeners.click) run(event)
  }
  const enter = node => node.onkeydown({key: 'Enter', preventDefault() {}})
  // The next reading of the page after a write, drawn.
  const drawn = async run => {
    const before = draws
    await run()
    await until(() => draws > before, 'the graph drawn again')
  }
  const control = label => host.all().find(node => node.tag === 'button' && node.textContent.trim() === label)
  return {
    ...on,
    map,
    host,
    store,
    events,
    client,
    count,
    said,
    item,
    frameOf,
    title,
    hitOf,
    lineOf,
    end,
    centre,
    tap,
    drag,
    press,
    enter,
    drawn,
    control,
    stored: () => openUniverseGraph(key, store.row)
  }
}
const by = (point, dx, dy) => ({x: point.x + dx, y: point.y + dy})
const near = (actual, expected, within = 1) =>
  assert.ok(Math.abs(actual - expected) <= within, `${actual} is not ${expected}`)

test('touch at 320 px: a drag of a planet writes one edit and one undo step. A cancelled one and one with a second finger in the middle write none, and the planet is where it was', async () => {
  const on = await mount()
  const start = on.centre(on.item(ids.c))

  // A cancelled drag: the planet follows the finger, then it is back.
  on.send('pointerdown', by(start, 3, 2))
  on.send('pointermove', by(start, 33, 22))
  on.frame()
  near(on.centre(on.item(ids.c)).x, start.x + 30)
  on.send('pointercancel', by(start, 33, 22))
  assert.deepEqual(on.centre(on.item(ids.c)), start)

  // A second finger in the middle of a drag moves and zooms nothing and writes nothing.
  const canvas = on.host.querySelector('.universe-canvas')
  on.send('pointerdown', by(start, 3, 2))
  on.send('pointermove', by(start, 33, 22))
  on.frame()
  on.send('pointerdown', {id: 2, x: 300, y: 465})
  on.send('pointermove', {id: 2, x: 240, y: 400})
  on.frame()
  on.send('pointerup', {id: 2, x: 240, y: 400})
  assert.deepEqual([canvas.style.translate, canvas.style.scale], [undefined, undefined])
  assert.deepEqual(on.centre(on.item(ids.c)), by(start, 30, 20))
  assert.equal(on.count('write begins'), 0)
  assert.equal((await on.stored()).layout[ids.c], undefined)

  // The release of the first finger is the one edit.
  await on.drawn(() => on.send('pointerup', by(start, 33, 22)))
  assert.equal(on.count('write'), 1)
  assert.deepEqual((await on.stored()).layout[ids.c], [30, 20])
  assert.deepEqual(on.centre(on.item(ids.c)), by(start, 30, 20))

  // One undo step takes it back, and there is no second one.
  await on.drawn(() => on.map.undo())
  assert.equal((await on.stored()).layout[ids.c], undefined)
  assert.deepEqual(on.centre(on.item(ids.c)), start)
  assert.equal(await on.map.undo(), false)
  await on.drawn(() => on.map.redo())
  assert.deepEqual((await on.stored()).layout[ids.c], [30, 20])
  assert.equal(on.count('write'), 3)
})

test('an entry in two themes drops one and moves to a third on the map. The new effect is shown before, and a wider one asks', async () => {
  const on = await mount()
  const member = ids.b + '|' + theme('one')

  // It drops One: the line of that membership is chosen and removed. It stays held to the desk, so nobody is asked.
  on.tap(on.centre(on.hitOf(member)))
  assert.deepEqual(
    on.host
      .all()
      .filter(node => has(node, 'selected'))
      .map(node => node.dataset.edge),
    ['membership']
  )
  const gone = {key: 'Delete', target: on.hitOf(member), preventDefault() {}}
  await on.drawn(() => on.host.querySelector('.universe-graph').listeners.keydown[0](gone))
  assert.deepEqual((await on.stored()).entries[1].themes, [ids.two])
  assert.equal(on.events.filter(event => event.startsWith('ask: ')).length, 0)
  assert.equal(on.count('write'), 1)

  // It moves to Three, which is held to nothing: the frame lights up, the effect is said, and the wider one asks
  // before anything is written.
  const from = on.centre(on.item(ids.b)),
    to = on.centre(on.frameOf('three'))
  on.send('pointerdown', from)
  on.send('pointermove', to)
  on.frame()
  assert.ok(has(on.frameOf('three'), 'over'))
  const before = on.events.length
  await on.drawn(() => on.send('pointerup', to))
  const after = on.events.slice(before)
  const effect = after.findIndex(event => event.startsWith('say: ') && event.includes('can then be used'))
  const asked = after.findIndex(event => event.startsWith('ask: '))
  const wrote = after.indexOf('write begins')
  assert.ok(effect >= 0 && effect < asked && asked < wrote, after.join(' / '))
  const stored = await on.stored()
  assert.deepEqual(stored.entries[1].themes, [ids.three])
  assert.equal(stored.entries[1].kept, undefined)

  // Both edits were one undo step each.
  await on.drawn(() => on.map.undo())
  assert.deepEqual((await on.stored()).entries[1].themes, [ids.two])
  await on.drawn(() => on.map.undo())
  assert.deepEqual((await on.stored()).entries[1].themes, [ids.one, ids.two])
  assert.equal(await on.map.undo(), false)
})

test('a wider effect that is answered with no writes nothing and puts the planet back', async () => {
  const graph = graphOf()
  graph.entries[1].themes = [ids.two]
  const on = await mount(graph, {answer: false})
  const from = on.centre(on.item(ids.b))
  on.drag(from, on.centre(on.frameOf('three')))
  await until(() => on.events.some(event => event.startsWith('ask: ')), 'the question')
  await until(() => !on.item(ids.b).style.translate, 'the planet back')
  assert.deepEqual(on.centre(on.item(ids.b)), from)
  assert.equal(on.count('write begins'), 0)
  assert.equal(await on.map.undo(), false)
})

test('an end on nothing, a theme on a theme, and a machine or Intelligence dropped into a theme are refused in words, go back and write nothing. No frame lights up for them', async () => {
  const on = await mount()
  const lit = () => ['one', 'two', 'three'].filter(name => has(on.frameOf(name), 'over'))

  // An end on nothing.
  on.tap(on.centre(on.hitOf(ids.line)))
  const end = on.centre(on.end('to'))
  on.drag(end, {x: 300, y: 465})
  await until(() => on.said().length === 2, 'the refusal of an end on nothing')
  assert.match(on.said().at(-1), words)
  assert.deepEqual(on.centre(on.end('to')), end)

  // A theme, a machine and Intelligence, each dropped into the frame of a theme.
  const cases = [
    [on.frameOf('three'), {x: 80, y: 380}, on.centre(on.frameOf('two'))],
    [on.item('machine:desk'), on.centre(on.item('machine:desk')), on.centre(on.frameOf('three'))],
    [on.item('intelligence'), on.centre(on.item('intelligence')), {x: 120, y: 220}]
  ]
  for (const [node, from, to] of cases) {
    const was = on.box(node),
      told = on.said().length
    // With a mouse: a finger on Luma moves the map and not Luma.
    on.send('pointerdown', {...from, kind: 'mouse'})
    on.send('pointermove', {...to, kind: 'mouse'})
    on.frame()
    assert.notDeepEqual(on.box(node), was)
    assert.deepEqual(lit(), [])
    on.send('pointerup', {...to, kind: 'mouse'})
    await until(() => on.said().length > told, 'the refusal in a theme')
    await until(() => on.box(node).left === was.left, 'the item back')
    assert.match(on.said().at(-1), words)
    assert.deepEqual(on.box(node), was)
    assert.deepEqual(lit(), [])
  }
  assert.equal(on.count('write begins'), 0)
  assert.equal(on.store.versions.length, 1)
  assert.equal(await on.map.undo(), false)
})

test('an arrow whose end is moved is still that arrow', async () => {
  const on = await mount()
  on.tap(on.centre(on.hitOf(ids.arrow)))
  const from = on.centre(on.end('to')),
    to = on.centre(on.item(ids.a))
  on.send('pointerdown', from)
  on.send('pointermove', to)
  on.frame()
  assert.ok(has(on.item(ids.a), 'connecting'))
  await on.drawn(() => on.send('pointerup', to))
  const arrow = (await on.stored()).edges.find(edge => edge.id === ids.arrow)
  assert.deepEqual(arrow, {id: ids.arrow, from: ids.c, to: ids.a, kind: 'arrow', label: 'feeds', bend: [10, -6]})
  assert.equal(on.lineOf(ids.arrow).dataset.edge, 'arrow')
  assert.match(on.lineOf(ids.arrow).attributes['marker-end'], /^url\(#/)
  assert.equal(on.count('write'), 1)
})

// What a board shows: each place, each size, each line with its kind, its head, its path and its label.
function shown(board) {
  const all = board.all()
  return {
    places: all
      .filter(node => node.dataset.point)
      .map(node => [node.dataset.point, node.className.trim(), node.style.translate]),
    sizes: all
      .filter(node => has(node, 'universe-cluster') && !has(node, 'universe-builtin'))
      .map(node => [node.style.width, node.style.minHeight]),
    designs: all.filter(node => has(node, 'universe-node')).map(node => [node.dataset.design, node.textContent]),
    lines: all
      .filter(node => node.dataset.edge)
      .map(node => [node.dataset.edge, !!node.attributes['marker-end'], node.attributes.d]),
    labels: all
      .filter(node => has(node, 'universe-edge-label'))
      .map(node => [node.textContent, node.attributes.x, node.attributes.y])
  }
}

test('a map that was saved before opens with the same layout, bends, labels and artwork, and moving a planet changes no restriction', async () => {
  const on = await mount()
  // Today's map of the same graph, with the nodes of today's page.
  const node = (title, id, design, special, kind) => {
    const target = on.document.createElement('button')
    target.className = 'universe-node'
    target.dataset.design = design
    const glyph = on.document.createElement('span')
    glyph.className = 'universe-glyph'
    const label = on.document.createElement('span')
    label.textContent = title
    target.append(glyph, label)
    if (kind) target.append(Object.assign(on.document.createElement('small'), {own: kind}))
    return target
  }
  const today = universeMap({graph: await on.client.snapshot(), node, history: {back: [], forward: []}})
  on.document.body.append(today.board)
  today.restore({zoom: 1})
  on.frame()
  const [now, then] = [shown(on.host.querySelector('.universe-graph')), shown(today.board)]
  assert.deepEqual(now, then)
  assert.deepEqual(now.places.find(([id]) => id === ids.a)[2], '5px 5px')
  assert.deepEqual(now.sizes[0], ['150px', '130px'])
  assert.deepEqual(
    now.labels.map(([text]) => text),
    ['feeds']
  )
  assert.ok(now.lines.every(([kind, head]) => head === (kind !== 'line')))
  // Machines with their glyph and name, as today.
  assert.match(on.item('machine:desk').textContent, /Desk/)
  assert.equal(on.item('machine:desk').firstElementChild.className, 'universe-glyph')
  today.dispose()
  today.board.remove()

  // Moving a planet is a visual edit: nothing but the layout is other than it was.
  const before = await on.stored()
  const from = on.centre(on.item(ids.a))
  await on.drawn(() => on.drag(from, by(from, 20, 10)))
  const after = await on.stored()
  assert.deepEqual(after.layout[ids.a], [25, 15])
  assert.deepEqual({...after, layout: null}, {...before, layout: null})
  assert.deepEqual(await on.client.effect(data => data), {})
})

test('createGestures alone, no pointer code of its own', async () => {
  const on = await mount()
  const viewport = on.viewport()
  for (const name of ['onpointerdown', 'onpointermove', 'onpointerup', 'onpointercancel', 'onlostpointercapture'])
    assert.equal(viewport[name], undefined, name)
  assert.equal(viewport.listeners.pointerdown.length, 1)
  assert.equal(viewport.style.touchAction, 'none')
})

test('keyboard reaches every planet, theme, line and end', async () => {
  const on = await mount()
  const board = on.host.querySelector('.universe-graph')
  // Each planet, the two roots and the machine are buttons, and so is the title of each theme.
  for (const id of [ids.a, ids.b, ids.c, ids.d, 'intelligence', 'system', 'machine:desk'])
    assert.equal(on.item(id).tag, 'button')
  on.press(on.item(ids.c))
  on.press(on.title('three'))
  assert.deepEqual(on.events.slice(-2), ['open: about ' + ids.c, 'open: about ' + theme('three')])

  // Each line can take the focus: the stored ones and the memberships of an entry in several themes.
  const lines = board.all().filter(node => has(node, 'universe-edge-hit'))
  assert.deepEqual(
    lines.map(node => node.dataset.connection || node.dataset.member).sort(),
    [ids.arrow, ids.line, ids.held, ids.b + '|' + theme('one'), ids.b + '|' + theme('two')].sort()
  )
  for (const line of lines) assert.equal(line.attributes.tabindex, 0)

  // Enter chooses a line and shows its two ends behind it, Enter again opens it.
  on.enter(on.hitOf(ids.line))
  assert.deepEqual([on.end('from').style.display, on.end('to').style.display], ['', ''])
  assert.equal(on.hitOf(ids.line).nextSibling, on.end('from'))
  assert.equal(on.end('to').attributes.tabindex, 0)
  on.enter(on.hitOf(ids.line))
  assert.equal(on.events.at(-1), 'open: line ' + ids.line)

  // Enter on an end, then on a planet: the end is there now.
  on.enter(on.end('to'))
  await on.drawn(() => on.press(on.item(ids.d)))
  const line = (await on.stored()).edges.find(edge => edge.id === ids.line)
  assert.deepEqual([line.from, line.to, line.kind], [ids.c, ids.d, 'line'])

  await on.drawn(() => board.listeners.keydown[0]({key: 'Delete', target: on.hitOf(ids.line), preventDefault() {}}))
  assert.equal(
    (await on.stored()).edges.some(edge => edge.id === ids.line),
    false
  )
})

test('line edits on the map: the Line tool adds a line, a bend is one edit, and each is one undo step', async () => {
  const on = await mount()
  on.control('Line').onclick()
  assert.equal(on.control('Line').attributes['aria-pressed'], 'true')
  on.tap(on.centre(on.item(ids.a)))
  assert.ok(has(on.item(ids.a), 'connecting'))
  await on.drawn(() => on.tap(on.centre(on.item(ids.d))))
  const added = (await on.stored()).edges.find(edge => edge.from === ids.a && edge.to === ids.d)
  assert.equal(added.kind, 'line')
  assert.equal(on.control('Line').attributes['aria-pressed'], 'false')
  assert.equal(on.count('open: about ' + ids.a) + on.count('open: about ' + ids.d), 0)

  // The arrow is dragged by its middle: the bend moves by the way of the finger.
  const middle = on.centre(on.hitOf(ids.arrow))
  await on.drawn(() => on.drag(middle, by(middle, 12, 20)))
  const bend = (await on.stored()).edges.find(edge => edge.id === ids.arrow).bend
  near(bend[0], 22, 0.001)
  near(bend[1], 14, 0.001)
  assert.equal(on.count('write'), 2)

  await on.drawn(() => on.map.undo())
  assert.deepEqual((await on.stored()).edges.find(edge => edge.id === ids.arrow).bend, [10, -6])
  await on.drawn(() => on.map.undo())
  assert.equal((await on.stored()).edges.length, 3)
})

test('a new arrow is shown from its start to the pointer before it ends, and a finger draws it in one drag', async () => {
  const on = await mount()
  const preview = () => on.host.all().find(node => has(node, 'universe-end-preview'))
  const from = on.centre(on.item(ids.a))
  on.control('Arrow').onclick()
  on.tap(from, 'mouse')
  assert.ok(!preview().getAttribute('d'))
  on.send('pointermove', {...by(from, 90, 70), kind: 'mouse'})
  assert.match(preview().getAttribute('d'), /^M .+ L /)
  assert.match(preview().getAttribute('marker-end'), /^url/)
  assert.equal(on.count('write'), 0)
  on.control('Arrow').onclick()
  assert.ok(!preview().getAttribute('d'))

  // System takes no line: that is said at the start.
  on.control('Arrow').onclick()
  on.tap(on.centre(on.item('system')), 'mouse')
  assert.match(on.said().at(-1), /^System is/)
  assert.ok(!has(on.item('system'), 'connecting'))
  on.control('Arrow').onclick()

  on.control('Line').onclick()
  const place = on.item(ids.a).style.translate
  await on.drawn(() => on.drag(from, on.centre(on.item(ids.d))))
  assert.ok((await on.stored()).edges.some(edge => edge.from === ids.a && edge.to === ids.d && edge.kind === 'line'))
  assert.equal(on.item(ids.a).style.translate, place)
  assert.ok(!preview().getAttribute('d'))
  assert.equal(on.count('write'), 1)
})

test('in View a drag of an entry pans and writes nothing, there is no tool and no grip, and a tap opens', async () => {
  const on = await mount(graphOf(), {mode: 'view'})
  assert.equal(on.control('Line'), undefined)
  assert.equal(on.host.querySelector('.universe-grip'), null)
  assert.equal(on.host.querySelector('[aria-label="Undo"]'), null)
  const from = on.centre(on.item(ids.c))
  on.drag(from, by(from, 30, 20))
  assert.deepEqual(on.centre(on.item(ids.c)), by(from, 30, 20))
  assert.ok(!on.item(ids.c).style.translate)
  on.tap(by(from, 30, 20))
  on.drag(by(from, 30, 20), from)
  on.tap(from)
  assert.equal(on.events.at(-1), 'open: about ' + ids.c)
  on.tap(on.centre(on.hitOf(ids.arrow)))
  assert.equal(on.events.at(-1), 'open: line ' + ids.arrow)
  assert.equal(on.end('to').style.display, 'none')
  assert.equal(on.count('write begins'), 0)
})

test('a finger that moves at once from an entry moves the map, and one that rested takes the entry', async () => {
  const on = await mount()
  const from = on.centre(on.item(ids.c))
  on.send('pointerdown', from)
  on.send('pointermove', {...by(from, 30, 20), at: 80})
  on.frame()
  on.send('pointerup', by(from, 30, 20))
  assert.deepEqual(on.centre(on.item(ids.c)), by(from, 30, 20))
  assert.ok(!on.item(ids.c).style.translate)
  assert.equal(on.count('write begins'), 0)
  on.drag(by(from, 30, 20), by(from, 60, 40))
  assert.ok(on.item(ids.c).style.translate)
})

test('two fingers on empty canvas zoom about their middle and move no planet', async () => {
  const on = await mount()
  const canvas = on.host.querySelector('.universe-canvas')
  on.send('pointerdown', {id: 1, x: 90, y: 465})
  on.send('pointerdown', {id: 2, x: 230, y: 465})
  on.send('pointermove', {id: 2, x: 286, y: 465})
  on.send('pointerup', {id: 2, x: 286, y: 465})
  on.send('pointerup', {id: 1, x: 90, y: 465})
  assert.equal(canvas.style.scale, '1.4')
  // The point of the canvas that was under the middle of the fingers is under their middle still.
  const [x, y] = numbers(canvas.style.translate)
  near(x + 160 * 1.4, 188)
  near(y + 465 * 1.4, 465)
  assert.equal(on.item(ids.c).style.translate, undefined)
  assert.equal(on.count('write begins'), 0)
})

test('2,000 entries: only those in view are in the page; the focused one stays, and a line to one outside is drawn', async () => {
  const graph = {...newUniverse(), entries: [], themes: [], edges: []}
  const id = index => '21000000-0000-4000-8000-' + String(index).padStart(12, '0')
  for (let index = 0; index < 2000; index++) graph.entries.push(entry(id(index), 'Planet ' + index))
  graph.edges.push({id: ids.line, from: id(0), to: id(1500), kind: 'line'})
  const places = new Map([
    ['system', [10, 0, 40, 40]],
    ['intelligence', [70, 0, 40, 40]]
  ])
  const on = await mount(graph, {places, tall: 2600})
  const planets = () =>
    on.host
      .querySelector('.universe-flock')
      .all()
      .filter(node => node.dataset.point)
  const inPage = () => planets().map(node => Number(node.dataset.point.slice(-12)))
  const view = on.viewport()
  const inView = node => {
    const box = on.box(node)
    return box.bottom >= 0 && box.top <= 480 + 112
  }
  assert.ok(planets().length < 60, planets().length + ' in the page')
  assert.equal(inPage().at(-1), 1999, 'the last one stays, so that Tab reaches the grid from behind')
  assert.ok(planets().slice(0, -1).every(inView))
  assert.ok(planets().length > 10, 'and those in view are there')
  assert.equal(on.host.querySelector('.universe-flock').attributes['aria-label'], '2000 entries')
  assert.equal(on.item(id(1)).attributes['aria-description'], '2 of 2000')
  assert.ok(on.lineOf(ids.line).attributes.d, 'the line to an entry outside the view is drawn')

  // The one with the focus stays when the view moves far from it, with those before and after it.
  on.item(id(2)).focus()
  for (let step = 0; step < 60; step++) view.onkeydown({target: view, key: 'ArrowDown', preventDefault() {}})
  on.frame()
  assert.ok(on.box(on.item(id(2))).bottom < 0)
  for (const near of [1, 2, 3]) assert.ok(inPage().includes(near), 'entry ' + near)
  assert.ok(!inPage().includes(6))
})

test('a slow write while the next drag runs ends with both edits', async () => {
  const on = await mount()
  let open
  on.store.gate = new Promise(done => (open = done))
  const first = on.centre(on.item(ids.c)),
    second = on.centre(on.item(ids.d))
  on.drag(first, by(first, 30, 20))
  await until(() => on.count('write begins') === 1, 'the first write begun')

  // The second drag runs while the first write waits, and the first write ends below it.
  on.send('pointerdown', second)
  on.send('pointermove', by(second, -10, 40))
  on.frame()
  on.store.gate = null
  open()
  await until(() => on.count('write') === 1, 'the first write through')
  for (let turns = 0; turns < 50; turns++) await turn()
  assert.equal(on.count('changed'), 0)
  assert.deepEqual(on.centre(on.item(ids.d)), by(second, -10, 40))

  await on.drawn(() => on.send('pointerup', by(second, -10, 40)))
  const {layout} = await on.stored()
  assert.deepEqual(
    [layout[ids.c], layout[ids.d]],
    [
      [30, 20],
      [-10, 40]
    ]
  )
  assert.equal(on.count('write'), 2)
  assert.deepEqual(on.centre(on.item(ids.c)), by(first, 30, 20))
  assert.deepEqual(on.centre(on.item(ids.d)), by(second, -10, 40))
})

test('the built-in nodes stand on an empty map, take no line, and Delete on one changes no graph', async () => {
  const on = await mount(newUniverse())
  const board = on.host.querySelector('.universe-graph')
  const points = () => board.all().filter(node => node.dataset.point)
  for (const id of ['system', 'intelligence', 'workflows', 'notes', 'goals', 'schedules'])
    assert.ok(
      points().some(node => node.dataset.point === id),
      id
    )
  const node = id => points().find(one => one.dataset.point === id)
  for (const id of ['workflows', 'notes', 'goals', 'schedules'])
    for (const run of board.listeners.keydown) run({key: 'Delete', target: node(id), preventDefault() {}})
  on.frame()
  assert.equal(on.count('write begins'), 0)
  const client = universeClient({})
  for (const to of ['workflows', 'notes', 'goals', 'schedules'])
    assert.equal(client.check({from: 'intelligence', to, arrow: true}).ok, false, to)
})

test('two fingers zoom about the point between them, and out as far as the whole is in view', async () => {
  const on = await mount()
  const canvas = on.host.querySelector('.universe-canvas')
  // The point of the canvas that stands at a point of the page.
  const under = ({x, y}) => {
    const r = canvas.getBoundingClientRect(),
      zoom = Number(canvas.style.scale || 1)
    return [(x - r.left) / zoom, (y - r.top) / zoom]
  }
  const pinch = (from, to) => {
    on.send('pointerdown', {id: 1, x: 160 - from, y: 240})
    on.send('pointerdown', {id: 2, x: 160 + from, y: 240})
    on.send('pointermove', {id: 1, x: 160 - to, y: 240})
    on.send('pointermove', {id: 2, x: 160 + to, y: 240})
    on.send('pointerup', {id: 1, x: 160 - to, y: 240})
    on.send('pointerup', {id: 2, x: 160 + to, y: 240})
    on.frame()
  }
  const before = under({x: 160, y: 240})
  pinch(60, 90)
  assert.ok(Number(canvas.style.scale) > 1.4)
  const after = under({x: 160, y: 240})
  assert.ok(Math.hypot(after[0] - before[0], after[1] - before[1]) < 1, String([before, after]))
  pinch(150, 1)
  // The graph stands on 320 by 390 points and more of a view of 320 by 480, so the floor stays at a half.
  assert.equal(Number(canvas.style.scale), 0.5)
  pinch(20, 150)
  assert.equal(Number(canvas.style.scale), 1.75)
})

test('three arrows of the path lead from the layer to the frames, follow a moved one, and cannot be deleted', async () => {
  const places = new Map([
    ...placesOf(),
    ['workflows', [100, 0, 120, 80]],
    ['notes', [0, 140, 90, 80]],
    ['goals', [110, 140, 90, 80]],
    ['schedules', [220, 140, 90, 80]]
  ])
  const on = await mount({...graphOf(), layout: {}}, {places})
  const board = on.host.querySelector('.universe-graph')
  const arrows = () => on.host.all().filter(node => ['notes', 'goals', 'schedules'].includes(node.dataset.built))
  const ends = () => arrows().map(node => numbers(node.attributes.d).slice(-2))
  assert.equal(arrows().length, 3)
  for (const arrow of arrows()) assert.ok(arrow.attributes['marker-end'] && !arrow.dataset.connection)
  const before = ends()
  for (const arrow of arrows()) for (const run of board.listeners.keydown) run({key: 'Delete', target: arrow})
  on.map.draw({...graphOf(), layout: {goals: [20, 60]}})
  on.frame()
  assert.equal(arrows().length, 3)
  const after = ends()
  assert.deepEqual([after[0], after[2]], [before[0], before[2]])
  assert.notDeepEqual(after[1], before[1])
  assert.equal(on.count('write begins'), 0)
})

test('the path leads to each theme and loose entry that goes along, and doubles no line of the person', async () => {
  const quiet = '20000000-0000-4000-8000-00000000000e'
  const graph = graphOf()
  graph.entries.push({...entry(quiet, 'Quiet'), apply: 'asked'})
  const on = await mount(graph)
  const keys = on.host
    .all()
    .map(node => node.dataset.built)
    .filter(Boolean)
  // Free has a line of its own to Luma, Quiet goes along only where it is mentioned, and nothing stands in Three.
  assert.deepEqual(keys, ['notes', 'goals', 'schedules', theme('one'), theme('two'), ids.d])
})
