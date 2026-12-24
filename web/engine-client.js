// The one client of the engine's door, the same in the app and in the portal (Contract 5.2). It holds no key
// over a reload: that is the outbox of a later part, which hands its own key in as input.key.

const ENTRIES = new Set([
  'describe',
  'start',
  'inspect',
  'steer',
  'pause',
  'continue',
  'stop',
  'withdraw',
  'answer',
  'reconcile'
])
// What says that an answer was lost. Every other status is an answer, and is never tried again.
const LOST = new Set([429, 500, 502, 503, 504])
const GIVE_UP_MS = 120000,
  FIRST_WAIT_MS = 500,
  MOST_WAIT_MS = 12000,
  SLOW_DOWN_MS = 15000,
  PORTAL_GAP_MS = 600,
  HELD_SECONDS = 25

const lost = error => error?.status === undefined || LOST.has(error.status)
const failed = (code, more) => Object.assign(new Error(code), {code, ...more})
const defined = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined))

export const pageClock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise(resolve => {
      const done = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal?.addEventListener('abort', done, {once: true})
    })
}

// A controller that also ends with each of the signals it stands on. free() takes its listeners away.
function joined(...signals) {
  const control = new AbortController()
  const free = []
  for (const signal of signals) {
    if (!signal) continue
    const end = () => control.abort(signal.reason)
    if (signal.aborted) end()
    signal.addEventListener('abort', end, {once: true})
    free.push(() => signal.removeEventListener('abort', end))
  }
  return {signal: control.signal, abort: reason => control.abort(reason), free: () => free.forEach(f => f())}
}

// The promise, or the reason of the signal if that comes first: a send that ignores its signal ends too.
export function unless(signal, promise) {
  return new Promise((resolve, reject) => {
    const end = () => reject(signal.reason)
    if (signal.aborted) end()
    signal.addEventListener('abort', end, {once: true})
    Promise.resolve(promise)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', end))
  })
}

// Resolves while the page shows, else at the moment it shows again.
export function shown(signal) {
  const page = globalThis.document
  if (!page?.hidden) return Promise.resolve()
  let change
  const back = new Promise(resolve => {
    change = () => {
      if (!page.hidden) resolve()
    }
    page.addEventListener('visibilitychange', change)
  })
  return unless(signal, back).finally(() => page.removeEventListener('visibilitychange', change))
}

const BLANK = {text: '', final: false, state: null, cards: [], usage: null, seq: 0}

// One event of a run (Contract C, EVENTS) into a turn. seq is the last event taken, so a repeat changes nothing.
export function reduce(turn, event) {
  const before = {...BLANK, ...turn}
  const {seq, type, value} = event.value
  if (seq <= before.seq) return turn
  const next = {...before, seq}
  if (type === 'delta' && typeof value === 'string') next.text += value
  // A step that only read has a result without text. It neither empties the answer nor ends it.
  if (type === 'result' && typeof value?.text === 'string') Object.assign(next, {text: value.text, final: true})
  if (type === 'state' && value?.of === 'run') next.state = value.to
  if (type === 'handoff' && value && !next.cards.includes(value.handoff)) next.cards = [...next.cards, value.handoff]
  if (type === 'usage') next.usage = value
  return next
}

export function createClient({send, surface, clock = pageClock, uuid = () => crypto.randomUUID()}) {
  const closing = new AbortController()
  const open = () => {
    if (closing.signal.aborted) throw closing.signal.reason
  }
  const pause = async (ms, signal) => {
    await unless(signal, clock.sleep(ms, signal))
    if (signal.aborted) throw signal.reason
  }
  // The waits of a lost reply: each twice the one before, and none that would end past two minutes.
  function patience() {
    let since = null,
      wait = FIRST_WAIT_MS
    return {
      reset() {
        since = null
        wait = FIRST_WAIT_MS
      },
      next(error, least) {
        since ??= clock.now()
        const ms = least ?? wait
        if (clock.now() - since + ms > GIVE_UP_MS) throw failed('unreachable', {status: error.status, cause: error})
        wait = Math.min(wait * 2, MOST_WAIT_MS)
        return ms
      }
    }
  }

  // With once there is one try, and a lost answer is the caller's, with status 0 where there was none.
  async function call(entry, input, {signal, long, once} = {}) {
    open()
    const link = joined(closing.signal, signal)
    // An entry of doors may also be long as 'file', which goes on to send as it is.
    const isLong = ENTRIES.has(entry)
      ? entry === 'start' && input?.action === 'luma.ask'
      : long === 'file'
        ? long
        : long === true
    const tries = patience()
    try {
      for (;;) {
        if (link.signal.aborted) throw link.signal.reason
        try {
          const answer = await unless(link.signal, send(entry, input, {signal: link.signal, long: isLong}))
          return ENTRIES.has(entry) ? answer.result : answer.value
        } catch (error) {
          if (link.signal.aborted) throw link.signal.reason
          if (!lost(error)) throw error
          if (once) {
            error.status ??= 0
            throw error
          }
          await pause(tries.next(error), link.signal)
        }
      }
    } finally {
      link.free()
    }
  }

  function ask({action, input = {}, chat, wait, review}) {
    const {key: given, ...rest} = structuredClone(input)
    const key = given ?? uuid()
    const body = defined({action, input: chat ? {...rest, chat} : rest, key, wait, review})
    const again = () => {
      const result = call('start', body)
      // A caller that keeps only the key must not leave an unhandled rejection behind.
      result.catch(() => {})
      return result
    }
    return {key, result: again(), again}
  }

  const answer = (card, decision, {choice, text, shown} = {}) =>
    call('answer', defined({handoff: card.handoff, digest: card.digest, decision, choice, text, shown}))

  // One held read at a time, from the cursor of the last one that was taken.
  async function follow(operation, {cursor = 'start', on, signal} = {}) {
    open()
    const link = joined(closing.signal, signal)
    const tries = patience()
    let last = 0
    try {
      for (;;) {
        await shown(link.signal)
        if (link.signal.aborted) throw link.signal.reason
        const read = joined(link.signal)
        const page = globalThis.document
        const hide = () => {
          if (page.hidden) read.abort()
        }
        page?.addEventListener('visibilitychange', hide)
        let result
        try {
          const input = {operation, cursor, wait: HELD_SECONDS}
          result = (await unless(read.signal, send('inspect', input, {signal: read.signal, long: false}))).result
        } catch (error) {
          if (link.signal.aborted) throw link.signal.reason
          if (read.signal.aborted) continue
          if (!lost(error)) throw error
          await pause(tries.next(error, error.status === 429 ? SLOW_DOWN_MS : undefined), link.signal)
          continue
        } finally {
          page?.removeEventListener('visibilitychange', hide)
          read.free()
        }
        tries.reset()
        const events = []
        for (const item of result.data.filter(i => i.kind === 'event').sort((a, b) => a.value.seq - b.value.seq)) {
          if (item.value.seq <= last) continue
          last = item.value.seq
          events.push(item)
        }
        if (events.length) on?.(events)
        cursor = result.ids.cursor ?? cursor
        if (result.state === 'waiting') return result
        // A page of events has a limit, so a final run is read until a read brings nothing new. It is not held.
        const paused = result.state === 'blocked' && !result.problem
        if (result.state !== 'running' && !paused && !events.length) return result
        await pause(surface === 'portal' ? PORTAL_GAP_MS : 0, link.signal)
      }
    } finally {
      link.free()
    }
  }

  return Object.freeze({
    surface,
    ask,
    call,
    follow,
    answer,
    close() {
      closing.abort(failed('closed'))
    }
  })
}
