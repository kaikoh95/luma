// The hands on a shared screen (web/desktop-hands.js): every press is answered. All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {desktopHands, relayGap} from '../../web/desktop-hands.js'
import {flush} from './dom.js'

function hands(t, more = {}) {
  let time = 0
  t.mock.method(globalThis.performance, 'now', () => time)
  t.mock.timers.enable({apis: ['setTimeout']})
  const listeners = {}
  const world = {sent: [], said: [], marks: [], fresh: true, locked: false, view: 'first', hold: false, release: []}
  const made = () => {
    const mark = {style: {}, className: '', setAttribute() {}, remove() {}}
    world.marks.push(mark)
    return mark
  }
  const image = {
    isConnected: true,
    naturalWidth: 100,
    naturalHeight: 50,
    clientWidth: 100,
    clientHeight: 50,
    parentElement: {append() {}},
    ownerDocument: {createElement: made},
    addEventListener: (type, run) => {
      listeners[type] = run
    },
    getBoundingClientRect: () => ({left: 0, top: 0, width: 100, height: 50}),
    focus() {},
    setPointerCapture() {}
  }
  const control = desktopHands({
    image,
    view: () => world.view,
    fresh: () => world.fresh,
    locked: () => world.locked,
    busyWith: () => world.said.push('Luma is working. Take over to click.'),
    mac: () => true,
    hover: () => false,
    deliver: async command => {
      world.sent.push(command)
      if (world.hold) await new Promise(done => world.release.push(done))
      return {}
    },
    shown: () => 1,
    say: text => world.said.push(text),
    idle() {},
    ...more
  })
  const fire = (type, more = {}) =>
    listeners[type]({pointerId: 1, isPrimary: true, button: 0, pointerType: 'mouse', clientX: 10, clientY: 10, ...more})
  return Object.assign(world, {
    control,
    after: ms => (time += ms),
    move: more => fire('pointermove', more),
    down: more => fire('pointerdown', more),
    up: more => fire('pointerup', more),
    click(more) {
      fire('pointerdown', more)
      fire('pointerup', more)
    },
    last: () => world.said.at(-1)
  })
}

test('one press is sent once and at once, and a second press soon after goes as the second click', async t => {
  const world = hands(t)
  world.click()
  assert.deepEqual(
    world.sent.map(c => c.op),
    ['click']
  )
  await flush()
  world.after(200)
  world.click()
  await flush()
  assert.deepEqual(
    world.sent.map(c => c.op),
    ['click', 'secondClick']
  )
  assert.equal(world.marks.length, 2)
})

test('a press that cannot be made says why and sends nothing', async t => {
  const world = hands(t)
  world.fresh = false
  world.click()
  assert.equal(world.last(), 'Reconnecting…')
  assert.equal(world.marks.at(-1).className, 'desk-mark no')
  world.fresh = true
  world.locked = true
  world.click()
  assert.match(world.last(), /Take over/)
  world.locked = false
  world.down()
  world.view = 'second'
  world.up()
  assert.equal(world.last(), 'The view changed. Click again.')
  world.down({clientX: 99})
  world.up({clientX: 101})
  assert.match(world.last(), /outside/)
  assert.equal(world.sent.length, 0)
  // One that waited behind another for too long, and one whose view changed while it waited.
  world.hold = true
  for (const [change, words] of [
    [() => world.after(4000), 'That took too long. Click again.'],
    [() => (world.view = 'third'), 'The view changed. Click again.']
  ]) {
    world.control.step({op: 'key', key: 'return'})
    world.control.step({op: 'key', key: 'tab'})
    change()
    world.release.shift()()
    await flush()
    assert.equal(world.last(), words)
  }
  assert.deepEqual(
    world.sent.map(c => c.key),
    ['return', 'return']
  )
})

test('eight presses wait in order, and the ninth is told', async t => {
  const world = hands(t)
  world.hold = true
  for (let n = 0; n < 10; n++) {
    world.after(1)
    world.click({clientX: 5 + n * 9})
  }
  assert.equal(world.last(), 'Too fast. Click again.')
  for (let n = 0; n < 9; n++) {
    world.release.shift()()
    await flush()
  }
  assert.equal(world.sent.length, 9)
  assert.deepEqual(
    world.sent.map(c => Math.round(c.x * 100)),
    [5, 14, 23, 32, 41, 50, 59, 68, 77]
  )
})

test('a held mouse button drags as it goes, says its place again while it rests, and lets go at the end', async t => {
  const world = hands(t, {drags: () => true, hover: () => true, moveGap: () => 330})
  const pass = async ms => {
    world.after(ms)
    t.mock.timers.tick(ms)
    await flush()
  }
  world.down()
  world.move({clientX: 30})
  await flush()
  world.move({clientX: 40})
  world.move({clientX: 50})
  await pass(330)
  await pass(500)
  world.up({clientX: 50})
  await flush()
  await pass(2000)
  assert.deepEqual(
    world.sent.map(c => [c.op, c.x]),
    [
      ['dragStart', 0.1],
      ['dragMove', 0.5],
      ['dragMove', 0.5],
      ['dragEnd', 0.5]
    ]
  )
})

test('a computer that knows only the whole drag gets it once, and a key goes ahead of a move', async t => {
  const world = hands(t, {hover: () => true})
  world.down()
  world.move({clientX: 30})
  world.move({clientX: 50})
  world.up({clientX: 50})
  await flush()
  assert.deepEqual(world.sent.splice(0), [{op: 'drag', x: 0.1, y: 0.2, endX: 0.5, endY: 0.2}])
  world.hold = true
  world.control.step({op: 'key', key: 'tab'})
  world.control.step({op: 'key', key: 'return'})
  world.after(400)
  world.move({buttons: 0, isTrusted: true})
  assert.equal(world.sent.length, 1)
  assert.deepEqual([relayGap(0), relayGap(60), relayGap(90)], [330, 700, 1000])
})
