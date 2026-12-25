// A click at the hub (hub/assist.js): it does not wait for a picture, its answer brings one, and only the share's own
// viewer is taken. All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {desktop} from '../support/desktop.js'

const click = (world, self = 'web-1') =>
  world.assist.handle(self, {
    op: 'input',
    id: world.assist.session.id,
    picture: true,
    frameTag: '',
    input: {op: 'click', x: 0.5, y: 0.5}
  })
const frame = world => world.assist.handle('web-1', {op: 'frame', id: world.assist.session.id, frameTag: ''})
const clicks = world => world.sent.filter(c => c.op === 'click').length

async function shared(t) {
  t.mock.timers.enable({apis: ['setTimeout']})
  const world = desktop(Assistance)
  await world.connect()
  await frame(world)
  await world.time.advance(200)
  return world
}
const later = async (t, made) => {
  for (let turn = 0; turn < 10; turn++) await new Promise(done => setImmediate(done))
  t.mock.timers.tick(120)
  return made
}

test('a click is made while a picture is being taken, and its answer brings a new picture', async t => {
  const world = await shared(t)
  let taken
  const helper = world.assist.adapter
  const hold = new Promise(resolve => (taken = resolve))
  let held = false
  world.assist.adapter = async (command, ...rest) => {
    if (command.op === 'frame' && !held) {
      held = true
      await hold
    }
    return helper(command, ...rest)
  }
  const slow = frame(world)
  const made = click(world)
  for (let turn = 0; turn < 10; turn++) await new Promise(done => setImmediate(done))
  assert.equal(clicks(world), 1)
  taken()
  await slow
  const reply = await later(t, made)
  assert.equal(reply.ok, true)
  assert.match(reply.frame.image, /^data:image\/jpeg;base64,/)
})

test('another device, a stale picture and a stopped pairing get nothing', async t => {
  const world = await shared(t)
  await assert.rejects(click(world, 'web-2'), {status: 403})
  await world.time.advance(6000)
  await assert.rejects(click(world), {status: 409})
  await frame(world)
  world.assist.revoke(world.hub.data.devices[0])
  assert.equal(world.assist.session, null)
  await assert.rejects(world.assist.handle('web-1', {op: 'frame', id: 'gone'}), {status: 403})
  assert.equal(clicks(world), 0)
})

test('a press is marked as the owner’s own by the hub alone, and not for another viewer', async t => {
  const world = await shared(t)
  const press = () =>
    world.assist.handle('web-1', {
      op: 'input',
      id: world.assist.session.id,
      input: {op: 'click', x: 0, y: 0, own: true}
    })
  await press()
  assert.equal(world.sent.at(-1).own, true)
  world.assist.ownSession = () => false
  await press()
  assert.equal('own' in world.sent.at(-1), false)
})
