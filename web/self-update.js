// @ts-check
// What a machine's row and page say of its Luma, and the press that updates it, in the app and in the portal.
import icons from './icons.js'
import {releasePage} from './release.js'

const FAILED = 'The update didn’t work. Luma is as it was.'
const BY_HAND = 'Update it on that machine once'
const none = {text: '', action: null, sign: false}

/** @param {any} device @param {any} row the machine's row of the pool */
export function updateWords(device, row) {
  const luma = row?.luma
  // A coordinator of before tells nothing of itself. A member sees it as shared.
  if (!luma) return row?.coordinator && !device.shared ? {...none, text: BY_HAND} : none
  if (luma.updating) return {...none, text: 'Updating…'}
  if (!device.online) return luma.version ? {...none, text: `v${luma.version}`} : none
  if (!luma.version) return {text: device.platform === 'windows' ? '' : BY_HAND, action: 'download', sign: false}
  if (!luma.behind) return {...none, text: `v${luma.version}`}
  return {
    text: luma.failed ? FAILED : `v${luma.version} · v${luma.latest} is out`,
    action: luma.can ? 'update' : 'download',
    sign: true
  }
}

/**
 * @param {any} device
 * @param {any} row
 * @param {{call: (entry: string, input: object) => Promise<any>, refresh: () => unknown, draft?: () => boolean}} given
 */
export function updatePart(device, row, {call, refresh, draft = () => false}) {
  const {text, action, sign} = updateWords(device, row)
  const nodes = []
  if (sign) {
    const mark = document.createElement('span')
    mark.className = 'update-sign'
    mark.setAttribute('role', 'img')
    mark.setAttribute('aria-label', 'Update available')
    mark.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${icons.ArrowUp}</svg>`
    nodes.push(mark)
  }
  if (text) {
    const words = document.createElement('span')
    words.className = 'update-words'
    words.textContent = text
    nodes.push(words)
  }
  if (action === 'download') {
    const link = document.createElement('a')
    link.className = 'btn'
    Object.assign(link, {href: releasePage, target: '_blank', rel: 'noopener noreferrer', textContent: 'Download'})
    nodes.push(link)
  }
  if (action === 'update') {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'btn primary'
    button.textContent = 'Update'
    button.onclick = async () => {
      const luma = row.luma
      // Only this app's own unsent text would be lost.
      const stop = luma.running || (device.id === 'mac' && draft())
      button.disabled = true
      try {
        if (
          !stop ||
          (await /** @type {any} */ (window).LumaModal.confirm({
            title: 'Luma is busy',
            intro: 'Something is still running or not sent yet. To update, Luma closes and opens again.',
            action: 'Stop and update',
            cancel: 'Later',
            from: button
          }))
        )
          await call('update.start', {machine: device.id, version: luma.latest, stop})
      } catch {
        // What the machine tells next says why.
      }
      button.disabled = false
      await refresh()
    }
    nodes.push(button)
  }
  return nodes
}
