// @ts-check
// Nothing here draws: the shared files of web/ do.

// A pairing has 150 requests a minute for all that its page sends, so each held read of a session starts no sooner than its gap after the one before.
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

// Its file is asked for when the first block is drawn.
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

// The page knows the coordinator as mac, and a session by the engine's machine ID.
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

// live: the terminal this page may use now. session: its screen session to that machine, if one is on. had: this view began with a terminal.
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
