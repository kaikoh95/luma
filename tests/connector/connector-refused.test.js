// Contract 5.24, 6: with ENGINEHOST.outward null, as after a fault of the engine's start, the word connector is
// refused as an unknown operation and engineWork is an unknown agent op. And no page can send the word at all.
import assert from 'node:assert/strict'
import test from 'node:test'
import {Hub, Problem} from '../../hub/core.js'
import {carrying, coordinator, device, message, outwardOf, workCall} from '../support/link.js'

const signal = () => new AbortController().signal
// The real /v1/agent of a coordinator, for a paired computer of the owner.
const agents = w => Object.assign(w.hub, {agentRequest: Hub.prototype.agentRequest, ownerDevice: () => true})

test('outward is null after a fault: a box with op connector, with the class and without it, is refused as an unknown operation, and a box of the class is no larger than any other', async t => {
  const far = device(2, {relay: true})
  const w = coordinator(t, {devices: [far]})

  assert.equal((await w.task(far, 'connector', message(1), {kind: 'connector'})).status, 403)
  assert.equal((await w.task(far, 'connector', message(2))).status, 403)
  const large = message(3, {type: 'call', tool: 'luma_ask', input: {text: 'x'.repeat(550_000)}})
  assert.equal((await w.task(far, 'connector', large, {kind: 'connector'})).status, 413)
  assert.deepEqual(w.ran, [])
})

test('outward is null after a fault: engineWork is an unknown agent op, and a receive with record true wakes nothing', async t => {
  const far = device(2, {relay: true})
  const w = coordinator(t, {devices: [far], receive: () => ({tasks: [], record: true})})
  agents(w)

  const answer = await w.task(far, 'agent', workCall)
  assert.deepEqual([answer.status, answer.data.code], [409, 'update_needed'])
  await w.cloud.poll()
  assert.equal(w.cloud.last, w.now())
})

test('a page of a linked computer cannot send the word: connector is an unknown linked operation, whatever outward is', async t => {
  const far = device(2, {relay: true})
  const made = outwardOf()
  const w = coordinator(t, {devices: [far], outward: made.outward})
  const {linked, ops} = carrying(t, {to: w, as: far})

  await assert.rejects(linked.handle('connector', message(1)), {status: 404})
  await assert.rejects(linked.handle('agent', workCall), {status: 403})
  assert.deepEqual(ops, [])
  assert.equal(made.calls.paired.length + made.calls.work.length, 0)
})

test('made.link: a coordinator whose outward is null after a fault, a portal that does not know the op and no answer come back as an Error with the status 403, 409 and 0, and a signal that ended as 0', async t => {
  const far = device(2, {relay: true})
  const w = coordinator(t, {devices: [far]})

  agents(w)
  const faulted = carrying(t, {to: w, as: far})
  await assert.rejects(faulted.linked.madeLink.connector(message(1), {signal: signal()}), {status: 403})
  await assert.rejects(faulted.linked.madeLink.work(workCall, {signal: signal()}), {status: 409})

  const old = carrying(t, {
    to: w,
    as: far,
    portal: async () => {
      throw Object.assign(new Problem(503, 'Away.'), {relayStatus: 400})
    }
  })
  await assert.rejects(old.linked.madeLink.connector(message(2), {signal: signal()}), {status: 400})

  const silent = carrying(t, {
    to: w,
    as: far,
    portal: async () => {
      throw new Problem(503, 'Away.')
    }
  })
  await assert.rejects(silent.linked.madeLink.connector(message(3), {signal: signal()}), {status: 0})
  await assert.rejects(silent.linked.madeLink.connector(message(4), {signal: AbortSignal.abort()}), {status: 0})

  const none = carrying(t, {to: w, as: far})
  none.linked.link.forget()
  assert.equal(none.linked.madeLink.info(), null)
  await assert.rejects(none.linked.madeLink.connector(message(5), {signal: signal()}), {status: 409})
})
