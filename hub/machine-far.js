// @ts-check
// Contract 5.24, 5: work on a second machine. The coordinator cannot call a paired machine, so the machine keeps
// one call waiting there. createFar is the coordinator's side and createFarEnd the machine's. A message of
// Contract U and its reply travel as parts, one in each call or answer, and the coordinator's word on an open
// operation comes back with every answer. A part goes again with every call or answer until the other side names
// it in got, so a call that fails loses none.
import {canonical, sha} from './engine-identity.js'

const pieceBytes = 11000
const piecesMost = 64
// The longest a set of parts may take to become whole.
const setMs = 60000
// A machine with no call for this long is not there.
const leaseMs = 35000
const holdOpenMs = 1000
const holdMs = 25000
// How long a word counts, from the sending of its call. The first input waits as long for the first word.
const wordMs = 5000
// The wait after a call that failed.
const againMs = 1000

const noReply = () => new Error('no_reply')
const refused = code => Object.assign(new Error(code), {code})
const offline = () => ({ok: false, state: 'blocked', code: 'coordinator_offline'})
const whole = value => Number.isSafeInteger(value) && value >= 0
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const partFields = ['data', 'id', 'n', 'of', 'sha']
// got: the part that its sender took last from the other side, or null.
const isGot = got => got === null || (isObject(got) && typeof got.id === 'string' && whole(got.n))
const names = (got, part) => Boolean(got && part) && got.id === part.id && got.n === part.n
// The longest base64 text of one piece.
const dataMost = Math.ceil(pieceBytes / 3) * 4

const isPart = part =>
  isObject(part) &&
  Object.keys(part).sort().join() === partFields.join() &&
  typeof part.id === 'string' &&
  part.id.length > 0 &&
  part.id.length <= 128 &&
  whole(part.of) &&
  part.of >= 1 &&
  part.of <= piecesMost &&
  whole(part.n) &&
  part.n >= 1 &&
  part.n <= part.of &&
  typeof part.sha === 'string' &&
  typeof part.data === 'string' &&
  part.data.length <= dataMost

// A word as it is said and read: a yes, or a no with its state and code. Anything else is no word.
function wordOf(said) {
  if (said?.ok === true) return {ok: true}
  if (said?.ok === false && typeof said.state === 'string' && typeof said.code === 'string')
    return {ok: false, state: said.state, code: said.code}
  return null
}

/**
 * The parts of one value, or null where it needs more than 64. It throws for a value with no canonical form.
 *
 * @param {string} id
 * @param {any} value
 */
function cut(id, value) {
  // As JSON first: what no wire carries, an undefined field, is left out and refuses nothing.
  const bytes = Buffer.from(canonical(JSON.parse(JSON.stringify(value))))
  const of = Math.ceil(bytes.length / pieceBytes)
  if (of > piecesMost) return null
  const all = sha(bytes)
  return Array.from({length: of}, (_, i) => ({
    id,
    n: i + 1,
    of,
    sha: all,
    data: bytes.subarray(i * pieceBytes, (i + 1) * pieceBytes).toString('base64')
  }))
}

/**
 * The sets of parts that are coming in. A set that was dropped or became whole stays known for its 60 s, so that
 * a part that comes late or twice begins nothing.
 *
 * @param {{now: () => number}} clock
 */
function sets(clock) {
  const held = new Map()
  return {
    /**
     * @param {any} part
     * @returns {{id: string, value?: any, dropped?: true} | null} the whole value, a set that this part ended, or
     *   null while more has to come
     */
    take(part) {
      const now = clock.now()
      for (const [id, set] of held) if (now - set.at >= setMs) held.delete(id)
      if (!isPart(part)) return null
      const {id} = part
      if (!held.has(id)) held.set(id, {of: part.of, sha: part.sha, pieces: [], count: 0, at: now, over: false})
      const set = held.get(id)
      if (set.over) return null
      const bytes = Buffer.from(part.data, 'base64')
      const fits = part.of === set.of && part.sha === set.sha && !set.pieces[part.n - 1] && bytes.length <= pieceBytes
      if (fits) {
        set.pieces[part.n - 1] = bytes
        if (++set.count < set.of) return null
      }
      set.over = true
      const all = Buffer.concat(fits ? set.pieces : [])
      set.pieces = []
      if (!fits || sha(all) !== set.sha) return {id, dropped: true}
      try {
        return {id, value: JSON.parse(all.toString())}
      } catch {
        return {id, dropped: true}
      }
    }
  }
}

const isCall = call =>
  isObject(call) &&
  call.op === 'engineWork' &&
  whole(call.epoch) &&
  Array.isArray(call.replies) &&
  call.replies.length <= 1 &&
  Array.isArray(call.asks) &&
  call.asks.every(operation => typeof operation === 'string') &&
  typeof call.more === 'boolean' &&
  isGot(call.got)

const isAnswer = answer =>
  isObject(answer) &&
  whole(answer.epoch) &&
  Array.isArray(answer.messages) &&
  answer.messages.length <= 1 &&
  isObject(answer.words) &&
  typeof answer.more === 'boolean' &&
  isGot(answer.got)

