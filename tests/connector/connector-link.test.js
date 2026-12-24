// Contract 5.24, parts 2 to 6, as far as they stand in hub/cloud.js, hub/mac-link.js, hub/linked.js and
// hub/server.js: the switch lines of the carried call and of the work of a second machine.
import assert from 'node:assert/strict'
import test from 'node:test'
import {openSend} from '../../hub/cloud.js'
import {Problem} from '../../hub/core.js'
import {canonical} from '../../hub/engine-identity.js'
import {clock} from '../support/clock.js'
import {
  ACCOUNT,
  AT,
  carrying,
  coordinator,
  device,
  KEY,
  message,
  outwardOf,
  request,
  sha,
  sized,
  uuid,
  workAnswer,
  workCall
} from '../support/link.js'

const signal = () => new AbortController().signal
const direct = (w, from, body, more = {}) =>
  w.lines.direct({self: from.id, local: false, browser: false, req: request(body), signal: signal(), ...more})
const no = id => ({v: 1, re: id, code: 'not_connected'})

test('with a made-up ENGINEHOST.outward of exactly the four names: one call of a directly paired device and one of a device paired by the relay give the same form of ANSWER, and route says which. made.link gives info, connector and work, and linkChanged comes after a pair, an unpair and a refused link', async t => {
  const near = device(1),
    far = device(2, {relay: true})
  const made = outwardOf()
  assert.deepEqual(Object.keys(made.outward).sort(), ['linkChanged', 'paired', 'wake', 'work'])
  const w = coordinator(t, {devices: [near, far], outward: made.outward})

  const first = await direct(w, near, message(1))
  const second = await w.task(far, 'connector', message(2), {kind: 'connector'})
  assert.equal(second.status, 200)
  assert.deepEqual(first, {v: 1, re: uuid(101), ok: true, revision: 'r1', tools: ['luma_status']})
  assert.deepEqual(second.data, {...first, re: uuid(102)})
  assert.deepEqual(
    made.calls.paired.map(call => [call.route, call.sender]),
    [
      ['direct', {id: near.id, native: true, deviceClass: 'desktop', standing: 'owner', shares: 0, accountId: ACCOUNT}],
      ['relay', {id: far.id, native: true, deviceClass: 'desktop', standing: 'owner', shares: 0, accountId: ACCOUNT}]
    ]
  )
  assert.deepEqual(made.calls.paired[1].message, message(2))

  // made.link of the carrying computer, over its link through the portal.
  const {linked, ops, peer} = carrying(t, {to: w, as: far})
  const link = linked.madeLink
  assert.deepEqual(Object.keys(link).sort(), ['connector', 'info', 'work'])
  assert.deepEqual(link.info(), {
    device: far.id,
    pairing: sha(canonical([far.id, peer.host, peer.port, peer.pin]))
  })
  const other = carrying(t, {to: w, as: near, direct: true})
  assert.deepEqual(other.linked.madeLink.info(), {
    device: near.id,
    pairing: sha(canonical([near.id, '10.0.0.2', 9044, other.peer.pin]))
  })
  assert.deepEqual(await link.connector(message(3), {signal: signal()}), {...first, re: uuid(103)})
  assert.equal(made.calls.paired[2].route, 'relay')
  assert.deepEqual(await link.work(workCall, {signal: signal()}), workAnswer)
  assert.deepEqual(made.calls.work[0].slice(0, 2), [far.id, workCall])
  assert.deepEqual(ops, ['connectorSend', 'send'])

  // linkChanged, with a link that a test steers.
  const turn = outwardOf()
  linked.outward = turn.outward
  let state = async () => ({self: far.id, v1: true, jobs: [], devices: []})
  linked.link = {
    connected: true,
    info: {id: far.id},
    pair: async () => ({id: far.id}),
    unlink: async () => ({ok: true}),
    forget: () => ({ok: true}),
    call: path => (path === 'state' ? state() : Promise.resolve({}))
  }
  await linked.handle('pair', {link: 'luma://pair', name: 'Machine'})
  assert.equal(turn.calls.linkChanged, 1)
  await linked.handle('unpair', {})
  assert.equal(turn.calls.linkChanged, 2)
  await linked.handle('forget', {})
  assert.equal(turn.calls.linkChanged, 3)
  await linked.poll()
  assert.equal(turn.calls.linkChanged, 3)
  state = async () => {
    throw new Problem(403, 'Not this device.')
  }
  await linked.poll()
  await linked.poll()
  assert.equal(turn.calls.linkChanged, 4)
})

