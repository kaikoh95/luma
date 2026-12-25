// @ts-check
// Unlocks this Mac for a paired browser. The password comes sealed for a key that the helper makes for one attempt,
// so nothing here can open it: this file passes it on and keeps none of it, in memory or elsewhere.
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {homedir} from 'node:os'
import {createInterface} from 'node:readline'
import {Problem, requireThat} from './core.js'

const lasts = 60_000
const window = 10 * 60_000
const perDevice = 3
const perMac = 6

const failed = 'This Mac could not be unlocked from here. Try again.'
const expired = 'That took too long. Type the password again.'
// The helper answers a fixed word. Nothing else that it says is passed on.
const refusals = new Map([
  ['not_locked', 'This Mac is not locked.'],
  ['console', 'Log in at this Mac first.'],
  ['permission', 'Allow Accessibility for Luma on this Mac first.']
])
const refusal = (/** @type {unknown} */ code) => new Problem(409, refusals.get(String(code)) || failed)

const shapes = {key: /^[A-Za-z0-9+/]{87}=$/, iv: /^[A-Za-z0-9+/]{16}$/, box: /^[A-Za-z0-9+/]{20,1600}={0,2}$/}

/**
 * @typedef {{read: () => Promise<any>, write: (line: string) => void, kill: () => void}} Helper
 * @typedef {{id: string, device: string, grant: boolean, sent: boolean, helper?: Helper, cancel?: () => void}} Attempt
 */

/** @param {string} bin @returns {(mode: string) => Helper} */
export const unlockHelper = bin => mode => {
  const env = {HOME: homedir(), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8'}
  const child = spawn(bin, [mode], {env, stdio: ['pipe', 'pipe', 'ignore'], timeout: lasts + 1000})
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]()
  return {
    async read() {
      const next = await lines.next()
      if (next.done) throw Error('ended')
      return JSON.parse(next.value)
    },
    write: line => child.stdin.end(line),
    kill: () => child.kill('SIGKILL')
  }
}

/** @param {number} ms @param {() => void} run */
const later = (ms, run) => {
  const timer = setTimeout(run, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

export class ScreenUnlock {
  /** @param {(mode: string) => Helper} launch @param {{now?: () => number, after?: typeof later}} [clock] */
  constructor(launch, {now = Date.now, after = later} = {}) {
    this.launch = launch
    this.now = now
    this.after = after
    /** @type {Attempt | null} */
    this.attempt = null
    /** @type {{device: string, at: number}[]} */
    this.failures = []
  }

  // The minutes that a device has to wait, or 0.
  /** @param {string} device */
  wait(device) {
    this.failures = this.failures.filter(f => f.at > this.now() - window)
    /** @param {{at: number}[]} list @param {number} most */
    const until = (list, most) => (list.length < most ? 0 : list[list.length - most].at + window)
    const own = this.failures.filter(f => f.device === device)
    const end = Math.max(until(own, perDevice), until(this.failures, perMac))
    return end && Math.ceil((end - this.now()) / 60_000)
  }

  /** @param {string} device */
  limit(device) {
    const minutes = this.wait(device)
    requireThat(!minutes, 429, 'Try again in ' + minutes + (minutes === 1 ? ' minute.' : ' minutes.'))
  }

  /** @param {Attempt | null} attempt */
  end(attempt) {
    if (!attempt) return
    attempt.cancel?.()
    attempt.helper?.kill()
    if (this.attempt === attempt) this.attempt = null
  }

  close() {
    this.end(this.attempt)
  }

  // One attempt at a time. A device that asks again replaces its own, where no password has gone to it.
  // grant: the password is asked to give this device full control. The same limits count both.
  /** @param {string} device */
  async start(device, grant = false) {
    this.limit(device)
    const held = this.attempt
    requireThat(!held || (held.device === device && !held.sent), 409, 'Another unlock is running. Try again shortly.')
    this.end(held)
    /** @type {Attempt} */
    const attempt = (this.attempt = {id: randomUUID(), device, grant, sent: false})
    try {
      attempt.helper = this.launch(grant ? '--grant' : '--unlock')
      attempt.cancel = this.after(lasts, () => this.end(attempt))
      const first = await attempt.helper.read()
      if (first?.code) throw refusal(first.code)
      requireThat(this.attempt === attempt && shapes.key.test(first?.key), 503, failed)
      return {id: attempt.id, key: String(first.key)}
    } catch (error) {
      this.end(attempt)
      throw error instanceof Problem ? error : new Problem(503, failed)
    }
  }

  /** @param {string} device @param {{id?: unknown, key?: unknown, iv?: unknown, box?: unknown}} data */
  async send(device, {id, key, iv, box}, grant = false) {
    const attempt = this.attempt
    if (
      !attempt ||
      attempt.id !== id ||
      attempt.device !== device ||
      attempt.grant !== grant ||
      attempt.sent ||
      !attempt.helper
    )
      throw new Problem(409, expired)
    const {helper} = attempt
    for (const [value, shape] of /** @type {const} */ ([
      [key, shapes.key],
      [iv, shapes.iv],
      [box, shapes.box]
    ]))
      requireThat(typeof value === 'string' && shape.test(value), 400, failed)
    this.limit(device)
    attempt.sent = true
    // Counted before it is typed, so that an attempt that ends without an answer counts too.
    const failure = {device, at: this.now()}
    this.failures.push(failure)
    const forget = () => (this.failures = this.failures.filter(f => f !== failure))
    try {
      helper.write(JSON.stringify({attempt: id, device, key, iv, box}) + '\n')
      const reply = await helper.read()
      // The password was right where the screen opened, or where the Mac checked it for a grant.
      const right = grant ? reply?.verified : reply?.unlocked
      if (reply?.ok === true && typeof right === 'boolean') {
        if (right) forget()
        const minutes = this.wait(device)
        const wait = !right && minutes ? {wait: minutes} : {}
        return {ok: true, unlocked: reply.unlocked === true, ...(grant ? {granted: right} : {}), ...wait}
      }
      if (reply?.code === 'not_locked') forget()
      throw refusal(reply?.code)
    } catch (error) {
      throw error instanceof Problem ? error : new Problem(503, failed)
    } finally {
      this.end(attempt)
    }
  }
}
