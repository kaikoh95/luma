// @ts-check
// Contract L: what a connected agent may spend, wait for and ask for at once. The figures are passed in and stand in
// Contract N. Counters that must outlive a restart are read from the journal's view. The rest is memory.

const day = 86400000,
  minute = 60000
const fields =
  'runs dispatches calls wallMs outputBytes money raises asks drafts draftBytes addresses fetches webBytes localMs'.split(
    ' '
  )
const ownerDoors = ['app', 'portal', 'device', 'schedule']
const lanes = ['owner', 'connection', 'learning']
const bound = key => key.startsWith('connection:')
const refused = code => ({ok: false, code, at: null, entries: []})
const pick = source => Object.fromEntries(fields.map(name => [name, source[name]]))
const sum = list => list.reduce((total, value) => total + value, 0)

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
  const holds = new Map()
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

  // Every connection on the machine of this one: the records that share its door and device. A hosted one has none.
  const machineOf = (view, actor) => {
    const mine = view.connection(actor.slice('connection:'.length))
    if (!mine || mine.door === 'hosted') return [actor]
    return view
      .connections()
      .filter(other => other.door === mine.door && other.device === mine.device)
      .map(other => 'connection:' + other.id)
  }

  function overFigure(view, actor, ask, own) {
    // fits is told no route, so no money figure has a price here.
    if (ask.money !== null) return 'unpriced_route'
    const since = clock.now() - day
    const mine = own === null ? [] : view.reservations(own)
    const ownRuns = new Set(mine.map(reservation => reservation.run))
    const machine = machineOf(view, actor)
    const one = [actor]

    // What the last 24 hours hold of one field, for some actors or with null for every connection.
    const used = (keys, name) => {
      const total = sum(
        (keys ?? [null]).map(key => {
          const {settled, open} = view.used(key, since)
          return settled[name] + open[name]
        })
      )
      // A card that own raised stays raised. A child's reservation counts nothing else, so only others are taken out.
      if (name === 'raises') return total
      return (
        total -
        sum(mine.filter(r => (keys ? keys.includes(r.actor) : bound(r.actor)) && r.parent === null).map(r => r[name]))
      )
    }
    const over = (name, figure, scopes) => ask[name] > 0 && scopes.some(keys => used(keys, name) + ask[name] > figure)

    const places = key => view.running(key).filter(run => !ownRuns.has(run.run)).length
    if (ask.runs > 0 && (places(actor) + ask.runs > limits.runs.each || places(null) + ask.runs > limits.runs.all))
      return 'limit_reached'

    if (ask.raises > 0) {
      const cards = view
        .waiting({})
        .filter(card => card.class !== 'save' && card.answerers === 'owner')
        .map(card => view.operation(card.operation)?.requester)
        .filter(from => from && from.origin !== 'none')
        .map(from => 'connection:' + from.origin.connection)
      if (
        cards.filter(key => key === actor).length + ask.raises > limits.openCards.each ||
        cards.length + ask.raises > limits.openCards.all
      )
        return 'limit_reached'
    }

    const both = [one, machine]
    if (
      over('raises', limits.raisesPerDay, both) ||
      over('asks', limits.asksPerDay, both) ||
      over('addresses', limits.web.addresses, both) ||
      over('fetches', limits.web.fetches, both) ||
      over('localMs', limits.localOnly.dayMs, both)
    )
      return 'limit_reached'

    const drafts = keys => keys.flatMap(key => view.drafts(key))
    // What open reservations hold for drafts that are not staged yet. Those of own and of a staged draft are left out.
    const coming = (keys, name) => {
      const counted = [
        ...mine,
        ...drafts(keys)
          .filter(draft => draft.operation !== own)
          .flatMap(draft => view.reservations(draft.operation))
      ]
      return (
        sum(keys.map(key => view.used(key, since).open[name])) -
        sum(counted.filter(r => keys.includes(r.actor) && r.parent === null).map(r => r[name]))
      )
    }
    const count = keys => drafts(keys).length + coming(keys, 'drafts')
    if (ask.drafts > 0 && both.some(keys => count(keys) + ask.drafts > limits.drafts.open)) return 'limit_reached'
    const bytes = keys =>
      sum(drafts(keys).map(draft => view.text(draft.patch)?.bytes ?? 0)) + coming(keys, 'draftBytes')
    if (ask.draftBytes > 0 && both.some(keys => bytes(keys) + ask.draftBytes > limits.drafts.bytes))
      return 'budget_reached'
    if (over('webBytes', limits.web.bytes, both)) return 'budget_reached'
    return null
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
    // An owner's own call is reserved and settled like any other, so that its use is counted, and never refused.
    fits(view, actor, ask, own) {
      const code = bound(actor) ? overFigure(view, actor, ask, own) : null
      return code ? refused(code) : {ok: true}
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
    },
    hold(actorKey) {
      if (!bound(actorKey)) return {ok: true, release() {}}
      const mine = holds.get(actorKey) ?? 0
      if (mine >= limits.held.each || sum([...holds.values()]) >= limits.held.all) return refused('limit_reached')
      holds.set(actorKey, mine + 1)
      let done = false
      return {
        ok: true,
        release() {
          if (done) return
          done = true
          holds.set(actorKey, holds.get(actorKey) - 1)
        }
      }
    }
  })
}
