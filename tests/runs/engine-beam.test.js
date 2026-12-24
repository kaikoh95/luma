// Contract 3D: the shipped Beam task over a scripted Beams and the shipped surfaces.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createBeamTask} from '../../hub/engine-beam.js'
import {createSurfaces} from '../../hub/engine-surfaces.js'

const portal = 'https://luma.example.com'
const shop = 'https://shop.example.com/cart'
const surfaces = createSurfaces({portal})
const buy = {role: 'button', label: 'Buy', op: 'click', ref: 'ref_buy'}
const name = {role: 'textbox', label: 'Name', op: 'fill', ref: 'ref_name'}
const steps = [
  {op: 'fill', role: 'textbox', name: 'Name', text: 'Sam'},
  {op: 'click', role: 'button', name: 'Buy'}
]

// Beams in memory. view is what a look answers. queued runs while an input waits, before its check.
// sent holds each input that left, lost makes the answer of an input fail after it left.
function world({opened = {}, queued, afterSend, lost = false} = {}) {
  const calls = [],
    sent = []
  const view = {url: shop, private: false, revision: 7, controls: [name, buy]}
  const tab = {chat: 'chat_1', private: false, controller: 'agent', ...opened}
  const beams = {
    async open(request) {
      calls.push('open')
      beams.request = request
      return tab
    },
    async action(of, chat, {op, ref, revision, value, check}) {
      assert.equal(of, tab)
      assert.equal(chat, 'chat_1')
      calls.push(op === 'inspect' ? 'inspect' : 'act')
      if (op !== 'inspect') {
        queued?.()
        check()
        sent.push({op, ref, revision, value})
        if (lost) throw new Error('the answer is lost')
        afterSend?.(view, sent.length)
      }
      return structuredClone(view)
    }
  }
  const task = createBeamTask({beams, surfaces, newChat: () => 'chat_1'})
  const said = {no: false}
  const may = () => (said.no ? {ok: false, code: 'stopped'} : {ok: true})
  const command = ({action = 'beam.act', id = 'new', address = shop, list = steps} = {}) => ({
    action,
    run: 'run_1',
    target: {kind: 'tab', id, revision: null},
    input: {machine: 'machine_1', tab: id, address, goal: 'Buy it', steps: list}
  })
  const run = () => task.perform(command(), {may})
  return {task, beams, calls, sent, view, said, may, command, run}
}

test('A Beam task on a surface of Luma is refused and opens no tab', async () => {
  const w = world()
  const command = w.command({address: portal + '/'})
  assert.equal(w.task.ready(command), 'unsupported')
  assert.equal((await w.task.perform(command, {may: w.may})).outcome, 'failed')
  assert.deepEqual(w.calls, [])
})

test('A Beam task of another kind is refused with unsupported', () => {
  const w = world()
  assert.equal(w.task.ready(w.command({action: 'beam.replay'})), 'unsupported')
  assert.equal(w.task.ready(w.command()), null)
})

test('A Beam task on a tab that is already open is refused with unsupported', async () => {
  const w = world()
  const command = w.command({id: 'tab_9'})
  assert.equal(w.task.ready(command), 'unsupported')
  await w.task.perform(command, {may: w.may})
  assert.deepEqual(w.calls, [])
})

test('A Beam task opens a tab, looks, acts and looks again before each later step', async () => {
  const w = world()
  const answer = await w.run()
  assert.equal(answer.outcome, 'done')
  assert.equal(answer.proof, 'dispatched')
  // Beam looks again by itself after each act, so no inspect follows the last one.
  assert.deepEqual(w.calls, ['open', 'inspect', 'act', 'inspect', 'act'])
  assert.deepEqual(w.beams.request, {chat: 'chat_1', url: shop, agent: 'Luma', run: 'run_1', controller: 'agent'})
  assert.deepEqual(w.sent, [
    {op: 'fill', ref: 'ref_name', revision: 7, value: 'Sam'},
    {op: 'click', ref: 'ref_buy', revision: 7, value: undefined}
  ])
})

test('A Beam task whose control is missing or there twice sends no input', async () => {
  for (const controls of [[buy], [name, name, buy]]) {
    const w = world()
    w.view.controls = controls
    assert.equal((await w.run()).outcome, 'failed')
    assert.deepEqual(w.sent, [])
  }
})

test("A Beam tab that is private or in the person's hands ends the task as stopped", async () => {
  for (const opened of [{private: true}, {controller: 'person'}]) {
    const w = world({opened})
    assert.equal((await w.run()).outcome, 'stopped')
    assert.deepEqual(w.calls, ['open'])
  }
  const later = world()
  later.view.private = true
  assert.equal((await later.run()).outcome, 'stopped')
  assert.deepEqual(later.sent, [])
})

test('A Beam tab that shows a refused address or none gets no input', async () => {
  for (const url of [portal + '/', undefined]) {
    const w = world()
    w.view.url = url
    assert.equal((await w.run()).outcome, 'failed')
    assert.deepEqual(w.sent, [])
  }
})

test('A Beam tab that shows a refused address after the last input ends the task as failed', async () => {
  const w = world({afterSend: (view, count) => count === 2 && (view.url = portal + '/')})
  const answer = await w.run()
  assert.equal(answer.outcome, 'failed')
  assert.equal(answer.proof, 'dispatched')
  assert.equal(w.sent.length, 2)
})

test('A no that comes while a Beam input waits in its queue keeps that input back', async () => {
  const w = world({queued: () => (w.said.no = true)})
  const answer = await w.run()
  assert.equal(answer.outcome, 'stopped')
  assert.equal(answer.proof, null)
  assert.deepEqual(w.calls, ['open', 'inspect', 'act'])
  assert.deepEqual(w.sent, [])
})

test('A Beam input whose answer is lost is unknown and not sent again', async () => {
  const w = world({lost: true})
  // perform throws, which the executor answers as unknown_outcome.
  await assert.rejects(w.run(), /the answer is lost/)
  assert.equal(w.sent.length, 1)
  assert.deepEqual(w.calls, ['open', 'inspect', 'act'])
})
