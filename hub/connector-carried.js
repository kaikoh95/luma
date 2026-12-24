// @ts-check
// The words of the carried connector call, and the pure queue that gives its waiting calls a place.
// The name of a connection on a paired machine stands here too (Contract 5.24, 1).
import {codes, limits as contract} from './engine-contract.js'
import {sha} from './engine-identity.js'

const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) freeze(value[key])
  }
  return value
}

export const carried = freeze({
  op: 'connector',
  path: '/v1/connector',
  message: {
    sent: contract.callsPerMinute.paired,
    perMs: 60000,
    perConnection: true,
    perPairing: contract.callsPerMinute.paired
  },
  // The portal's buckets are data only.
  portal: {perPairing: 50, perCoordinator: 100, places: 6, of: 24},
  bytes: {usual: contract.call.bytes, named: contract.call.large},
  // A name that is no row of the registry yet is skipped. The class of a call comes from its row, never from the caller.
  named: [
    'luma.ask',
    'files.write',
    'files.edit',
    'notes.draft.new',
    'notes.draft.change',
    'automations.draft',
    'goals.change',
    'tasks.run'
  ],
  heldReadMs: contract.waitMs.most,
  offline: 'refused'
})

const CONTROL = ['luma.stop', 'luma.pause', 'luma.check', 'luma.status']
const CLASSES = ['read', 'work', 'control']

export function classOf({action, effect}) {
  if (CONTROL.includes(action)) return 'control'
  return effect === 'read' ? 'read' : 'work'
}

// THE NAME AND ITS HOME. The tag of a Constellation chooses a way and gives no right.
const DIGEST = 'sha256:'.length
/** @param {string} constellation */
export const homeTag = constellation => sha(['luma.home.v1', constellation]).slice(DIGEST, DIGEST + 8)

const NAME = /^([a-z0-9][a-z0-9-]{0,31})(?:\.([0-9a-f]{8}))?$/
/**
 * '<label>' or '<label>.<tag>', as the copied line has it after --as.
 * @param {unknown} text
 * @returns {{label: string, tag: string | null} | null}
 */
export function splitName(text) {
  // The pattern ends at the end of the text, also before a last line break.
  const found = typeof text === 'string' && !text.includes('\n') ? NAME.exec(text) : null
  return found ? {label: found[1], tag: found[2] ?? null} : null
}

const isText = value => typeof value === 'string' && value.length > 0
const isWhole = value => Number.isSafeInteger(value) && value >= 0
// A call is known by its pairing and its id together, so that one machine neither rides on nor frees another's.
const nameOf = (pairing, id) => JSON.stringify([pairing, id])
const refused = problem => {
  if (!Object.hasOwn(codes, problem)) throw new Error('Unknown code.')
  return {ok: false, code: problem}
}

// The capabilities of the runs that a coordinator started on this computer, each while its run goes on. The door here
// hands such a capability on over the link, and no other.
export function createLent() {
  const held = new Set(),
    watchers = new Set()
  const tell = () => {
    for (const watcher of watchers) watcher()
  }
  return {
    /** Answers the way to end it. */
    add(/** @type {string} */ capability) {
      held.add(capability)
      tell()
      return () => {
        if (held.delete(capability)) tell()
      }
    },
    has: (/** @type {string} */ capability) => held.has(capability),
    any: () => held.size > 0,
    watch(/** @type {() => void} */ watcher) {
      watchers.add(watcher)
      return () => {
        watchers.delete(watcher)
      }
    },
    clear() {
      if (!held.size) return
      held.clear()
      tell()
    }
  }
}

// The connector's waiting calls, counted apart from those of the device. A call gets a place now or is refused:
// nothing is kept for later. One place is for control only, so a read or work never takes the last one.
export function createCarried({limits = contract} = {}) {
  const {places} = carried.portal,
    {perMs, perPairing} = carried.message
  const held = new Map()
  // The calls that got a place in the last minute.
  let recent = []

  return {
    take({id, connection, pairing, class: lane, bytes, at, action}) {
      // Only the named actions may send a large message.
      const most = carried.named.includes(action) ? limits.call.large : limits.call.bytes
      if (
        ![id, connection, pairing].every(isText) ||
        !CLASSES.includes(lane) ||
        !isWhole(bytes) ||
        bytes > most ||
        !isWhole(at)
      )
        return refused('invalid_input')
      const name = nameOf(pairing, id)
      if (held.has(name)) return {ok: true, place: held.get(name).place}
      recent = recent.filter(call => at - call.at < perMs)
      const paired = recent.filter(call => call.pairing === pairing)
      if (
        paired.length >= perPairing ||
        paired.filter(call => call.connection === connection).length >= limits.callsPerMinute.paired
      )
        return refused('limit_reached')
      const calls = [...held.values()]
      if (
        calls.length >= places ||
        (lane !== 'control' && calls.filter(call => call.lane !== 'control').length >= places - 1)
      )
        return refused('busy')
      let place = 1
      while (calls.some(call => call.place === place)) place++
      held.set(name, {place, lane})
      recent.push({pairing, connection, at})
      return {ok: true, place}
    },
    done({pairing, id}) {
      held.delete(nameOf(pairing, id))
    },
    waiting() {
      const count = {read: 0, work: 0, control: 0}
      for (const {lane} of held.values()) count[lane]++
      return count
    }
  }
}
