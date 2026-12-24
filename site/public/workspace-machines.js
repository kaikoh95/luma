// @ts-check
// What the portal's page does for work on a machine: the block of a live session, the pages of the browser that
// Luma runs, the pace of the held reads over the relay, and what a tmux row is told (Contracts 5.1, 5.2 and 5.20,
// plans 03 and 04). Nothing here draws: the shared files of web/ do.

// RELAY BUDGET (Contract 5.1): a pairing has 150 requests a minute for all that its page sends. The two reads of a
// session answer as often as a task changes, so each held one starts no sooner than its gap after the one before. That
// leaves 30 and 60 a minute for them, and the rest for the page.
const GAPS = {'browser.sessions': 2000, 'browser.frame': 1000}

export function paced(send, {clock, gaps = GAPS}) {
  const next = new Map()
  return async (entry, input, options = {}) => {
    const gap = gaps[entry]
    if (gap && input?.wait) {
      const now = clock.now()
      const at = Math.max(now, next.get(entry) ?? 0)
      next.set(entry, at + gap)
      if (at > now) await clock.sleep(at - now, options.signal)
      if (options.signal?.aborted) throw options.signal.reason
    }
    return send(entry, input, options)
  }
}

const WORDS = {
  unsupported: 'Luma’s browser is not running on this computer.',
  machine_offline: 'This computer is offline.'
}
// A code is no sentence. Without one the dialog says its own.
const inWords = error => Error(WORDS[error?.code] ?? '')

// The three functions that the browsers dialog gets (Contract 5.20, browser.open, browser.tabs and browser.close).
// shell() gives the SHELL where the class browser stands at v1 for this page, else null.
export function pageDoors(shell) {
  const call = async (entry, input, options) => {
    const client = shell()?.engine
    if (!client) throw Error(WORDS.unsupported)
    try {
      return await client.call(entry, input, options)
    } catch (error) {
      throw inWords(error)
    }
  }
  return {
    // One try: a second one would open a second tab.
    openPage: address => call('browser.open', {address}, {once: true}),
    openPages: async () =>
      (await call('browser.tabs', {})).tabs.map(({tab, origin, working}) => ({tab, origin, working})),
    closePage: async tab => ({closed: (await call('browser.close', {tab})).closed})
  }
}

// 'Open a page for Luma' stands in the dialog only where this page has its door: a member's page has none.
export function showOpenPage(section, part, on) {
  if (!part) return
  if (!on) part.remove()
  else if (part.parentNode !== section) section.prepend(part)
}

// The block of a live session (Contract 5.20, ON THE PAGE), added once to a shell and only at v1. Its file is asked
// for when the first block is drawn.
const added = new WeakSet()
export function sessionBlocks(engine, {load = () => import('/run-preview.js')} = {}) {
  if (!engine.on('browser') || added.has(engine.shell)) return
  added.add(engine.shell)
  engine.shell.blocks.add('session', (host, item, shell) => {
    let /** @type {(() => void) | null} */ dispose = null,
      gone = false
    load().then(({drawSession}) => {
      if (!gone) dispose = drawSession(host, item, shell)
    }, console.error)
    return () => {
      gone = true
      dispose?.()
    }
  })
}

// A run that waits for a connection to this machine (Contract 3D: held with person_step). One read, at the press.
// device is the ID of the card. The page knows the coordinator as mac, and a session by the engine's machine ID.
export async function waitsOn(shell, device) {
  const client = shell()?.engine
  if (!client) return false
  const machine = device === 'mac' ? shell().state().engine.machine : device
  try {
    const {sessions} = await client.call('browser.sessions', {run: null, after: null, wait: 0}, {once: true})
    return sessions.some(
      view =>
        view.kind === 'screen' &&
        view.state === 'held' &&
        view.reason === 'person_step' &&
        view.target.machine === machine
    )
  } catch {
    return false
  }
}

// What a tmux row is told, in the words that accessOf of web/session-view.js takes (plan 03, One reading).
// live: the terminal this page may use now. session: the screen session of this page to that machine, if one is on.
// had: this view began with a terminal.
export function terminalAccess({browserOnline, device, live, session, had}) {
  return {
    online: browserOnline && device?.online === true,
    grant: live
      ? 'control'
      : session?.terminalV1
        ? session.terminalInline
          ? 'control'
          : 'view'
        : had
          ? 'expired'
          : 'none'
  }
}
