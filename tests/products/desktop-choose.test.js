// Looking at one window of a shared screen (hub/assist.js): only the owner's own pairing lists and chooses, only what
// was listed can be chosen, and every command then says what is looked at. All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {desktop} from '../support/desktop.js'
import {targetsOf} from '../../web/desktop-view.js'

test('only a listed window is chosen, by the own pairing, and one that closed gives way to the whole screen', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const world = desktop(Assistance)
  await world.connect()
  const helper = world.assist.adapter
  let gone = false
  world.assist.adapter = async (command, ...rest) => {
    if (command.op === 'screens') return {ok: true, screens: [{display: 1}], windows: [{window: 5}]}
    if (command.op === 'frame' && command.view && gone) return {ok: false, code: 'window_gone'}
    return helper(command, ...rest)
  }
  const say = (op, extra = {}, self = 'web-1') => world.assist.handle(self, {op, id: world.assist.session.id, ...extra})
  await assert.rejects(say('screens', {}, 'web-2'), {status: 403})
  await assert.rejects(say('view', {window: 5}), {status: 409})
  const offered = targetsOf(await say('screens'))
  assert.deepEqual([offered.displays, offered.windows], [[{display: 1}], [{window: 5}]])
  await assert.rejects(say('view', {window: 6}), {status: 409})
  await say('view', {window: 5})
  assert.deepEqual(world.sent.at(-1).view, {window: 5})
  await say('frame', {frameTag: ''})
  assert.deepEqual(world.sent.at(-1).view, {window: 5})
  assert.equal((await say('clipboard', {text: 'words'})).ok, true)
  assert.deepEqual(world.sent.at(-1), {op: 'paste', text: 'words', view: {window: 5}, own: true})
  await assert.rejects(say('clipboard', {}, 'web-2'), {status: 403})
  gone = true
  await world.time.advance(1000)
  const reply = await say('frame', {frameTag: ''})
  assert.equal(reply.viewClosed, true)
  assert.equal(world.sent.at(-1).view, undefined)
})

test('the Mac’s pointer is left out for the own viewer that asks, and what is looked at stays', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const world = desktop(Assistance)
  await world.connect()
  const say = (extra, self = 'web-1') => world.assist.handle(self, {id: world.assist.session.id, ...extra})
  const seen = async () => {
    await say({op: 'frame', frameTag: ''})
    await world.time.advance(1000)
    return world.sent.at(-1).view
  }
  await assert.rejects(say({op: 'view', keep: true, pointer: false}, 'web-2'), {status: 403})
  assert.equal(await seen(), undefined)
  await say({op: 'view', keep: true, pointer: false})
  assert.deepEqual(await seen(), {pointer: false})
  await say({op: 'view', keep: true, pointer: true})
  assert.equal(await seen(), undefined)
  await assert.rejects(say({op: 'view', keep: true, pointer: 'no'}), {status: 400})
})
