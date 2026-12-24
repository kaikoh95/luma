// Contract 5.20: the live sessions of this machine. A session is the thing that one running operation works on.
// It lives in memory, only while the operation runs, and nothing of it is written anywhere. This file imports
// nothing: the clock, the ids and everything that touches a target are handed in.
//
// THE HOOKS, as the one who begins a session gives them. A hook that is null takes its control away.
//   takeover(by)          raises the generation of the lease. {ok:false, code} or a throw: nothing is taken
//   handback(by)          looks at the target afresh -> {ok:true} | {ok:false, code}
//   frame()               -> Promise<{data, width, height} | null>, as tabs.frame
//   input({seq, input})   -> Promise<{ok, applied, code}>, as tabs.touch. The provider adds its own target
//   private(by)           hides the target. {ok:false, code} or a throw keeps it hidden all the same
//   allowed(by)           -> null | code, synchronous
// end('expired') is how the work says that its deadline passed in a hold. Every other outcome shows no reason.

const kinds = ['tab', 'beam', 'app', 'screen', 'program']
const reasons = [
  'control_changed',
  'page_changed',
  'check_failed',
  'person_step',
  'private_step',
  'other_session',
  'lost'
]
// A step that only a person can take counts as made when the person says Continue.
const byPerson = ['person_step', 'private_step']
const listed = {
  working: ['watch', 'take_over', 'stop'],
  held: ['continue', 'take_over', 'watch', 'stop'],
  yours: ['hand_back', 'private', 'watch', 'stop'],
  ended: []
}
const needs = {take_over: 'takeover', continue: 'handback', hand_back: 'handback', private: 'private', watch: 'frame'}
// What a missing grant takes away. Handing back and stopping give the person nothing to see.
const seeing = ['watch', 'take_over', 'private']
const forms = {click: ['x', 'y'], type: ['text'], key: ['key'], scroll: ['x', 'y', 'dy']}

const endedForMs = 60_000
const frameEveryMs = 500
const frameKeptMs = 5_000
const mostWaitMs = 25_000
const mostData = 144_000

const no = code => ({ok: false, code})
const codeOf = (value, fallback) =>
  typeof value === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(value) ? value : fallback
const whole = value => Number.isSafeInteger(value) && value >= 0
const part = value => typeof value === 'number' && value >= 0 && value <= 1

function validInput(input) {
  if (!input || typeof input !== 'object' || !Object.hasOwn(forms, input.op)) return false
  const fields = forms[input.op]
  if (Object.keys(input).length !== fields.length + 1 || !fields.every(name => Object.hasOwn(input, name))) return false
  if (input.op === 'type')
    return typeof input.text === 'string' && input.text.length <= 2000 && input.text.isWellFormed()
  if (input.op === 'key') return typeof input.key === 'string' && input.key.length > 0 && input.key.length <= 32
  return part(input.x) && part(input.y) && (input.op === 'click' || Number.isFinite(input.dy))
}

