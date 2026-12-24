import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fakeDocument} from './dom.js'

// The page imports its neighbours by the path the portal serves them at.
registerHooks({
  resolve(specifier, context, next) {
    if (!/^\/[a-z-]+\.js$/.test(specifier)) return next(specifier, context)
    return next(new URL('../../web' + specifier, import.meta.url).href, context)
  }
})
const {workflowCanvas} = await import('../../web/workflow-canvas.js')

// A board 320 px wide with the geometry the canvas gives its items: a place in the world, under one transform.
function page() {
  const document = fakeDocument()
  const frames = new Map()
  const listeners = []
  const window = {
    addEventListener: (type, run) => listeners.push({type, run}),
    removeEventListener: (type, run) => {
      const at = listeners.findIndex(one => one.type === type && one.run === run)
      if (at >= 0) listeners.splice(at, 1)
    },
    requestAnimationFrame: run => {
      frames.set(frames.size + 1, run)
      return frames.size
    },
    cancelAnimationFrame: id => frames.delete(id)
  }
  document.defaultView = window
  const view = () => {
    const world = document.body.querySelector('.wc-world')
    const [x, y, scale] = world.style.transform.match(/-?[\d.]+(e-?\d+)?/g).map(Number)
    return {x, y, scale}
  }
  const box = node => {
    const {x, y, scale} = view()
    const note = node.classList.contains('wc-annotation')
    const grip = node.dataset.grip !== undefined
    const width = grip ? 25 : (note ? parseFloat(node.style.width) : 144) * scale
    const height = grip ? 25 : (note ? parseFloat(node.style.height) : 92) * scale
    const left = parseFloat(node.style.left) * scale + x - width / 2
    const top = parseFloat(node.style.top) * scale + y - height / 2
    return {left, top, width, height}
  }
  const under = (px, py) =>
    document.body
      .all()
      .filter(node => node.tag === 'button' && !node.hidden && node.style.left !== undefined)
      .filter(node => {
        const r = box(node)
        return px >= r.left && px <= r.left + r.width && py >= r.top && py <= r.top + r.height
      })
      .reverse()
  const board = () => document.body.querySelector('.wc-board')
  document.elementFromPoint = (x, y) => under(x, y)[0] ?? board()
  document.elementsFromPoint = (x, y) => [...under(x, y), board()]

  const create = document.createElement
  document.createElement = tag => {
    const node = create(tag)
    node.getBoundingClientRect = () =>
      node.classList.contains('wc-board') ? {left: 0, top: 0, width: 320, height: 360} : box(node)
    Object.assign(node, {clientLeft: 0, clientTop: 0, clientWidth: 320, clientHeight: 360})
    Object.assign(node, {setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false})
    Object.defineProperty(node, 'offsetLeft', {get: () => parseFloat(node.style.left) || 0})
    Object.defineProperty(node, 'offsetTop', {get: () => parseFloat(node.style.top) || 0})
    return node
  }
  globalThis.document = document
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }

  // One pointer event: what the window hears first, then the board.
  const send = (type, {id = 1, x = 0, y = 0, kind = 'touch'} = {}) => {
    const e = {
      type,
      pointerId: id,
      pointerType: kind,
      clientX: x,
      clientY: y,
      button: 0,
      buttons: type === 'pointerup' ? 0 : 1,
      timeStamp: 0,
      target: document.elementFromPoint(x, y),
      preventDefault() {},
      stopImmediatePropagation() {}
    }
    for (const one of [...listeners]) if (one.type === type) one.run(e)
    for (const run of board().listeners[type] ?? []) run(e)
    board()['on' + type]?.(e)
  }
  const frame = () => {
    const waiting = [...frames.values()]
    frames.clear()
    for (const run of waiting) run()
  }
  return {document, send, frame, view, box, board}
}

