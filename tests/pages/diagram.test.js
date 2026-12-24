import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fakeDocument} from './dom.js'
import {project, sameDrawing} from '../../web/diagram-model.js'
import {assets} from '../../site/server.js'

// The editor draws no export controls and no mentions here: both come from pages that this file does not show.
const doubles = {
  './workflows.js': 'export const instructionMentions=()=>null',
  './diagram-export.js': "export const exportControls=()=>document.createElement('div')"
}
registerHooks({
  resolve(specifier, context, next) {
    const double = context.parentURL?.endsWith('/web/diagram.js') && doubles[specifier]
    return next(double ? 'data:text/javascript,' + encodeURIComponent(double) : specifier, context)
  }
})
const {editDiagram, parseDiagram} = await import('../../web/diagram.js')

const fence = '```'
const block = (...rows) => [fence + 'luma-diagram', 'canvas 960 600', ...rows, fence].join('\n')
const three = block('A box 90 60 180 90 "One"', 'B box 480 60 180 90 "Two"', 'C box 90 360 180 90 "Three"')
const wired = block(
  'A box 90 60 180 90 "One"',
  'B box 480 60 180 90 "Two"',
  'C box 90 360 180 90 "Three"',
  'D arrow A -> B via 420,300 "yes" instructions "Take care"'
)

