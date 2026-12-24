// @ts-check
// Contract 5.28, the hub's side of the door on Windows. Node cannot give a pipe an owner or see who connects, so
// Luma.exe holds the pipes and hands each agent on as one connection: first the secret of the start line, then one
// line that says who the agent is, then the agent's own bytes.
import {createHash, timingSafeEqual} from 'node:crypto'
import {streamOf} from './connector-route.js'
import {limits} from './engine-contract.js'

const HEAD_MS = 2000,
  // The secret is 32 bytes in the text form of the start line, whichever that is.
  MOST = [256, 16 * 1024]

// Both are hashed first, so that neither the length nor the place of a difference shows in the time.
const digest = value => createHash('sha256').update(value).digest()
const same = (one, other) => timingSafeEqual(digest(one), digest(other))

const id = value => Number.isSafeInteger(value) && value > 0

// The PEER of Contract X out of the line of Luma.exe, where uid is the SID of the user and whole says that the chain
// was followed to its end, which stands where PID 1 does on the other systems. null for any other line.
function peerOf(line) {
  try {
    const found = JSON.parse(line.toString('utf8'))
    const peer = found?.peer
    if (
      found.v === 1 &&
      id(peer?.pid) &&
      typeof peer.uid === 'string' &&
      peer.uid &&
      typeof peer.path === 'string' &&
      typeof peer.whole === 'boolean' &&
      Array.isArray(peer.chain) &&
      peer.chain[0]?.pid === peer.pid &&
      peer.chain.every(one => id(one?.pid) && typeof one.path === 'string')
    )
      return peer
  } catch {}
  return null
}

/**
 * The first two lines of a connection. What came after them is put back for the reader of the channel. null where the
 * stream ends, the signal fires or a line is longer than it may be.
 * @param {import('node:stream').Duplex} stream
 * @param {AbortSignal} signal
 * @returns {Promise<Buffer[] | null>}
 */
function head(stream, signal) {
  return new Promise(done => {
    const lines = []
    let held = Buffer.alloc(0)
    const end = answer => {
      stream.off('readable', read)
      stream.off('close', gone)
      signal.removeEventListener('abort', gone)
      done(answer)
    }
    const gone = () => end(null)
    function read() {
      for (let chunk; (chunk = stream.read()) !== null; ) {
        held = Buffer.concat([held, chunk])
        for (let at; lines.length < 2 && (at = held.indexOf(10)) >= 0; ) {
          if (at > MOST[lines.length]) return gone()
          lines.push(held.subarray(0, at))
          held = held.subarray(at + 1)
        }
        if (lines.length === 2) {
          end(lines)
          if (held.length) stream.unshift(held)
          return
        }
        if (held.length > MOST[lines.length]) return gone()
      }
    }
    stream.on('readable', read)
    stream.once('close', gone)
    signal.addEventListener('abort', gone, {once: true})
  })
}

/**
 * The form of openSocket of hub/connector-socket.js. listen(accept) starts to take connections, calls accept with
 * each as a stream of Node, and answers {close()}, or a promise of it. This file holds no folder: the route and the
 * names of a label are not written here.
 * @param {{
 *   listen: (accept: (stream: import('node:stream').Duplex) => void) => {close(): void} | Promise<{close(): void}>,
 *   secret: string | Buffer,
 *   serve: (given: {channel: object, stream: object, clock: object}) => void,
 *   channelOf: (peer: object | null) => object,
 *   clock: {sleep(ms: number, signal?: AbortSignal): Promise<void>}
 * }} options
 */
export function openPipe({listen, secret, serve, channelOf, clock}) {
  const streams = new Set()
  /** @type {{close(): void} | null} */
  let listening = null
  let turn = Promise.resolve()
  // One change of the door at a time.
  const next = job => (turn = turn.catch(() => {}).then(job))

  async function take(stream) {
    const waited = new AbortController()
    const lines = await Promise.race([
      head(stream, waited.signal),
      clock.sleep(HEAD_MS, waited.signal).then(() => null)
    ])
    waited.abort()
    if (stream.destroyed) return
    // A line end of Windows before the new line is not a part of the secret.
    const given = lines?.[0].at(-1) === 13 ? lines[0].subarray(0, -1) : lines?.[0]
    const peer = lines && same(given, secret) ? peerOf(lines[1]) : null
    if (!peer) return stream.destroy()
    serve({channel: channelOf(peer), stream: streamOf(stream, limits.line), clock})
  }

  function accept(stream) {
    stream.on('error', () => {})
    if (streams.size >= limits.channels.all) return stream.destroy()
    streams.add(stream)
    stream.once('close', () => streams.delete(stream))
    take(stream).catch(() => stream.destroy())
  }

  function shut() {
    listening?.close()
    listening = null
    for (const stream of streams) stream.destroy()
  }

  return {
    // The names of a label's tools are the second argument of openSocket's sync. Here nothing is done with them.
    sync: on =>
      next(async () => {
        if (!on) return shut()
        listening ??= await listen(accept)
      }),
    close: () => next(shut)
  }
}
