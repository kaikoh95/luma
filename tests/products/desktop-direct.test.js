// The direct line of a shared screen (hub/screen-direct.js): the order of its pictures, how much a slow line is given,
// who gets one and what closes it. The library and the stream helper are doubles; nothing is opened or captured.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {directLibrary} from '../../hub/direct-library.js'
import {Pace, pieces} from '../../hub/screen-stream.js'
import {desktop} from '../support/desktop.js'

function doubles() {
  const made = {sent: [], commands: [], closed: 0, streamClosed: 0, waiting: 0}
  const channel = {
    onOpen: run => (made.open = run),
    onClosed() {},
    onMessage: run => (made.hear = value => run(JSON.stringify(value))),
    isOpen: () => true,
    bufferedAmount: () => made.waiting,
    sendMessage: text => made.sent.push(JSON.parse(text)),
    sendMessageBinary: piece => made.sent.push({n: piece.readUInt32BE(1), whole: !!(piece[0] & 1)}),
    close: () => made.closed++
  }
  class PeerConnection {
    onGatheringStateChange(run) {
      this.gathered = run
    }
    onStateChange() {}
    createDataChannel() {
      return channel
    }
    setLocalDescription() {
      this.gathered('complete')
    }
    localDescription() {
      return {sdp: 'offer'}
    }
    setRemoteDescription() {}
    close() {}
  }
  made.load = async () => ({PeerConnection})
  made.stream = () => ({
    start: (record, ended) => Object.assign(made, {record, ended}),
    command: value => made.commands.push(value.op),
    close: () => made.streamClosed++
  })
  return made
}

async function shared(t, own = true) {
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval']})
  const world = desktop(Assistance)
  world.hub.directViewer = () => own
  await world.connect()
  const made = doubles()
  Object.assign(world.assist.direct, {load: made.load, stream: made.stream})
  const say = (op, extra = {}) => world.assist.handle('web-1', {op, id: world.assist.session.id, ...extra})
  const open = async () => {
    assert.equal((await say('direct')).sdp, 'offer')
    await say('direct', {sdp: 'answer'})
    made.open()
  }
  return {world, made, say, open}
}
const picture = Buffer.alloc(100, 1)

test('after a picture was left out, a whole one is asked for and no change goes before it', async t => {
  const {made, open} = await shared(t)
  await open()
  made.record(1, picture)
  made.waiting = 1 << 21
  made.record(0, picture)
  made.waiting = 0
  made.record(0, picture)
  made.record(1, picture)
  assert.deepEqual(made.sent, [
    {n: 1, whole: true},
    {n: 2, whole: true}
  ])
  assert.deepEqual(made.commands, ['key'])
  const parts = pieces(7, 0, true, Buffer.alloc(130_000))
  assert.deepEqual(
    parts.map(p => p[0]),
    [1, 1, 3]
  )
})

test('a picture from before the view changed takes no press, also when the new one says that nothing is new', async t => {
  const {world, made, open} = await shared(t)
  await open()
  made.record(1, picture)
  world.assist.direct.restream(world.assist.session)
  made.record(2, Buffer.alloc(0))
  made.hear({t: 'input', seq: 1, n: 1, input: {op: 'click', x: 0, y: 0}})
  assert.equal(made.sent.at(-1).t, 'no')
  assert.equal(
    world.sent.some(c => c.op === 'click'),
    false
  )
})

test('a line that falls behind is given less', () => {
  const pace = new Pace()
  let now = 0
  pace.sent(1, 4000, now)
  pace.arrived(1, (now += 20))
  for (let n = 2; n <= 8; n++) {
    pace.sent(n, 40_000, now)
    pace.arrived(n, (now += 600))
  }
  assert.ok(pace.rate < 700_000, String(pace.rate))
})

test('only the own link gets a line, and Stop, unpairing and a locked screen close it', async t => {
  const other = await shared(t, false)
  await assert.rejects(other.say('direct'), {status: 403})

  for (const end of [
    ({say}) => say('stop'),
    ({world}) => world.assist.revoke(world.hub.data.devices[0]),
    // The stream helper ends by itself where the screen is locked.
    ({made}) => made.ended()
  ]) {
    t.mock.timers.reset()
    const share = await shared(t)
    await share.open()
    await end(share)
    assert.equal(share.world.assist.direct.line, undefined)
    assert.equal(share.made.streamClosed, 1)
    share.made.record(1, picture)
    assert.deepEqual(share.made.sent, [])
  }
})

test('a library that is not the pinned one is never loaded, and the still pictures stay', async t => {
  const loaded = []
  const load = () => directLibrary({arch: 'arm64', read: async () => Buffer.from('other'), load: f => loaded.push(f)})
  await assert.rejects(load(), /not the pinned one/)
  const {world, say} = await shared(t)
  world.assist.direct.load = load
  await assert.rejects(say('direct'), {status: 409})
  assert.deepEqual(loaded, [])
  assert.equal(world.assist.session.active, true)
})