test('/v1/connector on the loopback listener, from a browser page, a phone, a web pin and a shared device: refused, and the receiver is not called', async t => {
  const near = device(1),
    phone = device(2, {platform: 'ios'}),
    web = device(3, {platform: 'web', relay: true, expiresAt: '2099-01-01T00:00:00.000Z'}),
    lent = device(4),
    member = device(5, {accountId: 'acct-member'})
  const made = outwardOf()
  const w = coordinator(t, {devices: [near, phone, web, lent, member], outward: made.outward})
  w.hub.data.shares.push({deviceId: lent.id, accountId: 'acct-member', capabilities: ['note']})

  await assert.rejects(direct(w, near, message(1), {local: true}), {status: 404})
  await assert.rejects(direct(w, web, message(2), {browser: true}), {status: 404})
  assert.deepEqual(await direct(w, phone, message(3)), no(uuid(103)))
  assert.deepEqual(await direct(w, web, message(4)), no(uuid(104)))
  assert.deepEqual(await direct(w, lent, message(5)), no(uuid(105)))
  assert.deepEqual(await direct(w, member, message(6)), no(uuid(106)))
  // The web pin over the relay, where it is paired.
  assert.deepEqual((await w.task(web, 'connector', message(7), {kind: 'connector'})).data, no(uuid(107)))
  assert.equal(made.calls.paired.length, 0)

  // The bucket of a device, apart from every other device: a guard against a program that runs wild.
  for (let n = 0; n < 1199; n++) await direct(w, phone, message(8))
  await assert.rejects(direct(w, phone, message(8)), {status: 429})
  assert.equal((await direct(w, near, message(9))).ok, true)
  w.tick(60_000)
  assert.deepEqual(await direct(w, phone, message(10)), no(uuid(110)))
})

test('a box with op connector and no class, and a class with another op: not_connected, and nothing runs', async t => {
  const far = device(2, {relay: true})
  const made = outwardOf()
  const w = coordinator(t, {devices: [far], outward: made.outward})

  const bare = await w.task(far, 'connector', message(1))
  assert.deepEqual([bare.status, bare.data], [200, no(uuid(101))])
  const marked = await w.task(far, 'destinations', {name: 'Desk'}, {kind: 'connector'})
  assert.deepEqual([marked.status, marked.data], [200, no(null)])
  assert.equal(made.calls.paired.length, 0)
  assert.deepEqual(w.ran, [])
  assert.deepEqual([far.history, w.hub.saves], [undefined, 0])
})

test('64 KiB pass on both ways for this class. Every other op keeps its limit, one byte over it is refused as today', async t => {
  const near = device(1),
    far = device(2, {relay: true})
  const made = outwardOf()
  const w = coordinator(t, {devices: [near, far], outward: made.outward})
  const {linked} = carrying(t, {to: w, as: far})
  const large = sized(1, 65_536)
  assert.equal(Buffer.byteLength(JSON.stringify(large)), 65_536)

  assert.equal((await direct(w, near, large)).re, large.id)
  assert.equal((await linked.madeLink.connector(large, {signal: signal()})).re, large.id)
  assert.deepEqual(
    made.calls.paired.map(call => [call.route, call.bytes]),
    [
      ['direct', 65_536],
      ['relay', 65_536]
    ]
  )

  // The body of the class: 90,000 bytes on the listener and from the carrying computer.
  assert.equal((await direct(w, near, sized(2, 90_000))).re, uuid(102))
  await assert.rejects(direct(w, near, sized(3, 90_001)), {status: 413})
  assert.equal((await linked.madeLink.connector(sized(4, 90_000), {signal: signal()})).re, uuid(104))
  await assert.rejects(linked.link.call('connector', sized(5, 90_001)), {status: 413})
  assert.equal(made.calls.paired.length, 4)

  // Every other op, at the coordinator and on the carrying computer.
  const poll = bytes => ({op: 'machinePoll', pad: 'x'.repeat(bytes - 29)})
  assert.equal(Buffer.byteLength(JSON.stringify(poll(16_384))), 16_384)
  assert.equal((await w.task(far, 'agent', poll(16_384))).status, 200)
  assert.equal((await w.task(far, 'agent', poll(16_385))).status, 400)
  assert.equal((await w.task(far, 'agent', poll(16_385), {kind: 'connector'})).status, 400)
  assert.equal((await w.task(far, 'agent', {op: 'machinePoll', pad: 'x'.repeat(30_000)})).status, 413)
  assert.equal((await w.task(far, 'connector', sized(6, 30_000))).status, 413)
  assert.equal((await linked.link.call('agent', poll(16_384))).ok, true)
  await assert.rejects(linked.link.call('agent', poll(16_385)), {status: 413})
  assert.equal(w.ran.length, 2)
})

