// A coordinator over today's relay code and a made-up portal between it and a carrying computer, for the switch
// lines of Contract 5.24. Nothing leaves the process: the portal is a function, and time is the scripted clock of
// the test runner.
import {createHash} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {CloudTasks, carriedLines, seal, site, unseal} from '../../hub/cloud.js'
import {Problem} from '../../hub/core.js'
import {LinkedMac} from '../../hub/linked.js'
import {tempFolder} from './temp.js'

export const AT = 1_800_000_000_000
export const ACCOUNT = 'acct_owner_1'
export const KEY = 'k'.repeat(43)
export const sha = value => createHash('sha256').update(value).digest('hex')
export const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
// n is 1 to 9: one device, one credential and one relay pin for each.
export const token = n => String(n).repeat(43)
export const pin = n => String(n).repeat(64)
const numberOf = device => Number(device.id.slice(-1))

/** A device row as today's hub keeps it. relay true: paired through the portal. */
export const device = (n, {relay = false, ...more} = {}) => ({
  id: uuid(n),
  name: 'Machine ' + n,
  platform: 'macos',
  accountId: 'owner',
  hash: sha(token(n)),
  ...(relay ? {cloudPin: pin(n)} : {}),
  ...more
})

/** A made-up ENGINEHOST.outward of exactly the four names. hold: a paired call waits until release(). */
export function outwardOf({work = null} = {}) {
  const calls = {paired: [], work: [], wake: 0, linkChanged: 0}
  let gate = null,
    open = () => {}
  return {
    calls,
    hold() {
      gate = new Promise(resolve => (open = resolve))
    },
    release: () => open(),
    outward: {
      async paired(call) {
        calls.paired.push(call)
        if (gate) await gate
        return {v: 1, re: call.message.id, ok: true, revision: 'r1', tools: ['luma_status']}
      },
      work(machine, call, signal) {
        calls.work.push([machine, call, signal])
        return work ? work(machine, call, signal) : Promise.resolve(workAnswer)
      },
      wake() {
        calls.wake++
      },
      linkChanged() {
        calls.linkChanged++
      }
    }
  }
}

export const workCall = {op: 'engineWork', epoch: 3, replies: [], asks: [], more: false, got: {id: uuid(70), n: 1}}
export const workAnswer = {epoch: 3, messages: [], words: {}, more: false, got: null}
export const message = (n, more = {}) => ({
  v: 1,
  id: uuid(100 + n),
  type: 'hello',
  label: 'claude',
  served: null,
  inside: false,
  ...more
})
/** A call whose JSON is exactly that many bytes. */
export function sized(n, bytes) {
  const call = text => message(n, {type: 'call', tool: 'luma_ask', input: {text}})
  return call('x'.repeat(bytes - JSON.stringify(call('')).length))
}
/** A request as the paired listener hands it over. */
export const request = (body, type = 'application/json') => ({
  headers: {'content-type': type},
  async *[Symbol.asyncIterator]() {
    yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
  }
})

/**
 * Today's relay code of a coordinator. outward null: as after a fault of the engine's start.
 * @param {import('node:test').TestContext} t
 */
export function coordinator(t, {devices, outward = null, receive = () => ({tasks: []})}) {
  t.mock.timers.enable({apis: ['Date', 'setTimeout', 'setInterval'], now: AT})
  const ran = []
  const hub = {
    file: join(tempFolder(t), 'luma.json'),
    data: {
      devices,
      shares: [],
      cloud: {
        key: KEY,
        machineId: 'm'.repeat(32),
        expires: 4_070_908_800_000,
        localWork: {chatIds: [], noteIds: [], workflowIds: [], goalIds: [], scheduleIds: [], reviewed: true}
      },
      profile: {}
    },
    invite: null,
    saves: 0,
    save() {
      this.saves++
    },
    authenticate(given, browser = false, relayPin = undefined) {
      const found = devices.find(one => one.hash === sha(given))
      if (!found || found.cloudPin !== relayPin || (found.platform === 'web') !== browser)
        throw new Problem(401, 'Unpaired device.')
      return found.id
    },
    // Today's agent runtime: it knows machinePoll and no engineWork.
    agent: {
      handle(self, data) {
        ran.push(['agent', self, data.op])
        if (data.op !== 'machinePoll') throw new Problem(400, 'Unknown agent operation.')
        return {ok: true}
      }
    },
    sessions: {liveRows: []},
    destination(self) {
      ran.push(['destinations', self])
      return {ok: true}
    }
  }
  const results = new Map()
  const cloud = new CloudTasks(hub, {}, async body => {
    if (body.op === 'result') {
      results.get(body.id)?.(body.box)
      return {ok: true}
    }
    if (body.op === 'receive') return receive()
    return {}
  })
  const lines = outward ? carriedLines({hub, outward, account: ACCOUNT}) : null
  cloud.carried = lines
  t.after(() => cloud.close())

  let n = 0,
    now = AT
  // One task as the receive answer hands it over. Answers the sealed box of the result, or null where none was sent.
  async function deliver(from, box, kind) {
    const id = 'task-' + ++n
    const sent = new Promise(resolve => results.set(id, resolve))
    const done = cloud.process({id, pinHash: sha(from.cloudPin), box, ...(kind ? {class: kind} : {})}, KEY)
    return Promise.race([sent, done.then(() => null)])
  }
  return {
    hub,
    cloud,
    lines,
    ran,
    deliver,
    now: () => now,
    /** Moves the scripted clock of the test runner, and the time that the next task says. */
    tick(ms) {
      now += ms
      t.mock.timers.tick(ms)
    },
    /** What a device sent through the portal, and the opened answer {request, status, data}. */
    async task(from, op, data, {kind, raw = null} = {}) {
      const sealed =
        raw ??
        seal(
          {op, data, request: uuid(5000 + n), at: now, token: token(numberOf(from))},
          from.hash,
          from.cloudPin,
          'request'
        )
      const box = await deliver(from, sealed, kind)
      return box === null ? null : unseal(box, from.hash, from.cloudPin, 'response')
    }
  }
}

/**
 * The carrying computer: today's linked hub over a link file, paired through a made-up portal that hands each box
 * to that coordinator. The class of a task is the relay op, as the portal keeps it. portal: in its place.
 */
export function carrying(t, {to, as, portal = null, direct = false}) {
  const dir = tempFolder(t)
  const n = numberOf(as)
  const peer = direct ? {host: '10.0.0.2', port: 9044} : {host: site, port: 443}
  writeFileSync(
    join(dir, 'mac-link.json'),
    JSON.stringify({...peer, pin: pin(n), id: as.id, name: as.name, accountName: 'Owner', token: token(n)}),
    {mode: 0o600}
  )
  const ops = []
  const send =
    portal ??
    (async ({op, box}) => {
      ops.push(op)
      const answer = await to.deliver(as, box, op === 'connectorSend' ? 'connector' : null)
      if (answer === null) throw Object.assign(new Problem(503, 'No answer.'), {relayStatus: 504})
      return {box: answer}
    })
  const hub = {
    data: {timers: [], profile: {}},
    catalog: {apps: [], browsers: []},
    device: () => ({capabilities: [], platform: 'macos'}),
    sessions: {},
    save() {}
  }
  const linked = new LinkedMac(dir, hub, send)
  return {linked, ops, peer: {...peer, pin: pin(n)}, dir}
}
