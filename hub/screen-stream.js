// @ts-check
// The pictures of the direct line: the records of the stream helper, the pieces they go in, and how much picture the
// line can take. Pace and the shape of a piece are adapted from Pact (pace.ts). From Pact, Apache-2.0.
import {spawn} from 'node:child_process'
import {homedir} from 'node:os'

const every = 1000 / 15
const lowest = 300_000
const highest = 6_000_000
const first = 1_000_000
const chunk = 60_000
// No picture of this screen at this size is larger. A record that says it is ends the stream.
const largest = 4 * 1024 * 1024

/** How many pictures may be on their way at once on a line that long there and back. */
export const most = rtt => Math.min(6, 1 + Math.ceil(rtt / every))

export class Pace {
  constructor() {
    this.rate = first
    this.told = first
    /** @type {{n:number,bytes:number,at:number,had:number,hadAt:number}[]} */
    this.out = []
    this.had = 0
    this.hadAt = 0
    /** @type {number[]} */
    this.trips = []
    this.late = 0
  }
  /** The shortest way there and back lately, in ms. */
  get rtt() {
    return this.trips.length ? Math.min(...this.trips) : 50
  }
  get waiting() {
    return this.out.length
  }
  sent(n, bytes, now) {
    if (!this.out.length) this.hadAt = now
    this.out.push({n, bytes, at: now, had: this.had, hadAt: this.hadAt})
  }
  /** Everything up to n has arrived. The new rate, where it has changed by a tenth since it was last told. */
  arrived(n, now) {
    let last
    while (this.out.length && this.out[0].n <= n) {
      last = this.out.shift()
      this.had += last.bytes
    }
    if (!last) return
    this.hadAt = now
    this.trips.push(now - last.at)
    if (this.trips.length > 60) this.trips.shift()
    const late = now - last.at - this.rtt
    const speed = ((this.had - last.had) * 8000) / Math.max(1, now - last.hadAt)
    this.late = late > 70 ? this.late + 1 : 0
    let next = this.rate
    // One late picture is a lost packet. Several in a row are a line that is too narrow.
    if (this.late > 2) {
      next = Math.max(this.rate * 0.7, Math.min(this.rate, speed * 0.8))
      this.late = 0
    } else if (late < 40 && (last.bytes > 3000 || this.rate < first)) next = this.rate * 1.02
    this.rate = Math.max(lowest, Math.min(highest, next))
    if (Math.abs(this.rate - this.told) > this.told * 0.1) {
      this.told = Math.round(this.rate)
      return this.told
    }
  }
}

/** One picture in pieces. Each: flags (1 whole, 2 last piece), its number, the time it was made, then its H.264. */
export function pieces(n, at, whole, data) {
  const all = []
  for (let from = 0; from < data.length; from += chunk) {
    const part = data.subarray(from, from + chunk)
    const out = Buffer.alloc(13 + part.length)
    out[0] = (whole ? 1 : 0) | (from + chunk >= data.length ? 2 : 0)
    out.writeUInt32BE(n, 1)
    out.writeDoubleBE(at, 5)
    part.copy(out, 13)
    all.push(out)
  }
  return all
}

/** The stream helper of this Mac: records in, short commands out. It ends by itself when it may show no more. */
/** @param {string} executable @param {{launch?: typeof spawn, view?: {display?: number, window?: number, pointer?: boolean}, args?: string[]}} [options] */
export function screenStream(executable, {launch = spawn, view, args} = {}) {
  args ??= [
    '--stream',
    ...(view ? [(view.pointer === false ? '+' : '') + (view.display ?? 0), String(view.window ?? 0)] : [])
  ]
  let child
  let ended = false
  let held = Buffer.alloc(0)
  let over = _code => {}
  function end(code) {
    if (ended) return
    ended = true
    child?.stdin.end()
    if (child && child.exitCode == null) child.kill('SIGTERM')
    over(code)
  }
  return {
    start(record, done) {
      over = done
      child = launch(executable, args, {
        stdio: ['pipe', 'pipe', 'ignore'],
        env: {HOME: homedir(), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8'}
      })
      // Why it ended is the exit code; a broken pipe alone says nothing.
      child.on('error', () => end())
      child.once('exit', end)
      child.stdin.on('error', () => {})
      child.stdout.on('error', () => end())
      child.stdout.on('data', data => {
        held = held.length ? Buffer.concat([held, data]) : data
        while (!ended && held.length >= 4) {
          const length = held.readUInt32BE(0)
          if (length < 1 || length > largest) return end()
          if (held.length < 4 + length) return
          const flags = held[4]
          const payload = held.subarray(5, 4 + length)
          held = held.subarray(4 + length)
          record(flags, payload)
        }
      })
    },
    command(value) {
      if (!ended) child?.stdin.write(JSON.stringify(value) + '\n')
    },
    close: end
  }
}