test('a flood of the class leaves the 8 of the sender, the 120 change IDs and the 1,200 read IDs untouched', async t => {
  const far = device(2, {relay: true})
  const made = outwardOf()
  const w = coordinator(t, {devices: [far], outward: made.outward})
  made.hold()

  const flood = Array.from({length: 130}, (_, n) => w.task(far, 'connector', message(n), {kind: 'connector'}))
  await new Promise(setImmediate)
  assert.equal(made.calls.paired.length, 130)
  assert.equal(w.cloud.queued.size, 0)
  assert.equal(w.cloud.readIds.size, 0)
  assert.deepEqual([far.history, w.hub.saves], [undefined, 0])
  // A change of the same device goes through at once, behind none of them.
  assert.equal((await w.task(far, 'destinations', {name: 'Desk'})).status, 200)
  assert.equal(far.history.length, 1)

  made.release()
  assert.ok((await Promise.all(flood)).every(answer => answer.status === 200 && answer.data.ok === true))
  assert.equal(far.history.length, 1)
})

test('while one engineWork is held for 25 s, a machinePoll and a change of the same machine are answered at once, and peer.history does not grow. engineWork from a page is refused as machinePoll is. A receive with record true calls the wake once', async t => {
  const far = device(2, {relay: true}),
    web = device(3, {platform: 'web', relay: true, expiresAt: '2099-01-01T00:00:00.000Z'})
  const time = clock({at: AT})
  const made = outwardOf({
    work: () => time.sleep(25_000).then(() => workAnswer)
  })
  const w = coordinator(t, {
    devices: [far, web],
    outward: made.outward,
    receive: () => ({tasks: [], record: true})
  })

  let answered = null
  const held = w.task(far, 'agent', workCall).then(answer => (answered = answer))
  await new Promise(setImmediate)
  assert.equal(made.calls.work.length, 1)
  assert.deepEqual(made.calls.work[0].slice(0, 2), [far.id, workCall])
  assert.deepEqual([far.history, w.hub.saves, w.cloud.queued.size], [undefined, 0, 0])

  assert.equal((await w.task(far, 'agent', {op: 'machinePoll'})).status, 200)
  assert.equal((await w.task(far, 'destinations', {name: 'Desk'})).status, 200)
  assert.equal(answered, null)
  // The two changes have a row each, and the held read has none.
  assert.equal(far.history.length, 2)
  await time.advance(25_000)
  await held
  assert.deepEqual([answered.status, answered.data], [200, workAnswer])
  assert.equal(far.history.length, 2)

  // A page: on the linked computer, and a web pairing at the coordinator.
  const {linked} = carrying(t, {to: w, as: far})
  const page = await linked.handle('agent', workCall).catch(error => error)
  const poll = await linked.handle('agent', {op: 'machinePoll'}).catch(error => error)
  assert.equal(page.status, 403)
  assert.deepEqual([page.status, page.message], [poll.status, poll.message])
  assert.equal((await w.task(web, 'agent', workCall)).status, 403)
  assert.equal(made.calls.work.length, 1)

  // What createFar refuses comes back with a status that the far side can read.
  made.outward.work = async () => {
    throw Object.assign(new Error('update_needed'), {code: 'update_needed'})
  }
  const old = await w.task(far, 'agent', workCall)
  assert.deepEqual([old.status, old.data.code], [404, 'update_needed'])

  await w.cloud.poll()
  assert.equal(made.calls.wake, 1)
})

test('send with open true puts no key in', async t => {
  const w = coordinator(t, {devices: [device(2, {relay: true})]})
  const sent = []
  w.cloud.send = async (body, options) => {
    sent.push([body, options.timeout])
    if (body.op === 'gone') throw Object.assign(new Problem(503, 'Away.'), {relayStatus: 404})
    if (body.op === 'silent') throw new Problem(503, 'Away.')
    return {root: 'public-key'}
  }
  const keyed = async body => w.cloud.send({...body, key: KEY}, {timeout: 8000})
  const send = openSend(w.cloud, keyed)

  assert.deepEqual(await send({op: 'recordRoot'}, {open: true}), {root: 'public-key'})
  assert.deepEqual(sent[0], [{op: 'recordRoot'}, 8000])
  await send({op: 'recordRead'}, {})
  assert.deepEqual(sent[1], [{op: 'recordRead', key: KEY}, 8000])
  await assert.rejects(send({op: 'gone'}, {open: true}), {message: 'send_failed', status: 404})
  await assert.rejects(send({op: 'silent'}, {open: true}), {message: 'send_failed', status: 0})
})
