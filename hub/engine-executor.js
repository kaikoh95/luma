// @ts-check
// The executing machine's side of Contract U. It imports no Luma file.
//
// Its store holds one row for each operation it reserved or withdrew, and one for each kept event of a
// launch. A reservation is flushed before the effect or the launch, so a machine that stops in between
// answers 'unknown' and never runs the operation again.

const commandFields = [
  'v',
  'operation',
  'run',
  'step',
  'action',
  'version',
  'target',
  'digest',
  'requester',
  'actor',
  'workspace',
  'base',
  'policy',
  'epoch',
  'deadline',
  'receiptId',
  'attempt',
  'needsApprover',
  'approver'
]
const launchFields = [
  'v',
  'operation',
  'run',
  'step',
  'machine',
  'provider',
  'connection',
  'action',
  'version',
  'target',
  'digest',
  'requester',
  'actor',
  'workspace',
  'goal',
  'continuity',
  'inputs',
  'model',
  'effort',
  'mode',
  'permission',
  'routeRevision',
  'budget',
  'epoch',
  'deadline',
  'lostContactMs',
  'needsApprover',
  'approver',
  'bridge',
  'resultTo'
]
const budgetFields = ['calls', 'wallMs', 'outputBytes', 'hold']
const inputFields = ['id', 'revision', 'sha', 'name', 'text']
const nullable = new Set(['base', 'continuity', 'effort', 'approver', 'turn'])
const eventFields = {
  progress: ['text'],
  delta: ['text'],
  prompt: ['prompt', 'text', 'choices', 'expires'],
  usage: ['input', 'output', 'cached', 'source'],
  report: ['text', 'outcome', 'files'],
  stopped: []
}
// What a provider may leave out of an event. What it left out stands nowhere, not even as undefined.
const optionalFields = {usage: ['cacheWrite', 'cost']}
// The longest a poll is held, and the longest while an event of its operation could not be stored yet.
const holdMostMs = 25000
const unstoredHoldMs = 250

const bound = (value, fields) =>
  Boolean(value) && fields.every(field => value[field] !== undefined && (value[field] !== null || nullable.has(field)))
const boundCommand = command => bound(command, commandFields) && (command.input ?? command.textId) != null
// A target's revision is null where the thing has none.
const boundTarget = target => bound(target, ['kind', 'id']) && target.revision !== undefined
const boundLaunch = launch =>
  bound(launch, launchFields) &&
  bound(launch.budget, budgetFields) &&
  bound(launch.resultTo, ['chat', 'turn']) &&
  boundTarget(launch.target) &&
  Array.isArray(launch.inputs) &&
  launch.inputs.every(input => bound(input, inputFields))
const pick = (from, fields) => Object.fromEntries(fields.map(field => [field, structuredClone(from[field])]))
const fieldsOf = (from, type) =>
  pick(from, [...eventFields[type], ...(optionalFields[type] ?? []).filter(field => from[field] !== undefined)])
const refusal = code => ({ok: false, code})
const named = value => typeof value === 'string' && value !== ''
// A standing grant in place of a person (Contract 5.25) counts only where an approver was needed and the grant is
// named whole.
const standingWhole = ({needsApprover, approver}) =>
  needsApprover === true && named(approver.id) && named(approver.digest)

// The machine a command is for. A tab is no machine, so its input has to name the one that has it.
const addressed = ({target, input}, mine) =>
  target.kind === 'machine' ? target.id : (input?.machine ?? (target.kind === 'tab' ? undefined : mine))
const no = (state, code) => ({ok: false, state, code})

