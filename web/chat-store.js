// @ts-check
// Contract 5.14, part 3: what one page holds of its chats. The page and the popup read the same store. Send, queue,
// steer, stop, undo and send again each do one thing once: what has to leave is in the outbox under its key before
// the first request, and every later try carries that key. It draws nothing.
import {apply, open as openLive} from './turn-stream.js'
import {pageClock} from './engine-client.js'
import {firstOf, sendable} from './universe-now.js'

const RETRY_MS = 500,
  MOST_RETRY_MS = 12000,
  CHASE_MS = 15000,
  CHASES = 8
const LOST = new Set([429, 500, 502, 503, 504])
// Where a queued item and the flags of a send wait over a reload: drafts of names that no chat ID can have.
const QUEUED = 'queued:',
  FLAGS = 'flags:'

const running = turn => turn.state === 'running' || turn.state === 'waiting' || turn.paused === true
const sendingNow = entry => entry.live.turn.state === 'sending'
const lost = error => !error?.status || LOST.has(error.status) || error.code === 'unreachable'
const filled = draft => Boolean(draft && (draft.text || draft.references?.length || draft.files?.length))

function offers(entry) {
  const {turn} = entry.live
  if (entry.again) return []
  if (turn.state === 'refused')
    return turn.reason === 'not_found' || turn.reason === 'unsupported' ? ['send_new_chat'] : ['send_again']
  if (turn.state === 'unknown') return ['check_again']
  // A blocked turn whose append was refused did not run, and there is nothing to continue.
  if (turn.state === 'blocked' && turn.reason === 'busy') return ['send_again']
  return turn.state === 'blocked' || turn.paused ? ['continue'] : []
}

// The newest turn where a program on a machine ended with its report: the person may say their step is done. Not in a
// chat of a connection, which takes no owner turn, and not while a queued message is about to go on by itself.
function stepOf(c) {
  if (c.queue || c.head?.label != null) return null
  const entry = c.entries.findLast(one => one.live.turn.kind !== 'command')
  const {state, steps = []} = entry?.live.turn ?? {}
  const ran = steps.some(step => step.action === 'tasks.run' && step.state === 'reported')
  return state === 'reported' && ran ? entry : null
}

