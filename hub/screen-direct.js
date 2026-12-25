// @ts-check
// The direct line of one viewer (WebRTC, from Mac to browser). What it takes to trust it, the certificate's
// fingerprint, travels in the offer and the answer, and those only inside the pairing's end-to-end encryption. The
// owner of the screen session is asked again for every picture and every message. The shape of the line is adapted
// from Pact's direct.ts. From Pact, Apache-2.0.
import {Problem, requireThat} from './core.js'
import {directLibrary} from './direct-library.js'
import {Pace, most, pieces} from './screen-stream.js'

// An address server alone: it sees the two internet addresses, never a picture. There is no relay server.
export const stun = 'stun:stun.cloudflare.com:3478'
const gathered = 3000
const opened = 15000
// A viewer pings every second. This long without a word and the line is closed.
const silent = 5000
// A press names the picture it was made on. That picture has to have stood this recently.
const fresh = 5000
const backlog = 1 << 20

export class DirectLine {
  /** @param {any} assist @param {{load?: () => Promise<any>}} [options] */
  constructor(assist, {load = () => directLibrary()} = {}) {
    this.assist = assist
    this.load = load
    /** Set by the hub where this computer can stream its screen. */
    this.stream = undefined
    this.line = undefined
    this.library = undefined
  }
  /** The offer where no sdp is given, else the viewer's answer to it. */
  async handle(s, self, data) {
    requireThat(this.stream && this.assist.mayDirect(s, self), 403, 'No direct line for this viewer.')
    if (data.sdp === undefined) return this.offer(s, self)
    const line = this.line
    if (!line || line.s !== s || line.answered) throw new Problem(409, 'The direct line has changed.')
    requireThat(typeof data.sdp === 'string' && data.sdp.length <= 20000, 400, 'Invalid direct line answer.')
    line.answered = true
    try {
      line.peer.setRemoteDescription(data.sdp, 'answer')
    } catch {
      this.close(s)
      throw new Problem(400, 'Invalid direct line answer.')
    }
    return {ok: true}
  }
  async offer(s, self) {
    this.close()
    const line = (this.line = {s, self, pace: new Pace(), n: 0, sent: new Map(), needWhole: true, asked: false})
    try {
      this.library ??= await this.load()
    } catch {
      this.line = undefined
      throw new Problem(409, 'This Mac has no direct line.')
    }
    requireThat(this.line === line && this.assist.mayDirect(s, self), 409, 'The direct line has changed.')
    const peer = (line.peer = new this.library.PeerConnection('luma', {
      iceServers: [stun],
      disableAutoNegotiation: true
    }))
    const end = () => {
      if (this.line === line) this.close()
    }
    const found = new Promise(resolve => {
      const late = setTimeout(resolve, gathered)
      peer.onGatheringStateChange(state => {
        if (state !== 'complete') return
        clearTimeout(late)
        resolve(undefined)
      })
    })
    peer.onStateChange(state => {
      if (state === 'failed' || state === 'closed' || state === 'disconnected') end()
    })
    const channel = (line.channel = peer.createDataChannel('luma'))
    channel.onOpen(() => this.open(line))
    channel.onClosed(end)
    channel.onMessage(message => this.heard(line, message))
    line.timer = setTimeout(end, opened)
    peer.setLocalDescription('offer')
    await found
    requireThat(this.line === line && this.assist.mayDirect(s, self), 409, 'The direct line has changed.')
    return {sdp: peer.localDescription().sdp}
  }
  // Whether the line still belongs to a viewer who may see this screen. Where it does not, it closes here.
  holds(line) {
    if (this.line !== line) return false
    if (this.assist.mayDirect(line.s, line.self)) return true
    this.close()
    return false
  }
  open(line) {
    if (!this.holds(line)) return
    clearTimeout(line.timer)
    line.heard = this.assist.now()
    line.timer = setInterval(() => {
      if (this.holds(line) && this.assist.now() - line.heard > silent) this.close()
    }, 500)
    this.run(line)
  }
  // The helper of what is looked at now. One that moved or closed its window makes way for the next.
  run(line) {
    const stream = (line.stream = this.stream(this.assist.viewed(line.s)))
    line.needWhole = true
    line.asked = false
    // A picture of what was looked at before says nothing about where a press would land now.
    line.sent.clear()
    stream.start(
      (flags, data) => {
        if (line.stream === stream) this.picture(line, flags, data)
      },
      code => {
        if (this.line !== line || line.stream !== stream) return
        if (code === 6 && line.s.view?.window) {
          this.assist.viewClosed(line.s)
          this.say(line, {t: 'closed'})
        } else if (code !== 5) return this.close()
        if (this.holds(line)) this.run(line)
      }
    )
  }
  /** Another display or window was chosen. */
  restream(s) {
    const line = this.line
    if (!line || line.s !== s || !line.stream) return
    const old = line.stream
    line.stream = undefined
    old.close()
    this.run(line)
  }
  say(line, value) {
    if (line.channel.isOpen()) line.channel.sendMessage(JSON.stringify(value))
  }
  room(line) {
    return line.channel.bufferedAmount() < backlog && line.pace.waiting <= most(line.pace.rtt)
  }
  // One record of the helper. Flags 2: nothing is new. 1: a whole picture. 0: a change to the one before.
  picture(line, flags, data) {
    if (!this.holds(line) || !line.channel.isOpen()) return
    const now = this.assist.now()
    if (flags === 2) {
      if (!line.sent.has(line.n)) return
      line.sent.set(line.n, now)
      line.s.frameAt = now
      return this.say(line, {t: 'still', n: line.n})
    }
    const whole = flags === 1
    if (line.needWhole && !whole) return this.ask(line)
    // A slow line gets fewer pictures, never late ones. After one is left out, only a whole one can follow.
    if (!this.room(line)) {
      line.needWhole = true
      line.asked = false
      return
    }
    line.needWhole = line.asked = false
    const n = ++line.n
    for (const piece of pieces(n, now, whole, data)) line.channel.sendMessageBinary(piece)
    line.pace.sent(n, data.length, now)
    line.sent.set(n, now)
    line.sent.delete(n - 200)
    line.s.frameAt = now
  }
  ask(line) {
    if (line.asked || !this.room(line)) return
    line.asked = true
    line.stream.command({op: 'key'})
  }
  // What the browser says comes from outside: each message is checked, and a fault in one ends the line alone.
  heard(line, message) {
    if (!this.holds(line) || !line.stream) return
    let said
    try {
      requireThat(typeof message === 'string' && message.length <= 4096, 400, 'Too long.')
      said = JSON.parse(message)
      requireThat(said && typeof said === 'object', 400, 'Not a message.')
    } catch {
      return this.close()
    }
    const now = this.assist.now()
    line.heard = now
    // Behind a main computer the relay alone says that the viewer is there.
    if (!line.s.upstream) line.s.viewer = now
    if (said.t === 'ack' && Number.isSafeInteger(said.n)) {
      const bits = line.pace.arrived(said.n, now)
      if (bits) line.stream.command({op: 'rate', bits})
      if (line.needWhole) this.ask(line)
    } else if (said.t === 'key') {
      line.needWhole = true
      line.asked = false
      this.ask(line)
    } else if (said.t === 'input' && Number.isSafeInteger(said.seq)) void this.input(line, said)
  }
  async input(line, {seq, n, input}) {
    const stood = line.sent.get(n)
    if (stood === undefined || this.assist.now() - stood >= fresh)
      return this.say(line, {t: 'no', seq, error: 'That took too long. Click again.'})
    try {
      // The same door as every input: the session, the viewer, the picture's age and the input itself are checked there.
      const reply = await this.assist.directInput(line.s, line.self, input)
      this.say(line, {t: 'done', seq, ...(reply.note ? {note: reply.note} : {})})
    } catch (error) {
      if (this.line === line) this.say(line, {t: 'no', seq, error: error.message})
    }
  }
  /** Closes the line: of this session, or whichever stands. Nothing stays pressed: no command leaves anything held. */
  close(s) {
    const line = this.line
    if (!line || (s && line.s !== s)) return
    this.line = undefined
    clearTimeout(line.timer)
    line.stream?.close()
    try {
      line.channel?.close()
      line.peer?.close()
    } catch {
      /* It was closed already. */
    }
  }
  /** Lets go of the library's own threads, which would keep the program running. */
  shutdown() {
    this.close()
    this.library?.cleanup?.()
  }
}
