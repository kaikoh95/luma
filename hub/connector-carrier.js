// @ts-check
// Contract 5.24, the carrying end: the app of a paired machine hands the messages of an agent's name with a tag on to
// the coordinator of its link, or to none. It judges the home and the budget, and nothing else: it holds no grant, no
// list of rights and no content after its answer.
import {closeSync, fchmodSync, fsyncSync, openSync, readFileSync, renameSync, writeSync} from 'node:fs'
import {join} from 'node:path'
import {carried} from './connector-carried.js'
import {codes, contractVersion, limits as contract, refusal} from './engine-contract.js'
import {checkProof} from './engine-fence.js'

// How long a HOME counts before it is asked again: by what it said of open.
const ASK_MS = {open: 600_000, shut: 60_000}
// What the other end answers where it does not know the op.
const OLD = [400, 404, 405]
const KEPT = ['pairing', 'tag', 'workspace', 'epoch', 'key', 'root']

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = value => typeof value === 'string' && value.length > 0
const isWhole = value => Number.isSafeInteger(value) && value >= 0
const isHome = home =>
  isObject(home) &&
  isText(home.tag) &&
  isText(home.workspace) &&
  typeof home.open === 'boolean' &&
  isWhole(home.epoch) &&
  (home.statement === null || isObject(home.statement))
const isKept = value =>
  isObject(value) &&
  [value.pairing, value.tag, value.workspace].every(isText) &&
  isWhole(value.epoch) &&
  [value.key, value.root].every(one => one === null || isText(one))

/**
 * load and save of createCarrier over <data folder>/connector-home.json, mode 0600. It holds the six fields and no
 * label, right or content.
 * @param {string} dir
 */
