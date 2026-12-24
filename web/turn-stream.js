// A turn that runs, as the page holds it: a pure reducer over the events of its run (Contract 5.14, 2; Contract C,
// EVENTS) and the one held read that feeds it. It draws nothing and sends nothing: it reads with inspect,
// chats.page, chats.list and chats.text alone, so no loss can start or answer anything.

// each: the gap between two reads for each page of the scope that holds one, so that all of them together stay at
// 100 a minute. alone: the gap where the pages cannot be counted.
export const PACES = {app: {each: 0, alone: 0}, portal: {each: 600, alone: 1500}}
const HELD_SECONDS = 25,
  NO_ANSWER_MS = 35000,
  SLOW_DOWN_MS = 15000,
  LIST_MS = 15000
const OFFLINE_AFTER_MS = 60000,
  OFFLINE_TRY_MS = 15000,
  FIRST_WAIT_MS = 500,
  MOST_WAIT_MS = 12000
const TEXT_STEP = 64000
const COUNTS = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning']

const running = turn => turn.state === 'running' || turn.state === 'waiting' || turn.paused === true

// A page carries the start of a long answer: a text that is shorter than the answer is not the whole of it.
const short = (turn, text) => turn?.answer?.length > text.length

export function open(turn = null) {
  const text = turn?.answer?.text ?? ''
  return {turn, seq: 0, text, final: Boolean(turn?.answer), link: 'live', code: null, gap: short(turn, text)}
}

// A TURN of chats.page: what the coordinator says wins over what was added up.
function settled(live, turn) {
  const {answer} = turn
  let {text, final, gap} = live
  if (answer) {
    // What was added up stands where it is more of that answer than the page carries.
    const more = text.length > answer.text.length && text.length <= answer.length && text.startsWith(answer.text)
    if (!more) text = answer.text
    final = true
    gap = short(turn, text)
  } else if (!running(turn)) [text, final, gap] = ['', false, false]
  return {...live, turn, text, final, gap}
}

function added(activity, usage, seq) {
  const total = {...activity?.total}
  for (const name of COUNTS)
    if (typeof usage?.[name] === 'number')
      total[name] = (typeof total[name] === 'number' ? total[name] : 0) + usage[name]
  return {calls: [], ...activity, revision: seq, partial: true, total}
}

// The events of one read, or a TURN. An event at or below seq was taken already.
export function apply(live, input) {
  if (!Array.isArray(input)) return settled(live, input)
  // What the TURN of a page already counts: a replay changes only the text up to there.
  const known = live.turn?.activity?.revision ?? 0
  let {turn, seq, text, final, gap} = live
  for (const {value: event, partial, omitted} of input) {
    if (event.seq <= seq) continue
    seq = event.seq
    const {type, value} = event
    // A delta or a result that arrives cut does not hold its whole text: the text so far stands, with a gap.
    // Nothing is added behind a gap. A turn that holds its answer has all of its text.
    // A cut result says how much it lost: the text that was added up may be the whole one.
    if (
      partial &&
      type === 'result' &&
      typeof value?.text === 'string' &&
      text.length === value.text.length + omitted &&
      text.startsWith(value.text)
    ) {
      final = true
      gap = false
    }
    // A result that arrives cut has ended the answer all the same.
    else if (partial && (type === 'delta' || type === 'result')) {
      if (!turn?.answer) {
        gap = true
        final ||= type === 'result'
      }
    } else if (type === 'delta' && typeof value === 'string' && !gap && !turn?.answer) text += value
    else if (type === 'result' && typeof value?.text === 'string') {
      text = value.text
      final = true
      gap = false
    }
    if (!turn || !value || seq <= known) continue
    if (type === 'accepted' && !turn.operation) turn = {...turn, operation: value.operation}
    if (type === 'state' && value.of === 'run') turn = {...turn, state: value.to, reason: value.reason}
    // The first step of that index is the turn's own: those of a command that it opened stand behind it.
    if (type === 'state' && typeof value.of === 'number') {
      const at = turn.steps.findIndex(one => one.index === value.of)
      if (at >= 0)
        turn = {
          ...turn,
          steps: turn.steps.map((one, i) => (i === at ? {...one, state: value.to, reason: value.reason} : one))
        }
    }
    if (type === 'progress' && typeof value.text === 'string') turn = {...turn, doing: value.text}
    if (type === 'handoff' && !turn.cards.includes(value.handoff))
      turn = {...turn, cards: [...turn.cards, value.handoff]}
    if (type === 'usage') turn = {...turn, activity: added(turn.activity, value, seq)}
  }
  return {...live, turn, seq, text, final, gap}
}

