// @ts-check
// cloud.localWork stays the one record of the owner's choice, so this holds nothing of its own.
import {baseId} from './coordinator.js'
import {markLocalChat} from './local-work.js'

/** @param {any} hub today's hub */
export function createLocal(hub) {
  const signedOut = () => !!hub.data.cloud?.signedOut
  return Object.freeze({
    /** @param {string} chat */
    has: chat => !!hub.data.cloud?.localWork?.chatIds?.includes(chat),
    /** @param {string} chat */
    add(chat) {
      if (!signedOut()) return
      markLocalChat(hub, {self: baseId, account: 'owner', chatId: chat})
      hub.save()
    },
    signedOut,
    // Whether this requester reads from somewhere else than this machine and its network.
    /** @param {{kind: string, id: string}} requester */
    away({kind, id}) {
      if (kind !== 'device') return kind === 'web'
      const entry = hub.data.devices.find(device => device.id === id)
      return !entry || !!entry.cloudPin
    }
  })
}