const drawing = () => ({
  nodes: [
    {id: 'a', kind: 'rectangle', text: 'A', x: 0, y: 0},
    {id: 'b', kind: 'rectangle', text: 'B', x: 300, y: 40},
    {id: 'c', kind: 'rectangle', text: 'C', x: 0, y: 300}
  ],
  edges: [{id: 'e1', from: 'a', to: 'b', label: ''}]
})

function mount(graph = drawing()) {
  const on = page()
  const writes = []
  const host = on.document.createElement('div')
  on.document.body.append(host)
  const canvas = workflowCanvas(host, {graph, onChange: next => writes.push(next)})
  const item = id => on.document.body.all().find(node => node.tag === 'button' && node.dataset.id === id)
  const grip = end => on.document.body.all().find(node => node.dataset.grip === end)
  const centre = node => {
    const r = on.box(node)
    return {x: r.left + r.width / 2, y: r.top + r.height / 2}
  }
  const control = title => on.document.body.all().find(node => node.title === title)
  const at = id => {
    const {x, y} = canvas.read().nodes.find(node => node.id === id)
    return {x, y}
  }
  const zoomTo = scale => on.board().onwheel({ctrlKey: true, clientX: 160, clientY: 180, deltaY: -100 * Math.log(scale / on.view().scale), preventDefault() {}})
  const drag = (from, by, kind = 'touch') => {
    on.send('pointerdown', {...from, kind})
    on.send('pointermove', {x: from.x + by.x, y: from.y + by.y, kind})
    on.frame()
    on.send('pointerup', {x: from.x + by.x, y: from.y + by.y, kind})
  }
  return {...on, canvas, writes, item, grip, centre, control, at, zoomTo, drag, host}
}

const near = (actual, expected, by = 1.5) => assert.ok(Math.abs(actual - expected) <= by, `${actual} is not ${expected}`)

test('a node and a connector handle stay under the finger and land where they are released, one change, one undo', () => {
  const on = mount()
  const {scale} = on.view()
  const start = on.centre(on.item('a'))
  on.send('pointerdown', {x: start.x + 3, y: start.y + 2})
  assert.equal(on.writes.length, 0)
  on.send('pointermove', {x: start.x + 43, y: start.y + 32})
  on.frame()
  near(on.centre(on.item('a')).x, start.x + 40)
  near(on.centre(on.item('a')).y, start.y + 30)
  assert.equal(on.writes.length, 0)
  on.send('pointerup', {x: start.x + 43, y: start.y + 32})
  assert.equal(on.writes.length, 1)
  near(on.at('a').x, 40 / scale)
  near(on.at('a').y, 30 / scale)
  on.control('Undo').onclick({})
  assert.deepEqual(on.at('a'), {x: 0, y: 0})
  assert.equal(on.control('Undo').disabled, true)

  // The connector handle: the end of the arrow is moved from b to c.
  const label = on.centre(on.item('e1'))
  on.drag(label, {x: 0, y: 0})
  on.board().onclick({detail: 1, target: on.board()})
  const from = on.centre(on.grip('to'))
  const to = on.centre(on.item('c'))
  const before = on.writes.length
  on.send('pointerdown', from)
  on.send('pointermove', to)
  on.frame()
  near(on.centre(on.grip('to')).x, to.x)
  near(on.centre(on.grip('to')).y, to.y)
  on.send('pointerup', to)
  assert.equal(on.writes.length, before + 1)
  assert.equal(on.canvas.read().edges[0].to, 'c')
  on.control('Undo').onclick({})
  assert.equal(on.canvas.read().edges[0].to, 'b')
})

test('a touch that misses a small node by nearness still takes it', () => {
  const on = mount()
  on.zoomTo(0.1)
  const start = on.centre(on.item('c'))
  on.drag({x: start.x + 18, y: start.y + 18}, {x: 20, y: 0})
  near(on.at('c').x, 200, 3)
})