export function homeFile(dir) {
  const path = join(dir, 'connector-home.json')
  return {
    load() {
      try {
        const value = JSON.parse(readFileSync(path, 'utf8'))
        return isKept(value) ? Object.fromEntries(KEPT.map(name => [name, value[name]])) : null
      } catch {
        return null
      }
    },
    save(value) {
      const next = path + '.new'
      const fd = openSync(next, 'w', 0o600)
      try {
        fchmodSync(fd, 0o600)
        writeSync(fd, JSON.stringify(Object.fromEntries(KEPT.map(name => [name, value[name]]))))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(next, path)
    }
  }
}

/**
 * @param {{
 *   call: (message: any, options: {signal?: AbortSignal}) => Promise<any>,
 *   link: () => {device: string, pairing: string} | null,
 *   root: () => Promise<string | null>,
 *   load: () => any,
 *   save: (value: any) => void,
 *   limits?: any,
 *   clock: {now(): number, sleep(ms: number, signal?: AbortSignal): Promise<any>},
 *   random: (bytes: number) => Buffer
 * }} ports
 */
export function createCarrier({call, link, root, load, save, limits = contract, clock, random}) {
  const {perMs, perPairing} = carried.message
  const ended = new AbortController()
  // The last HOME that passed, with the pairing it came over. stale: it is asked again before the next use.
  /** @type {any} */
  let good = null
  /** @type {Promise<string | null> | null} */
  let asking = null
  /** @type {AbortController | null} */
  let timer = null
  let stale = true,
    turn = 0
  // The messages of the last minute that left, for the budget.
  let sent = []

  const newId = () => {
    const bytes = Buffer.from(random(16))
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = bytes.toString('hex')
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  }
  const kept = pairing => {
    const held = load()
    return isKept(held) && held.pairing === pairing ? held : null
  }
  // A 409 says it only with this code.
  const codeOf = error =>
    OLD.includes(error?.status) || (error?.status === 409 && error.code === 'update_needed')
      ? 'update_needed'
      : 'coordinator_offline'

  // What is kept of a HOME that passes, or null. held is what the file has of this pairing.
  async function judged(home, id, pairing, held) {
    if (!isHome(home) || (held && home.workspace !== held.workspace)) return null
    const atLeast = held?.epoch ?? 0
    let key = held?.key ?? null,
      trusted = held?.root ?? null
    if (home.statement === null) {
      // A coordinator that once showed a statement and then shows none.
      if (key !== null) return null
    } else {
      const passes = () =>
        trusted !== null &&
        checkProof({
          nonce: id,
          to: 'connector',
          proof: home.proof,
          statement: home.statement,
          root: trusted,
          workspace: home.workspace,
          atLeast
        })
      // The root is asked where none is kept, and once more where the proof fails with the kept one.
      if (!passes()) {
        trusted = await Promise.resolve()
          .then(root)
          .catch(() => null)
        if (!isText(trusted) || !passes()) return null
      }
      if (home.statement.epoch !== home.epoch) return null
      if (key !== null && home.epoch === atLeast && home.statement.key !== key) return null
      key = home.statement.key
    }
    return {
      pairing,
      tag: held?.tag ?? home.tag,
      workspace: home.workspace,
      epoch: Math.max(home.epoch, atLeast),
      key,
      root: trusted
    }
  }

  // Asks the coordinator for its HOME. null where it passed, else the code.
  async function ask() {
    const mine = turn,
      info = link()
    if (!info) {
      good = null
      return 'coordinator_offline'
    }
    try {
      const id = newId()
      let answer
      try {
        answer = await call({v: contractVersion, id, type: 'home'}, {signal: ended.signal})
      } catch (error) {
        return codeOf(error)
      }
      // The link was made anew while this was out: its answer says nothing of the new one.
      if (mine !== turn) return 'coordinator_offline'
      if (!isObject(answer) || answer.re !== id || answer.ok !== true)
        return typeof answer?.code === 'string' && Object.hasOwn(codes, answer.code)
          ? answer.code
          : 'coordinator_offline'
      const held = kept(info.pairing)
      const next = await judged(answer.home, id, info.pairing, held)
      if (mine !== turn || !next) return 'coordinator_offline'
      if (!held || KEPT.some(name => held[name] !== next[name])) save(next)
      const {tag, workspace, open, epoch, statement, proof} = answer.home
      good = {
        pairing: info.pairing,
        home: {tag, workspace, open, epoch, statement, proof: proof ?? null},
        told: next.key !== null
      }
      stale = false
      return null
    } finally {
      if (mine === turn) again()
    }
  }
  // The next ask by the clock: every 10 minutes, and every minute while the last HOME said open false.
  function again() {
    timer?.abort()
    if (ended.signal.aborted) return
    const waited = (timer = new AbortController())
    clock.sleep(good?.home.open ? ASK_MS.open : ASK_MS.shut, waited.signal).then(() => {
      if (!waited.signal.aborted) refresh().catch(() => {})
    })
  }
  function refresh() {
    if (!asking) {
      // After an ask that did not pass nothing is forwarded until one does.
      const mine = ask()
        .then(code => {
          if (code) stale = true
          return code
        })
        .finally(() => {
          if (asking === mine) asking = null
        })
      asking = mine
    }
    return asking
  }
  // null where a HOME of the present link stands, else the code.
  async function ready() {
    const info = link()
    if (!info) return 'coordinator_offline'
    if (!stale && good?.pairing === info.pairing) return null
    return refresh()
  }

  async function send(tag, type, fields, signal) {
    const id = newId()
    const no = code => ({v: contractVersion, re: id, code})
    const code = await ready()
    if (code) return no(code)
    // The present link leads to another Constellation than the name's. A capability has no name and no tag.
    if (tag !== null && good.home.tag !== tag) return no('not_connected')
    // The budget before anything leaves.
    const now = clock.now(),
      {pairing} = good,
      name = fields.label ?? fields.capability
    sent = sent.filter(one => now - one.at < perMs)
    const paired = sent.filter(one => one.pairing === pairing)
    if (paired.length >= perPairing || paired.filter(one => one.name === name).length >= limits.callsPerMinute.paired)
      return no('limit_reached')
    sent.push({pairing, name, at: now})
    try {
      const answer = await call({v: contractVersion, id, type, ...fields}, {signal})
      if (!isObject(answer) || answer.re !== id) throw Object.assign(new Error('no_answer'), {status: 0})
      if (answer.code === 'coordinator_offline') stale = true
      return answer
    } catch (error) {
      // Nothing is kept for later or sent again.
      const made = codeOf(error)
      if (made !== 'coordinator_offline') return no(made)
      stale = true
      // A call that left and got no reply: it is not known whether it took effect.
      if (type === 'call') return {v: contractVersion, re: id, result: refusal('coordinator_offline', {say: 'cut'})}
      return no(made)
    }
  }

  return {
    /** The last HOME, asked anew where it is due. told false: this coordinator never showed a statement. */
    async home() {
      if (await ready()) return null
      return good.told ? {...good.home} : {...good.home, told: false}
    },
    open() {
      const info = link()
      return !!info && good?.pairing === info.pairing && good.home.open === true
    },
    /** @param {string} tag */
    carry(tag) {
      const info = link()
      const known = info && (good?.pairing === info.pairing ? good.home.tag : kept(info.pairing)?.tag)
      if (known && known !== tag) return null
      return {
        hello: (label, served, inside) => send(tag, 'hello', {label, served, inside}),
        list: (label, served, inside) => send(tag, 'list', {label, served, inside}),
        call: (label, served, inside, tool, input, signal) =>
          send(tag, 'call', {label, served, inside, tool, input}, signal)
      }
    },
    /**
     * The way of a run that the coordinator started on this computer: its capability speaks for it, and nothing
     * else of this computer goes with it but the peer that the door saw.
     * @param {string} capability
     * @param {{pid: number, path: string} | null} peer
     */
    lend(capability, peer) {
      if (!link()) return null
      const of = served => ({capability, served, peer})
      return {
        hello: (_label, served) => send(null, 'hello', of(served)),
        list: (_label, served) => send(null, 'list', of(served)),
        call: (_label, served, _inside, tool, input, signal) => send(null, 'call', {...of(served), tool, input}, signal)
      }
    },
    // The link was made, moved or lost.
    changed() {
      turn++
      stale = true
      asking = null
      timer?.abort()
      const info = link()
      if (good?.pairing !== info?.pairing) good = null
      if (info) refresh().catch(() => {})
    },
    close() {
      turn++
      timer?.abort()
      ended.abort()
    }
  }
}