/**
 * The coordinator's side. link is the LINK PORT of Contract U for the machines that are linked here, and work
 * answers the call that such a machine keeps waiting. lost is told of a machine that is not there any more.
 *
 * @param {{clock: import('../types/engine.d.ts').Clock, may: (operation: string) => any,
 *   machines: () => string[], lost?: (machine: string) => void}} options
 */
export function createFar({clock, may, machines, lost = () => {}}) {
  // One for each machine that has a call waiting, or had one in the last 35 s.
  const states = new Map()
  let closed = false,
    count = 0,
    // The highest epoch of a message that was sent here: the host's link puts its own on every one.
    epoch = 0

  const linked = id => !closed && machines().includes(id)

  function fail(state, id) {
    const waiting = state.pending.get(id)
    if (!waiting) return
    state.pending.delete(id)
    state.queue = state.queue.filter(part => part.id !== id)
    waiting.reject(noReply())
  }

  // The machine is not there any more: nothing waits for it, and nothing that was sent is kept for later.
  function forget(id) {
    const state = states.get(id)
    if (!state) return
    states.delete(id)
    lost(id)
    state.lapse?.abort()
    for (const sent of [...state.pending.keys()]) fail(state, sent)
    state.held?.end()
  }

  // No call waits: from now on the 35 s run.
  function rest(state, id) {
    state.lapse?.abort()
    const lapse = (state.lapse = new AbortController())
    const over = () => {
      if (!lapse.signal.aborted) forget(id)
    }
    clock.sleep(leaseMs, lapse.signal).then(over, () => {})
  }

  // A word is given only for a command that was sent to this machine and whose reply is not here yet.
  function word(state, operation) {
    const mine = [...state.pending.values()].some(waiting => waiting.operation === operation)
    try {
      if (mine) return wordOf(may(operation)) ?? {ok: false, state: 'blocked', code: 'not_found'}
    } catch {}
    return {ok: false, state: 'blocked', code: 'not_found'}
  }

  function arrived(state, part) {
    // The part that was taken last came again, since its answer was lost: it counts once.
    if (!isPart(part) || names(state.got, part)) return
    state.got = {id: part.id, n: part.n}
    const waiting = state.pending.get(part.id)
    if (!waiting) return
    if (!waiting.timed && part.of > 1) {
      waiting.timed = true
      clock.sleep(setMs).then(
        () => fail(state, part.id),
        () => {}
      )
    }
    const got = state.replies.take(part)
    if (got?.dropped) fail(state, part.id)
    else if (got) {
      state.pending.delete(part.id)
      waiting.resolve(got.value)
    }
  }

  const link = {
    /**
     * @param {string} machineId
     * @param {any} message
     * @param {AbortSignal} [signal]
     * @returns {Promise<any>}
     */
    send(machineId, message, signal) {
      return new Promise((resolve, reject) => {
        if (!linked(machineId)) forget(machineId)
        const state = states.get(machineId)
        const id = 'part_' + clock.now() + '_' + ++count
        /** @type {ReturnType<typeof cut>} */
        let parts = null
        try {
          if (state && !signal?.aborted) parts = cut(id, message)
        } catch {}
        if (!parts) return reject(noReply())
        if (whole(message.epoch) && message.epoch > epoch) epoch = message.epoch
        const end = () => fail(state, id)
        const settle = fn => value => {
          signal?.removeEventListener('abort', end)
          fn(value)
        }
        state.pending.set(id, {
          resolve: settle(resolve),
          reject: settle(reject),
          operation: message.op === 'do' ? message.body?.operation : undefined,
          timed: false
        })
        signal?.addEventListener('abort', end, {once: true})
        state.queue.push(...parts)
        state.held?.wake()
      })
    }
  }

  /**
   * @param {string} machineId that of the authenticated pairing
   * @param {any} call
   * @param {AbortSignal} [signal]
   */
  async function work(machineId, call, signal) {
    if (!linked(machineId)) {
      forget(machineId)
      throw refused('not_found')
    }
    if (!isCall(call)) throw refused('invalid_input')
    if (!states.has(machineId))
      states.set(machineId, {
        queue: [],
        pending: new Map(),
        replies: sets(clock),
        // The words that the last answer gave, as text, to tell a changed one.
        told: new Map(),
        // The part of this machine that was taken last.
        got: null,
        held: null,
        lapse: null
      })
    const state = states.get(machineId)
    state.lapse?.abort()
    state.lapse = null
    // A second call of one machine ends the first.
    state.held?.end()
    state.held = null
    // The part at the head went with the last answer. It stays there until the machine names it.
    if (names(call.got, state.queue[0])) state.queue.shift()
    for (const part of call.replies) arrived(state, part)
    for (const operation of state.told.keys()) if (!call.asks.includes(operation)) state.told.delete(operation)

    const words = () => Object.fromEntries(call.asks.map(operation => [operation, word(state, operation)]))
    const changed = () =>
      call.asks.some(operation => JSON.stringify(word(state, operation)) !== state.told.get(operation))
    let ended = Boolean(signal?.aborted)
    // A call that brought a part is answered at once: its reply stays at the head there until got names it.
    if (!ended && !state.queue.length && !call.replies.length && !call.more && !changed()) {
      const timer = new AbortController()
      let held
      ended = await new Promise(resolve => {
        held = state.held = {wake: () => resolve(false), end: () => resolve(true)}
        signal?.addEventListener('abort', held.end, {once: true})
        clock.sleep(call.asks.length ? holdOpenMs : holdMs, timer.signal).then(held.wake, held.wake)
      })
      timer.abort()
      signal?.removeEventListener('abort', held.end)
      if (state.held === held) state.held = null
    }
    // A call that was ended takes no part with it: that goes to the call that ended it.
    const part = ended ? undefined : state.queue[0]
    const said = words()
    for (const operation of call.asks) state.told.set(operation, JSON.stringify(said[operation]))
    if (states.get(machineId) === state && !state.held) rest(state, machineId)
    return {
      epoch,
      messages: part ? [part] : [],
      words: said,
      more: state.queue.length > (part ? 1 : 0),
      got: state.got
    }
  }

  function close() {
    closed = true
    for (const id of [...states.keys()]) forget(id)
  }

  return {link, work, close}
}

