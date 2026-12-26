// @ts-check
// "Open Luma at login": the switch on the page of one of the owner's Macs, and the one question after a first
// pairing or invitation.
import {flip} from './people.js'

const APPROVE = 'Allow Luma in System Settings → General → Login Items.'
const HELPER = 'The login helper opens Luma.'
const LABEL = 'Open Luma at login'

/** @typedef {{call: (entry: string, input: object) => Promise<any>, refresh: () => unknown}} Doors */

/**
 * The part stays while the page does; `show` hands it each word the Mac tells.
 * @param {any} document @param {any} device
 * @param {Doors & {local?: boolean}} doors local: the page is the Mac's own app
 * @returns {any}
 */
export function loginPart(document, device, {call, refresh, local}) {
  const make = (tag, className, text = '') => Object.assign(document.createElement(tag), {className, textContent: text})
  const node = make('div', 'machine-login')
  let word, wanted, timer

  const set = on => call('login.set', {machine: device.id, on})
  const toggle = flip(document, LABEL, false, on => {
    // One press at a time: another one while waiting changes nothing.
    if (wanted !== undefined) return toggle.set(wanted)
    wanted = on
    node.classList.add('waiting')
    toggle.node.setAttribute('aria-busy', 'true')
    timer = setTimeout(settle, 15_000)
    void set(on).then(() => refresh(), settle)
  })

  function settle() {
    clearTimeout(timer)
    wanted = undefined
    node.classList.remove('waiting')
    toggle.node.setAttribute('aria-busy', 'false')
    toggle.set(word === 'on')
  }

  node.show = next => {
    if (next === word) return
    word = next
    settle()
    const parts = [word === 'helper' ? make('strong', 'machine-login-name', LABEL) : toggle.row]
    if (word === 'helper') parts.push(make('p', 'people-note', HELPER))
    if (word === 'approve') {
      parts.push(make('p', 'people-note', APPROVE))
      // macOS opens its settings on that Mac alone.
      if (local && device.id === 'mac') {
        const open = make('button', 'btn', 'Open System Settings')
        open.type = 'button'
        open.onclick = () => void set(true).catch(() => {})
        parts.push(open)
      }
    }
    node.replaceChildren(...parts)
  }
  return node
}

let offering = false

/**
 * Asks once whether Luma should open at login. The coordinator says whether it was ever answered.
 * @param {Doors & {state: () => any, wait?: () => Promise<unknown>}} given
 */
export async function offerLogin({state, call, refresh, wait = () => new Promise(done => setTimeout(done, 2000))}) {
  if (offering) return
  offering = true
  try {
    let row
    // Right after a first pairing the Mac may not have told its word yet.
    for (let turn = 0; turn < 15; turn++) {
      try {
        await refresh()
      } catch {
        /* The next turn asks again. */
      }
      row = state()?.pool?.machines?.find(one => one.coordinator)
      if (row?.luma?.login) break
      await wait()
    }
    if (!row?.luma?.loginAsk || state().account?.role !== 'owner') return
    const set = on => call('login.set', {machine: row.id, on})
    const yes = await /** @type {any} */ (window).LumaModal.confirm({
      title: 'Open Luma when you log in to this Mac?',
      intro: 'Your other devices and people need it running.',
      action: 'Turn on',
      cancel: 'Not now',
      run: () => set(true)
    })
    if (!yes) await set(false)
    await refresh()
  } catch {
    /* The switch on the Mac's page stays. */
  } finally {
    offering = false
  }
}
