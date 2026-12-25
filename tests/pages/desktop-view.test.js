// The calm viewer: what fingers do on the picture (web/desktop-touch.js) and how the clipboard moves
// (web/desktop-view.js). All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fingers} from '../../web/desktop-touch.js'
import {deskClipboard} from '../../web/desktop-view.js'

function touched(t) {
  t.mock.timers.enable({apis: ['setTimeout']})
  const world = {made: [], zoom: {scale: 1, x: 0, y: 0}}
  world.hand = fingers({
    point: e => ({x: e.clientX / 100, y: e.clientY / 100}),
    press: at => world.made.push({op: 'click', ...at}),
    send: command => world.made.push(command),
    box: () => ({left: 0, top: 0, width: 100, height: 100}),
    zoom: next => (next ? (world.zoom = next) : world.zoom)
  })
  world.at = (type, x, y, id = 1) => world.hand[type]({pointerId: id, clientX: x, clientY: y})
  return world
}
const ops = world => world.made.map(c => c.op)

test('a tap clicks, a hold right-clicks, a hold and a move drags, and one finger alone only moves a zoomed picture', t => {
  const world = touched(t)
  world.at('down', 10, 10)
  world.at('up', 10, 10)
  world.at('down', 20, 20)
  t.mock.timers.tick(500)
  world.at('up', 20, 20)
  world.at('down', 30, 30)
  t.mock.timers.tick(500)
  world.at('move', 60, 30)
  world.at('up', 60, 30)
  world.at('down', 30, 30)
  world.at('move', 30, 70)
  world.at('up', 30, 70)
  assert.deepEqual(ops(world), ['click', 'rightClick', 'dragStart', 'dragMove', 'dragEnd'])
})

test('two fingers scroll or pinch up to six times, and a broken gesture leaves nothing behind', t => {
  const world = touched(t)
  world.at('down', 40, 50, 1)
  world.at('down', 60, 50, 2)
  world.at('move', 40, 30, 1)
  world.at('move', 60, 30, 2)
  world.at('up', 40, 30, 1)
  world.at('up', 60, 30, 2)
  assert.ok(world.made.length && ops(world).every(op => op === 'scroll'))
  world.made.length = 0
  world.at('down', 45, 50, 1)
  world.at('down', 55, 50, 2)
  world.at('move', 0, 50, 1)
  world.at('move', 100, 50, 2)
  assert.equal(world.zoom.scale, 6)
  world.at('cancel', 0, 50, 1)
  world.at('up', 100, 50, 2)
  world.at('down', 10, 10)
  world.at('cancel', 10, 10)
  t.mock.timers.tick(1000)
  assert.deepEqual(world.made, [])
})

test('the clipboard moves on a press, and its text is in nothing that is said', async () => {
  const said = [],
    sent = [],
    written = []
  let fails = false
  const clipboard = deskClipboard({
    clipboard: {readText: async () => 'secret words', writeText: async text => written.push(text)},
    Item: undefined,
    say: words => said.push(words),
    send: async text => {
      if (fails) throw new Error('The screen is not current. Try again.')
      sent.push(text)
      return {text: text === undefined ? 'from the Mac' : undefined}
    }
  })
  await clipboard.paste()
  await clipboard.copy()
  fails = true
  await clipboard.paste('secret words')
  assert.deepEqual(sent, ['secret words', undefined])
  assert.deepEqual(written, ['from the Mac'])
  assert.deepEqual(said, ['Pasted to Mac.', 'Copied from Mac.', 'The screen is not current. Try again.'])
})