// A page 320 px wide. The drawing fills it, so one unit of the canvas is a third of a pixel at the first zoom.
function page() {
  const document = fakeDocument({markup: true})
  const frames = new Map()
  const listeners = []
  document.visibilityState = 'visible'
  document.defaultView = {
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
  const canvas = () => document.body.querySelector('.dg-surface')
  const view = () => {
    const [x, y, width] = canvas().getAttribute('viewBox').split(' ').map(Number)
    return {x, y, scale: 320 / width}
  }
  const number = (node, name) => Number(node.getAttribute(name))
  // Whether a point of the canvas lies in what a node draws: a handle, or the outline of a shape.
  const holds = (node, x, y) => {
    if (node.tag === 'circle' || node.tag === 'ellipse') {
      const rx = number(node, node.tag === 'circle' ? 'r' : 'rx'),
        ry = number(node, node.tag === 'circle' ? 'r' : 'ry')
      return Math.abs(x - number(node, 'cx')) <= rx && Math.abs(y - number(node, 'cy')) <= ry
    }
    if (node.tag !== 'rect') return false
    const left = number(node, 'x'),
      top = number(node, 'y')
    return x >= left && x <= left + number(node, 'width') && y >= top && y <= top + number(node, 'height')
  }
  document.elementFromPoint = (px, py) => {
    const {x, y, scale} = view()
    const drawn = canvas()
      .all()
      .filter(node => node.closest('[data-shape]') && holds(node, px / scale + x, py / scale + y))
    return drawn.at(-1) ?? canvas()
  }
  const create = document.createElementNS
  document.createElementNS = (space, tag) => {
    const node = create(space, tag)
    if (tag !== 'svg') return node
    node.getBoundingClientRect = () => ({left: 0, top: 0, width: 320, height: 200})
    node.getScreenCTM = () => {
      const {x, y, scale} = view()
      return {a: scale, d: scale, e: -x * scale, f: -y * scale}
    }
    Object.assign(node, {clientLeft: 0, clientTop: 0})
    Object.assign(node, {setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false})
    return node
  }
  const make = document.createElement
  document.createElement = tag => {
    const node = make(tag)
    // A dialog that closes tells the one who set onclose.
    if (tag === 'dialog')
      node.close = () => {
        node.open = false
        node.onclose?.()
      }
    return node
  }
  globalThis.document = document
  globalThis.Option = function (label, value) {
    const option = document.createElement('option')
    option.textContent = label
    option.value = value
    return option
  }
  const send = (type, {id = 1, x = 0, y = 0, kind = 'touch'} = {}) => {
    const e = {
      type,
      pointerId: id,
      pointerType: kind,
      isPrimary: true,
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
    for (const run of canvas().listeners[type] ?? []) run(e)
  }
  const frame = () => {
    const waiting = [...frames.values()]
    frames.clear()
    for (const run of waiting) run()
  }
  return {document, send, frame, view, canvas}
}

function open(source, options = {}) {
  const on = page()
  const result = editDiagram({block: source, ...options})
  const dialog = on.document.body.querySelector('dialog')
  const button = key => dialog.querySelector('[data-dg="' + key + '"]')
  const ids = () =>
    on
      .canvas()
      .querySelectorAll('g')
      .map(node => node.dataset.shape)
      .filter(Boolean)
      .sort()
  // The list of objects, and not the one of machines.
  const objects = () => dialog.querySelectorAll('select').find(list => list.getAttribute('aria-label') !== 'Machine')
  const select = id => {
    const list = objects()
    list.value = id
    list.onchange()
  }
  const key = (name, more = {}) => on.canvas().onkeydown({key: name, target: on.canvas(), preventDefault() {}, ...more})
  // A new rectangle by keyboard, as today: the tool, then Enter on the canvas.
  const add = () => {
    button('box').click()
    key('Enter')
  }
  const label = text => {
    const field = dialog.querySelector('input')
    field.value = text
    field.oninput()
    field.onblur()
  }
  const grip = end =>
    on
      .canvas()
      .all()
      .find(node => node.dataset.handle === end)
  // The middle of a shape or of a handle, as a point of the page.
  const at = (x, y) => {
    const view = on.view()
    return {x: (x - view.x) * view.scale, y: (y - view.y) * view.scale}
  }
  const drag = (from, to, kind = 'touch') => {
    on.send('pointerdown', {...from, kind})
    on.send('pointermove', {...to, kind})
    on.frame()
    on.send('pointerup', {...to, kind})
  }
  const save = async () => {
    button('apply').click()
    return result
  }
  const hint = () => dialog.querySelector('[role=status]').textContent
  const said = text => dialog.all().find(node => node.tag === 'button' && node.textContent === text)
  return {...on, result, dialog, button, ids, objects, select, key, add, label, grip, at, drag, save, hint, said}
}

const shape = (source, id) => parseDiagram(source).find(one => one.id === id)
const read = source => project(source, {id: 'd', revision: 1})

test('open and save without a change gives the block byte for byte, also with odd spacing', async () => {
  const odd =
    '\n  ' +
    fence +
    'luma-diagram\r\ncanvas 960 600\r\nA box 90 60 180 90 "One"  \r\nB oval 480 60 180 90 "Two"\t\n' +
    'C arrow A -> B via 420,300 "go" instructions "first\\nthen"\r\n' +
    fence +
    '\n\n'
  assert.ok(parseDiagram(odd))
  assert.equal(await open(odd).save(), odd)
  assert.equal(await open(three).save(), three)

  // A row that changed is written anew, and every other row keeps its bytes.
  const editor = open(odd)
  editor.select('B')
  editor.key('ArrowRight')
  const saved = await editor.save()
  assert.equal(saved, odd.replace('B oval 480 60 180 90 "Two"\t', 'B oval 481 60 180 90 "Two"'))
})

test('delete the node with the highest ID and add one: a new ID. Undo brings the old one back with its own', async () => {
  const editor = open(three)
  editor.select('C')
  editor.button('remove').click()
  editor.add()
  assert.deepEqual(editor.ids(), ['A', 'B', 'D'])
  editor.button('undo').click()
  editor.button('undo').click()
  assert.deepEqual(editor.ids(), ['A', 'B', 'C'])
  assert.deepEqual(shape(await editor.save(), 'C'), shape(three, 'C'))

  // An ID that was given and taken back is not given again, and the mark of the drawing counts above its rows.
  const again = open(three)
  again.add()
  again.button('undo').click()
  again.add()
  assert.deepEqual(again.ids(), ['A', 'B', 'C', 'E'])
  const marked = open(three, {mark: 26 + 6})
  marked.add()
  assert.deepEqual(marked.ids(), ['A', 'B', 'C', 'G0'])
})

test('an end of an arrow moved by keyboard: Enter on the end, arrows or Tab to a node, Enter. ID, label and instructions stay', async () => {
  const editor = open(wired)
  editor.select('D')
  const end = editor.grip('b')
  assert.equal(end.getAttribute('tabindex'), '0')
  assert.equal(end.getAttribute('role'), 'button')
  editor.key('Enter', {target: end})
  editor.key('ArrowRight')
  assert.match(editor.hint(), /end of D to C/)
  editor.key('Enter')
  assert.equal(editor.button('undo').disabled, false)
  const saved = await editor.save()
  assert.deepEqual(shape(saved, 'D'), {...shape(wired, 'D'), b: 'C'})
  assert.equal(saved, wired.replace('D arrow A -> B', 'D arrow A -> C'))

  // The start by Tab, and one undo takes it back.
  const other = open(wired)
  other.select('D')
  other.key('Enter', {target: other.grip('a')})
  other.key('Tab')
  other.key('Enter')
  assert.equal(shape(wired, 'D').a, 'A')
  other.button('undo').click()
  assert.equal(other.button('undo').disabled, true)
  assert.equal(await other.save(), wired)

  // Escape leaves the end where it was.
  const left = open(wired)
  left.select('D')
  left.key('Enter', {target: left.grip('b')})
  left.key('ArrowRight')
  left.dialog.oncancel({preventDefault() {}})
  assert.equal(left.dialog.open, true)
  assert.equal(await left.save(), wired)
})

test('a node dragged by touch at 320 px stays under the finger, writes nothing before the release and is one undo', async () => {
  const editor = open(three)
  const from = editor.at(180, 105)
  editor.send('pointerdown', from)
  editor.send('pointermove', {x: from.x + 40, y: from.y + 30})
  editor.frame()
  assert.equal(editor.button('undo').disabled, true)
  assert.equal(editor.canvas().querySelector('g[data-shape="A"]').firstElementChild.tag, 'title')
  assert.equal(editor.canvas().querySelector('g[data-shape="A"]').querySelector('rect').getAttribute('x'), 210)
  editor.send('pointerup', {x: from.x + 40, y: from.y + 30})
  assert.equal(editor.button('undo').disabled, false)
  editor.button('undo').click()
  assert.equal(editor.button('undo').disabled, true)
  editor.button('redo').click()
  const saved = await editor.save()
  assert.deepEqual(shape(saved, 'A'), {...shape(three, 'A'), x: 210, y: 150})
  assert.deepEqual(shape(await open(saved).save(), 'A'), shape(saved, 'A'))
})

test('the end of an arrow dragged by touch to another node keeps its row and is one undo', async () => {
  const editor = open(wired)
  editor.select('D')
  const end = editor.grip('b')
  const from = editor.at(Number(end.getAttribute('cx')), Number(end.getAttribute('cy')))
  editor.drag({x: from.x + 2, y: from.y + 2}, editor.at(180, 405))
  editor.button('undo').click()
  assert.equal(editor.button('undo').disabled, true)
  editor.button('redo').click()
  assert.equal(await editor.save(), wired.replace('D arrow A -> B', 'D arrow A -> C'))
})

test('a cancelled pointer puts the node back and leaves no undo step', async () => {
  const editor = open(three)
  const from = editor.at(180, 105)
  editor.send('pointerdown', from)
  editor.send('pointermove', {x: from.x + 40, y: from.y + 30})
  editor.frame()
  editor.send('pointercancel', {x: from.x + 40, y: from.y + 30})
  assert.equal(editor.button('undo').disabled, true)
  assert.equal(await editor.save(), three)
})

test('a finger near a small node takes it, and a finger on empty canvas moves no node', async () => {
  const small = block('A box 90 60 48 36 "One"', 'B box 600 400 180 90 "Two"')
  const editor = open(small)
  // The node is 16 px wide. 12 px beside it is outside what is drawn and inside the 44 px of a finger.
  const from = editor.at(90, 78)
  editor.drag({x: from.x - 12, y: from.y}, {x: from.x + 18, y: from.y})
  editor.drag({x: 160, y: 60}, {x: 200, y: 90})
  const saved = await editor.save()
  assert.deepEqual(shape(saved, 'A'), {...shape(small, 'A'), x: 180})
  assert.deepEqual(shape(saved, 'B'), shape(small, 'B'))
})

test('labels, bends and meaning are the same after save, open and undo', async () => {
  // A change that is taken back leaves the block as it was.
  const back = open(wired)
  back.select('D')
  back.label('no')
  back.button('undo').click()
  assert.equal(await back.save(), wired)

  const editor = open(wired)
  editor.select('D')
  editor.label('no')
  const saved = await editor.save()
  assert.equal(saved, wired.replace('"yes"', '"no"'))
  const again = await open(saved).save()
  assert.equal(again, saved)
  assert.ok(sameDrawing(read(again), read(saved)))
  assert.deepEqual(shape(again, 'D'), {...shape(wired, 'D'), label: 'no'})
})

test('the drawing changed elsewhere: the editor says so and keeps the work until keep both or compare is chosen', async () => {
  const theirs = wired.replace('"Two"', '"Second"')
  const copies = []
  let tell,
    stopped = false
  const editor = open(wired, {
    copy: made => copies.push(made),
    watch(told) {
      tell = told
      return () => (stopped = true)
    }
  })
  editor.select('A')
  editor.label('Mine')
  tell(theirs)
  assert.match(editor.dialog.textContent, /This changed in two places/)
  assert.equal(editor.dialog.children.find(part => part.contains(editor.canvas())).inert, true)
  assert.equal(shape(wired, 'A').label, 'One')
  assert.ok(editor.objects().textContent.includes('Mine'))

  editor.said('Compare').click()
  const sides = editor.dialog.querySelectorAll('.nc-lines').map(node => node.textContent)
  assert.deepEqual(sides, [
    'A box 90 60 180 90 "Mine"\nB box 480 60 180 90 "Two"',
    'A box 90 60 180 90 "One"\nB box 480 60 180 90 "Second"'
  ])
  assert.ok(editor.objects().textContent.includes('Mine'))

  editor.said('Keep both').click()
  assert.equal(editor.dialog.querySelector('.nc-card'), null)
  assert.equal(await editor.save(), null)
  assert.deepEqual(copies, [wired.replace('"One"', '"Mine"')])
  assert.equal(stopped, true)
})

test('a drawing that changed elsewhere below an editor without work is shown, and theirs is kept on request', async () => {
  const theirs = wired.replace('"Two"', '"Second"')
  let tell
  const editor = open(wired, {watch: told => ((tell = told), () => {})})
  tell(theirs)
  assert.equal(editor.dialog.querySelector('.nc-card'), null)
  assert.equal(await editor.save(), theirs)

  const other = open(wired, {watch: told => ((tell = told), () => {})})
  other.select('A')
  other.label('Mine')
  tell(theirs)
  other.said('Keep theirs').click()
  assert.equal(other.button('undo').disabled, false)
  assert.equal(await other.save(), theirs)

  const mine = open(wired, {watch: told => ((tell = told), () => {})})
  mine.select('A')
  mine.label('Mine')
  tell(theirs)
  mine.said('Use mine').click()
  assert.equal(await mine.save(), wired.replace('"One"', '"Mine"'))
})

test('an ID after Z99: a sentence and the offer of a copy, whose shapes have new IDs and which takes a new shape', async () => {
  const full = block('A box 90 60 180 90 "One"', 'Z99 box 480 60 180 90 "Two"', 'Y99 arrow A -> Z99 "go"')
  const editor = open(full)
  assert.equal(editor.button('copy').hidden, true)
  editor.add()
  assert.deepEqual(editor.ids(), ['A', 'Y99', 'Z99'])
  assert.match(editor.hint(), /Z99/)
  assert.equal(editor.button('copy').hidden, false)
  editor.button('copy').click()
  assert.deepEqual(editor.ids(), ['A', 'B', 'C'])
  assert.equal(editor.button('copy').hidden, true)
  editor.add()
  assert.deepEqual(editor.ids(), ['A', 'B', 'C', 'D'])
  const saved = await editor.save()
  assert.deepEqual(shape(saved, 'C'), {id: 'C', kind: 'arrow', label: 'go', a: 'A', b: 'B'})

  // Where the caller takes copies, the copy goes there and the block stays as it is.
  const copies = []
  const kept = open(full, {copy: made => copies.push(made)})
  kept.add()
  kept.button('copy').click()
  assert.equal(await kept.save(), null)
  assert.deepEqual(
    parseDiagram(copies[0]).map(one => one.id),
    ['A', 'B', 'C']
  )
})

test('every static import of web/diagram.js, and of what it imports, stands in the list of site/server.js', () => {
  const served = assets().pages
  const seen = new Set(),
    waiting = ['diagram.js'],
    missing = []
  while (waiting.length) {
    const name = waiting.pop()
    if (seen.has(name)) continue
    seen.add(name)
    if (!served.has('/' + name)) missing.push(name)
    const text = readFileSync(new URL('../../web/' + name, import.meta.url), 'utf8')
    for (const [, named] of text.matchAll(/^import\s[^'"]*['"]\.?\/([\w-]+\.js)['"]/gm)) waiting.push(named)
  }
  assert.deepEqual(missing, [])
  for (const name of ['canvas-gestures.js', 'diagram-model.js', 'diagram-patch.js']) assert.ok(seen.has(name), name)
})
