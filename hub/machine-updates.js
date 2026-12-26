// @ts-check
// What each of the owner's machines tells of its own Luma, the one word that updates a paired Mac, and the one that
// turns "Open Luma at login" on or off.
import {baseId} from './coordinator.js'
import {loginWord} from './login-item.js'
import {newer} from './self-update.js'

const UNTAKEN = 60 * 1000
const UNFINISHED = 20 * 60 * 1000
const VERSION = /^\d+\.\d+\.\d+$/
const FLAGS = ['can', 'running', 'updating', 'failed']

const refused = (code, status = 409) => Object.assign(Error(code), {code, status})

/** @param {{hub: any, updater: any, login?: any, now?: () => number}} given login: this Mac's own */
export function createMachineUpdates({hub, updater, login, now = Date.now}) {
  const told = new Map()
  const words = new Map()
  const failures = new Set()
  const wishes = new Map()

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
        failed: luma.failed,
        login: loginWord(luma.login)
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
      const wish = wishes.get(id)
      wishes.delete(id)
      const set = wish && own(id) && now() - wish.at < UNTAKEN ? {login: wish.on} : {}
      const word = words.get(id)
      if (!word || word.sent) return set
      // At most once: a word sent again after a failed update would start it over and over.
      word.sent = true
      if (!own(id)) {
        words.delete(id)
        return set
      }
      return {...set, update: {version: word.version, stop: word.stop}}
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
    /** @param {string} id @param {boolean} on "Open Luma at login", for one of the owner's own Macs */
    loginSet(id, on) {
      const device = hub.devices(baseId).find(one => one.id === id)
      const word = id === baseId ? login?.word() : told.get(id)?.login
      const theirs = !device || device.shared || device.accountId !== 'owner'
      if (theirs || device.platform !== 'macos' || !device.online || !word || word === 'helper')
        throw refused('login_not_offered')
      if (id === baseId) {
        login.want(on)
        // Any answer here ends the question, "Not now" too.
        hub.data.loginAsked = true
        hub.save()
      } else wishes.set(id, {on, at: now()})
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
      const word = (id === baseId ? login?.word() : said?.login) ?? null
      return {
        login: word,
        ...(id === baseId && word === 'off' && !hub.data.loginAsked && {loginAsk: true}),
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