/**
 * The far side: the machine that keeps the call waiting, hands each message to receive and holds the last word.
 *
 * @param {{call: (workcall: any, signal: AbortSignal) => Promise<any>, receive: (message: any) => Promise<any>,
 *   epoch: () => number, clock: import('../types/engine.d.ts').Clock}} options
 */
export function createFarEnd({call, receive, epoch, clock}) {
  const life = new AbortController()
  // The open operations: {word: {said, epoch, sent} | null, waiting, first}.
  const open = new Map()
  const outgoing = []
  const messages = sets(clock)
  // The part of the coordinator that was taken last.
  /** @type {{id: string, n: number} | null} */
  let last = null
  let started = false,
    round = 0

  const running = () => started && !life.signal.aborted

  // A message is handed over without a wait: a held poll holds up no other one.
  function handle(id, message) {
    Promise.resolve()
      .then(() => receive(message))
      .then(reply => {
        const parts = running() ? cut(id, reply) : null
        if (!parts) return
        outgoing.push(...parts)
        next()
      })
      .catch(() => {})
  }

  function take(answer, asked, sent) {
    if (!isAnswer(answer)) throw refused('invalid_input')
    for (const operation of asked) {
      const mine = open.get(operation)
      const said = Object.hasOwn(answer.words, operation) ? wordOf(answer.words[operation]) : null
      // Two calls can be out at once: the word of the one that was sent later stays.
      if (!mine || !said || mine.word?.sent > sent) continue
      mine.word = {said, epoch: answer.epoch, sent}
      mine.first()
    }
    // The reply at the head went with a call. It stays there until the coordinator names it.
    if (names(answer.got, outgoing[0])) outgoing.shift()
    for (const part of answer.messages) {
      // The part that was taken last came again, since the call that named it was lost: it counts once.
      if (!isPart(part) || names(last, part)) continue
      last = {id: part.id, n: part.n}
      const got = messages.take(part)
      if (got && !got.dropped) handle(got.id, got.value)
    }
  }

  // The next call leaves now. One that is still out goes on, and the coordinator ends it.
  function next() {
    if (!running()) return
    const mine = ++round
    const part = outgoing[0]
    const asked = [...open.keys()]
    // The word counts from here, on this machine's clock.
    const sent = clock.now()
    const workcall = {
      op: 'engineWork',
      replies: part ? [part] : [],
      asks: asked,
      more: outgoing.length > 1,
      got: last
    }
    Promise.resolve()
      .then(() => call({...workcall, epoch: epoch()}, life.signal))
      .then(answer => take(answer, asked, sent))
      .then(
        () => true,
        () => false
      )
      .then(async good => {
        if (!good && mine === round) await clock.sleep(againMs, life.signal).catch(() => {})
        if (mine === round) next()
      })
  }

  return {
    /**
     * The coordinator's word on this operation, as it was last heard. Silence is a no.
     *
     * @param {any} command
     */
    may(command) {
      const word = open.get(command?.operation)?.word
      if (!word || clock.now() - word.sent > wordMs || word.epoch !== command.epoch) return offline()
      return {...word.said}
    },
    /**
     * Called before perform or start. The promise ends when the first word is there, at most 5 s later.
     *
     * @param {string} operation
     * @returns {Promise<void>}
     */
    open(operation) {
      if (open.has(operation)) return open.get(operation).waiting
      const timer = new AbortController()
      let first
      /** @type {Promise<void>} */
      const waiting = new Promise(resolve => {
        first = () => {
          timer.abort()
          resolve()
        }
      })
      open.set(operation, {word: null, waiting, first})
      clock.sleep(wordMs, timer.signal).then(first, first)
      next()
      return waiting
    },
    closed(operation) {
      open.get(operation)?.first()
      open.delete(operation)
    },
    start() {
      started = true
      next()
    },
    close() {
      life.abort()
      for (const {first} of open.values()) first()
      open.clear()
    }
  }
}
