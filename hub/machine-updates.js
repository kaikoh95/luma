// @ts-check
// What each of the owner's machines tells of its own Luma, and the one word that updates a paired Mac.
import {baseId} from './coordinator.js'
import {newer} from './self-update.js'

const UNTAKEN = 60 * 1000
const UNFINISHED = 20 * 60 * 1000
const VERSION = /^\d+\.\d+\.\d+$/
const FLAGS = ['can', 'running', 'updating', 'failed']

const refused = (code, status = 409) => Object.assign(Error(code), {code, status})

/** @param {{hub: any, updater: any, now?: () => number}} given */
export function createMachineUpdates({hub, updater, now = Date.now}) {
  const told = new Map()
  const words = new Map()
  const failures = new Set()

  const own = id => hub.data.devices.find(one => one.id === id && one.accountId === 'owner')

  function fail(id) {
    words.delete(id)
    failures.add(id)
    if (told.has(id)) told.set(id, {...told.get(id), updating: false})
  }

  function settle(id) {
    const word = words.get(id)
    if (word && now() - word.at >= (word.sent ? UNFINISHED : UNTAKEN)) fail(id)
  }

  return {
    /** @param {string} id @param {any} luma */
    heard(id, luma) {
      if (typeof luma?.version !== 'string' || !VERSION.test(luma.version)) return
      if (!FLAGS.every(flag => typeof luma[flag] === 'boolean')) return
      settle(id)
      const said = {
        version: luma.version,
        can: luma.can,
        running: luma.running,
        updating: luma.updating,
        failed: luma.failed
      }
      told.set(id, said)
      if (!newer(updater.latest(), said.version)) failures.delete(id)
      const word = words.get(id)
      if (!word) return
      if (!newer(word.version, said.version)) words.delete(id)
      else if (word.sent && !said.updating) {
        if (said.running && !word.stop) words.delete(id)
        else fail(id)
      }
    },
    /** @param {string} id */
    answer(id) {
      settle(id)
      const word = words.get(id)
      if (!word || word.sent) return {}
      // At most once: a word sent again after a failed update would start it over and over.
      word.sent = true
      if (!own(id)) {
        words.delete(id)
        return {}
      }
      return {update: {version: word.version, stop: word.stop}}
    },
    /** @param {string} id @param {{version?: unknown, stop?: unknown}} given */
    ask(id, {version, stop}) {
      settle(id)
      const said = told.get(id)
      if (
        own(id)?.platform !== 'macos' ||
        !hub.devices(baseId).some(one => one.id === id && one.online) ||
        !said?.can ||
        !newer(version, said.version) ||
        version !== updater.latest() ||
        words.has(id)
      )
        throw refused('update_not_offered')
      if (said.running && stop !== true) throw refused('luma_running')
      failures.delete(id)
      words.set(id, {version, stop: stop === true, at: now(), sent: false})
      return {ok: true}
    },
    /** @param {any} device as hub.devices gives it */
    row(device) {
      const {id, shared, accountId, platform} = device
      if (shared || accountId !== 'owner' || !['macos', 'windows', 'linux'].includes(platform)) return
      settle(id)
      const said = id === baseId ? updater.told() : told.get(id)
      const latest = updater.latest()
      const version = said?.version ?? null
      return {
        version,
        latest,
        behind: !!version && newer(latest, version),
        can: !!said?.can,
        running: !!said?.running,
        updating: words.has(id) || !!said?.updating,
        failed: failures.has(id) || !!said?.failed
      }
    }
  }
}
