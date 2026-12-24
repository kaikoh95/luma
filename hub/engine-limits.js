// @ts-check
// Contract L: the record of what a call takes, the guard against a program that runs wild, and the order in which
// calls of a connection and turns of a chat go. Nothing here caps what an owner or a connected program does.

const minute = 60000
const fields =
  'runs dispatches calls wallMs outputBytes money raises asks drafts draftBytes addresses fetches webBytes localMs'.split(
    ' '
  )
const ownerDoors = ['app', 'portal', 'device', 'schedule']
const lanes = ['owner', 'connection', 'learning']
const bound = key => key.startsWith('connection:')
const refused = code => ({ok: false, code, at: null, entries: []})
const pick = source => Object.fromEntries(fields.map(name => [name, source[name]]))

// One holder for each key. Those who wait go by rank, and in order of arrival inside a rank.
function slots() {
  const held = new Map()
  return (key, rank, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      const waiting = held.get(key)
      let done = false
      const release = () => {
        if (done) return
        done = true
        const queue = held.get(key),
          next = queue.shift()
        if (next) next.grant()
        else held.delete(key)
      }
      if (!waiting) {
        held.set(key, [])
        return resolve(release)
      }
      const abort = () => {
        waiting.splice(waiting.indexOf(entry), 1)
        reject(signal.reason)
      }
      const entry = {
        rank,
        grant: () => {
          signal?.removeEventListener('abort', abort)
          resolve(release)
        }
      }
      const behind = waiting.findIndex(other => other.rank > rank)
      waiting.splice(behind < 0 ? waiting.length : behind, 0, entry)
      signal?.addEventListener('abort', abort, {once: true})
    })
}

export function createLimits({clock, limits, newId}) {
  const windows = new Map()
  const model = slots(),
    chats = slots()
  // OVER THE RATE: for each connection the time of its last refused row and the calls refused since.
  const floods = new Map()

  // The count of the row that this refusal gets, 0 for none.
  const tally = (key, door, now) => {
    const flood = floods.get(key) ?? {at: null, count: 0, door}
    floods.set(key, flood)
    flood.count++
    flood.door = door
    if (flood.at !== null && now - flood.at < minute) return 0
    const {count} = flood
    flood.count = 0
    flood.at = now
    return count
  }

  const recent = (name, now) => {
    const times = (windows.get(name) ?? []).filter(at => at > now - minute)
    windows.set(name, times)
    return times
  }

  return Object.freeze({
    admit(key, door) {
      if (ownerDoors.includes(door) || (key !== 'no-connection' && !bound(key))) return {ok: true}
      const now = clock.now()
      // A bridge call of a connection counts as a local one.
      const rate = limits.callsPerMinute[door] ?? limits.callsPerMinute.local
      const own = recent(key, now)
      const all = bound(key) && (door === 'local' || door === 'bridge') ? recent('all', now) : null
      if (own.length >= rate || (all && all.length >= limits.callsPerMinute.allLocal))
        return bound(key) ? {...refused('limit_reached'), count: tally(key, door, now)} : refused('limit_reached')
      own.push(now)
      all?.push(now)
      return {ok: true}
    },
    // What no row holds yet, of each key whose last row is 60 s old, or of every key.
    over({all = false} = {}) {
      const now = clock.now(),
        left = []
      for (const [key, flood] of floods) {
        if (!flood.count || !(all || now - flood.at >= minute)) continue
        left.push({key, door: flood.door, count: flood.count})
        flood.count = 0
        flood.at = now
      }
      return left
    },
    // A connection's money figure has no price here. Nothing else refuses a call for its size.
    fits(_view, actor, ask, _own) {
      return bound(actor) && ask.money !== null ? refused('unpriced_route') : {ok: true}
    },
    reserve(view, actor, ask, parent) {
      const reservation = newId('resv_')
      return {reservation, entries: [{type: 'limit.reserved', actor, reservation, parent, ...pick(ask)}]}
    },
    // used null means unknown: the journal counts the bound until a later limit.settled gives a figure.
    settle(view, reservation, used) {
      return {
        entries: [{type: 'limit.settled', reservation, used: used === null ? null : pick(used), bound: used === null}]
      }
    },
    enter(connectionId, lane, signal) {
      return model(connectionId, lanes.indexOf(lane), signal)
    },
    turn(chat, signal) {
      return chats(chat, 0, signal)
    }
  })
}
