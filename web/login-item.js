// @ts-check
// "Open Luma at login": the switch on the page of one of the owner's Macs, and the one question after a first
// pairing or invitation.
import {flip} from './people.js'

const HELPER = 'The login helper opens Luma.'
const LABEL = 'Open Luma at login'
const ALLOW = 'Allow Luma in Login Items. This turns on by itself.'

// The Mac where the question's "Turn on" met macOS's refusal: its page says so as if its switch had been pressed.
let turned

// Whether the page is the own app of the Mac that this machine stands for.
function thisMac(id, local) {
  const at = globalThis.location
  return (
    !!local && id === 'mac' && ['127.0.0.1', 'localhost'].includes(at?.hostname) && !at.pathname.startsWith('/linked')
  )
}

/**
 * @typedef {{call: (entry: string, input: object) => Promise<any>, refresh: () => unknown,
 *   local?: boolean, desktop?: (id: string) => (() => unknown) | undefined}} Doors
 * local: the page is the Mac's own app. desktop: how to open that machine's screen from here, where it can be.
 */

/**
 * The part stays while the page does; `show` hands it each word the Mac tells.
 * @param {any} document @param {any} device @param {Doors} doors
 * @returns {any}
 */
export function loginPart(document, device, {call, refresh, local, desktop}) {
  const make = (tag, className, text = '') => Object.assign(document.createElement(tag), {className, textContent: text})
  const node = make('div', 'machine-login')
  let word, wanted, timer
  let said = []

  // macOS opens its settings for a press on that Mac alone, so the press goes to the app and not to the hub.
  const native = () =>
    thisMac(device.id, local) ? /** @type {any} */ (globalThis).webkit?.messageHandlers?.lumaLogin : undefined
  const toggle = flip(document, LABEL, false, on => {
    // One press at a time: another one while waiting changes nothing.
    if (wanted !== undefined) return toggle.set(wanted)
    if (word === 'approve') {
      toggle.set(false)
      return allow()
    }
    wanted = on
    node.classList.add('waiting')
    toggle.node.setAttribute('aria-busy', 'true')
    timer = setTimeout(settle, 15_000)
    void call('login.set', {machine: device.id, on}).then(() => refresh(), settle)
  })

  function draw() {
    const helper = word === 'helper'
    const parts = [helper ? make('strong', 'machine-login-name', LABEL) : toggle.row]
    if (helper) parts.push(make('p', 'people-note', HELPER))
    node.replaceChildren(...parts, ...said)
  }

  // macOS holds it back until the person allows Luma on that Mac.
  function allow() {
    const app = native()
    if (app) {
      app.postMessage('settings')
      said = [make('p', 'people-note', ALLOW)]
    } else {
      said = [make('p', 'people-note', `macOS is blocking this. Allow Luma on ${device.name} first.`)]
      const screen = desktop?.(device.id)
      if (screen) {
        const open = make('button', 'btn', 'Open in Desktops')
        open.type = 'button'
        open.onclick = () => void screen()
        said.push(open)
      }
    }
    draw()
  }

  function settle() {
    clearTimeout(timer)
    wanted = undefined
    node.classList.remove('waiting')
    toggle.node.setAttribute('aria-busy', 'false')
    toggle.set(word === 'on')
  }

  node.show = next => {
    if (next === word) return
    const pressed = wanted || turned === device.id
    turned = undefined
    word = next
    settle()
    said = []
    if (word === 'approve' && pressed) allow()
    else draw()
  }
  // The page was left and is here again: what was said about a press is over.
  node.reset = () => {
    if (!said.length) return
    said = []
    draw()
  }
  return node
}

let offering = false

/**
 * Asks once whether Luma should open at login. The coordinator says whether it was ever answered.
 * @param {Doors & {state: () => any, page?: (id: string) => unknown, wait?: () => Promise<unknown>}} given
 */
export async function offerLogin({
  state,
  call,
  refresh,
  local,
  page,
  wait = () => new Promise(done => setTimeout(done, 2000))
}) {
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
    const name = thisMac(row.id, local) ? 'this Mac' : state().devices?.find(one => one.id === row.id)?.name
    const yes = await /** @type {any} */ (window).LumaModal.confirm({
      title: `Open Luma when you log in to ${name || 'your Mac'}?`,
      intro: 'Your other devices and people need it running.',
      action: 'Turn on',
      cancel: 'Not now',
      run: () => set(true)
    })
    if (!yes) await set(false)
    await refresh()
    // The Mac takes a moment to say what came of it.
    for (let turn = 0; yes && turn < 8; turn++) {
      const word = state()?.pool?.machines?.find(one => one.id === row.id)?.luma?.login
      if (word === 'on') break
      if (word === 'approve') {
        turned = row.id
        page?.(row.id)
        break
      }
      await wait()
      await refresh()
    }
  } catch {
    /* The switch on the Mac's page stays. */
  } finally {
    offering = false
  }
}
