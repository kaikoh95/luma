// Contract 5.28, the hub's side on Windows: hub/connector-pipe.js over a pair of streams in memory, because a
// deterministic test opens no socket. The test stands where Luma.exe would: it hands a connection over, writes the
// secret and the peer line, and then the agent's bytes.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {duplexPair} from 'node:stream'
import {openPipe} from '../../hub/connector-pipe.js'
import {channelOf} from '../../hub/connector-socket.js'
import {clock as scripted, random} from '../support/clock.js'

const secret = random('pipe')(32).toString('hex')
const sid = 'S-1-5-21-1-2-3-1001'
const agent = 'C:\\Tools\\agent.exe'
const peerLine = (chain, whole = false) =>
  JSON.stringify({v: 1, peer: {pid: chain[0].pid, uid: sid, path: chain[0].path, chain, whole}})
const whole = [{pid: 4000, path: agent}]
// A peer line of so many bytes, by a longer path.
const sized = bytes =>
  JSON.stringify({
    v: 1,
    peer: {
      pid: 4000,
      uid: sid,
      path: agent + 'a'.repeat(bytes - Buffer.byteLength(peerLine(whole))),
      chain: whole,
      whole: false
    }
  })

// A pipe that is on. listen is the test's own: it keeps accept, and dial hands it one end of a pair in memory, as
// Luma.exe would hand it a connection. far is the hub's end.
async function world(t) {
  const clock = scripted({at: 1_800_000_000_000})
  const served = []
  let accept = null
  const listen = async given => {
    accept = given
    return {close: () => (accept = null)}
  }
  const pipe = openPipe({listen, secret, serve: given => served.push(given), channelOf, clock})
  t.after(() => pipe.close())
  await pipe.sync(true, {})
  const dial = () => {
    const [client, far] = duplexPair()
    accept(far)
    return {client, far}
  }
  return {pipe, clock, served, dial, listening: () => accept !== null}
}

// Lets what was written reach the other end and be read there.
const until = async done => {
  for (let turn = 0; turn < 200 && !done(); turn++) await new Promise(next => setImmediate(next))
  return done()
}
const closed = ({far}) => until(() => far.destroyed)

test('openPipe over a socket: the secret in constant time, a wrong one, none within 2 s and a peer line of 16,385 bytes are closed and nothing is served', async t => {
  const {clock, served, dial, pipe, listening} = await world(t)

  // A wrong secret of the same length, a shorter one and a longer one end alike.
  for (const wrong of [secret.replace(/.$/, secret.endsWith('0') ? '1' : '0'), secret.slice(1), secret + secret]) {
    const one = dial()
    one.client.write(wrong + '\n' + peerLine(whole) + '\n')
    assert.ok(await closed(one))
  }

  const silent = dial()
  await clock.advance(1999)
  assert.equal(silent.far.destroyed, false)
  await clock.advance(1)
  assert.ok(await closed(silent))

  // The secret alone is not enough: the peer line has the same 2 s.
  const half = dial()
  half.client.write(secret + '\n')
  await clock.advance(1999)
  assert.equal(half.far.destroyed, false)
  await clock.advance(1)
  assert.ok(await closed(half))

  const long = dial()
  assert.equal(Buffer.byteLength(sized(16385)), 16385)
  long.client.write(secret + '\n' + sized(16385) + '\n')
  assert.ok(await closed(long))

  const unsaid = JSON.parse(peerLine(whole))
  delete unsaid.peer.whole
  for (const bad of [
    JSON.stringify(unsaid),
    '{}',
    'null',
    JSON.stringify({v: 2, peer: JSON.parse(peerLine(whole)).peer}),
    'not json'
  ]) {
    const one = dial()
    one.client.write(secret + '\n' + bad + '\n')
    assert.ok(await closed(one))
  }
  assert.deepEqual(served, [])

  // The right two lines are served, with what followed them in the same write.
  const good = dial()
  good.client.write(secret + '\n' + sized(16384) + '\n{"v":1,"id":1}\n')
  assert.ok(await until(() => served.length))
  const [given] = served
  assert.equal(served.length, 1)
  assert.equal(given.channel.peer.pid, 4000)
  assert.equal(given.channel.peer.path.length, JSON.parse(sized(16384)).peer.path.length)
  assert.equal(given.clock, clock)
  const lines = given.stream.lines()
  assert.deepEqual(await lines.next(), {value: '{"v":1,"id":1}', done: false})
  given.stream.send('{"v":1,"re":1}')
  assert.equal((await once(good.client, 'data'))[0].toString(), '{"v":1,"re":1}\n')
  // 2 s after the head nothing ends it: the 5 s of the hello are the channel's.
  await clock.advance(2000)
  assert.equal(good.far.destroyed, false)

  // Off closes what is open and listens no more.
  await pipe.sync(false, {})
  assert.equal(good.far.destroyed, true)
  assert.equal(listening(), false)
})

test("a chain with the hub's PID gives insideRun true, one that reaches the first process false, a cut one null", async t => {
  const {served, dial} = await world(t)
  const chains = [
    [
      {pid: 4000, path: agent},
      {pid: process.pid, path: 'C:\\Luma\\node.exe'},
      {pid: 1, path: ''}
    ],
    [
      {pid: 4000, path: agent},
      {pid: 1, path: ''}
    ],
    [
      {pid: 4000, path: agent},
      {pid: 4100, path: ''}
    ]
  ]
  for (const chain of chains) dial().client.write(secret + '\n' + peerLine(chain) + '\n')
  assert.ok(await until(() => served.length === 3))
  assert.deepEqual(
    served.map(given => given.channel.insideRun),
    [true, false, null]
  )
})

test('a chain of Windows that was followed to its end is not inside a run, and one that was not stays unplaced', async t => {
  const {served, dial} = await world(t)
  const shell = [
    {pid: 4000, path: agent},
    {pid: 4100, path: 'C:\\Windows\\explorer.exe'}
  ]
  const inside = [...shell, {pid: process.pid, path: 'C:\\Luma\\node.exe'}]
  for (const [chain, whole] of [
    [shell, true],
    [shell, false],
    [inside, true]
  ])
    dial().client.write(secret + '\n' + peerLine(chain, whole) + '\n')
  assert.ok(await until(() => served.length === 3))
  assert.deepEqual(
    served.map(given => given.channel.insideRun),
    [false, null, true]
  )
  assert.deepEqual(served[0].channel.peer, {pid: 4000, path: agent, parent: 'C:\\Windows\\explorer.exe'})
})