// readers() of createReader for a browser: a page that reads holds a Web Lock of its own name, and the names that
// are held are the pages that read. null without Web Locks.
export function pageReaders(scope, {locks = globalThis.navigator?.locks, uuid = () => crypto.randomUUID()} = {}) {
  const prefix = `luma-chat-read:${scope}:`
  const name = prefix + uuid()
  let lock = null
  async function readers() {
    if (!locks) return null
    if (!lock) {
      const mine = (lock = {})
      mine.granted = new Promise(granted => {
        locks
          .request(
            name,
            () =>
              new Promise(done => {
                mine.done = done
                granted()
                if (mine.released) done()
              })
          )
          .catch(granted)
      })
    }
    try {
      await lock.granted
      return (await locks.query()).held.filter(one => one.name.startsWith(prefix)).length
    } catch {
      return null
    }
  }
  readers.release = () => {
    if (!lock) return
    lock.released = true
    lock.done?.()
    lock = null
  }
  return readers
}

const pageClock = {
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

// The promise, or the reason of the signal if that comes first.
function unless(signal, promise) {
  return new Promise((resolve, reject) => {
    const end = () => reject(signal.reason)
    if (signal.aborted) end()
    signal.addEventListener('abort', end, {once: true})
    Promise.resolve(promise)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', end))
  })
}

// A controller that also ends with the signal it stands on.
function under(signal) {
  const control = new AbortController()
  const end = () => control.abort(signal.reason)
  if (signal.aborted) end()
  signal.addEventListener('abort', end, {once: true})
  control.signal.addEventListener('abort', () => signal.removeEventListener('abort', end), {once: true})
  return control
}

const gone = error => error?.status === 404 || error?.code === 'not_found'
const denied = error => error?.status === 401 || error?.status === 403

export function createReader({
  client,
  history,
  clock = pageClock,
  hidden = () => globalThis.document?.hidden === true,
  paces = PACES.portal,
  readers = async () => null
}) {
  // One watch holds the read: the one that was asked for last. The others that still run are parked.
  let held = null,
    polling = null,
    closed = false
  const parked = new Map()
  // Turns that have ended and whose text is still being read. They hold no read of a run.
  const alone = new Map()

  function set(watch, patch) {
    if (Object.keys(patch).every(key => watch.live[key] === patch[key])) return
    watch.live = {...watch.live, ...patch}
    watch.on(watch.live)
  }
  function put(watch, live) {
    const before = watch.live
    if (Object.keys(live).every(key => before[key] === live[key])) return
    watch.live = live
    watch.on(live)
  }

  // Only the watch that holds the read holds the lock.
  function rest(watch) {
    watch.session?.abort()
    watch.session = null
    watch.alarm?.abort()
    if (held === watch) readers.release?.()
  }
  function done(watch) {
    rest(watch)
    if (held === watch) held = null
    parked.delete(watch.id)
    alone.delete(watch.id)
  }
  function end(watch, code) {
    set(watch, {link: 'ended', code})
    done(watch)
  }

  // Offline is 60 s without an answer, however the reads in that time ended.
  function alarm(watch) {
    watch.alarm?.abort()
    // A parked watch holds no read that could be without an answer.
    if (held !== watch && !alone.has(watch.id)) return
    const control = (watch.alarm = new AbortController())
    clock.sleep(OFFLINE_AFTER_MS, control.signal).then(() => {
      if (!control.signal.aborted) set(watch, {link: 'offline', code: watch.live.code ?? 'unreachable'})
    })
  }

  function start(watch) {
    if (closed || held !== watch || hidden()) return
    watch.session?.abort()
    watch.session = new AbortController()
    alarm(watch)
    loop(watch, watch.session.signal)
  }

  async function loop(watch, signal) {
    const count = () => Promise.resolve(readers()).catch(() => null)
    while (!signal.aborted) {
      // Asked before the read too, so that this page is counted while it holds one.
      await count()
      if (signal.aborted) return
      const least = await step(watch, signal)
      if (least === null || signal.aborted) return
      const pages = await count()
      if (signal.aborted) return
      const pace = pages === null ? paces.alone : paces.each * Math.max(1, pages)
      await clock.sleep(Math.max(least, pace), signal)
    }
  }

  // Each of these answers the least wait before the next read, or null where there is none.
  function slow(watch, code) {
    alarm(watch)
    watch.failures = 0
    if (watch.live.link === 'offline') return OFFLINE_TRY_MS
    set(watch, {link: 'behind', code})
    return SLOW_DOWN_MS
  }
  function lost(watch, code) {
    watch.failures++
    if (watch.live.link === 'offline') {
      set(watch, {code})
      return OFFLINE_TRY_MS
    }
    set(watch, {link: watch.failures > 1 ? 'reconnecting' : 'behind', code})
    return Math.min(MOST_WAIT_MS, FIRST_WAIT_MS * 2 ** (watch.failures - 1))
  }
  function failed(watch, error) {
    if (error?.status === 429) return slow(watch, error.code ?? 'limit_reached')
    if (denied(error) || (error?.status >= 400 && error.status < 500 && !gone(error))) {
      end(watch, error.code ?? 'denied')
      return null
    }
    return lost(watch, error?.code ?? 'unreachable')
  }

  // One read. Without an answer after 35 s it is lost, and its signal ends it.
  async function within(signal, read) {
    const control = under(signal)
    clock
      .sleep(NO_ANSWER_MS, control.signal)
      .then(() => control.abort(Object.assign(new Error('unreachable'), {code: 'unreachable'})))
    try {
      return await unless(control.signal, read(control.signal))
    } finally {
      control.abort()
    }
  }

  async function turnOf(watch, signal) {
    const page = await within(signal, signal => history.page({chat: watch.chat, around: watch.id, limit: 1}, signal))
    return page.turns.find(turn => turn.id === watch.id) ?? null
  }
  // The turn as chats.page has it, or undefined with the wait in watch.wait where it could not be had.
  async function reload(watch, signal) {
    try {
      const turn = await turnOf(watch, signal)
      if (turn) return turn
      end(watch, 'not_found')
      watch.wait = null
    } catch (error) {
      if (signal.aborted || gone(error)) {
        if (!signal.aborted) end(watch, 'not_found')
        watch.wait = null
      } else watch.wait = failed(watch, error)
    }
  }
  // The rest of an answer that has ended, from where the whole text stops. The text is set once it is whole.
  // null where it was read or the watch has ended, else the least wait before the next try. Nothing is given to on
  // once here() is false.
  async function readText(watch, signal, here = () => true) {
    const {answer} = watch.live.turn
    let {text} = watch.live
    try {
      while (text.length < answer.length) {
        const to = Math.min(answer.length, text.length + TEXT_STEP)
        const piece = await within(signal, signal => history.text({id: answer.id, from: text.length, to}, signal))
        if (!here()) return null
        if (!piece.text) throw new Error('unreachable')
        text += piece.text
      }
    } catch (error) {
      if (signal.aborted || !here()) return null
      if (!gone(error)) return failed(watch, error)
      end(watch, 'not_found')
      return null
    }
    watch.failures = 0
    alarm(watch)
    put(watch, {...watch.live, text, final: true, gap: false, link: 'live', code: null})
    return null
  }
  const partly = watch => watch.live.gap && short(watch.live.turn, watch.live.text)

  async function readAlone(watch) {
    const control = (watch.session = new AbortController())
    alarm(watch)
    for (;;) {
      const least = await readText(watch, control.signal)
      if (control.signal.aborted) return
      if (least === null) return done(watch)
      await clock.sleep(least, control.signal)
    }
  }

  // The cursor is not known: chats.page once, then on from the start of the run.
  async function unknown(watch, signal) {
    if (watch.unknown) {
      end(watch, 'not_found')
      return null
    }
    const turn = await reload(watch, signal)
    if (!turn) return watch.wait
    watch.unknown = true
    watch.stale = false
    watch.cursor = 'start'
    // With an answer on the page, a longer start of it that was added up stays. Without one the replay adds anew,
    // and the text of a turn that runs stands until the first answer of the replay has come.
    watch.replay = !turn.answer && running(turn)
    const shown = watch.replay ? {text: watch.live.text} : {}
    put(watch, {
      ...(turn.answer ? {...apply(watch.live, turn), seq: 0} : {...open(turn), ...shown}),
      link: 'live',
      code: null
    })
    if (running(turn) || partly(watch)) return 0
    done(watch)
    return null
  }

  // The run is over: chats.page says how it ended and what the events do not carry. A final text stands meanwhile.
  async function finish(watch, signal) {
    if (!watch.live.final) set(watch, {gap: true})
    // Until the TURN has come it alone is asked, so that its failures add up as those of every read do.
    watch.over = true
    const turn = await reload(watch, signal)
    if (!turn) return watch.wait
    watch.over = false
    watch.failures = 0
    alarm(watch)
    // An answer came, so the link is live again.
    put(watch, {...apply(watch.live, turn), link: 'live', code: null})
    if (partly(watch)) return 0
    done(watch)
    return null
  }

  async function step(watch, signal) {
    if (partly(watch)) {
      const least = await readText(watch, signal)
      if (least !== null) return least
      if (signal.aborted) return null
      if (running(watch.live.turn)) return 0
      done(watch)
      return null
    }
    if (watch.over) return finish(watch, signal)
    // An event named a step that the TURN does not hold: the TURN is read in the place of a held read.
    if (watch.stale) {
      const turn = await reload(watch, signal)
      if (!turn) return watch.wait
      if (signal.aborted) return null
      watch.stale = false
      watch.failures = 0
      alarm(watch)
      put(watch, {...apply(watch.live, turn), link: 'live', code: null})
      return 0
    }
    let result
    try {
      const input = {operation: watch.operation, cursor: watch.cursor, wait: HELD_SECONDS}
      result = await within(signal, signal => client.call('inspect', input, {signal, once: true}))
    } catch (error) {
      if (signal.aborted) return null
      return gone(error) ? unknown(watch, signal) : failed(watch, error)
    }
    if (signal.aborted) return null

    // A refusal has no cursor: the read itself was not taken.
    const {problem, state} = result
    if (problem && !result.ids?.cursor) {
      if (problem === 'not_found') return unknown(watch, signal)
      if (problem === 'limit_reached') return slow(watch, problem)
      // busy is a fault of Luma, such as a journal that closes: the same read goes again.
      if (state === 'unavailable' || problem === 'busy') return lost(watch, problem)
      end(watch, problem)
      return null
    }
    alarm(watch)
    watch.failures = 0
    watch.unknown = false
    watch.cursor = result.ids.cursor ?? watch.cursor
    const events = result.data.filter(item => item.kind === 'event')
    const whole = !watch.live.gap
    const before = watch.live.turn
    const known = before.activity?.revision ?? 0
    if (
      events.some(
        ({value: {seq, step}}) =>
          seq > known && typeof step === 'number' && !before.steps.some(one => one.index === step)
      )
    )
      watch.stale = true
    // The first answer of a replay: the text is what the replay gives, from its start.
    const from = watch.replay ? {...watch.live, text: '', final: false, gap: false} : watch.live
    watch.replay = false
    put(watch, {...apply(from, events), link: 'live', code: null})
    // Something arrived cut: the text is read anew.
    if (whole && watch.live.gap) {
      const turn = await reload(watch, signal)
      if (!turn) return watch.wait
      watch.stale = false
      put(watch, apply(watch.live, turn))
      if (partly(watch)) return 0
    }
    // A page of events has a limit, so a run that is over is read until a read brings nothing new.
    const paused = state === 'blocked' && !problem
    if (state !== 'running' && state !== 'waiting' && !paused && !events.length) return finish(watch, signal)
    return 0
  }

  // Every other running chat is asked by chats.list, and its turn is read when it says that something changed.
  async function poll(signal) {
    while (parked.size && !signal.aborted) {
      await clock.sleep(LIST_MS, signal)
      if (signal.aborted || hidden() || !parked.size) continue
      try {
        const {items} = await within(signal, signal => history.list({filter: 'running'}, signal))
        const still = new Set(items.map(head => head.id))
        for (const watch of [...parked.values()]) {
          if (still.has(watch.chat)) continue
          const turn = await turnOf(watch, signal)
          // It may have been taken back or stopped while the page was read.
          if (!turn || parked.get(watch.id) !== watch) continue
          if (!running(turn) || turn.state !== watch.live.turn.state)
            put(watch, {...apply(watch.live, turn), link: 'live', code: null})
          // Where the text cannot be read now, the watch stays and the next turn of the poll tries again.
          const parkedStill = () => parked.get(watch.id) === watch
          if (partly(watch) && (await readText(watch, signal, parkedStill)) !== null) continue
          if (!parkedStill()) continue
          if (!running(turn)) parked.delete(watch.id)
        }
      } catch (error) {
        if (!signal.aborted && denied(error))
          for (const watch of [...parked.values()]) end(watch, error.code ?? 'denied')
      }
    }
    if (polling?.signal === signal) polling = null
  }
  function park(watch) {
    rest(watch)
    parked.set(watch.id, watch)
    if (polling) return
    polling = new AbortController()
    poll(polling.signal)
  }

  function shown() {
    if (!held) return
    if (hidden()) rest(held)
    else start(held)
  }
  const page = globalThis.document
  page?.addEventListener('visibilitychange', shown)

  return Object.freeze({
    // Watching a turn that is watched already reads at once: that is Try again.
    watch(chat, turn, on) {
      if (closed) return () => {}
      let watch = held?.id === turn.id ? held : (parked.get(turn.id) ?? alone.get(turn.id))
      if (!watch) {
        const live = open(turn),
          runs = running(turn) && turn.operation
        if (!runs && !live.gap) {
          on(live)
          return () => {}
        }
        watch = {
          id: turn.id,
          chat,
          operation: turn.operation,
          live,
          cursor: 'start',
          failures: 0,
          stale: false,
          replay: false,
          over: false,
          unknown: false,
          session: null,
          alarm: null,
          wait: null
        }
        if (!runs) alone.set(turn.id, watch)
      }
      watch.on = on
      const stop = () => {
        if (watch.on === on) done(watch)
      }
      // A turn that has ended is read beside the held read and takes nobody's place.
      if (alone.has(watch.id)) {
        on(watch.live)
        watch.session?.abort()
        readAlone(watch)
        return stop
      }
      parked.delete(watch.id)
      if (held && held !== watch) park(held)
      held = watch
      on(watch.live)
      start(watch)
      return stop
    },
    close() {
      closed = true
      if (held) done(held)
      for (const watch of [...alone.values()]) done(watch)
      parked.clear()
      polling?.abort()
      page?.removeEventListener('visibilitychange', shown)
    }
  })
}
