// Contract 5.6, WATCH: what a sign-out, a sign-in and 90 idle days do to the connections. It writes through
// host.change and host.end alone, so that cards, runs and bridges end in the append that holds the connection.
const idleMs = 90 * 86400000
const registered = 'registration:'

export function createWatch({host, identity, clock}) {
  // last is the identity that the latest complete pass saw. Until due, no connection can have become idle: due is at
  // most 90 days after that pass, so a connection that was approved later cannot come before it.
  let last = null,
    due = 0,
    closed = false,
    tail = Promise.resolve()

  // CONFIRMED BY: the account that confirmed, or the registration where the account was not known.
  const sameOne = (by, who) =>
    (who.account !== null && by === who.account) || (who.registration !== null && by === registered + who.registration)
  // Only two known accounts can be known to differ, and only that ends a connection: an end is final.
  const anotherOne = (by, who) =>
    who.account !== null && typeof by === 'string' && !by.startsWith(registered) && by !== who.account

  const change = (op, id, by, confirmed = null) =>
    host.change({requester: 'host', change: {op, id, record: null, by, confirmed}})
  const holds = (record, kind, by) => record.holds.some(hold => hold.kind === kind && hold.by === by)

  // What the account says about one connection: the answer of the write, or null where there is nothing to write.
  function account(record, who) {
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

  async function pass() {
    if (closed) return
    const who = identity()
    const seen = JSON.stringify([who.signedIn, who.account, who.registration])
    const now = clock.now()
    if (seen === last && now < due) return
    let complete = true,
      next = now + idleMs,
      used = null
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