export function createSessions({clock, newId}) {
  const all = new Map(),
    watchers = new Set()
  let version = 0,
    closed = false

  // Resolves at the next wake of the set, after ms, or by the signal, whichever comes first.
  function woken(set, ms, signal) {
    return new Promise(resolve => {
      if (signal?.aborted || (ms !== null && ms <= 0)) return resolve()
      const timer = new AbortController()
      const done = () => {
        set.delete(done)
        signal?.removeEventListener('abort', done)
        timer.abort()
        resolve()
      }
      set.add(done)
      signal?.addEventListener('abort', done, {once: true})
      if (ms !== null)
        clock.sleep(ms, timer.signal).then(
          () => {
            if (!timer.signal.aborted) done()
          },
          () => {}
        )
    })
  }

  function wake(session) {
    version++
    for (const done of [...watchers, ...(session?.waiters ?? [])]) done()
  }

  function drop(session) {
    session.dropper?.abort()
    session.dropper = session.picture = null
  }

  // A change of state, target or picture size. A picture and an input of before are of no use after it.
  function changed(session) {
    session.revision++
    drop(session)
    wake(session)
  }

  function turnOf({state, taking}) {
    if (state === 'ended') return 'ended'
    // While the lease is being taken the worker must not take it back.
    if (state === 'yours' || taking) return 'person'
    return state === 'held' ? 'held' : 'agent'
  }

  function finish(session, outcome) {
    if (session.state === 'ended') return
    session.state = 'ended'
    session.reason = outcome === 'expired' ? 'expired' : null
    session.endedAt = session.seenAt = clock.now()
    session.over.abort()
    changed(session)
  }

  function prune() {
    for (const [id, session] of all)
      if (session.state === 'ended' && clock.now() - session.endedAt >= endedForMs) all.delete(id)
  }

  function owned(id, by) {
    prune()
    const session = all.get(id)
    return session && session.account === by?.account ? session : null
  }

  function blockedFor(session, by) {
    if (!session.hooks.allowed) return null
    try {
      const code = session.hooks.allowed(by)
      return code === null ? null : codeOf(code, 'target_not_granted')
    } catch {
      return 'target_not_granted'
    }
  }

  // An app has no picture and no input, and a program has a Stop alone.
  const pictured = session => session.kind !== 'app' && session.kind !== 'program'

  function controlsOf(session, blocked) {
    if (session.kind === 'program') return session.state === 'ended' ? [] : ['stop']
    return listed[session.state].filter(word => {
      if (needs[word] && !session.hooks[needs[word]]) return false
      if (blocked && seeing.includes(word)) return false
      return word !== 'watch' || (pictured(session) && !session.private)
    })
  }

  function viewOf(session, by) {
    const blocked = blockedFor(session, by),
      {state} = session
    const unseen = session.private || state === 'ended'
    return {
      id: session.id,
      operation: session.operation,
      run: session.run,
      step: session.step,
      kind: session.kind,
      target: {...session.target, place: unseen ? null : session.target.place},
      asks: session.asks,
      state,
      reason: session.reason,
      at: {...session.at},
      say: session.say,
      private: session.private,
      blocked,
      controls: controlsOf(session, blocked),
      frames: !unseen && !blocked && pictured(session) && !!session.hooks.frame,
      revision: session.revision,
      seenAt: session.seenAt
    }
  }

  // What the one who does the work holds. After an end every call does nothing.
  function handle(session) {
    const live = () => session.state !== 'ended'
    const heard = () => {
      session.seenAt = clock.now()
    }
    return Object.freeze({
      id: session.id,
      at(index, label = null) {
        if (!live()) return
        heard()
        if (session.at.index === index && session.at.label === label) return
        session.at = {...session.at, index, label}
        wake(session)
      },
      place(origin) {
        if (!live()) return
        heard()
        if (session.target.place === origin) return
        session.target.place = origin
        changed(session)
      },
      say(text) {
        if (!live()) return
        heard()
        if (session.say === text) return
        session.say = text
        wake(session)
      },
      hold(reason) {
        if (!reasons.includes(reason)) throw Error('invalid_input')
        // The person who has the target keeps it.
        if (!live() || session.state === 'yours') return
        heard()
        if (session.state === 'held' && session.reason === reason) return
        session.state = 'held'
        session.reason = reason
        session.stepMade = false
        if (reason === 'private_step') session.private = true
        changed(session)
      },
      turn: () => turnOf(session),
      async wait({signal, until = null} = {}) {
        for (;;) {
          const turn = turnOf(session)
          if (turn === 'agent' || turn === 'ended' || signal?.aborted) return turn
          const left = until === null ? null : until - clock.now()
          if (left !== null && left <= 0) return turn
          await woken(session.waiters, left, signal)
        }
      },
      done() {
        const made = session.stepMade
        session.stepMade = false
        return made
      },
      end(outcome) {
        finish(session, outcome)
      }
    })
  }

  function begin(what) {
    prune()
    const {operation, run, step, account, workspace, kind, target, count, asks, hooks} = what
    if (!kinds.includes(kind)) throw Error('invalid_input')
    const session = {
      id: newId('session_'),
      operation,
      run,
      step,
      account,
      workspace,
      kind,
      target: {
        machine: target.machine,
        title: target.title,
        place: target.place ?? null,
        profile: target.profile ?? null,
        tab: target.tab ?? null
      },
      asks: !!asks,
      hooks: {...hooks},
      state: 'working',
      reason: null,
      at: {index: 0, count, label: null},
      say: null,
      private: false,
      revision: 1,
      seenAt: clock.now(),
      endedAt: null,
      taking: false,
      resumed: false,
      stepMade: false,
      waiters: new Set(),
      over: new AbortController(),
      tail: Promise.resolve(),
      picture: null,
      dropper: null,
      making: null,
      shotAt: -Infinity,
      frameSeq: 0,
      size: null
    }
    all.set(session.id, session)
    if (closed) finish(session)
    else wake(session)
    return handle(session)
  }

  // Control and input of one session go one at a time.
  function inTurn(session, act) {
    const result = session.tail.then(act)
    session.tail = result.catch(() => {})
    return result
  }

  // A hook says no by its answer or by throwing. What it threw is dropped: it may name what was typed.
  async function ask(hook, value, fallback) {
    try {
      const answer = await hook(value)
      return answer?.ok === false ? no(codeOf(answer.code, fallback)) : {ok: true, answer}
    } catch {
      return no(fallback)
    }
  }

  async function control(id, {revision, op} = {}, by) {
    const session = owned(id, by)
    if (!session) return no('not_found')
    return inTurn(session, async () => {
      const done = () => ({ok: true, view: viewOf(session, by)})
      // A repeat whose reply was lost: it is done already, whatever revision it names.
      if (op === 'take_over' && session.state === 'yours') return done()
      if ((op === 'hand_back' || op === 'continue') && session.state === 'working' && session.resumed) return done()
      // Watch is the page's own and Stop is the entry stop on the run.
      if (op === 'watch' || op === 'stop' || !controlsOf(session, blockedFor(session, by)).includes(op))
        return no('unsupported')

      if (op === 'take_over') {
        session.taking = true
        const taken = await ask(session.hooks.takeover, by, 'unsupported')
        session.taking = false
        if (session.state === 'ended') return no('unsupported')
        if (!taken.ok) {
          wake(session)
          return taken
        }
        session.state = 'yours'
        session.reason = null
        session.resumed = session.stepMade = false
      } else if (op === 'private') {
        if (session.private) return done()
        // Hidden before the hook is awaited, and hidden still where it fails.
        session.private = true
        changed(session)
        const hidden = await ask(session.hooks.private, by, 'unsupported')
        return hidden.ok ? done() : hidden
      } else {
        if (revision !== session.revision) return no('stale_revision')
        const looked = await ask(session.hooks.handback, by, 'unsupported')
        if (session.state === 'ended') return no('unsupported')
        if (!looked.ok) return looked
        session.stepMade = op === 'continue' && byPerson.includes(session.reason)
        session.state = 'working'
        session.reason = null
        session.private = false
        session.resumed = true
      }
      changed(session)
      return done()
    })
  }

  async function input(id, {revision, seq, input: given} = {}, by) {
    const session = owned(id, by)
    if (!session) return no('not_found')
    if (!whole(seq) || !validInput(given)) return no('invalid_input')
    const value = {...given}
    return inTurn(session, async () => {
      if (
        session.state !== 'yours' ||
        !pictured(session) ||
        !session.hooks.input ||
        session.private ||
        blockedFor(session, by)
      )
        return no('unsupported')
      if (revision !== session.revision) return no('stale_revision')
      const sent = await ask(session.hooks.input, {seq, input: value}, 'busy')
      return sent.ok ? {ok: true, applied: !!sent.answer?.applied} : sent
    })
  }

  // Why this viewer gets no picture now, or null.
  function unseen(session, by) {
    if (session.state === 'ended') return 'ended'
    if (session.private) return 'private'
    return !pictured(session) || !session.hooks.frame || blockedFor(session, by) ? 'away' : null
  }

  // One picture, for all that wait for it. The one before stays where it shows the same.
  async function capture(session) {
    const revision = session.revision
    session.shotAt = clock.now()
    let shot = null,
      release
    const over = new Promise(resolve => {
      release = () => resolve(null)
      session.over.signal.addEventListener('abort', release, {once: true})
    })
    // Called inside a function of its own: a hook that throws at once must not end this before the caller holds it.
    try {
      shot = await Promise.race([(async () => session.hooks.frame())(), over])
    } catch {
      shot = null
    } finally {
      session.over.signal.removeEventListener('abort', release)
      session.making = null
    }
    // The target changed while the picture was made: it is nobody's.
    if (session.revision !== revision) return {revision}
    if (
      !shot ||
      typeof shot.data !== 'string' ||
      shot.data.length > mostData ||
      !(shot.width > 0) ||
      !(shot.height > 0)
    )
      return null
    const {data, width, height} = shot,
      {size, picture: before} = session
    if (size && (size.width !== width || size.height !== height)) changed(session)
    session.size = {width, height}
    session.seenAt = clock.now()
    const same =
      session.picture === before && before?.data === data && before.width === width && before.height === height
    const picture = {
      seq: same ? before.seq : ++session.frameSeq,
      at: clock.now(),
      data,
      width,
      height,
      revision: session.revision
    }
    session.dropper?.abort()
    const dropper = (session.dropper = new AbortController())
    session.picture = picture
    clock.sleep(frameKeptMs, dropper.signal).then(
      () => {
        if (!dropper.signal.aborted) session.picture = null
      },
      () => {}
    )
    return picture
  }

  async function frame(id, {after, waitMs} = {}, by) {
    const session = owned(id, by)
    if (!session) return no('not_found')
    const seen = whole(after) ? after : 0
    const deadline = clock.now() + Math.min(whole(waitMs) ? waitMs : 0, mostWaitMs)
    const none = why => ({seq: session.frameSeq, none: why})
    const give = ({seq, at, data, width, height, revision}) => ({
      seq,
      at,
      type: 'image/jpeg',
      data,
      width,
      height,
      revision
    })
    for (;;) {
      let why = unseen(session, by)
      if (why) return none(why)
      if (session.picture && clock.now() - session.picture.at >= frameKeptMs) drop(session)
      const held = session.picture
      if (held && held.seq > seen && clock.now() - held.at < frameEveryMs) return give(held)
      if (!session.making) {
        const rest = session.shotAt + frameEveryMs - clock.now()
        if (rest > 0) {
          await clock.sleep(rest, session.over.signal)
          continue
        }
        session.making = capture(session)
      }
      const made = await session.making
      // Asked again: the grant, the state and the privacy may have changed meanwhile.
      why = unseen(session, by)
      if (why) return none(why)
      if (!made) return none('away')
      const late = clock.now() >= deadline
      if (made.revision !== session.revision) {
        if (late) return none('away')
      } else if (made.seq > seen || late) return give(made)
    }
  }

  return Object.freeze({
    begin,
    get(id, by) {
      const session = owned(id, by)
      return session ? viewOf(session, by) : null
    },
    list(by, {run = null} = {}) {
      prune()
      return [...all.values()]
        .filter(session => session.account === by?.account && (run === null || session.run === run))
        .map(session => viewOf(session, by))
    },
    // A number that differs from after says that something changed. It is returned at once without an after.
    async changed(after = null, waitMs = 0, signal) {
      if (!closed && after === version) await woken(watchers, Math.min(waitMs, mostWaitMs), signal)
      return version
    },
    frame,
    control,
    input,
    close() {
      if (closed) return
      closed = true
      for (const session of all.values()) finish(session)
      for (const done of [...watchers]) done()
    }
  })
}