/** @param {any} options */
export function createChatStore({shell, outbox, reader, history, clock = pageClock, uuid = () => crypto.randomUUID()}) {
  const chats = new Map(),
    listeners = new Set(),
    // Keys whose request may have reached the coordinator: by this page, or by one before a reload.
    asked = new Set(),
    withdrawn = new Set(),
    // Keys of items that were to be queued: where one is taken back, the coordinator may hold its row.
    queuedKeys = new Set(),
    inflight = new Map(),
    // The key of a send by the ID of its turn: the row keeps it.
    keys = new Map(),
    // Keys that this page made. Every other one was found on the device.
    made = new Set()
  let scope = shell.scope(),
    life = new AbortController(),
    ready

  const client = () => shell.engine
  const call = (entry, input, options) => client().call(entry, input, options)
  const later = (ms, work) => {
    const {signal} = life
    clock.sleep(ms, signal).then(() => {
      if (!signal.aborted) work()
    })
  }

  function chatOf(id) {
    let c = chats.get(id)
    if (!c) {
      c = {
        id,
        head: null,
        entries: [],
        before: null,
        queue: null,
        // How many puts of this page were answered: a page that was asked before one has the older queue.
        puts: 0,
        sending: [],
        undo: null,
        lost: new Set(),
        unqueued: new Map(),
        // Made here and not taken by the coordinator yet: there is no history to ask for.
        unmade: false
      }
      chats.set(id, c)
    }
    return c
  }
  function emit(c) {
    c.snapshot = null
    for (const listener of listeners) listener(c.id)
  }
  const byKey = (c, key) => c.entries.find(entry => entry.key === key)
  const byTurn = (c, id) => c.entries.find(entry => entry.live.turn.id === id)
  const runningEntry = c => c.entries.findLast(entry => sendingNow(entry) || running(entry.live.turn))

  function find(named) {
    for (const c of chats.values()) {
      const entry = c.entries.find(one => one.live.turn.operation === named || one.key === named)
      if (entry) return {c, entry}
    }
    return null
  }

  function reset() {
    life.abort()
    life = new AbortController()
    for (const c of chats.values()) unwatch(c)
    for (const held of [chats, asked, withdrawn, queuedKeys, inflight, keys, made]) held.clear()
  }
  // Another scope: nothing of the first is left.
  function check() {
    if (shell.scope() === scope) return
    scope = shell.scope()
    reset()
    for (const listener of listeners) listener(null)
  }

  // The reader

  function unwatch(c) {
    for (const entry of c.entries) {
      entry.stop?.()
      entry.stop = null
    }
  }
  function watch(c, entry) {
    const {turn} = entry.live
    if (sendingNow(entry) || !((running(turn) && turn.operation) || entry.live.gap)) return
    entry.stop = reader.watch(c.id, turn, live => update(c, turn.id, live))
  }
  // From the turn as the page has it now: what the reader held before may be older.
  function rewatch(c, entry) {
    entry.stop?.()
    entry.stop = null
    watch(c, entry)
  }
  function update(c, id, live) {
    const entry = byTurn(c, id)
    if (!entry) return
    const ran = running(entry.live.turn)
    // The text that is shown stands until the replay of a new watch has brought its own.
    entry.live = live.seq === 0 && !live.text && running(live.turn) ? {...live, text: entry.live.text} : live
    if (ran && !running(live.turn)) ended(c, entry)
    emit(c)
  }
  // There is nothing left to stop, and where a follow-up waits the coordinator may have started it.
  function ended(c, entry) {
    if (c.undo?.kind === 'sent' && c.undo.key === entry.key) c.undo = null
    if (c.queue) follow(c)
  }
  async function follow(c) {
    if (!(await refresh(c))) return
    for (const entry of c.entries) if (!entry.stop) watch(c, entry)
  }

  // The newest page, or the one before a cursor. A turn that is here keeps its row.
  async function refresh(c, before) {
    const {signal} = life,
      {puts} = c
    let page
    try {
      page = await history.page(before ? {chat: c.id, before} : {chat: c.id}, signal)
    } catch (error) {
      if (!signal.aborted && lost(error)) emit(c)
      return false
    }
    if (signal.aborted) return false
    c.unmade = false
    const given = page.turns.map(turn => {
      const entry = byTurn(c, turn.id) ?? c.entries.find(one => one.live.turn.operation === turn.operation)
      if (entry?.key) keys.set(turn.id, entry.key)
      if (!entry) return {key: keys.get(turn.id) ?? null, live: openLive(turn), stop: null}
      const ran = running(entry.live.turn)
      entry.live = apply(entry.live, turn)
      if (ran && !running(entry.live.turn) && c.undo?.kind === 'sent' && c.undo.key === entry.key) c.undo = null
      return entry
    })
    const rest = c.entries.filter(entry => !given.includes(entry))
    const pending = rest.filter(entry => !entry.live.turn.operation)
    const older = rest.filter(entry => entry.live.turn.operation)
    c.entries = before ? [...given, ...rest] : [...older, ...given, ...pending]
    if (before || !older.length) c.before = page.before
    if (!before) {
      c.head = page.head
      // A row that the person took back is not shown again while it is being taken out.
      if (c.puts === puts && (!c.queue || !c.sending.some(item => item.key === c.queue.id)))
        c.queue = page.queue && !withdrawn.has(page.queue.id) ? page.queue : null
    }
    emit(c)
    return true
  }

  // Sending

  async function sync(c) {
    const {signal} = life
    const items = await outbox.all(c.id)
    if (signal.aborted) return
    c.sending = items
    emit(c)
  }

  const pendingLive = item => ({
    turn: {
      id: item.key,
      chat: item.chat,
      operation: null,
      kind: 'turn',
      at: item.at,
      state: item.state === 'refused' ? 'refused' : 'sending',
      reason: item.code,
      paused: false,
      machine: item.machine,
      ask: {id: null, text: item.text, length: item.text.length, references: item.references},
      answer: null,
      steers: [],
      steps: [],
      cards: [],
      activity: {revision: 0, partial: true, calls: [], total: {}},
      results: [],
      sources: []
    },
    seq: 0,
    text: '',
    final: false,
    link: 'live',
    code: null,
    gap: false
  })

  function refuse(c, key, code) {
    const entry = byKey(c, key)
    if (entry && sendingNow(entry))
      entry.live = {...entry.live, turn: {...entry.live.turn, state: 'refused', reason: code}}
    if (c.queue?.id === key) c.queue = null
    return outbox.refused(key, code)
  }

  // The turn of an accepted send takes its ID and keeps its key.
  function accept(c, item, result, turnId) {
    c.unmade = false
    const operation = result.ids.operation
    keys.set(turnId, item.key)
    const found = byTurn(c, turnId)
    let entry = byKey(c, item.key)
    if (!entry) {
      entry = found ?? {key: item.key, live: pendingLive(item), stop: null}
      if (!found) c.entries.push(entry)
    }
    if (found && found !== entry) {
      entry.live = found.live
      found.stop?.()
      c.entries = c.entries.filter(one => one !== found)
    }
    entry.key = item.key
    if (!entry.live.turn.answer && ['sending', 'withdrawn'].includes(entry.live.turn.state)) {
      const turn = {...entry.live.turn, id: turnId, operation, state: result.state, reason: result.problem ?? null}
      entry.live = {...entry.live, turn}
    }
    if (c.undo?.key === item.key) Object.assign(c.undo, {operation, until: turnId})
    return entry
  }

  const flagsOf = item => ({machine: item.machine, answer_only: item.answer_only, local_only: item.local_only})

  async function filesOf(item) {
    const files = item.draft.files
    if (!files.length) return item.references
    // One call for each file, so that any number of them goes.
    const references = [...item.references]
    for (const file of files) {
      // One that came in pieces is with the chat already.
      if (file.reference) {
        references.push(file.reference)
        continue
      }
      const items = [{id: file.id, name: file.name, text: new TextDecoder().decode(file.bytes)}]
      const given = await call('chats.files', {chat: item.chat, items}, {long: true, once: true})
      references.push(...given.references)
    }
    return references
  }

  async function attempt(c, item) {
    const {signal} = life
    const marker = await outbox.draft(QUEUED + item.key)
    let bound = marker?.bound ?? null
    if (marker && !bound) {
      // Queued behind a send that had no answer yet.
      const found = await call('inspect', {key: marker.after, wait: 0})
      bound = found.ids?.operation ?? null
      if (!bound && (await outbox.all(item.chat)).some(one => one.key === marker.after && one.state === 'sending'))
        throw Object.assign(new Error('unreachable'), {code: 'unreachable'})
    }
    const references = await filesOf(item)
    // It may have been taken back meanwhile, and then nothing more leaves.
    const stands = (await outbox.all(item.chat)).find(one => one.key === item.key)
    if (signal.aborted || stands?.state !== 'sending') return
    asked.add(item.key)
    if (marker && bound) return putQueue(c, item, {bound, mode: marker.mode, references})
    /** @type {Record<string, any>} */
    const input = {chat: item.chat, key: item.key, text: item.text, references, ...flagsOf(item)}
    // The Universe of a new chat. One that was deleted meanwhile is left out, and the text goes all the same.
    const universe = sendable(shell, item.universe)
    if (universe) input.universe = universe
    const {result, turn} = await call('chats.send', input, {long: true, once: true})
    if (signal.aborted) return
    const operation = result.ids?.operation
    if (!operation) {
      if (result.problem === 'coordinator_offline') throw Object.assign(new Error('unreachable'), {code: 'unreachable'})
      return refuse(c, item.key, result.problem ?? result.state)
    }
    const entry = accept(c, item, result, turn)
    if (item.machine || item.answer_only || item.local_only)
      await outbox.draft(FLAGS + turn, {text: '', references: [], files: [], ...flagsOf(item)})
    await outbox.accepted(item.key, {operation, turn})
    if (marker) await outbox.draft(QUEUED + item.key, null)
    // The coordinator took it late: it is stopped.
    if (withdrawn.has(item.key)) return stopTurn(c, entry, operation)
    emit(c)
    if (running(entry.live.turn)) watch(c, entry)
    else await refresh(c)
  }

  async function putQueue(c, item, {bound, mode, references}) {
    const put = {
      id: item.key,
      chat: item.chat,
      bound,
      text: item.text,
      references,
      input: flagsOf(item),
      mode
    }
    let row = null,
      page = /** @type {any} */ (null)
    try {
      row = (await call('chats.queue', {op: 'put', item: put}, {once: true})).item
    } catch (error) {
      // This id stands with another item: the text was not queued and goes back to the composer.
      if (error.code === 'key_reused') return unqueue(c, item)
      // busy is also the answer to a put that was taken and whose answer was lost.
      if (error.code !== 'busy') throw error
      page = await history.page({chat: item.chat}, life.signal)
      if (page.queue?.id !== item.key) throw error
    }
    // Taken back while the put was out: the item stays as it is, and chase takes the row out.
    if (withdrawn.has(item.key)) return
    // The row is set before the device lets go of the item, so the text is never out of both.
    c.queue = row ?? page.queue
    c.puts++
    if (c.undo?.key === item.key) c.undo.until = bound
    emit(c)
    await outbox.accepted(item.key, {operation: null, turn: null})
    await outbox.draft(QUEUED + item.key, null)
    // The turn it waits for may be over already.
    const behind = c.entries.find(entry => entry.live.turn.operation === bound)
    if (!behind || !running(behind.live.turn)) await follow(c)
  }

  // Where the composer holds other text the item stays as a refused one, and its text with it.
  async function unqueue(c, item) {
    if (c.undo?.key === item.key) c.undo = null
    if (filled(await outbox.draft(c.id))) return refuse(c, item.key, 'key_reused')
    const {text, references} = item
    await outbox.draft(c.id, {...flagsOf(item), text, references, files: item.draft.files})
    await outbox.drop(item.key)
    await outbox.draft(QUEUED + item.key, null)
    c.unqueued.set(item.key, 'key_reused')
  }

  // Not claimed: another tab holds it, and it is claimed again, or that tab is through with it.
  async function elsewhere(c, key, wait) {
    const item = (await outbox.all(c.id)).find(one => one.key === key)
    if (item?.state === 'sending') return retry(c, key, wait)
    if (item || withdrawn.has(key)) return
    c.entries = c.entries.filter(entry => entry.key !== key || entry.live.turn.operation)
    await refresh(c)
  }
  const retry = (c, key, wait) => later(wait, () => deliver(c, key, Math.min(MOST_RETRY_MS, wait * 2)))

  // Sends one item, in one tab at a time. A lost answer is tried again with the same key for as long as it takes.
  function deliver(c, key, wait = RETRY_MS) {
    if (inflight.has(key)) return inflight.get(key)
    const {signal} = life
    const work = (async () => {
      try {
        const ran = await outbox.claim(key, item => attempt(c, item).then(() => true))
        c.lost.delete(key)
        if (!ran && !signal.aborted) await elsewhere(c, key, wait)
      } catch (error) {
        if (signal.aborted || error.code === 'closed') return
        if (lost(error)) {
          c.lost.add(key)
          retry(c, key, wait)
        } else {
          c.lost.delete(key)
          await refuse(c, key, error.code ?? 'denied')
        }
      }
      if (!signal.aborted) await sync(c)
    })().finally(() => inflight.delete(key))
    inflight.set(key, work)
    return work
  }

  // keep: an utterance of a call never touches the draft (Contract 5.14, 8), so nothing is there to undo either.
  async function post(c, draft, {queued = /** @type {any} */ (null), keep = false} = {}) {
    const key = uuid()
    made.add(key)
    if (queued) queuedKeys.add(key)
    if (queued) await outbox.draft(QUEUED + key, {text: '', references: [], files: [], ...queued})
    // A chat that is not there yet is in the Universe that its first words were written in, also when it goes late.
    if (!c.head) c.universe ??= shell.universe?.id() ?? null
    const item = await outbox.put({
      key,
      ...(!c.head && c.universe && {universe: c.universe}),
      chat: c.id,
      text: draft.text,
      references: draft.references ?? [],
      machine: draft.machine ?? null,
      answer_only: draft.answer_only,
      local_only: draft.local_only,
      draft: {files: draft.files ?? []}
    })
    if (!queued) c.entries.push({key, live: pendingLive(item), stop: null})
    c.sending = [...c.sending, item]
    const sent = {...flagsOf(item), text: item.text, references: item.references, files: item.draft.files}
    if (!keep) {
      c.undo = {kind: queued ? 'queued' : 'sent', key, operation: null, until: queued?.bound ?? null, draft: sent}
      await outbox.draft(c.id, null)
    }
    emit(c)
    await deliver(c, key)
    const refused = c.sending.find(one => one.key === key && one.state === 'refused')
    return {chat: c.id, key, code: refused?.code ?? c.unqueued.get(key) ?? (c.lost.has(key) ? 'unreachable' : null)}
  }

  // Stopping, taking back and undoing

  const outcomeOf = state => (state === 'done' ? 'completed' : state === 'stopped' ? 'stopped' : 'unknown')

  async function stopTurn(c, entry, operation, how = 'stop') {
    const result = await call(how, {operation})
    if (!entry) return
    const {turn} = entry.live
    const provider = Boolean(turn.activity?.calls?.length)
    entry.undone = {outcome: outcomeOf(result.state), provider}
    entry.live = {...entry.live, turn: {...turn, state: result.state, reason: result.problem ?? null}}
    emit(c)
    // The receipts may show a call that the row did not hold yet.
    if (!(await refresh(c))) return
    if (entry.live.turn.activity?.calls?.length) entry.undone = {...entry.undone, provider: true}
    emit(c)
  }

  // A withdrawn item whose request may be out. It is never sent again: it is looked for, and taken out of the queue
  // or stopped where it is.
  async function chase(c, key, tries = 0) {
    const {signal} = life
    try {
      // A try under way may still leave a row behind it.
      await inflight.get(key)
      if (signal.aborted) return
      if (queuedKeys.has(key) && (await call('chats.queue', {op: 'take', id: key}, {once: true})).taken) {
        if (signal.aborted) return
        if (c.queue?.id === key) c.queue = null
        c.puts++
        emit(c)
        return discarded(c, key)
      }
      const found = await call('inspect', {key, wait: 0})
      const operation = found.ids?.operation
      if (signal.aborted) return
      if (operation) {
        const entry = byKey(c, key)
        if (entry) {
          entry.live = {...entry.live, turn: {...entry.live.turn, operation}}
        }
        if (running({state: found.state}))
          await stopTurn(c, entry, operation, found.state === 'waiting' ? 'withdraw' : 'stop')
        else if (entry) {
          entry.undone = {outcome: outcomeOf(found.state), provider: false}
          emit(c)
        }
        return discarded(c, key)
      }
    } catch (error) {
      if (signal.aborted || !lost(error)) return
      // A queued row can still run: it is asked for as long as it takes.
      if (queuedKeys.has(key)) return later(CHASE_MS, () => chase(c, key, tries))
    }
    if (tries < CHASES) later(CHASE_MS, () => chase(c, key, tries + 1))
  }
  // Nothing of a withdrawn item is left at the coordinator, and the device lets go of it.
  async function discarded(c, key) {
    await outbox.drop(key)
    await outbox.draft(QUEUED + key, null)
    await sync(c)
  }

  // An item and its row, where nothing of it is at the coordinator.
  async function forget(c, key) {
    await outbox.drop(key)
    await outbox.draft(QUEUED + key, null)
    c.entries = c.entries.filter(entry => entry.key !== key)
    await sync(c)
  }

  // Before the coordinator has answered: withdrawn is written first, and then it is taken back where it may be.
  async function withdraw(c, key) {
    withdrawn.add(key)
    if (c.queue?.id === key) c.queue = null
    // Another tab may have made it and put it: the device says whether it was to be queued.
    if (!made.has(key) && (await outbox.draft(QUEUED + key))) {
      queuedKeys.add(key)
      asked.add(key)
    }
    await outbox.withdrawn(key)
    const entry = byKey(c, key)
    if (entry) {
      entry.undone = {outcome: 'withdrawn', provider: false}
      entry.live = {...entry.live, turn: {...entry.live.turn, state: 'withdrawn'}}
    }
    if (asked.has(key)) chase(c, key)
    else {
      await outbox.drop(key)
      await outbox.draft(QUEUED + key, null)
    }
    await sync(c)
  }

  // The queued row, out of the coordinator: {item}, or {operation} where it was sent already.
  async function takeBack(c, id) {
    const value = await call('chats.queue', {op: 'take', id})
    let operation = value.taken ? null : value.operation
    // Sent with no operation yet, or taken by a request whose answer was lost: the key tells which.
    if (!value.taken && !operation) operation = (await call('inspect', {key: id, wait: 0})).ids?.operation ?? null
    if (c.queue?.id === id) c.queue = null
    emit(c)
    if (!operation) return {item: value.item ?? null}
    await refresh(c)
    return {operation}
  }

  async function takeQueued(c) {
    const queue = c.queue
    const pending = c.sending.find(item => item.state === 'sending' && !byKey(c, item.key))
    if (pending) {
      await withdraw(c, pending.key)
      return {...flagsOf(pending), text: pending.text, references: pending.references, files: pending.draft.files}
    }
    if (!queue) return null
    const kept = c.undo?.key === queue.id ? c.undo.draft : null
    const taken = await takeBack(c, queue.id)
    if (taken.operation) return null
    if (c.undo?.key === queue.id) c.undo = null
    return kept ?? {...queue.input, text: queue.text, references: queue.references, files: []}
  }

  async function undo(c) {
    const last = c.undo
    if (!last) return null
    c.undo = null
    const draft = structuredClone(last.draft)
    if (!filled(await outbox.draft(c.id))) await outbox.draft(c.id, draft)
    const entry = byKey(c, last.key)
    const waiting = c.sending.some(item => item.key === last.key)
    // The row leaves at once, wherever the item stands.
    if (c.queue?.id === last.key) c.queue = null
    const refused = c.sending.some(item => item.key === last.key && item.state === 'refused')
    if (refused) await forget(c, last.key)
    else if (waiting) await withdraw(c, last.key)
    else if (last.kind === 'queued') {
      // The draft is back at once. Where the coordinator has sent it already, that turn is stopped.
      takeBack(c, last.key)
        .then(taken => {
          if (taken.operation)
            return stopTurn(
              c,
              c.entries.find(one => one.live.turn.operation === taken.operation),
              taken.operation
            )
        })
        .catch(() => emit(c))
    } else if (entry && running(entry.live.turn)) {
      stopTurn(c, entry, entry.live.turn.operation).catch(() => emit(c))
    } else if (entry) {
      const provider = Boolean(entry.live.turn.activity?.calls?.length)
      entry.undone = {outcome: outcomeOf(entry.live.turn.state), provider}
    }
    emit(c)
    return draft
  }

  // What the device still holds goes again with its key, and what was withdrawn is looked for.
  async function hydrate() {
    const {signal} = life
    const items = await outbox.all(null)
    const todo = []
    for (const item of items) {
      if (signal.aborted) return
      if (made.has(item.key)) continue
      const c = chatOf(item.chat)
      const marker = await outbox.draft(QUEUED + item.key)
      c.sending = [...c.sending.filter(one => one.key !== item.key), item]
      if (!marker && !byKey(c, item.key)) c.entries.push({key: item.key, live: pendingLive(item), stop: null})
      asked.add(item.key)
      if (marker) queuedKeys.add(item.key)
      if (item.state === 'withdrawn') {
        withdrawn.add(item.key)
        const entry = byKey(c, item.key)
        if (entry) entry.live = {...entry.live, turn: {...entry.live.turn, state: 'withdrawn'}}
        todo.push(() => chase(c, item.key))
      } else if (item.state === 'sending') todo.push(() => deliver(c, item.key))
      emit(c)
    }
    for (const work of todo) work()
  }

  async function again(c, entry) {
    const {turn} = entry.live
    const choice = offers(entry)[0]
    const target = choice === 'send_new_chat' ? chatOf(uuid()) : c
    let draft
    const item = c.sending.find(one => one.key === entry.key)
    if (target !== c) target.universe = item?.universe ?? c.head?.universe ?? c.universe
    if (turn.state === 'refused' && item) {
      // New IDs: a file ID belongs to one chat.
      const files = item.draft.files.map(({id, ...file}) => file)
      draft = {...flagsOf(item), text: item.text, references: item.references, files}
    } else {
      let {text} = turn.ask
      if (turn.ask.length > text.length)
        text += (await history.text({id: turn.ask.id, from: text.length, to: turn.ask.length}, life.signal)).text
      const flags = (await outbox.draft(FLAGS + turn.id)) ?? {machine: turn.machine}
      const {machine = null, answer_only = false, local_only = false} = flags
      draft = {text, references: turn.ask.references ?? [], files: [], machine, answer_only, local_only}
    }
    if (turn.state === 'refused') {
      await outbox.drop(entry.key)
      c.entries = c.entries.filter(one => one !== entry)
      await sync(c)
    }
    return post(target, draft)
  }

  const off = outbox.on(event => {
    const c = chats.get(event.chat)
    if (c && event.type !== 'draft') sync(c)
  })

  function snapshot(c) {
    const step = stepOf(c)
    const turns = c.entries.map(entry => {
      const {live, key, undone = null} = entry
      const offered = entry === step ? [...offers(entry), 'step_done'] : offers(entry)
      const stamp = `${key} ${offered}`
      // A turn that did not change is the same object as before, so it is not drawn again.
      const before = entry.shown
      if (before?.live !== live || before.stamp !== stamp || before.turn.undone !== undone) {
        const turn = {...live, turn: key ? {...live.turn, key} : live.turn, offers: offered, undone}
        entry.shown = {live, stamp, turn}
      }
      return entry.shown.turn
    })
    const last = runningEntry(c)
    const undone = c.undo && {kind: c.undo.kind, key: c.undo.key, operation: c.undo.operation, until: c.undo.until}
    return {
      head: c.head,
      turns,
      before: c.before,
      queue: c.queue,
      link: c.lost.size ? 'reconnecting' : (last?.live.link ?? 'live'),
      // What the queue row shows is not also on its way, whatever the device still holds.
      sending: c.sending.filter(item => item.key !== c.queue?.id),
      undo: undone
    }
  }

  // One action on one turn, however often it is pressed while it is out.
  async function act(operation, entry, input = {}) {
    check()
    const found = find(operation)
    const result = await call(entry, {operation, ...input})
    if (found) {
      const {c, entry: one} = found
      await refresh(c)
      rewatch(c, one)
    }
    return result
  }

  ready = hydrate()

  return Object.freeze({
    chat(id) {
      check()
      const c = chatOf(id)
      c.snapshot ??= snapshot(c)
      return c.snapshot
    },
    async open(id) {
      check()
      await ready
      const c = chatOf(id)
      await sync(c)
      if (c.unmade) return
      if (!(await refresh(c))) return
      // The last watch holds the read: the newest turn that runs.
      for (const entry of c.entries) rewatch(c, entry)
    },
    async older(id) {
      check()
      const c = chatOf(id)
      if (c.before) await refresh(c, c.before)
    },
    newChat() {
      check()
      const c = chatOf(uuid())
      c.unmade = true
      return c.id
    },
    async send(id, draft, {keep = false} = {}) {
      check()
      return post(chatOf(id), draft, {keep})
    },
    async queue(id, draft, mode = 'next', {keep = false} = {}) {
      check()
      const c = chatOf(id)
      const behind = runningEntry(c)
      if (!behind) return post(c, draft, {keep})
      const bound = behind.live.turn.operation
      return post(c, draft, {queued: {bound, after: behind.key, mode}, keep})
    },
    async take(id) {
      check()
      return takeQueued(chatOf(id))
    },
    async discard(id) {
      check()
      await takeQueued(chatOf(id))
    },
    async sendQueued(id) {
      check()
      const c = chatOf(id)
      if (!c.queue) return
      await call('chats.queue', {op: 'send', id: c.queue.id})
      await refresh(c)
      for (const entry of c.entries) watch(c, entry)
    },
    async steer(id, text) {
      check()
      const c = chatOf(id)
      if (c.queue && c.queue.text === text) {
        await call('chats.steer', {chat: id, id: c.queue.id})
        c.queue = null
        return refresh(c)
      }
      const operation = runningEntry(c)?.live.turn.operation
      if (operation) return call('steer', {operation, text, key: uuid()})
    },
    async stop(operation) {
      return act(operation, 'stop')
    },
    async pause(operation) {
      return act(operation, 'pause')
    },
    async resume(operation) {
      check()
      const found = find(operation)
      if (found && offers(found.entry).includes('send_again')) return
      if (found && offers(found.entry).includes('check_again')) return
      return act(operation, 'continue')
    },
    async recheck(operation) {
      check()
      const found = find(operation)
      if (!found) return
      if (found.entry.live.turn.state === 'unknown') await call('reconcile', {operation})
      await refresh(found.c)
      rewatch(found.c, found.entry)
    },
    // The person's own next turn, with one fixed message. It approves and grants nothing. The choices of the turn
    // before it stay, so that a chat that was kept local stays local.
    async stepDone(operation) {
      check()
      const found = find(operation)
      if (!found || stepOf(found.c) !== found.entry) return
      const flags = await outbox.draft(FLAGS + found.entry.live.turn.id)
      const choices = {machine: null, answer_only: false, local_only: false, ...(flags && flagsOf(flags))}
      return post(found.c, {...choices, text: 'I’ve done this. Check again and continue.', references: [], files: []})
    },
    // A turn that did not run, with the same words and a new key.
    async sendAgain(named) {
      check()
      const found = find(named)
      if (!found) return null
      const {c, entry} = found
      if (entry.resending) return entry.resending
      const choice = offers(entry)[0]
      if (choice !== 'send_again' && choice !== 'send_new_chat') return null
      entry.resending = again(c, entry).then(
        sent => {
          entry.again = true
          emit(c)
          return sent
        },
        error => {
          entry.resending = null
          throw error
        }
      )
      return entry.resending
    },
    async undo(id) {
      check()
      return undo(chatOf(id))
    },
    async rename(id, title) {
      check()
      await call('chats.rename', {chat: id, title})
      await refresh(chatOf(id))
    },
    async archive(id, archived = true) {
      check()
      await call('chats.archive', {chat: id, archived})
      await refresh(chatOf(id))
    },
    async remove(id) {
      check()
      await call('chats.remove', {chat: id})
      const c = chatOf(id)
      unwatch(c)
      chats.delete(id)
      await outbox.draft(id, null)
      for (const listener of listeners) listener(id)
    },
    // Without a value it reads the draft. With one it keeps it and answers where it stands.
    async draft(id, value) {
      check()
      const c = chatOf(id)
      if (value === undefined) {
        const kept = await outbox.draft(id)
        if (kept?.universe && !c.head) c.universe ??= kept.universe
        return kept
      }
      // A new chat keeps the Universe of its first words, over a switch and over a reload. Empty, it follows again.
      if (!c.head && !c.sending.length && !c.entries.length) {
        c.universe = filled(value) ? (c.universe ?? shell.universe?.id() ?? null) : null
        if (value && c.universe) value = {...value, universe: c.universe}
      }
      // A change by the person ends the undo of the last send.
      if (c.undo && filled(value)) {
        c.undo = null
        emit(c)
      }
      return outbox.draft(id, value)
    },
    /** The Universe of this chat, or null while it has none of its own. */
    universe(id) {
      const c = chats.get(id)
      const own = c?.head?.universe ?? c?.universe
      // One that the computer holds and that names none is the first one's.
      return own && own !== 'none' ? own : c?.head ? firstOf(shell) : null
    },
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    park() {
      for (const c of chats.values()) unwatch(c)
    },
    dispose() {
      reset()
      reader.close()
      off()
      listeners.clear()
    }
  })
}