export function createExecutor({
  machine,
  store,
  clock,
  limits,
  perform,
  provider,
  authority,
  ready,
  carries = (/** @type {string} */ _id) => false
}) {
  const records = new Map()
  const events = new Map()
  // What only this process knows: the operations it is running now, the answers whose write failed before
  // the provider got them, and the events of a provider that are not stored yet.
  const live = new Map()
  const unsent = new Set()
  const waiting = new Map()
  // The held polls of an operation, woken at a new event and at a change of state.
  const held = new Map()

  function listen(operation) {
    let wake
    const woken = new Promise(resolve => {
      wake = resolve
    })
    if (!held.has(operation)) held.set(operation, new Set())
    held.get(operation).add(wake)
    return {woken, forget: () => held.get(operation)?.delete(wake)}
  }
  function changed(operation) {
    for (const wake of held.get(operation) ?? []) wake()
    held.delete(operation)
  }

  function apply({id, value}) {
    const [kind, operation, seq] = JSON.parse(id)
    if (kind === 'operation') {
      if (value) records.set(operation, JSON.parse(value.text))
      return
    }
    if (!events.has(operation)) events.set(operation, [])
    if (value) events.get(operation)[seq - 1] = JSON.parse(value.text)
    else events.delete(operation)
  }

  // True while the store could not be reopened: what stands is not known, so nothing is answered.
  let unread = false

  function load() {
    unread = true
    const rows = store.open().tables.texts ?? []
    records.clear()
    events.clear()
    for (const [id, value] of rows) apply({id, value})
    unread = false
  }
  const readAgain = () => {
    if (unread) load()
  }

  const row = (key, value) => {
    const id = JSON.stringify(key)
    return {table: 'texts', id, value: value && {id, text: JSON.stringify(value)}}
  }
  const recordRow = (operation, record) => row(['operation', operation], record)

  async function write(changes) {
    try {
      await store.append({entries: [], changes, flush: true})
    } catch (error) {
      // Only the answer may be lost, so read again what stands.
      store.close()
      load()
      throw error
    }
    changes.forEach(apply)
  }

  // Every read that leads to a write runs alone, so a second delivery sees the first one's reservation.
  let queue = Promise.resolve()
  function alone(fn) {
    const next = queue.then(() => {
      readAgain()
      return fn()
    })
    queue = next.catch(() => {})
    return next
  }

  const late = order => clock.now() > order.deadline + limits.clockSkewMs

  // What the machine says before it reserves anything. An answer that is neither null nor a code refuses too.
  function unready(command) {
    if (!ready) return null
    let code
    try {
      code = ready(structuredClone(command))
    } catch {}
    return code === null ? null : refusal(typeof code === 'string' ? code : 'unsupported')
  }

  // The question of an effect before each input. The first no is the answer from then on. A look gives no input, so it
  // does not ask the coordinator.
  function asker(command, {coordinator = true} = {}) {
    /** @type {{ok: boolean, state?: string, code?: string} | null} */
    let refused = null
    function ask() {
      try {
        if (late(command)) return no('blocked', 'expired')
        if (command.epoch < authority.epoch()) return no('unavailable', 'coordinator_offline')
        if (!coordinator) return {ok: true}
        const said = authority.may(structuredClone(command))
        if (said?.ok === true) return {ok: true}
        if (said?.ok === false) return no(said.state, said.code)
      } catch {}
      return no('blocked', 'not_found')
    }
    return () => {
      if (refused) return {...refused}
      const answer = ask()
      if (!answer.ok) refused = {...answer}
      return answer
    }
  }

  // The checks before anything is reserved. A known operation is answered before its deadline is judged:
  // what already ran must not read as expired.
  // carried: a device action for a device that today's hub alone reaches is this machine's work. Nothing else for it
  // is: another command for it would run on this computer.
  function refuse(order, target, known, carried = false) {
    if (target === undefined) return refusal('invalid_input')
    if (target !== machine && !(carried && carries(target))) return refusal('not_found')
    if (order.epoch < authority.epoch()) return refusal('coordinator_offline')
    if (known) {
      if (known.kind === 'withdrawn') return refusal('expired')
      return known.digest === order.digest ? null : refusal('key_reused')
    }
    if (late(order)) return refusal('expired')
    if (order.needsApprover && !order.approver) return refusal('needs_person')
    if (order.approver?.kind === 'standing' && !standingWhole(order)) return refusal('needs_person')
    return null
  }

  async function reserve(operation, record) {
    const run = {controller: new AbortController()}
    live.set(operation, run)
    try {
      await write([recordRow(operation, record)])
    } catch (error) {
      live.delete(operation)
      throw error
    }
    return run
  }

  // The receipt holds what the effect saw and nothing more.
  const receiptOf = (command, seen) => ({
    v: command.v,
    id: command.receiptId,
    operation: command.operation,
    action: command.action,
    version: command.version,
    target: command.target,
    digest: command.digest,
    run: command.run,
    step: command.step,
    epoch: command.epoch,
    executor: {kind: 'machine', machine},
    attempt: command.attempt,
    outcome: seen.outcome,
    proof: seen.proof,
    revision: seen.revision ?? null,
    evidence: seen.evidence ?? null,
    approver: command.approver,
    requester: command.requester,
    at: clock.now()
  })

  // A read on this machine. Nothing is reserved and nothing is stored, so a repeat looks again.
  async function look(command) {
    if (!boundCommand(command)) return refusal('invalid_input')
    const refused = await alone(() => {
      if (records.get(command.operation)?.kind === 'withdrawn') return refusal('expired')
      return refuse(command, addressed(command, machine)) ?? unready(command)
    })
    if (refused) return refused
    let seen
    try {
      seen = await perform(structuredClone(command), {may: asker(command, {coordinator: false})})
    } catch {
      return refusal('unknown_outcome')
    }
    if (typeof seen?.outcome !== 'string') return refusal('unknown_outcome')
    if (seen.outcome !== 'done') return refusal(typeof seen.code === 'string' ? seen.code : 'not_found')
    if (typeof seen.proof !== 'string') return refusal('unknown_outcome')
    return {ok: true, receipt: structuredClone(receiptOf(command, seen)), data: structuredClone(seen.data ?? [])}
  }

  async function run(command) {
    if (!boundCommand(command)) return refusal('invalid_input')
    const {operation} = command
    const early = await alone(async () => {
      const known = records.get(operation)
      const refused = refuse(command, addressed(command, machine), known, command.action.startsWith('devices.run.'))
      if (refused) return refused
      if (!known) {
        const not = unready(command)
        if (not) return not
        await reserve(operation, {kind: 'command', digest: command.digest, receipt: null})
        return null
      }
      if (known.kind !== 'command') return refusal('key_reused')
      if (known.receipt) return {ok: true, receipt: known.receipt}
      return live.has(operation) ? {ok: true, state: 'in-hand'} : refusal('unknown_outcome')
    })
    if (early) return early
    try {
      let seen
      try {
        seen = await perform(structuredClone(command), {may: asker(command)})
      } catch {
        return refusal('unknown_outcome')
      }
      // Only an effect that handed nothing over has no proof to give.
      const nothingSent = seen?.proof === null && (seen.outcome === 'stopped' || seen.outcome === 'failed')
      if (typeof seen?.outcome !== 'string' || (typeof seen.proof !== 'string' && !nothingSent))
        return refusal('unknown_outcome')
      const receipt = receiptOf(command, seen)
      await alone(() => write([recordRow(operation, {...records.get(operation), receipt})]))
      // The words go with this reply alone: the receipt that is kept holds none of them.
      return {ok: true, receipt: structuredClone(receipt), ...(seen.data?.length && {data: structuredClone(seen.data)})}
    } finally {
      live.delete(operation)
    }
  }

  // Stores what the provider reported, oldest first. What cannot be stored stays for the next call.
  async function catchUp(operation) {
    const queue = waiting.get(operation) ?? []
    let news = false,
      failed = false
    while (queue.length) {
      const item = queue[0]
      const record = records.get(operation)
      const kept = events.get(operation) ?? []
      // A failed append may have lost only its answer.
      const stands = item.next && JSON.stringify(kept[item.next.seq - 1]) === JSON.stringify(item.next)
      if (!stands) {
        if (
          record.outcome ||
          (item.type === 'prompt' && kept.some(one => one.type === 'prompt' && one.prompt === item.fields.prompt))
        ) {
          queue.shift()
          continue
        }
        item.next = {seq: kept.length + 1, at: item.at, operation, type: item.type, ...item.fields}
      }
      const outcome = item.type === 'report' ? item.fields.outcome : item.type === 'stopped' ? 'stopped' : null
      if (!stands) {
        const changes = [row(['event', operation, item.next.seq], item.next)]
        if (outcome) changes.push(recordRow(operation, {...record, outcome, at: item.at}))
        try {
          await write(changes)
        } catch {
          failed = true
          break
        }
      }
      queue.shift()
      news = true
      if (outcome) {
        live.get(operation)?.controller.abort()
        live.delete(operation)
      }
    }
    // Woken once for all that came together. Each held poll reads again behind this call.
    if (news) changed(operation)
    return failed
  }

  // Runs alone, after what the provider reported earlier is stored.
  const caughtUp = (operation, fn) =>
    alone(async () => {
      await catchUp(operation)
      readAgain()
      return fn()
    })

  function emit(operation, event) {
    let item
    // A provider does not wait for its events, so none of this may throw or reject to it.
    try {
      if (!Object.hasOwn(eventFields, event.type)) return Promise.resolve()
      item = {type: event.type, fields: fieldsOf(event, event.type), at: clock.now()}
    } catch {
      return Promise.resolve()
    }
    // Queued at once, so it is kept also while the store cannot be read.
    if (!waiting.has(operation)) waiting.set(operation, [])
    waiting.get(operation).push(item)
    // After an append that failed the held polls are woken too: the read of each tries that event again. Only here,
    // so that two polls over a store that keeps failing do not wake each other without end.
    return alone(async () => {
      if (await catchUp(operation)) changed(operation)
    }).catch(() => {})
  }

  async function launch({launch: order, capability = null}) {
    if (!boundLaunch(order)) return refusal('invalid_input')
    const {operation} = order
    return alone(async () => {
      const known = records.get(operation)
      const refused = refuse(order, order.machine, known)
      if (refused) return refused
      if (known) return known.kind === 'launch' ? {ok: true, state: 'known'} : refusal('key_reused')
      if (!provider.consented(order.provider)) return refusal('target_not_granted')
      if (!provider.installed(order.provider).ok) return refusal('unsupported')
      if (provider.revision(order.provider, order.model) !== order.routeRevision) return refusal('stale_revision')
      if (!provider.modes(order.provider, order.model).includes(order.mode)) return refusal('unsupported')
      const started = await reserve(operation, {
        kind: 'launch',
        digest: order.digest,
        outcome: null,
        at: null,
        stopping: false,
        dropped: false,
        answers: []
      })
      const {signal} = started.controller
      try {
        // The capability goes to the provider and is kept nowhere.
        started.handle = provider.start(structuredClone(order), {
          emit: event => emit(operation, event),
          signal,
          capability
        })
      } catch {
        live.delete(operation)
        return refusal('unknown_outcome')
      }
      clock
        .sleep(order.deadline + limits.clockSkewMs + 1 - clock.now(), signal)
        .then(() => stop({operation}))
        .catch(() => {})
      return {ok: true, state: 'started'}
    })
  }

  // With wait, a poll that finds nothing new is held until there is an event, the state changes or wait is over. It
  // waits outside the queue, so it holds up no other call.
  async function poll({operation, after, wait = 0}) {
    const until = clock.now() + Math.min(wait > 0 ? wait : 0, holdMostMs)
    let first
    for (;;) {
      let next
      const reply = await caughtUp(operation, () => {
        const record = records.get(operation)
        if (record?.kind !== 'launch') return refusal('not_found')
        const state = record.outcome
          ? 'ended'
          : record.stopping
            ? 'stopping'
            : live.has(operation)
              ? 'running'
              : 'reserved'
        const found = structuredClone((events.get(operation) ?? []).filter(one => one.seq > after))
        first ??= state
        // Listened for here, so that nothing falls between this read and the wait.
        if (!found.length && state === first && state !== 'ended' && clock.now() < until) next = listen(operation)
        return {ok: true, state, events: found}
      })
      if (!next) return reply
      const timer = new AbortController()
      // While an event of this operation is not stored yet, the poll looks again after a short beat.
      const most = waiting.get(operation)?.length ? unstoredHoldMs : holdMostMs
      await Promise.race([next.woken, clock.sleep(Math.min(until - clock.now(), most), timer.signal).catch(() => {})])
      timer.abort()
      next.forget()
    }
  }

  function stop({operation}) {
    return caughtUp(operation, async () => {
      const record = records.get(operation)
      if (record?.kind !== 'launch') return {ok: true, state: 'none'}
      if (record.outcome) return {ok: true, state: 'ended'}
      if (!record.stopping) {
        await write([recordRow(operation, {...record, stopping: true})])
        changed(operation)
      }
      const running = live.get(operation)
      if (running && !running.stopSent) {
        running.stopSent = true
        running.handle.stop()
      }
      return {ok: true, state: 'stopping'}
    })
  }

  function answer({operation, prompt, decision, choice, expired}) {
    return caughtUp(operation, async () => {
      const record = records.get(operation)
      if (record?.kind !== 'launch') return refusal('not_found')
      const stored = record.answers.find(one => one.prompt === prompt)
      const key = JSON.stringify([operation, prompt])
      if (stored && (stored.decision !== decision || stored.choice !== choice)) return refusal('card_changed')
      if (stored && !unsent.has(key)) return {ok: true, repeated: true}
      if (record.outcome) return refusal('expired')
      if (!stored && !events.get(operation)?.some(one => one.type === 'prompt' && one.prompt === prompt))
        return refusal('not_found')
      const running = live.get(operation)
      if (!running) return refusal('unknown_outcome')
      // Stored before it is given, so the provider gets it once at most.
      if (!stored) {
        unsent.add(key)
        await write([recordRow(operation, {...record, answers: [...record.answers, {prompt, decision, choice}]})])
      }
      unsent.delete(key)
      running.handle.answer({operation, prompt, decision, choice, expired})
      return {ok: true, repeated: false}
    })
  }

  function lookup({operation}) {
    return caughtUp(operation, () => {
      /**
       * @param {string} name
       * @param {any} [value]
       */
      const found = (name, value = null) => ({ok: true, found: name, value: structuredClone(value)})
      const record = records.get(operation)
      if (!record || record.kind === 'withdrawn') return found('none')
      if (record.receipt) return found('receipt', record.receipt)
      if (!record.outcome) return found(live.has(operation) ? 'running' : 'reserved')
      if (record.dropped) return found('reserved')
      const kept = events.get(operation)
      const report = record.outcome === 'stopped' ? null : kept.findLast(one => one.type === 'report')
      const usage = kept.findLast(one => one.type === 'usage')
      return found('report', {
        text: report?.text ?? null,
        outcome: record.outcome,
        files: report?.files ?? [],
        usage: usage ? fieldsOf(usage, 'usage') : null,
        at: record.at
      })
    })
  }

  function withdraw({operation}) {
    return alone(async () => {
      const record = records.get(operation)
      if (record && record.kind !== 'withdrawn') return {ok: true, state: 'too-late'}
      if (!record) await write([recordRow(operation, {kind: 'withdrawn'})])
      return {ok: true, state: 'withdrawn'}
    })
  }

  function acknowledge({operation}) {
    return caughtUp(operation, async () => {
      const record = records.get(operation)
      if (record?.outcome && !record.dropped) {
        await write([
          ...(events.get(operation) ?? []).map(one => row(['event', operation, one.seq], null)),
          recordRow(operation, {...record, dropped: true})
        ])
      }
      return {ok: true}
    })
  }

  load()
  const functions = {do: run, look, launch, poll, stop, answer, lookup, withdraw, acknowledge}
  const receive = async ({op, body}) => (Object.hasOwn(functions, op) ? functions[op](body) : refusal('unsupported'))
  return {...functions, receive}
}