test('a second finger during a drag: no zoom and no write', () => {
  const on = mount()
  const before = on.view()
  const start = on.centre(on.item('a'))
  on.send('pointerdown', start)
  on.send('pointermove', {x: start.x + 30, y: start.y})
  on.frame()
  on.send('pointerdown', {id: 2, x: 10, y: 10})
  on.send('pointermove', {id: 2, x: 200, y: 200})
  on.send('pointerup', {id: 2, x: 200, y: 200})
  on.frame()
  assert.deepEqual(on.view(), before)
  assert.equal(on.writes.length, 0)
})

test('touchCancel: the node is back and nothing was written', () => {
  const on = mount()
  const start = on.centre(on.item('a'))
  on.send('pointerdown', start)
  on.send('pointermove', {x: start.x + 50, y: start.y + 20})
  on.frame()
  on.send('pointercancel', {x: start.x + 50, y: start.y + 20})
  assert.deepEqual(on.at('a'), {x: 0, y: 0})
  assert.deepEqual(on.centre(on.item('a')), start)
  assert.equal(on.writes.length, 0)
  assert.equal(on.control('Undo').disabled, true)
})

test('pan with one finger and with two on empty canvas move no node', () => {
  const on = mount()
  const nodes = on.canvas.read().nodes
  const before = on.view()
  on.drag({x: 4, y: 4}, {x: 30, y: 20})
  near(on.view().x, before.x + 30)
  near(on.view().y, before.y + 20)
  on.send('pointerdown', {id: 1, x: 4, y: 4})
  on.send('pointerdown', {id: 2, x: 4, y: 104})
  on.send('pointermove', {id: 2, x: 4, y: 204})
  on.send('pointerup', {id: 1, x: 4, y: 4})
  on.send('pointerup', {id: 2, x: 4, y: 204})
  assert.ok(on.view().scale > before.scale)
  assert.deepEqual(on.canvas.read().nodes, nodes)
  assert.equal(on.writes.length, 0)
})

test('a mouse drag moves the node by the way of the pointer at three zoom levels', () => {
  for (const scale of [0.3, 0.7, 1.5]) {
    const on = mount()
    on.zoomTo(scale)
    on.drag(on.centre(on.item('a')), {x: 30, y: 15}, 'mouse')
    near(on.at('a').x, 30 / scale)
    near(on.at('a').y, 15 / scale)
    assert.equal(on.writes.length, 1)
  }
})

test('a tap selects at its click and writes nothing', () => {
  const on = mount()
  on.drag(on.centre(on.item('b')), {x: 1, y: 1})
  on.board().onclick({detail: 1, target: on.board()})
  assert.equal(on.item('b').getAttribute('aria-pressed'), 'true')
  assert.equal(on.writes.length, 0)
})

test('read() after dispose and a new mount has the node where it was dropped', () => {
  const first = mount()
  first.drag(first.centre(first.item('a')), {x: 40, y: 30})
  first.canvas.dispose()
  const dropped = first.canvas.read()
  const second = mount(dropped)
  assert.deepEqual(second.canvas.read(), dropped)
  assert.notDeepEqual(second.at('a'), {x: 0, y: 0})
})

test('dispose during a drag puts the node back and writes nothing', () => {
  const on = mount()
  const start = on.centre(on.item('a'))
  on.send('pointerdown', start)
  on.send('pointermove', {x: start.x + 50, y: start.y})
  on.frame()
  on.canvas.dispose()
  assert.deepEqual(on.at('a'), {x: 0, y: 0})
  assert.equal(on.writes.length, 0)
})

test('before a page is opened: every static import of web/workflow-canvas.js stands in the list of site/server.js', () => {
  const text = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
  const imported = [...text('web/workflow-canvas.js').matchAll(/^import .*from '\/([^']+)'/gm)].map(found => found[1])
  assert.ok(imported.includes('canvas-gestures.js'))
  const server = text('site/server.js')
  for (const name of imported) assert.ok(server.includes(`'${name}'`), name)
})
