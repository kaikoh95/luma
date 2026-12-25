// @ts-check
// The viewer's end of the direct line. The computer offers it through the pairing's own sealed messages, so nobody
// between can put a certificate of their own there. Pictures come as H.264 and are drawn on a canvas; inputs go the
// same way and are answered one by one. Where it does not open, or falls silent, the still pictures stay.
// The decoder and the set-up are adapted from Pact (screen.ts, direct.ts). From Pact, Apache-2.0.

const stun = 'stun:stun.cloudflare.com:3478'
const silence = 1500
const opening = 8000
const lost = 'The connection was lost before the computer answered. Check the last click.'

export const canStream = () =>
  typeof globalThis.RTCPeerConnection === 'function' && typeof globalThis.VideoDecoder === 'function'

/** Turns the pieces of pictures into drawn pictures. A broken one asks for a whole picture. */
export function screenDecoder(canvas, {arrived, lost: broken, drawn}) {
  const context = canvas.getContext('2d', {alpha: false})
  let decoder
  let parts = []
  let number = 0
  let waiting = false
  const decoding = []
  let closed = false
  function fail() {
    decoder = undefined
    decoding.length = 0
    waiting = true
    if (!closed) broken()
  }
  function show(whole, at, data, n) {
    if (!decoder || decoder.state === 'closed') {
      if (!whole) return fail()
      decoder = new globalThis.VideoDecoder({
        error: fail,
        output(frame) {
          if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
            canvas.width = frame.displayWidth
            canvas.height = frame.displayHeight
          }
          context.drawImage(frame, 0, 0)
          frame.close()
          drawn(decoding.shift())
        }
      })
      // The profile and level stand in the sequence parameters at the start of a whole picture.
      const codec = [...data.subarray(5, 8)].map(x => x.toString(16).padStart(2, '0')).join('')
      decoder.configure({codec: `avc1.${codec}`, optimizeForLatency: true})
    }
    try {
      decoding.push(n)
      decoder.decode(new globalThis.EncodedVideoChunk({type: whole ? 'key' : 'delta', timestamp: at * 1000, data}))
    } catch {
      fail()
    }
  }
  return {
    piece(bytes) {
      if (bytes.length <= 13) return
      const view = new DataView(bytes.buffer, bytes.byteOffset)
      const flags = bytes[0]
      const n = view.getUint32(1)
      if (n !== number) {
        number = n
        parts = []
      }
      parts.push(bytes.subarray(13))
      if (!(flags & 2)) return
      const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
      let at = 0
      for (const part of parts) {
        data.set(part, at)
        at += part.length
      }
      parts = []
      arrived(n)
      const whole = !!(flags & 1)
      // After a break only a whole picture helps.
      if (waiting && !whole) return
      waiting = false
      show(whole, view.getFloat64(5), data, n)
    },
    close() {
      closed = true
      if (decoder && decoder.state !== 'closed') decoder.close()
    }
  }
}

/**
 * One direct line. `signal(data)` sends a set-up message the sealed way; `picture()` is called for each drawn picture
 * and each word that it still stands; `ended()` once, however the line ends after it was live.
 */
export function directLine({canvas, signal, picture, ended, closed: gone = () => {}}) {
  let peer
  let channel
  let decoder
  let beat
  let late
  let heard = 0
  let shown = 0
  let version = 0
  let seq = 0
  let live = false
  let closed = false
  let pending
  // How far the line came, which is what the page can say about one that did not last.
  let reached = 'setup'
  const send = value => {
    if (channel?.readyState === 'open') channel.send(JSON.stringify(value))
  }
  function close() {
    if (closed) return
    closed = true
    clearInterval(beat)
    clearTimeout(late)
    pending?.reject(new Error(lost))
    pending = undefined
    decoder?.close()
    peer?.close()
    const was = live
    live = false
    ended(was, reached)
  }
  function hear(data) {
    heard = performance.now()
    if (typeof data !== 'string') return decoder.piece(new Uint8Array(data))
    const said = JSON.parse(data)
    if (said.t === 'closed') gone()
    else if (said.t === 'still') {
      if (live && said.n === shown) picture(false)
    } else if (pending && said.seq === pending.seq) {
      const {resolve, reject} = pending
      pending = undefined
      if (said.t === 'done') resolve({note: said.note})
      else reject(new Error(said.error))
    }
  }
  async function open() {
    const {sdp} = await signal({})
    if (closed) return
    peer = new globalThis.RTCPeerConnection({iceServers: [{urls: stun}]})
    peer.onconnectionstatechange = () => {
      if (['failed', 'closed', 'disconnected'].includes(peer.connectionState)) close()
    }
    peer.ondatachannel = event => {
      channel = event.channel
      channel.binaryType = 'arraybuffer'
      channel.onmessage = message => {
        if (reached === 'network') reached = 'picture'
        try {
          hear(message.data)
        } catch {
          close()
        }
      }
      channel.onclose = close
    }
    decoder = screenDecoder(canvas, {
      arrived: n => send({t: 'ack', n}),
      lost: () => send({t: 'key'}),
      drawn: n => {
        clearTimeout(late)
        shown = n
        version++
        if (!beat) return
        live = true
        reached = 'live'
        picture(true)
      }
    })
    await peer.setRemoteDescription({type: 'offer', sdp})
    await peer.setLocalDescription()
    await new Promise(done => {
      if (peer.iceGatheringState === 'complete') return done(undefined)
      const wait = setTimeout(done, 3000)
      peer.addEventListener('icegatheringstatechange', () => {
        if (peer.iceGatheringState !== 'complete') return
        clearTimeout(wait)
        done(undefined)
      })
    })
    if (closed) return
    await signal({sdp: peer.localDescription.sdp})
    if (closed) return
    reached = 'network'
    heard = performance.now()
    beat = setInterval(() => {
      // A line that was live and says nothing gives way to the still pictures at once.
      if (live && performance.now() - heard > silence) return close()
      send({t: 'ping'})
    }, 500)
  }
  late = setTimeout(close, opening)
  open().catch(close)
  return {
    get live() {
      return live
    },
    get version() {
      return version
    },
    /** Sends one input and waits for its answer. The caller sends one at a time. */
    input(command) {
      if (!live || pending) return Promise.reject(new Error(lost))
      return new Promise((resolve, reject) => {
        pending = {seq: ++seq, resolve, reject}
        send({t: 'input', seq, n: shown, input: command})
      })
    },
    close
  }
}
