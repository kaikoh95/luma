// @ts-check
// Contract 5.6, WATCH: what a sign-out, a sign-in, 90 idle days, a device that is gone and a time without the portal
// do to the connections. It writes through host.change and host.end alone, so that cards, runs and bridges end in the
// append that holds the connection.
import {NO_ACCOUNT} from './connections.js'

const idleMs = 90 * 86400000
const wakeMs = 2000
const registered = 'registration:'

/**
 * @param {{
 *   host: any,
 *   identity: () => {signedIn: boolean, account: string | null, registration: string | null},
 *   clock: any,
 *   devices?: (() => {id: string, accountId: string, native: boolean, shares: number}[]) | null,
 *   tells?: boolean
 * }} options
 */
export function createWatch({host, identity, clock, devices = null, tells = true}) {
  // last is the identity that the latest complete pass saw. Until due, no connection can have become idle: due is at
  // most 90 days after that pass, so a connection that was approved later cannot come before it.
  /** @type {string | null} */
  let last = null
  let due = 0,
    closed = false,
    tail = Promise.resolve()

  // CONFIRMED BY: the account that confirmed, or the registration where the account was not known.
  const sameOne = (by, who) =>
    (who.account !== null && by === who.account) || (who.registration !== null && by === registered + who.registration)
  // Only two known accounts can be known to differ, and only that ends a connection: an end is final.
  const anotherOne = (by, who) =>
    who.account !== null && typeof by === 'string' && !by.startsWith(registered) && by !== who.account

  /** @type {(op: string, id: string, by: string, confirmed?: object | null) => Promise<any>} */
  const change = (op, id, by, confirmed = null) =>
    host.change({requester: 'host', change: {op, id, record: null, by, confirmed}})
  const holds = (record, kind, by) => record.holds.some(hold => hold.kind === kind && hold.by === by)

  // What the account says about one connection: the answer of the write, or null where there is nothing to write.
  function account(record, who) {
    if (record.confirmedBy === NO_ACCOUNT) return null
    const out = holds(record, 'suspension', 'sign-out')
    if (who.signedIn) {
      if (sameOne(record.confirmedBy, who))
        return out ? change('resume', record.id, 'sign-out', {passport: true}) : null
      if (anotherOne(record.confirmedBy, who)) return host.end(record.id)
    }
    return out ? null : change('suspend', record.id, 'sign-out')
  }

  // The time of the newest activity row of each connection.
  function lastUses() {
    const found = new Map()
    for (const {at, row} of host.view.activity())
      if (row.connection) found.set(row.connection, Math.max(at, found.get(row.connection) ?? 0))
    return found
  }

  // A paired connection lives only while its device is there, native, the owner's and without a share row.
  function gone(record, list) {
    const device = list.find(one => one.id === record.device)
    return !device || device.native !== true || device.accountId !== record.account || device.shares !== 0
  }

  // Contract 5.25, WHEN: the time that was set has passed since the later of its setting and the last contact.
  function late(record) {
    const contact = host.contact()
    return (
      record.base === 'active' &&
      (record.away ?? null) !== null &&
      contact !== null &&
      !holds(record, 'pause', 'portal-away') &&
      clock.now() >= Math.max(record.away.since, contact) + record.away.after
    )
  }

  // One refresh, at most 2 s, so that a computer that slept and has the portal again goes on.
  async function wake() {
    const stop = new AbortController()
    await Promise.race([Promise.resolve(host.wake()).catch(() => {}), clock.sleep(wakeMs, stop.signal)])
    stop.abort()
  }

  async function pass() {
    if (closed) return
    await accounts()
    /** @type {{id: string, accountId: string, native: boolean, shares: number}[] | null} */
    let list = null
    let woke = false
    for (const {id} of host.view.connections()) {
      if (closed) return
      const record = host.view.connection(id)
      if (record.base === 'ended') continue
      if (devices && record.door === 'paired' && gone(record, (list ??= devices()))) {
        await host.end(id)
        continue
      }
      if (!late(record)) continue
      if (!woke) {
        woke = true
        await wake()
      }
      if (late(host.view.connection(id))) await change('pause', id, 'portal-away')
    }
    if (closed || !tells) return
    // The handles alone. The host sends them where the set differs from the one that the portal has, and a slow
    // portal holds no call of the door.
    const live = host.view.connections().filter(record => record.base !== 'ended')
    void host.tell(live.map(record => ({connection: record.id, door: record.door})))
  }

  // What the account and 90 idle days do. Quick where neither can have changed.
  async function accounts() {
    const who = identity()
    const seen = JSON.stringify([who.signedIn, who.account, who.registration])
    const now = clock.now()
    if (seen === last && now < due) return
    let complete = true,
      next = now + idleMs
    /** @type {Map<string, number> | null} */
    let used = null
    for (const record of host.view.connections()) {
      if (closed) return
      if (record.base === 'ended') continue
      const answer = await account(record, who)
      if (answer && !answer.ok) complete = false
      // An end leaves nothing to pause.
      if (holds(record, 'pause', 'idle') || host.view.connection(record.id).base === 'ended') continue
      let since = record.approved?.at ?? 0
      // The activity list is long, so it is read only where the approval alone does not settle it, and once a pass.
      if (now - since >= idleMs) {
        used ??= lastUses()
        since = Math.max(since, used.get(record.id) ?? 0)
      }
      // Never approved and never used: there is nothing to count from.
      if (!since) continue
      if (now - since < idleMs) next = Math.min(next, since + idleMs)
      else if (!(await change('pause', record.id, 'idle')).ok) complete = false
    }
    // A write that was refused is tried again at the next call.
    last = complete ? seen : null
    due = next
  }

  return Object.freeze({
    // One at a time. A call that comes while one runs waits for it, and then looks for itself.
    watch() {
      const run = tail.then(pass)
      tail = run.catch(() => {})
      return run
    },
    close() {
      closed = true
    }
  })
}
