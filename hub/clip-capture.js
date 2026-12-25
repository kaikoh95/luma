// @ts-check
// The copies that the Mac app hands over by itself, with the window closed or on any page. This Mac's own history
// takes them by its switches, a coordinator this Mac is linked to by the consent of that pairing.
import {looksPrivate} from './clip-private.js'
import {clipTextFits} from './clip-store.js'
import {baseId} from './coordinator.js'
import {privatePairing} from './pairing-code.js'

/**
 * @param {any} hub
 * @param {any} link the pairing of this Mac to a coordinator (hub/mac-link.js)
 */
export function clipCapture(hub, link) {
  const own = () => {
    const profile = hub.data.profile
    return {
      text: profile.clipSync === true && profile.autoClip === true,
      media: profile.clipSync === true && profile.autoMedia === true
    }
  }
  // What the coordinator takes from this Mac now, by its own word. Asked at each copy, never kept.
  async function linked() {
    const may = link.capturing()
    if (!may.text && !may.media) return null
    try {
      return link.captureState(await link.call('state')) ?? null
    } catch {
      return null
    }
  }
  // A held copy that the person shares goes where it was on its way to: to that coordinator only while it still
  // takes copies by itself, as the owner's. Answers whether it was sent.
  hub.sendLinked = async (/** @type {string} */ text, /** @type {string} */ to) => {
    const there = await linked()
    if (!there?.auto || there.id !== to) return false
    try {
      await link.clipboard({automatic: {id: there.id, key: there.key}, text})
      return true
    } catch {
      return false
    }
  }
  return {
    wanted() {
      const here = own(),
        there = link.capturing()
      return {text: here.text || there.text, media: here.media || there.media}
    },
    async route() {
      return {local: own(), linked: await linked()}
    },
    /** A copied text. One that looks private is held in memory, the last one alone, and nothing of it is stored. */
    async text(/** @type {unknown} */ text) {
      if (typeof text !== 'string' || !text.trim() || !clipTextFits(text) || privatePairing(text)) return {ok: true}
      const here = own().text,
        there = await linked()
      if (!here && !there?.auto) return {ok: true}
      if (looksPrivate(text)) {
        hub.heldClip = text
        hub.heldRoute = {here, there: there?.auto ? there.id : undefined}
        return {ok: true, held: true}
      }
      if (here) await hub.clipboard(baseId, {text})
      if (there?.auto) await link.clipboard({automatic: {id: there.id, key: there.key}, text}).catch(() => {})
      return {ok: true}
    }
  }
}
