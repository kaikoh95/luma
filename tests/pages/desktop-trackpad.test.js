// The picture as a trackpad (web/desktop-touch.js): made-up fingers, and what they send. All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {clamp, trackpad} from '../../web/desktop-touch.js'
import {macPointer} from '../../web/desktop-view.js'

function pad(t) {
  t.mock.timers.enable({apis: ['setTimeout']})
  let time = 0
  const world = {made: [], at: {x: 0.5, y: 0.5}, held: false, zoom: {scale: 1, x: 0, y: 0}}
  const hand = trackpad({
    at: () => world.at,
    move: at => (world.at = at),
    press: at => world.made.push({op: 'click', ...at}),
    send: command => world.made.push(command),
    held: on => (world.held = on),
    box: () => ({left: 0, top: 0, width: 200, height: 100}),
    zoom: next => (next ? (world.zoom = next) : world.zoom)
  })
  const fire = (type, x, y, id = 1) => hand[type]({pointerId: id, clientX: x, clientY: y, timeStamp: time})
  const wait = ms => {
    time += ms
    t.mock.timers.tick(ms)
  }
  return Object.assign(world, {fire, wait})
}

test('a slide moves the pointer from where it is, faster for a quick finger, and a tap clicks there', t => {
  const world = pad(t)
  // Far from the pointer: only the way the finger goes counts.
  world.fire('down', 700, 700)
  world.wait(100)
  world.fire('move', 720, 700)
  world.wait(10)
  world.fire('up', 720, 700)
  assert.deepEqual(world.at, {x: 0.6, y: 0.5})
  assert.deepEqual(world.made, [])
  world.fire('down', 0, 0)
  world.wait(80)
  world.fire('up', 0, 0)
  world.fire('down', 0, 0)
  world.wait(80)
  world.fire('up', 0, 0)
  assert.deepEqual(world.made, [
    {op: 'click', x: 0.6, y: 0.5},
    {op: 'click', x: 0.6, y: 0.5}
  ])
  world.fire('down', 0, 0)
  world.wait(10)
  world.fire('move', 0, 30)
  assert.equal(world.at.y, 1)
})

test('two fingers tap for a right click, slide to scroll and pinch to zoom', t => {
  const world = pad(t)
  world.fire('down', 10, 10, 1)
  world.fire('down', 50, 10, 2)
  world.wait(80)
  world.fire('up', 10, 10, 1)
  world.fire('up', 50, 10, 2)
  assert.deepEqual(world.made.splice(0), [{op: 'rightClick', x: 0.5, y: 0.5}])
  world.fire('down', 10, 50, 1)
  world.fire('down', 50, 50, 2)
  world.fire('move', 10, 30, 1)
  world.fire('move', 50, 30, 2)
  world.fire('up', 10, 30, 1)
  world.fire('up', 50, 30, 2)
  assert.deepEqual([...new Set(world.made.splice(0).map(c => c.op))], ['scroll'])
  world.fire('down', 80, 50, 1)
  world.fire('down', 120, 50, 2)
  world.fire('move', 40, 50, 1)
  world.fire('move', 160, 50, 2)
  assert.ok(world.zoom.scale > 2)
  assert.deepEqual(world.made, [])
})

test('a hold and a slide drags as it goes, and a cancelled touch leaves no button down', t => {
  const world = pad(t)
  world.fire('down', 0, 0)
  world.wait(360)
  assert.equal(world.held, true)
  world.fire('move', 20, 0)
  world.fire('up', 20, 0)
  assert.equal(world.held, false)
  assert.deepEqual(
    world.made.map(c => [c.op, c.x, c.y]),
    [
      ['dragStart', 0.5, 0.5],
      ['dragMove', 0.6, 0.5],
      ['dragEnd', 0.6, 0.5]
    ]
  )
  world.made.length = 0
  world.fire('down', 0, 0)
  world.wait(360)
  world.fire('move', 20, 0)
  world.fire('cancel', 20, 0)
  world.fire('up', 20, 0)
  assert.equal(world.held, false)
  assert.deepEqual(
    world.made.map(c => c.op),
    ['dragStart', 'dragMove', 'dragEnd']
  )
})

test('a second tap that slides drags, and one that comes late only moves the pointer', t => {
  const world = pad(t)
  const tap = () => {
    world.fire('down', 0, 0)
    world.wait(60)
    world.fire('up', 0, 0)
  }
  tap()
  world.wait(100)
  world.fire('down', 2, 0)
  world.wait(20)
  world.fire('move', 30, 0)
  world.fire('up', 30, 0)
  assert.deepEqual(
    world.made.splice(0).map(c => c.op),
    ['click', 'dragStart', 'dragMove', 'dragEnd']
  )
  assert.equal(world.held, false)
  tap()
  world.wait(400)
  world.fire('down', 0, 0)
  world.wait(20)
  world.fire('move', 30, 0)
  world.fire('up', 30, 0)
  assert.deepEqual(
    world.made.map(c => c.op),
    ['click']
  )
})

test('a zoomed picture covers the room around its place and stops at its own edges', () => {
  // A picture 100 wide and 50 high in a room that reaches 100 above and below it.
  const room = {left: 0, top: -100, width: 100, height: 250}
  assert.deepEqual(clamp({scale: 2, x: 50, y: 0}, 100, 50, room), {scale: 2, x: 0, y: -25})
  assert.deepEqual(clamp({scale: 6, x: -9999, y: 9999}, 100, 50, room), {scale: 6, x: -500, y: -100})
  assert.deepEqual(clamp({scale: 2, x: -40, y: -20}, 100, 50), {scale: 2, x: -40, y: -20})
})

test('the computer is told to leave its pointer out only while the page draws one', () => {
  const told = []
  let drawn = false
  const pointer = macPointer(
    async view => told.push(view),
    () => drawn
  )
  pointer.sync()
  assert.deepEqual(told, [])
  drawn = true
  pointer.sync()
  pointer.sync()
  assert.deepEqual(pointer.view({window: 5}), {window: 5, pointer: false})
  drawn = false
  pointer.sync()
  assert.deepEqual(told, [
    {keep: true, pointer: false},
    {keep: true, pointer: true}
  ])
  assert.deepEqual(pointer.view({}), {})
})
