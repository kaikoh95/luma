// The run owner (Contract O): the one place that calls the parts. It imports no part, only the words of the engine
// and its identities. Everything it must remember goes through the journal, so a restart reads it back.
import {
  asks,
  actorKey,
  contractVersion,
  counted as countedSteps,
  deadDispatch,
  fromConnection,
  limits,
  moves,
  nextSentences,
  pageData,
  personTitle,
  refusal,
  replacedBy,
  requesterOf,
  result,
  resultOf,
  turnEnded,
  whole,
  goneWhole,
  taken
} from './engine-contract.js'
import {canonical, keyed, operationId, sha} from './engine-identity.js'
import {restriction} from './engine-isolation.js'
import {askOn, ofDraft, ofSchedule, ownMode, runMode} from './engine-levels.js'
import {openingHome} from './universe-home.js'
import {inReach} from './universe-reach.js'
import {fullMode, markOf, ofConnection} from './step-marks.js'
import {choose as chooseSetting, choiceOf} from './provider-choices.js'
import {aiNeeded} from './engine-ai.js'

// Why a driver may write no more: a stop, a pause, a hold on its connection, a new epoch or a refusal of the gate.
export class Halted extends Error {
  constructor(state, code) {
    super('halted: ' + state)
    this.state = state
    this.code = code
  }
}

const PARTS = [
  'journal',
  'access',
  'isolation',
  'registry',
  'operations',
  'limits',
  'activity',
  'gate',
  'handoffs',
  'cards',
  'context',
  'turns',
  'routes',
  'machine',
  'bridge',
  'scheduler',
  'control',
  'reconcile'
]
const UNAVAILABLE = ['machine_offline', 'coordinator_offline']

const refOf = r => ({
  kind: r.kind,
  id: r.id,
  account: r.account.id,
  machine: r.machine,
  grant: r.grant,
  origin: r.origin
})
const connectionOf = r => (r.origin !== 'none' ? r.origin.connection : r.kind === 'connection' ? r.id : 'none')
const routeOf = via =>
  via === 'app' || via === 'local'
    ? 'direct'
    : via === 'hosted' || via === 'bridge'
      ? via
      : via === 'schedule'
        ? 'none'
        : 'relay'
const draftIdOf = operation => 'draft_' + operation.slice(3)
// A read on a machine is judged and driven like web.read, whatever its retry says (Contract O).
const onMachine = row => row?.effect === 'read' && row.executors?.[0] === 'machine'
const isTypedRead = row => row?.effect === 'read' && row.retry !== 'keyed' && !onMachine(row)
// A schedule that starts words runs a turn under its own kind.
const isTurn = run => run.kind === 'turn' || run.kind === 'schedule'
// A result that nothing goes on from by itself. A blocked run with no problem is a paused one.
const ownerSurface = r =>
  (r.kind === 'coordinator' || r.kind === 'web') && r.account.standing === 'owner' && r.origin === 'none'
// What a driver may still write once a stop or a hold stands (Contract O, THE RUN HANDLE).
const CLAIMED = ['stop.confirmed', 'withdrawn', 'launch.settled', 'call.settled', 'handoff.closed']
const claimable = (entry, entries) =>
  CLAIMED.includes(entry.type) ||
  (entry.type === 'state' &&
    (['unknown', 'reported', 'failed', 'stopped'].includes(entry.to) ||
      (entry.from === 'waiting' && entry.to === 'running' && entries.some(e => e.type === 'handoff.closed'))))
const isFinal = shown => !['running', 'waiting'].includes(shown.state) && !(shown.state === 'blocked' && !shown.problem)

const stepOpened = (index, row, target, input, required = true) => ({
  type: 'step.opened',
  index,
  action: row.id,
  title: row.title,
  required,
  machine: input.machine ?? null,
  provider: input.provider ?? null,
  inputRevision: target.revision ?? null
})

// The bound that is handed to the gate, filled as if no press were needed (Contract N).
function askFor(row, input, flow) {
  // A workflow is sized by its machine steps, however it was started.
  if (flow) {
    const machineSteps = flow.steps?.filter(s => s.action === 'tasks.run' || s.kind === 'step').length ?? 0
    return {...asks.workflow, dispatches: asks.workflow.dispatches * machineSteps}
  }
  if (!row) return asks.command
  if (isTypedRead(row)) return null
  if (row.id === 'luma.ask') return asks.words
  if (row.id === 'tasks.run') return asks.dispatch
  if (row.effect === 'draft') return {...asks.draft, draftBytes: Buffer.byteLength(canonical(input))}
  if (row.id === 'web.read') return asks.address
  return asks.command
}

const callOf = fields => ({
  point: 'admit',
  channel: null,
  requester: null,
  entry: 'start',
  action: null,
  input: null,
  key: null,
  fresh: null,
  separateFrom: null,
  chat: null,
  base: null,
  deadline: null,
  minted: false,
  review: false,
  run: null,
  universe: null,
  origin: null,
  operation: null,
  handoff: null,
  admission: null,
  ask: null,
  about: null,
  ...fields
})

// Why a workflow from before asks while an old link is paired, and the way to end that.
const OLD_LINK =
  'An old link is still paired. Remove it or pair it again, and your workflows run without asking. Settings → Devices'

export function createEngine({ports, parts}) {
  const missing = PARTS.filter(name => !parts?.[name])
  if (missing.length) throw new Error('The engine is missing parts: ' + missing.join(', '))
  const {journal, access, isolation, registry, operations, gate, activity, handoffs, products} = {
    ...parts,
    products: ports.products
  }
  const {clock, newId} = ports
  const ownFull = parts.ownFull ?? (() => null)
  const view = journal.view
  const inFlight = new Map()
  // The first call of a turn that was admitted here, and the signal of each run that has a driver.
  // granted: the standing grant that let an ask through, for the receipt of its answer. Memory only.
  const granted = new Map(),
    firstCalls = new Map(),
    signals = new Map()
  // The one sleep until the next card runs out.
  let timer = null,
    timerAt = null,
    closed = false,
    epoch = ports.authority.epoch()
  // What the engine writes about runs that no one asked for now stands under Luma's own name.
  const luma = {
    kind: 'coordinator',
    id: ports.machineId,
    account: {id: 'none'},
    workspace: 'none',
    machine: ports.machineId,
    grant: 'none',
    origin: 'none'
  }

  // ------------------------------------------------------------------ one append
  // The entries of a part carry their type and body. The head is filled here (Contract J, WHO FILLS AN ENTRY),
  // and the states that this append moves are followed, so that the run's state comes out of whole(steps).
  function writer(at, by) {
    const entries = [],
      changes = [],
      runs = new Map(),
      stepsBy = new Map(),
      owners = new Map(),
      digests = new Map()
    const runOf = id => {
      if (!runs.has(id)) {
        const stored = at.run(id)
        runs.set(
          id,
          stored && {
            state: stored.state,
            asked: stored.asked,
            requester: stored.requester,
            workspace: stored.workspace,
            account: stored.account
          }
        )
      }
      return runs.get(id)
    }
    const stepsOf = id => {
      // New rows that this append moves. A receipt in them is the stored one and is only read.
      if (!stepsBy.has(id)) stepsBy.set(id, at.stepRows(id))
      return stepsBy.get(id)
    }
    // Contract O, A STEP THAT A LATER ONE REPLACED (engine-contract.js, replacedBy). The digest of an operation that
    // this append reserves is not in the view yet.
    const digest = operation => digests.get(operation) ?? at.operation(operation)?.digest
    const counted = id => countedSteps(at, at.run(id), stepsOf(id), digest)
    const replaced = (id, step) => replacedBy(at, at.run(id), stepsOf(id), step, digest)
    // as: the owner of an operation that is reserved again. The newest reservation counts, not the one the view holds.
    function add(list, where = {}, as = null) {
      for (const given of list) {
        const operation = given.operation ?? where.operation ?? null
        const run = given.run ?? where.run ?? null
        const step = given.step ?? where.step ?? null
        const owner = as || (operation && (owners.get(operation) ?? at.operation(operation))) || (run && runOf(run))
        const entry = {
          ...given,
          epoch: ports.authority.epoch(),
          workspace: owner ? owner.workspace : by.workspace,
          account: owner ? owner.account : by.account.id,
          requester: owner ? owner.requester : refOf(by),
          run,
          step,
          operation
        }
        entries.push(entry)
        follow(entry)
      }
      // Before anything that could end the run in this same append.
      for (const run of new Set(list.filter(e => e.type === 'launch.settled').map(e => e.run ?? where.run)))
        leftBehind(at, writing, run)
    }
    function follow(entry) {
      const {type, run, operation} = entry
      if (type === 'run.opened') {
        runs.set(run, {
          state: 'running',
          asked: entry.asked,
          requester: entry.requester,
          workspace: entry.workspace,
          account: entry.account
        })
        stepsBy.set(run, [])
      } else if (type === 'operation.reserved') {
        owners.set(operation, {requester: entry.requester, workspace: entry.workspace, account: entry.account})
        digests.set(operation, entry.digest)
        const step = run && stepsOf(run).find(s => s.index === entry.step)
        if (step) step.operation = operation
      } else if (type === 'step.opened')
        stepsOf(run).push({
          index: entry.index,
          action: entry.action,
          required: entry.required,
          operation,
          state: 'running',
          receipt: null
        })
      else if (type === 'state') {
        const row = entry.of === 'run' ? runOf(run) : stepsOf(run).find(s => s.index === entry.of)
        if (row) {
          row.state = entry.to
          row.reason = entry.reason
        }
      } else if (type === 'effect.settled' || type === 'launch.settled' || type === 'read') {
        const step = run && stepsOf(run).find(s => s.index === entry.step)
        if (step) step.receipt = entry.receipt
      }
    }
    // One step to another state. A step that already stands there gets no entry.
    function move(run, index, to, reason = null) {
      const step = stepsOf(run).find(s => s.index === index)
      if (!step || step.state === to) return
      // A launch that goes to unknown leaves its page reads behind, before its step moves: the run still goes then.
      if (to === 'unknown' && step.operation && at.intents(step.operation).some(i => i.type === 'launch.intended'))
        leftBehind(at, writing, run)
      add([{type: 'state', of: index, from: step.state, to, reason}], {run, step: index, operation: step.operation})
    }
    function moveRun(run, to, reason = null) {
      const stored = runOf(run)
      if (stored.state === to) {
        // A blocked run that gets its reason: there is no move from blocked to blocked, so it goes by way of running.
        if (to !== 'blocked' || !reason || stored.reason) return
        add([{type: 'state', of: 'run', from: 'blocked', to: 'running', reason: null}], {run})
        add([{type: 'state', of: 'run', from: 'running', to, reason}], {run})
        return
      }
      add([{type: 'state', of: 'run', from: stored.state, to, reason}], {run})
    }
    // The run's state follows its steps. An asked step that is not opened yet keeps the run from ending.
    function roll(run, reason = null) {
      const steps = counted(run)
      let to = whole(steps)
      // A message that went whole to a program is answered by it, and nothing calls that answer unchecked.
      if (to === 'reported' && goneWhole(view, view.run(run))) to = 'done'
      if ((to === 'done' || to === 'reported') && runOf(run).asked.some(index => !steps.some(s => s.index === index)))
        to = 'running'
      const clean = to === 'done' || to === 'reported' || to === 'running' || to === 'waiting'
      // moves has no way from waiting to unknown: the run is written to running first, in the same append.
      if (to === 'unknown' && runOf(run).state === 'waiting') moveRun(run, 'running')
      // The reason is that of whole(steps), not of the step that happened to end last.
      moveRun(
        run,
        to,
        clean
          ? null
          : to === 'unknown'
            ? 'unknown_outcome'
            : (steps.find(s => s.required && s.state === to)?.reason ?? reason)
      )
      return to
    }
    const writing = {
      entries,
      changes,
      add,
      move,
      moveRun,
      roll,
      stepsOf,
      counted,
      replaced,
      runOf,
      ended: [],
      held: new Map(),
      goOn: new Set()
    }
    return writing
  }

  // The run that a workflow as a step of an ask opened: its head names the step's operation (Contract O, A WORKFLOW
  // AS A STEP OF AN ASK).
  const childRun = (at, operation) =>
    at
      .run(at.operation(operation)?.run)
      ?.children.find(id => at.run(id).operation === operation && at.run(id).kind === 'workflow') ?? null

  // Both runs wait and go on together, and the append that ends the workflow ends the step and settles it.
  function follows(at, w) {
    const moved = w.entries.filter(e => e.type === 'state' && e.of === 'run')
    for (const id of new Set(moved.map(e => e.run))) {
      const child = at.run(id)
      if (child?.kind !== 'workflow' || !child.parent) continue
      const {parent, operation} = child
      const step = w.stepsOf(parent).find(s => s.operation === operation)
      if (!step || FINAL.includes(step.state)) continue
      const {to, reason = null} = moved.findLast(e => e.run === id)
      // A paused workflow has not ended and asks nobody.
      if (to === 'blocked' && !reason) continue
      const own = () => w.stepsOf(parent).find(s => s.index === 0)
      const others = () => w.stepsOf(parent).some(s => s.index && s.index !== step.index && s.state === 'waiting')
      if (to === 'waiting') {
        if (step.state !== 'running') continue
        w.move(parent, step.index, 'waiting')
        if (own().state === 'running') w.move(parent, 0, 'waiting')
        w.roll(parent)
        continue
      }
      if (to === 'running' && !moves[step.state].includes('running')) continue
      // moves has no way from waiting to done, reported or unknown.
      if (!moves[step.state].includes(to) && step.state !== to) w.move(parent, step.index, 'running')
      if (own().state === 'waiting' && !others()) w.move(parent, 0, 'running')
      if (to === 'running') {
        w.move(parent, step.index, 'running')
        w.roll(parent)
        continue
      }
      const stored = at.operation(operation)
      const receipt =
        to === 'done' || to === 'reported'
          ? {...coordinatorReceipt(stored, parent, step.index), outcome: to, proof: 'read_back'}
          : null
      if (receipt) w.add([{type: 'effect.settled', receipt}], {run: parent, step: step.index, operation})
      w.move(parent, step.index, to, reason)
      w.add(activity.effect(activityRow(at, stored, to, receipt?.id)).entries, {
        run: parent,
        step: step.index,
        operation
      })
      after(at, w, operation, reason)
      w.goOn.add(parent)
    }
  }
  const coordinatorReceipt = (stored, run, step) => ({
    v: contractVersion,
    id: newId('rcpt_'),
    operation: stored.operation,
    action: stored.action,
    version: stored.version,
    target: stored.target,
    digest: stored.digest,
    run,
    step,
    epoch: ports.authority.epoch(),
    executor: {kind: 'coordinator', machine: ports.machineId},
    attempt: 1,
    revision: null,
    evidence: null,
    approver: null,
    requester: stored.requester,
    at: clock.now()
  })

  // Nobody tells the engine of a new epoch. It ends what was issued under an earlier one.
  function seeEpoch() {
    const now = ports.authority.epoch()
    if (now <= epoch) return
    epoch = now
    parts.bridge.close({epoch: now}, 'epoch')
    for (const [run, controller] of signals)
      if (view.operation(view.run(run).operation).admission.epoch < now) controller.abort()
  }

  // One transaction. What fn returns is the answer, and what it put into the writer is appended.
  // The owner's surfaces, and runs they asked for, go ahead. A connection and its runs never do, their stop included.
  function laneOf(by) {
    const asked = by.kind === 'run' ? view.run(by.id)?.requester : null
    return ownerSurface(by) ||
      (asked && (asked.kind === 'coordinator' || asked.kind === 'web') && asked.origin === 'none')
      ? 'owner'
      : 'usual'
  }
  async function append(by, fn, {flush = true, lane = laneOf(by)} = {}) {
    if (closed) throw new Halted('unavailable', 'coordinator_offline')
    seeEpoch()
    let ended = [],
      held = new Map(),
      goOn = new Set()
    let raised = false
    const value = await journal.transact(
      at => {
        // Also one that was queued before close() writes nothing.
        if (closed) throw new Halted('unavailable', 'coordinator_offline')
        const w = writer(at, by)
        const answer = fn(at, w)
        holds(at, w)
        follows(at, w)
        ended = w.ended
        held = w.held
        goOn = w.goOn
        raised = w.entries.some(entry => entry.type === 'handoff.raised')
        return {entries: w.entries, changes: w.changes, value: answer}
      },
      {flush, lane}
    )
    // The bridge of a held connection closes after the append that says so, that of a run after its last.
    for (const [connection, state] of held) {
      for (const [run, controller] of signals)
        if (connectionOf(view.run(run).requester) === connection) controller.abort()
      parts.bridge.close({connection}, state)
    }
    for (const run of ended) {
      signals.get(run)?.abort()
      signals.delete(run)
      parts.bridge.close({run}, 'ended')
    }
    if (raised) arm()
    for (const run of goOn) answeredByStep(run).catch(() => {})
    return value
  }
  // web.read and a read on a machine: one read with a receipt, no effect to look for, read again by a continue.
  const readsAgain = action => action === 'web.read' || onMachine(registry.action(action))
  const requesterFor = operation =>
    requesterOf({requester: operation.requester, workspace: operation.workspace}, operation.admission)
  const inputOf = operation => JSON.parse(view.text(operation.input).text)

  // ------------------------------------------------------------------ the end of a step and of a run
  function addressOf(address) {
    if (typeof address !== 'string') return null
    let host = ''
    try {
      host = new URL(address).hostname
    } catch {}
    // Contract L: an IP literal stands whole, one of version 6 in its brackets.
    const literal = host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)
    return {
      domain: literal ? host : host.replace(/\.$/, '').split('.').slice(-2).join('.'),
      digest: keyed(ports.secret, 'address', address),
      length: address.length
    }
  }
  function activityRow(
    at,
    operation,
    state,
    receipt,
    address = operation.input ? inputOf(operation).address : undefined
  ) {
    return {
      connection: connectionOf(operation.requester),
      action: operation.action,
      target: operation.target.id,
      state,
      receipt: receipt ?? 'none',
      route: routeOf(operation.admission?.via),
      count: 1,
      address: addressOf(address)
    }
  }
  // Reservations that were settled at their bound, when an unknown run gets its figure after all.
  const settledBefore = (run, operation, log) =>
    log
      .filter(
        e =>
          e.type === 'limit.reserved' &&
          e.operation === operation &&
          log.findLast(s => s.type === 'limit.settled' && s.reservation === e.reservation)?.bound === true
      )
      .map(
        ({
          reservation,
          actor,
          parent,
          runs,
          dispatches,
          calls,
          wallMs,
          outputBytes,
          money,
          raises,
          asks: asked,
          drafts,
          draftBytes,
          addresses,
          fetches,
          webBytes,
          localMs
        }) => ({
          reservation,
          actor,
          parent,
          runs,
          dispatches,
          calls,
          wallMs,
          outputBytes,
          money,
          raises,
          asks: asked,
          drafts,
          draftBytes,
          addresses,
          fetches,
          webBytes,
          localMs
        })
      )
  // What was used of each open reservation of the run (Contract L). One that holds only a place used nothing.
  function settle(at, w, run, operationIds, lost = false, extra = {}) {
    // The log of the run is read only where it is asked for, and once: the unknown run that gets its figure after
    // all, and the reservation of a later attempt. A command of a long run asks for neither.
    let read = null
    const log = () => (read ??= journal.after(run, 0))
    for (const operation of operationIds) {
      const open = at.reservations(operation)
      // A step that was unknown may stand in a paused run that is blocked.
      const unknown = () =>
        at.run(run)?.state === 'unknown' || at.steps(run).some(s => s.operation === operation && s.state === 'unknown')
      for (const held of open.length || !unknown() ? open : settledBefore(run, operation, log())) {
        const {reservation, actor, parent, run: _run, at: since, ...bound} = held
        if (w.entries.some(e => e.type === 'limit.settled' && e.reservation === reservation)) continue
        const placeOnly = Object.entries(bound).every(([name, value]) => (name === 'runs' ? value === 1 : !value))
        // The reservation of a later attempt counts that attempt's launch alone.
        let seq = null
        const from = () =>
          (seq ??= log().find(e => e.type === 'limit.reserved' && e.reservation === reservation)?.seq ?? 0)
        const intents = at
          .intents(operation)
          .filter(i => i.type !== 'launch.intended' || at.launch(i.body.launch.operation).seq > from())
        const count = type => intents.filter(intent => intent.type === type).length
        const wallMs = intents.length ? clock.now() - intents[0].at : 0
        const {outputBytes, cut} = came(at, w, run, operation, from)
        const used =
          (lost || cut || w.lost === operation) && !placeOnly
            ? null
            : {
                runs: 0,
                dispatches: placeOnly ? 0 : count('launch.intended'),
                calls: placeOnly ? 0 : count('call.intended'),
                wallMs: placeOnly ? 0 : wallMs,
                outputBytes: placeOnly ? 0 : outputBytes,
                money: null,
                raises: bound.raises,
                asks: bound.asks,
                drafts: bound.drafts,
                draftBytes: bound.draftBytes,
                addresses: bound.addresses,
                fetches: 0,
                webBytes: 0,
                localMs: bound.localMs && !placeOnly ? wallMs : 0,
                ...(placeOnly ? {} : extra)
              }
        w.add(parts.limits.settle(at, reservation, used).entries, {run, operation})
      }
    }
  }
  // Contract O, 6: an unknown run holds no place, so the append that makes it unknown settles what it holds. A run
  // that goes on beside its unknown step keeps it. A later reconcile still settles the step.
  function unheld(at, w, run) {
    if (w.runOf(run).state === 'unknown') settle(at, w, run, at.run(run).operations, true)
  }
  // Contract L: the bytes of the replies and reports of an operation, those of this append with them, and whether a
  // call of it was cancelled or lost, so that no figure of it is known.
  // from(): the seq of the reservation that counts, asked only where the operation has a launch.
  function came(at, w, run, operation, from) {
    const calls = (at.run(run)?.calls ?? []).map(id => at.call(id)).filter(call => call.operation === operation)
    const launches = (at.run(run)?.launches ?? [])
      .map(id => at.launch(id))
      .filter(l => l.operation === operation && l.seq > from())
    const now = w.entries.filter(
      e => e.operation === operation && (e.type === 'call.settled' || e.type === 'launch.settled')
    )
    const texts = new Set(
      [
        ...calls.map(c => c.settled?.reply),
        ...launches.map(l => l.settled?.report),
        ...now.map(e => e.reply ?? e.report)
      ].filter(Boolean)
    )
    const outputBytes = [...texts].reduce(
      (sum, id) => sum + ((w.changes.find(c => c.table === 'texts' && c.id === id)?.value ?? at.text(id))?.bytes ?? 0),
      0
    )
    const cut = [...calls.map(c => c.settled?.outcome), ...now.map(e => e.outcome)].some(
      o => o === 'cancelled' || o === 'lost'
    )
    return {outputBytes, cut}
  }
  // After a step moved: the run's state follows, and a run that is over gives back what it still holds.
  function close(at, w, runId, {reason = null, lost = false, extra} = {}) {
    const state = w.roll(runId, reason)
    if (state === 'running' || state === 'waiting') return
    const open = at.run(runId)?.operations ?? []
    const added = w.entries
      .filter(entry => entry.type === 'operation.reserved' && entry.run === runId)
      .map(entry => entry.operation)
    settle(at, w, runId, [...new Set([...open, ...added])], lost, extra)
    w.ended.push(runId)
  }
  // A paused run that stands blocked over a step at unknown: the view still says unknown until this append is stored.
  const overUnknown = (at, operation) => {
    const {run, step} = at.operation(operation),
      running = at.run(run)
    return (
      running.state === 'blocked' &&
      !!running.paused &&
      view.steps(run).find(s => s.index === step)?.state === 'unknown'
    )
  }
  // A pause that stands leaves a run blocked that a reconcile settles, whatever its steps say. One continue then goes
  // on, or ends it.
  function stays(at, w, operation) {
    const {run} = at.operation(operation),
      running = at.run(run)
    // A stop wins over a pause: what follows ends the run as its steps and the stop say.
    if (running.stop || !running.paused || !(running.state === 'unknown' || overUnknown(at, operation))) return false
    if (
      w.stepsOf(run).some(s => ['running', 'waiting', 'unknown'].includes(s.state)) ||
      w.counted(run).some(holdsReason)
    )
      return false
    settle(at, w, run, [operation])
    if (running.state !== 'blocked') w.moveRun(run, 'blocked')
    return true
  }
  // The last model call of a turn is settled, or its answer opened a step and only its call.settled is missing: this
  // append then holds it. False for a call that was lost or that opened nothing.
  function callAnswered(at, w, run) {
    const running = at.run(run)
    const call = running.calls.filter(id => at.call(id).operation === running.operation).at(-1)
    const settled = call && at.call(call).settled
    if (settled?.outcome === 'lost') return false
    if (!call || settled) return true
    const log = journal.after(run, 0)
    const asked = log.findLast(e => e.type === 'call.intended' && e.call === call).seq
    if (!log.some(e => e.seq > asked && ((e.type === 'step.opened' && e.index) || e.type === 'handoff.raised')))
      return false
    w.add(
      [
        {
          type: 'call.settled',
          call,
          outcome: 'answered',
          kept: false,
          partial: false,
          reply: null,
          usage: {
            input: 'unknown',
            cacheRead: 'unknown',
            cacheWrite: 'unknown',
            output: 'unknown',
            reasoning: 'unknown',
            source: 'unknown'
          }
        }
      ],
      {run, step: 0, operation: running.operation}
    )
    return true
  }
  // WHAT A RECONCILE DOES WITH A TURN (Contract O). Its own step has no effect: where it stands at unknown behind the
  // step that the turn ended on, the append that settles that step settles it too. A lost model call stays unknown,
  // since only a new request pays again. Answers whether it was that case.
  function turnSettled(at, w, operation) {
    const {run, step} = at.operation(operation),
      running = at.run(run)
    if (!step || view.steps(run).find(s => s.index === 0)?.state !== 'unknown') return false
    const steps = w.stepsOf(run),
      own = steps.find(s => s.index === 0)
    if (own.state !== 'unknown' || steps.some(s => s.index && ['unknown', 'running', 'waiting'].includes(s.state)))
      return false
    if (!callAnswered(at, w, run)) return false
    const last = steps.find(s => s.index === step)
    // After a hand-over, a press or a choice the step is the turn's answer.
    if (HANDED.includes(last.action) || last.approval || at.answered(operation, ['ambiguity', 'question'])?.choice) {
      const done = ['done', 'reported'].includes(last.state)
      ending(at, w, running.operation, {
        state: done ? 'done' : last.state,
        code: done ? null : last.reason,
        reply: null,
        entries: [],
        changes: []
      })
      return true
    }
    // Else the turn has still to speak about the result: one continue takes it up again.
    if (running.stop) {
      end(at, w, running.operation, 'stopped', null)
      return true
    }
    if (!running.paused) w.add([{type: 'paused', by: refOf(luma)}], {run})
    w.move(run, 0, 'blocked')
    w.moveRun(run, 'blocked')
    return true
  }
  // The steps whose own run or launch is the turn's answer.
  const HANDED = ['tasks.run', 'automations.run']
  // A required step that ended blocked for a reason, or unavailable: its run shows that, whatever pause stands.
  const holdsReason = step =>
    step.required && (step.state === 'unavailable' || (step.state === 'blocked' && !!step.reason))
  // The turn's own step stood still behind a hand-over that was blocked, and the owner's continue took both up again.
  // The append that ends the dispatch settles the own step with it, with no model call (Contract O, 6).
  function ownFollows(at, w, operation) {
    const {run, step} = at.operation(operation),
      running = at.run(run)
    if (!step || inFlight.has(running.operation)) return false
    const steps = w.stepsOf(run),
      own = steps.find(s => s.index === 0),
      last = steps.find(s => s.index === step)
    if (
      own.state !== 'running' ||
      last.action !== 'tasks.run' ||
      steps.some(s => s.index && ['running', 'waiting'].includes(s.state))
    )
      return false
    if (![...journal.after(run, 0), ...w.entries].some(e => e.type === 'continued' && e.step === step)) return false
    const done = ['done', 'reported'].includes(last.state)
    ending(at, w, running.operation, {
      state: done ? 'done' : last.state,
      code: done ? null : last.reason,
      reply: null,
      entries: [],
      changes: []
    })
    return true
  }
  // What follows a step that ended. A command ends with its steps. In a turn or a workflow only the step's own
  // reservation is given back here: the run's, its place among them, when the run ends.
  function after(at, w, operation, reason) {
    const stored = at.operation(operation),
      running = at.run(stored.run)
    // A bridge step of a command gives back its own while the run goes on. close() gives back the rest.
    if (
      running.kind === 'command' &&
      !(stored.origin === 'bridge' && ['running', 'waiting'].includes(w.roll(stored.run, reason)))
    )
      return stays(at, w, operation) ? undefined : close(at, w, stored.run, {reason})
    if (operation !== running.operation) settle(at, w, stored.run, [operation])
    if (stays(at, w, operation)) return
    const behind = overUnknown(at, operation)
    // A workflow at unknown whose step a reconcile settles has no driver. With steps still to open it is blocked
    // until the owner continues: no next provider starts by itself. Else it ends as its steps say.
    // A stop that stands wins.
    if (running.kind === 'workflow' && (running.state === 'unknown' || behind)) {
      const steps = w.counted(stored.run),
        state = whole(steps)
      const left = running.asked.some(index => !steps.some(s => s.index === index))
      if (left && (state === 'done' || state === 'reported')) {
        if (!running.stop) w.moveRun(stored.run, 'blocked')
        else {
          w.moveRun(stored.run, 'stopped')
          settle(at, w, stored.run, running.operations)
          w.ended.push(stored.run)
        }
      } else if (state !== 'unknown') close(at, w, stored.run, {reason})
    }
    if (isTurn(running) && (turnSettled(at, w, operation) || ownFollows(at, w, operation))) return
    if (running.kind === 'workflow' || isTurn(running)) stands(at, w, stored, isTurn(running))
    if (!isTurn(running)) return
    const steps = w.stepsOf(stored.run),
      going = step => ['running', 'waiting'].includes(step.state)
    const own = steps.find(s => s.index === 0)
    if (!going(own) && !steps.some(s => s.required && going(s)))
      close(at, w, stored.run, {reason: own.state === 'unknown' ? 'unknown_outcome' : reason})
  }
  // No provider and no driver's step is at work in a turn or a workflow. While a bridge call's card is all that is
  // open the run waits, a turn's own step with it. Once the last has ended the run goes on, as after an approve.
  function stands(at, w, ended, turn) {
    const run = ended.run,
      steps = w.stepsOf(run)
    if (steps.some(s => s.state === 'running' && !(turn && s.index === 0))) return
    if (!['running', 'waiting'].includes(w.runOf(run).state)) return
    if (steps.some(s => s.state === 'waiting' && s.required && at.operation(s.operation)?.origin === 'bridge')) {
      if (turn) w.move(run, 0, 'waiting')
      w.roll(run)
    } else if (ended.origin === 'bridge' && !steps.some(s => s.state === 'waiting' && (s.index || !turn))) {
      if (turn && steps.find(s => s.index === 0).state === 'waiting') w.move(run, 0, 'running')
      w.moveRun(run, 'running')
      w.goOn.add(run)
      // What still waits in a workflow is a provider's prompt: the run waits for it, as a command does.
    } else if (ended.origin === 'bridge' && !turn) w.roll(run)
  }
  // A BRIDGE CALL's card stands beside a provider that goes on: answered, expired or closed, it ends or resumes
  // its own step alone, and the run follows whole(steps).
  const ofBridge = (at, handoff) =>
    handoff.class !== 'save' &&
    handoff.class !== 'provider-prompt' &&
    at.operation(handoff.operation)?.origin === 'bridge'
  function resumeCard(w, handoff) {
    w.move(handoff.run, handoff.step, 'running')
    // A turn's own step that waited beside the card after the launch goes on with it. In a command or a workflow step 0
    // is a step like any other.
    if (isTurn(w.runOf(handoff.run)) && w.stepsOf(handoff.run).find(s => s.index === 0)?.state === 'waiting')
      w.move(handoff.run, 0, 'running')
    w.roll(handoff.run)
  }
  function endCard(at, w, handoff, state, reason) {
    if (w.stepsOf(handoff.run).find(s => s.index === handoff.step)?.state === 'waiting')
      end(at, w, handoff.operation, state, reason)
  }
  // A settled launch has no provider left to read an answer: each open card of a step that is not required is
  // withdrawn, as by the asker.
  function leftBehind(at, w, run) {
    for (const handoff of at.waiting({run}).filter(h => ofBridge(at, h))) {
      if (w.stepsOf(run).find(s => s.index === handoff.step)?.required !== false) continue
      w.add(handoffs.withdraw(at, handoff.id, 'withdrawn').entries, {
        run,
        step: handoff.step,
        operation: handoff.operation
      })
      endCard(at, w, handoff, 'stopped', null)
    }
  }
  // A NOTES_SAVE OVER THE BRIDGE waits on its draft's card, which names the draft's step. The Save step is the
  // provider's own call, or in the owner's run the one the engine opened, which carries the draft's operation.
  const bridgeSaves = (at, w, run) =>
    w
      .stepsOf(run)
      .filter(s => s.state === 'waiting' && s.action === 'notes.save' && at.operation(s.operation)?.origin === 'bridge')
  function savesOn(at, w, handoff) {
    const savers = at.saves(draftIdOf(handoff.operation))
    const mine = new Set([handoff.operation, ...savers.map(op => op.operation)])
    return [...new Set([handoff.run, ...savers.map(op => op.run)])].flatMap(run =>
      bridgeSaves(at, w, run)
        .filter(step => mine.has(step.operation))
        .map(step => ({run, step}))
    )
  }
  function endSave(at, w, run, step, state, reason) {
    const call = at.operation(step.operation)
    w.move(run, step.index, state, reason)
    if (call.action === 'notes.save')
      w.add(activity.effect(activityRow(at, call, state)).entries, {run, step: step.index, operation: step.operation})
    after(at, w, step.operation, reason)
  }
  // A step that ends without its effect: refused, stopped or unreachable.
  // A step that ends without a receipt ends a run whose stop was asked as stopped.
  function stopWins(at, w, operation, end) {
    const {run, step} = at.operation(operation)
    if (!at.run(run).stop || !['blocked', 'unavailable', 'failed'].includes(end.state)) return end
    return w.stepsOf(run).find(s => s.index === step).receipt ? end : {...end, state: 'stopped', code: null}
  }
  function end(at, w, operation, into, why) {
    const stored = at.operation(operation)
    const {state, code: reason} = stopWins(at, w, operation, {state: into, code: why})
    w.move(stored.run, stored.step, state, reason)
    w.add(activity.effect(activityRow(at, stored, state)).entries, {run: stored.run, step: stored.step, operation})
    after(at, w, operation, reason)
  }
  function raise(at, w, where, card) {
    const made = handoffs.raise(at, {...where, ...card})
    w.add(made.entries, where)
    w.changes.push(...made.changes)
  }
  // A commit that is refused leaves the draft its card: the same one, or the first one the gate gives.
  function cardBack(at, w, operation, given) {
    const stored = at.operation(operation)
    if (stored.action !== 'notes.save') return
    const draft = at.draft(inputOf(stored).draft)
    if (!draft || draft.closed) return
    const old = at.answered(draft.operation, ['save'])
    if (!old) {
      if (given)
        raise(
          at,
          w,
          {run: draft.run ?? stored.run, step: at.operation(draft.operation).step, operation: draft.operation},
          given
        )
      return
    }
    raise(
      at,
      w,
      {run: old.run, step: old.step, operation: old.operation},
      {
        class: 'save',
        reason: null,
        target: old.target,
        card: JSON.parse(at.text(old.card).text),
        digest: old.digest,
        pinned: old.pinned,
        decline: old.decline,
        prompt: null,
        expires: old.expires,
        control: 'save-discard',
        private: false,
        answerers: 'owner',
        candidates: []
      }
    )
  }
  // A step whose append the store did not take, or whose read a restart cut, with nothing left running. A stop that
  // stands wins, a pause leaves the step blocked for one continue, and else it is blocked with busy.
  function leftOpen(at, w, operation) {
    const {run, step} = at.operation(operation),
      running = at.run(run)
    if (running.stop) return end(at, w, operation, 'stopped', null)
    if (!running.paused) return refuse(at, w, operation, 'busy')
    w.move(run, step, 'blocked')
    if (!w.stepsOf(run).some(s => ['running', 'waiting'].includes(s.state))) w.moveRun(run, 'blocked')
  }
  // What a cut read fetched is not known, so its reservation is settled as for an unknown run.
  function unread(at, w, operation) {
    w.lost = operation
    if (at.run(at.operation(operation).run).paused) settle(at, w, at.operation(operation).run, [operation])
    leftOpen(at, w, operation)
  }
  // A commit is blocked whatever the code: a later Save and a Discard must still reach it.
  function refuse(at, w, operation, code, card) {
    const commit = at.operation(operation).action === 'notes.save'
    end(at, w, operation, !commit && UNAVAILABLE.includes(code) ? 'unavailable' : 'blocked', code)
    cardBack(at, w, operation, card)
    if (commit) stillWaits(at, w, at.operation(operation).run)
  }
  // A turn whose step 0 waits for cards: its run waits while another step does, and goes on once none is open.
  function stillWaits(at, w, run) {
    const steps = w.stepsOf(run)
    if (!isTurn(at.run(run)) || steps.find(s => s.index === 0)?.state !== 'waiting') return
    if (steps.some(s => s.index && s.state === 'waiting')) w.moveRun(run, 'waiting')
    else if (!steps.some(s => s.index && s.state === 'running')) resume(w, run)
  }
  // A stop before the commit took effect: a connection's draft gets its card back, the owner's own goes with the run.
  function stopCommit(at, w, operation) {
    const stored = at.operation(operation),
      {run, step} = stored
    if (stored.action !== 'notes.save') return
    const draft = at.draft(inputOf(stored).draft)
    if (!draft || draft.closed) return
    if (fromConnection(draft.requester)) return cardBack(at, w, operation)
    dropDraft(w, draft.draft, {run, step, operation: draft.operation})
  }
  function dropDraft(w, draft, where) {
    w.add([{type: 'draft.closed', draft, how: 'discarded'}], where)
    w.changes.push({table: 'drafts', id: draft, value: null})
  }

  // Every waiting step of a run goes back to running, and the run with them.
  const FINAL = ['done', 'reported', 'failed', 'stopped', 'denied']
  function resume(w, run, from = 'waiting') {
    for (const step of w.stepsOf(run))
      if (step.state === from && !deadDispatch(step)) w.move(run, step.index, 'running')
    w.moveRun(run, 'running')
  }
  // A run that ends without its effect: the steps that wait and the run go to one state, and it gives back what it holds.
  function endWaiting(at, w, run, state, reason) {
    // A step that is blocked for a cause of its own keeps it. A blocked Save still waits on its card.
    // A turn's own step is at running behind a Save or a choice that a pause holds, with no driver to end it.
    const own = step =>
      step.index === 0 &&
      step.state === 'running' &&
      state === 'stopped' &&
      isTurn(at.run(run)) &&
      !inFlight.has(at.run(run).operation)
    for (const step of w.stepsOf(run))
      if (
        step.state === 'waiting' ||
        own(step) ||
        (step.state === 'blocked' && (!step.reason || step.action === 'notes.save'))
      )
        w.move(run, step.index, state, reason)
    w.moveRun(run, state, reason)
    settle(at, w, run, at.run(run).operations)
    w.ended.push(run)
  }
  const codeOfHold = record =>
    record.base === 'ended'
      ? 'ended'
      : record.holds.some(h => h.kind === 'restore')
        ? 'restored'
        : record.holds.some(h => h.by === 'sign-out')
          ? 'signed_out'
          : 'paused'
  // A HOLD ON A CONNECTION: the append that ends, pauses or suspends one also closes its cards.
  function holds(at, w) {
    const answered = new Set(w.entries.filter(e => e.type === 'handoff.answered').map(e => e.handoff))
    for (const entry of w.entries.filter(e => e.type === 'connection')) {
      const record = entry.record
      if (record.base !== 'ended' && !record.holds.length) continue
      const closing = handoffs.closeOf(at, record.id)
      const entries = closing.entries.filter(e => !answered.has(e.handoff))
      w.add(entries)
      w.held.set(record.id, codeOfHold(record))
      const alone = new Set()
      for (const entry of entries) {
        const gone = at.handoff(entry.handoff)
        if (!gone || !ofBridge(at, gone)) continue
        alone.add(gone.run)
        endCard(at, w, gone, 'blocked', codeOfHold(record))
      }
      for (const run of closing.runs) {
        // A closed prompt gives its own step, and a turn's, back. A Save step goes on waiting on its draft's card.
        const closed = entries
          .map(e => at.handoff(e.handoff))
          .filter(h => h?.class === 'provider-prompt' && h.run === run)
        for (const prompt of closed)
          if (w.stepsOf(run).find(step => step.index === prompt.step)?.state === 'waiting') resumeCard(w, prompt)
        if (!closed.length && !alone.has(run) && w.runOf(run).state === 'waiting')
          endWaiting(at, w, run, 'blocked', codeOfHold(record))
      }
    }
  }

  // ------------------------------------------------------------------ cards that run out
  function arm() {
    const due = view
      .waiting({})
      .filter(h => h.class !== 'provider-prompt')
      .map(h => h.expires)
    const next = due.length ? Math.min(...due) : null
    if (closed || next === timerAt) return
    timer?.abort()
    timerAt = next
    if (next === null) return
    // A card is past its time when now is greater than expires.
    wake(Math.max(0, next + 1 - clock.now()), next)
  }
  function wake(ms, due) {
    const mine = (timer = new AbortController())
    clock
      .sleep(ms, mine.signal)
      .then(async () => {
        if (mine.signal.aborted) return
        timerAt = null
        try {
          await expire()
        } catch (error) {
          if (error.message !== 'not_stored' || closed) return
          timerAt = due
          wake(1000, due)
        }
      })
      .catch(() => {})
  }
  async function expire() {
    await append(luma, (at, w) => {
      const {entries, runs} = handoffs.expire(at)
      w.add(entries)
      for (const entry of entries) {
        const gone = at.handoff(entry.handoff)
        if (gone?.class !== 'save') continue
        closeDraft(w, gone, 'expired')
      }
      // A bridge step's card does not take its run with it.
      const alone = new Set()
      for (const entry of entries) {
        const gone = at.handoff(entry.handoff)
        if (gone?.class !== 'save') continue
        for (const {run, step} of savesOn(at, w, gone)) {
          alone.add(run)
          endSave(at, w, run, step, 'blocked', 'expired')
        }
      }
      for (const entry of entries) {
        const gone = at.handoff(entry.handoff)
        if (!gone || !ofBridge(at, gone)) continue
        alone.add(gone.run)
        endCard(at, w, gone, 'blocked', 'expired')
      }
      for (const run of runs)
        if (!alone.has(run) && w.runOf(run).state === 'waiting') endWaiting(at, w, run, 'blocked', 'expired')
    })
    arm()
  }
  function closeDraft(w, handoff, how) {
    const draft = draftIdOf(handoff.operation)
    w.add([{type: 'draft.closed', draft, how}], {run: handoff.run, step: handoff.step, operation: handoff.operation})
    w.changes.push({table: 'drafts', id: draft, value: null})
  }

  // ------------------------------------------------------------------ results
  // Line 7: the gate at 'send', the result, and delivered once the one who asked has a final one.
  function send(at, w, operation, by, {repeatedAt = null, point = 'send', entry = 'start', judged = false} = {}) {
    const stored = at.operation(operation)
    // judged: the gate said yes to this call already, and is not asked twice.
    // repeated: the repeat that start found, read as inspect reads. The gate keeps admit's reach for it.
    const checked = judged
      ? null
      : gate.check(
          at,
          callOf({
            point,
            entry,
            requester: by,
            operation,
            run: stored.run,
            ...(repeatedAt !== null && entry === 'inspect' && {repeated: true})
          })
        )
    if (checked) {
      w.add(checked.entries)
      if (!checked.ok) return refusal(checked.code, {ids: {operation}})
    }
    let shown = resultOf(at, operation)
    if (repeatedAt !== null) shown = result({...shown, repeated: {at: repeatedAt}})
    if (isFinal(shown) && actorKey(by) === actorKey(stored.requester))
      w.add(operations.delivered(at, operation).entries, {run: stored.run, operation})
    return shown
  }
  const reply = (operation, by, options) => append(by, (at, w) => send(at, w, operation, by, options), {flush: false})

  // ------------------------------------------------------------------ one change: its effect, then its read-back
  // The person who pressed, or the standing grant that the gate's answer names in the place of a press
  // (Contract 5.25).
  function approverOf(at, operation, {standing = null} = {}) {
    if (standing)
      return {
        kind: 'standing',
        id: standing.id,
        surface: 'none',
        proofClass: 'none',
        card: null,
        digest: standing.digest,
        at: standing.given.at
      }
    const draft = operation.action === 'notes.save' ? at.draft(inputOf(operation).draft) : null
    const answered = at.answered(draft ? draft.operation : operation.operation, ['start', 'approval', 'save'])
    return (
      answered && {
        kind: answered.by.kind,
        id: answered.by.id,
        surface: answered.surface,
        proofClass: answered.proofClass,
        card: answered.id,
        digest: answered.digest,
        at: answered.answeredAt,
        ...(answered.answeredIn && {answeredIn: answered.answeredIn})
      }
    )
  }
  // Line 5 for the coordinator: gate at 'effect', and effect.intended with the changed row in one append.
  function intend(at, w, operation, held) {
    const stored = at.operation(operation),
      {run, step} = stored
    const row = registry.action(stored.action),
      by = requesterFor(stored)
    const running = at.run(run)
    // A row that carries this operation shows that the effect happened: nothing refuses it and it is not made again.
    const found = products.find(at, operation)
    if (!found && running.stop) {
      end(at, w, operation, 'stopped', null)
      stopCommit(at, w, operation)
      return false
    }
    if (!found && running.paused) {
      w.move(run, step, 'blocked')
      w.moveRun(run, 'blocked')
      return false
    }
    const checked = gate.check(at, callOf({point: 'effect', requester: by, operation, run}))
    w.add(checked.entries, {run, step, operation})
    // Kept for the caller: the card of a draft that has had none, if the commit does not take effect.
    held.raise = checked.raise ?? held.raise
    if (!found && !checked.ok) {
      refuse(at, w, operation, checked.code, checked.raise)
      return false
    }
    const input = inputOf(stored),
      approver = checked.needsApprover ? approverOf(at, stored, checked) : null
    const saved = stored.action === 'notes.save' ? input.draft : null
    // A draft of a workflow is saved by workflows.save alone, whose row the product writes from the owner's page.
    const flowDraft = stored.action === 'workflows.save' ? (input.draft ?? null) : null
    const item = found
      ? null
      : saved
        ? products.item(at, {kind: 'draft', id: saved})
        : stored.target.id === 'new' || stored.target.kind === 'none'
          ? null
          : products.item(at, {kind: stored.target.kind, id: stored.target.id})
    const deadline = Math.min(clock.now() + row.timeoutMs, stored.deadline ?? Infinity)
    const receiptId = newId('rcpt_')
    const command = {
      v: contractVersion,
      operation,
      run,
      step,
      action: row.id,
      version: row.version,
      target: stored.target,
      digest: stored.digest,
      input,
      requester: stored.requester,
      actor: stored.requester,
      workspace: stored.workspace,
      base: stored.base,
      policy: stored.admission,
      epoch: ports.authority.epoch(),
      deadline,
      receiptId,
      attempt: 1,
      needsApprover: !!approver,
      approver,
      // A workflow keeps that such a device saved it (hub/step-marks.js).
      ...(row.id === 'workflows.save' &&
        ownFull.stranger?.(at, {requester: by, runId: run}) === true && {unproven: true})
    }
    const made = found
      ? {ok: true, changes: []}
      : products.change(at, {command, item, hostOf, author: saved ? item.author : {...by.author, label: 'none'}})
    if (!made.ok) {
      refuse(at, w, operation, made.code, held.raise)
      return false
    }
    // What an effect says of itself is kept with the step, as a read's data is.
    if (made.data?.length) held.data = made.data
    const staged = row.effect === 'draft'
    w.add(
      [
        {
          type: 'effect.intended',
          receiptId,
          digest: stored.digest,
          target: stored.target,
          draft: staged ? draftIdOf(operation) : saved,
          executor: {kind: 'coordinator', machine: ports.machineId},
          deadline,
          approver
        }
      ],
      {run, step, operation}
    )
    w.changes.push(...(checked.changes ?? []), ...made.changes)
    if (staged) {
      const written = found
        ? at.row('drafts', draftIdOf(operation))
        : made.changes.find(c => c.table === 'drafts' && c.value).value
      w.add(
        [
          {
            type: 'draft.staged',
            draft: written.id,
            target: stored.target,
            base: written.body.base,
            patch: stored.input,
            patchDigest: written.body.patchDigest,
            author: {...by.author, label: 'none'},
            expires: written.body.expires
          }
        ],
        {run, step, operation}
      )
      // The draft is staged, then its card is raised, and the card lasts as long as the draft.
      if (held.raise) raise(at, w, {run, step, operation}, {...held.raise, expires: written.body.expires})
    }
    if (saved) {
      w.add([{type: 'draft.closed', draft: saved, how: 'saved'}], {run, step, operation})
      // Saved under a standing grant: the card that nobody pressed goes with the draft.
      for (const card of at.waiting({operation: at.draft(saved).operation}))
        if (card.class === 'save')
          w.add([{type: 'handoff.closed', handoff: card.id, how: 'withdrawn'}], {
            run: card.run,
            step: card.step,
            operation: card.operation
          })
    }
    if (flowDraft) closeFlowDraft(at, w, flowDraft, {run, step, operation})
    return true
  }
  // The append with the saved workflow closes its draft, and the card that offered Open and Discard.
  function closeFlowDraft(at, w, draft, head) {
    const staged = at.draft(draft)
    if (!staged) return
    w.add([{type: 'draft.closed', draft, how: 'saved'}], head)
    for (const card of at.waiting({operation: staged.operation}))
      if (card.class === 'save')
        w.add([{type: 'handoff.closed', handoff: card.id, how: 'withdrawn'}], {
          run: card.run,
          step: card.step,
          operation: card.operation
        })
  }
  // What the read-back shows, as the receipt of the effect. null: nothing carries this operation.
  function receiptOf(at, operation) {
    const stored = at.operation(operation)
    const read = products.readBack(at, {operation, target: stored.target})
    if (!read) return null
    const intent = at.intents(operation).findLast(i => i.type === 'effect.intended').body
    const found = products.find(at, operation)
    const staged = registry.action(stored.action).effect === 'draft'
    const patch = staged ? at.draft(draftIdOf(operation)).patchDigest : null
    return {
      v: contractVersion,
      id: intent.receiptId,
      operation,
      action: stored.action,
      version: stored.version,
      target: stored.target,
      digest: stored.digest,
      run: stored.run,
      step: stored.step,
      epoch: ports.authority.epoch(),
      executor: intent.executor,
      attempt: 1,
      outcome: 'done',
      proof: 'read_back',
      revision: staged ? null : read.revision,
      evidence: staged
        ? {kind: 'digest', ref: stored.target.id, sha: patch}
        : {kind: 'revision', ref: found?.target.id ?? stored.target.id, sha: read.sha},
      approver: intent.approver,
      requester: stored.requester,
      at: clock.now()
    }
  }
  // The last append of an effect: the step is done, and for a draft what follows it stands in the same append.
  // Answers the operation of the commit that goes on at once, or null.
  function conclude(at, w, operation, state = 'done') {
    const stored = at.operation(operation),
      {run, step} = stored
    const row = registry.action(stored.action),
      by = requesterFor(stored)
    let reason = state === 'unknown' ? 'unknown_outcome' : null
    // A machine that stopped a command does not say why: what stands now does. With no cause it ended it by itself.
    const why = state === 'stopped' ? cause(at, operation) : null
    if (why) {
      state = why.state
      reason = why.code
      // moves has no way from unknown to unavailable.
      if (state === 'unavailable' && w.stepsOf(run).find(s => s.index === step).state === 'unknown') state = 'blocked'
    }
    w.move(run, step, state, reason)
    w.add(
      activity.effect(activityRow(at, stored, state, w.stepsOf(run).find(s => s.index === step).receipt?.id)).entries,
      {run, step, operation}
    )
    let next = null
    // A connection's draft waits for its card alone, and so does a draft of a workflow, whoever asked for it.
    const goesOn = row.effect === 'draft' && !fromConnection(by) && stored.action !== 'automations.draft'
    const stopped = state === 'done' && goesOn && !!at.run(run).stop
    if (stopped) {
      // A stop that was asked before the draft was staged: nothing waits for a Save and nothing is committed.
      for (const card of at.waiting({run}))
        if (card.class === 'save' && card.operation === operation)
          w.add([{type: 'handoff.closed', handoff: card.id, how: 'stopped'}], {run, step: card.step, operation})
      dropDraft(w, draftIdOf(operation), {run, step, operation})
    } else if (state === 'done' && goesOn) {
      if (!stored.admission.review) next = commitAfter(at, w, stored, by)
      else {
        const index = freeStep(at, w, run)
        w.add([stepOpened(index, registry.action('notes.save'), stored.target, {})], {run, step: index, operation})
        w.move(run, index, 'waiting')
        // Beside a bridge call's draft the provider goes on, and so does a turn's own step.
        if (
          isTurn(at.run(run)) &&
          stored.origin !== 'bridge' &&
          w.stepsOf(run).find(s => s.index === 0).state === 'running'
        )
          w.move(run, 0, 'waiting')
        w.roll(run)
      }
    }
    // Where the commit goes on at once the run goes on with it.
    // A stopped command ends as stopped, although its step is done.
    if (stopped && at.run(run).kind === 'command') {
      w.moveRun(run, 'stopped')
      settle(at, w, run, at.run(run).operations)
      w.ended.push(run)
    } else if (!next) after(at, w, operation)
    else if (operation !== at.run(run).operation) settle(at, w, run, [operation])
    if (stored.action === 'notes.save') stillWaits(at, w, run)
    return next
  }
  // The next step number of a run. The numbers of a workflow's own steps are kept for them.
  const freeStep = (at, w, run) => Math.max(-1, ...at.run(run).asked, ...w.stepsOf(run).map(s => s.index)) + 1
  // The owner's own covered draft goes on to the commit in the same run.
  function commitAfter(at, w, stored, by) {
    const {run} = stored
    const draft = at.draft(draftIdOf(stored.operation))
    const save = registry.action('notes.save')
    const origin = ['commit', draft.draft, draft.patchDigest]
    const index = freeStep(at, w, run)
    const checked = gate.check(
      at,
      callOf({
        requester: by,
        action: save.id,
        input: {draft: draft.draft},
        fresh: newId('op_'),
        run,
        origin,
        ask: {...asks.command, runs: 0}
      })
    )
    w.add([stepOpened(index, save, checked.target ?? stored.target, {})], {
      run,
      step: index,
      operation: checked.operation ?? stored.operation
    })
    if (!checked.ok) {
      w.add(checked.entries, {run})
      w.move(run, index, 'blocked', checked.code)
      if (checked.raise) raise(at, w, {run, step: stored.step, operation: stored.operation}, checked.raise)
      w.roll(run, checked.code)
      return null
    }
    w.add(checked.entries, {run, step: index, operation: checked.operation})
    w.changes.push(...checked.changes)
    return checked.operation
  }

  // A connection's notes_save that waits on no card runs under a standing grant. Its commit is asked of the gate
  // for the connection and takes the step of the notes_save, as after a press (S1). A grant that is gone leaves the
  // step blocked and the draft's card open for the owner's Save.
  function commitUnder(at, w, operation, by) {
    const stored = at.operation(operation),
      {run, step} = stored
    const draft = at.draft(inputOf(stored).draft)
    const checked = gate.check(
      at,
      callOf({
        requester: by,
        action: stored.action,
        input: {draft: draft.draft},
        fresh: newId('op_'),
        run,
        origin: ['commit', draft.draft, draft.patchDigest],
        ask: {...asks.command, runs: 0}
      })
    )
    if (!checked.ok || checked.repeat) {
      w.add(checked.entries, {run})
      refuse(at, w, operation, checked.code ?? 'busy')
      return null
    }
    w.add(checked.entries, {run, step, operation: checked.operation})
    w.changes.push(...checked.changes)
    return checked.operation
  }

  async function change(operation) {
    const stored = view.operation(operation),
      by = requesterFor(stored)
    if (stored.action === 'notes.save' && stored.commit) {
      const commit = await beforeSending(operation, () => append(by, (at, w) => commitUnder(at, w, operation, by)))
      if (commit) await change(commit)
      return
    }
    let going
    const held = {raise: null}
    try {
      going = await append(by, (at, w) => intend(at, w, operation, held))
    } catch (error) {
      if (error.message !== 'not_stored') throw error
      // The effect stands in the same append as its intent, so a row that is found is settled and none ran without it.
      if (!products.find(view, operation)) await append(by, (at, w) => refuse(at, w, operation, 'busy', held.raise))
      // Where its intent is not stored, the row is settled by the same way a resumed step takes.
      else
        going =
          view.intents(operation).some(i => i.type === 'effect.intended') ||
          (await append(by, (at, w) => intend(at, w, operation, held)))
    }
    if (!going) return
    const last = () =>
      append(by, (at, w) => {
        if (!at.intents(operation).some(intent => !intent.settled)) return null
        const receipt = receiptOf(at, operation)
        if (!receipt) throw new Error('not_stored')
        w.add([{type: 'effect.settled', receipt}], {run: stored.run, step: stored.step, operation})
        if (held.data) {
          const kept = sealed(canonical(held.data), by.author)
          w.changes.push(kept.change)
          const read = {type: 'read', receipt, data: kept.id, ...restrictedBy(held.data)}
          w.add([read], {run: stored.run, step: stored.step, operation})
        }
        return conclude(at, w, operation)
      })
    let next
    try {
      next = await last()
    } catch (error) {
      if (error.message !== 'not_stored') throw error
      // A draft's last append is in hand and is written once more. A commit's reply is lost: read it back.
      if (registry.action(stored.action).effect === 'draft') next = await last()
      else {
        await append(by, (at, w) => {
          w.move(stored.run, stored.step, 'unknown', 'unknown_outcome')
          w.roll(stored.run, 'unknown_outcome')
          unheld(at, w, stored.run)
        })
        next = await settleOpen(operation)
      }
    }
    if (next) await change(next)
  }

  // ------------------------------------------------------------------ an operation that may have run
  const stillOpen = operation => at => {
    const {run, step} = at.operation(operation)
    return (
      !FINAL.includes(at.run(run).state) &&
      at.intents(operation).findLast(intent => !intent.settled) &&
      ['running', 'waiting', 'unknown'].includes(at.steps(run).find(s => s.index === step)?.state)
    )
  }
  // Tells the machine not to take it any more. Only its 'withdrawn' proves that nothing ran, and then the step ends
  // blocked with the code. false: it proved nothing.
  async function withdrawFrom(operation, code) {
    const stored = view.operation(operation),
      {run, step} = stored,
      still = stillOpen(operation)
    const open = view.intents(operation).findLast(intent => !intent.settled)
    if (closed || !open) return false
    const launch = open.type === 'launch.intended' ? open.body.launch.operation : null
    const to = launch ? open.body.launch.machine : open.body.executor.machine
    const told = await ports.link.send(to, message('withdraw', {operation: launch ?? operation})).catch(() => null)
    if (told?.state !== 'withdrawn') return false
    await append(requesterFor(stored), (at, w) => {
      if (!still(at)) return
      closePrompts(at, w, operation)
      w.add([{type: 'withdrawn', launch, reason: code}], {run, step, operation})
      end(at, w, operation, 'blocked', code)
    })
    return true
  }

  // Gather and settle once. unknown stays where nothing is found, and it holds no place.
  async function settleOpen(operation) {
    // gather may ask a machine, and after close() nothing is sent.
    if (closed) return null
    const stored = view.operation(operation),
      {run, step} = stored
    // A launch whose report the journal holds needs no lookup: its step ends from the journal.
    const launch = lastLaunch(view, operation)
    if ((launch?.settled || launch?.withdrawn) && !view.intents(operation).some(intent => !intent.settled)) {
      await endLaunched(operation, true)
      return null
    }
    let found = await parts.reconcile.gather(view, operation)
    const open = view.intents(operation).findLast(intent => !intent.settled)
    const called = open?.type === 'call.intended'
    // A command has nothing to follow: one that still runs is as unknown as one of which nothing is found.
    if (found.by === 'running' && open?.type !== 'launch.intended') found = {...found, by: 'nothing', state: 'unknown'}
    if (found.by === 'running') {
      followed(operation, launchOf(view, open.body.launch))
      return null
    }
    // Another may have ended it while the evidence was gathered: then nothing is written.
    const still = stillOpen(operation)
    // A machine that never heard of it is told not to take it any more.
    if (found.by === 'none' && open) {
      if (closed) return null
      if (await withdrawFrom(operation, 'machine_offline')) return null
    }
    let launched = null
    const next = await append(requesterFor(stored), (at, w) => {
      if (!still(at)) return null
      const intent = at.intents(operation).findLast(i => !i.settled)
      const answer = parts.reconcile.settle(at, found)
      if (called && answer.state !== 'unknown') {
        // A kept reply that asks for a tool is no answer: nothing of it runs and nothing is called again by itself.
        if (answer.state === 'blocked' && !answer.code && !answer.reply) {
          w.add(answer.entries, {run, step, operation})
          w.changes.push(...answer.changes)
          if (at.run(run).state === 'waiting') return null
          w.add([{type: 'paused', by: refOf(luma)}], {run})
          w.move(run, step, 'blocked')
          w.moveRun(run, 'blocked')
          return null
        }
        ending(at, w, operation, answer)
        return null
      }
      if (answer.state === 'unknown') {
        // It learnt nothing about a step that stands at unknown already.
        if (at.steps(run).find(s => s.index === step).state === 'unknown') return null
        // A step that waits for a card of its own goes on with the press, as without a restart.
        if (w.stepsOf(run).find(s => s.index === step).state === 'waiting' && !promptsOf(at, operation).length)
          return null
        closePrompts(at, w, operation)
        w.move(run, step, 'unknown', 'unknown_outcome')
        // A step of that turn with no intent has nobody left to drive it, and nothing of it ran.
        if (called) strays(at, w, run, step)
        // A turn with a Save still waiting beside the lost step waits with it, its own step too.
        if (isTurn(at.run(run))) stands(at, w, {run, origin: 'none'}, true)
        w.roll(run, 'unknown_outcome')
        settle(at, w, run, at.run(run).operations, true)
        return null
      }
      if (intent.type === 'launch.intended') {
        const launch = at.launch(intent.body.launch.operation)
        launched = launch.launch
        closePrompts(at, w, operation)
        ending(at, w, operation, {...answer, ...launchEnd(at, launch, answer.state)})
        return null
      }
      w.add(answer.entries, {run, step, operation})
      w.changes.push(...answer.changes)
      return conclude(at, w, operation, answer.state)
    })
    if (launched) await acknowledge(launched)
    return next
  }
  // The one follower of a run that a machine still has. It stands with the drivers, so that no second one starts.
  function followed(operation, launch) {
    if (inFlight.has(operation)) return
    const {run} = view.operation(operation)
    const going = driveLaunch(operation, RUN => parts.machine.follow(RUN, launch, 0)).finally(() =>
      inFlight.delete(operation)
    )
    inFlight.set(operation, going)
    going.then(() => answeredByStep(run)).catch(() => {})
  }
  const acknowledge = launch =>
    closed
      ? null
      : ports.link.send(launch.machine, message('acknowledge', {operation: launch.operation})).catch(() => {})

  const promptsOf = (at, operation) => at.waiting({operation}).filter(h => h.class === 'provider-prompt')
  // Contract O, RECOVER: an open prompt is closed first, and its step runs again before it goes anywhere else.
  function closePrompts(at, w, operation) {
    const prompts = promptsOf(at, operation)
    if (!prompts.length) return
    const {run, step} = at.operation(operation)
    for (const prompt of prompts)
      w.add(handoffs.withdraw(at, prompt.id, 'withdrawn').entries, {run, step: prompt.step, operation})
    if (w.stepsOf(run).find(s => s.index === step).state !== 'waiting') return
    w.move(run, step, 'running')
    w.moveRun(run, 'running')
  }
  // How a launch ends from what the journal holds: withdrawn, then a prompt that was refused, then its receipt.
  function launchEnd(at, launch, outcome) {
    if (launch.withdrawn) return {state: 'blocked', code: 'machine_offline'}
    const prompts = at
      .run(launch.run)
      .handoffs.map(id => at.handoff(id))
      .filter(h => h.class === 'provider-prompt' && h.step === launch.step && h.seq > launch.seq)
    if (prompts.some(h => h.decision === 'decline')) return {state: 'blocked', code: 'declined'}
    if (prompts.some(h => h.state === 'expired')) return {state: 'blocked', code: 'expired'}
    return {state: outcome, code: null}
  }

  // The step of a run that nothing has begun yet goes on. One that has an intent is left to the reconciler.
  function goOn(run) {
    const running = view.run(run)
    const steps = view.steps(run),
      open = steps.filter(s => s.state === 'running')
    const follow = () => answeredByStep(run)
    const next = open.find(s => s.action !== 'luma.ask' && (!view.intents(s.operation).length || unsent(run, s)))
    if (next)
      return void drive(next.operation, true)
        .then(follow)
        .catch(() => {})
    if (running.kind === 'workflow') return void (open.length || drive(running.operation))
    if (running.state !== 'running') return
    // After a press no model is called again: the turn ends with what its steps did.
    if (isTurn(running) && steps.some(s => s.index && s.approval)) return void follow().catch(() => {})
    if (open.some(s => s.action === 'luma.ask'))
      return void drive(running.operation, true)
        .then(follow)
        .catch(() => {})
    if (!steps.some(s => s.required && ['running', 'waiting'].includes(s.state)))
      append(luma, (at, w) => close(at, w, run)).catch(() => {})
  }
  async function recover() {
    await expire()
    const plan = await append(luma, (at, w) => {
      const answer = parts.control.recover(at)
      w.add(answer.entries)
      return answer
    })
    // One operation's fault does not keep the others from being recovered. The first one is told at the end.
    let fault = null
    const each = async work => {
      try {
        await work()
      } catch (error) {
        fault ??= error
      }
    }
    // A page read that the restart cut: what it fetched is gone, and a continue reads the page again.
    for (const {operation, run, step, action} of view.recent(null, 0))
      if (readsAgain(action) && view.steps(run).find(s => s.index === step)?.state === 'running')
        await each(() => append(luma, (at, w) => unread(at, w, operation)))
    const proven = operation => {
      const launch = lastLaunch(view, operation)
      return launch && (launch.settled || launch.withdrawn)
    }
    // A launch that is settled or withdrawn and whose step is still open is ended from the journal.
    const launched = [
      ...plan.reconcile,
      ...plan.resume.flatMap(run =>
        view
          .steps(run)
          .filter(s => s.state === 'running')
          .map(s => s.operation)
      )
    ].filter(proven)
    const touched = new Set(),
      driven = new Set()
    for (const operation of new Set(launched))
      await each(async () => {
        await endLaunched(operation)
        touched.add(view.operation(operation).run)
      })
    for (const operation of plan.reconcile) {
      if (launched.includes(operation)) continue
      await each(async () => {
        const {run} = view.operation(operation)
        const next = await settleOpen(operation)
        if (!next) return void touched.add(run)
        driven.add(run)
        drive(next)
          .then(() => answeredByStep(run))
          .catch(() => {})
      })
    }
    for (const run of touched) if (!driven.has(run)) await each(() => answeredByStep(run))
    for (const run of plan.resume) goOn(run)
    if (fault) throw fault
  }

  // ------------------------------------------------------------------ what goes on by itself
  // A read that waited for a choice keeps what it showed. No model is called.
  async function chosen(operation) {
    const stored = view.operation(operation),
      {run, step} = stored
    const by = requesterFor(stored),
      row = registry.action(stored.action)
    await beforeSending(operation, () =>
      append(by, (at, w) => {
        const checked = handover(at, w, operation, 'effect')
        if (!checked) return
        const choice = at.answered(operation, ['ambiguity', 'question'])?.choice ?? null
        const read = products.read(at, {
          action: row.id,
          input: inputOf(stored),
          target: stored.target,
          requester: by,
          choice,
          // A step of a run is held to its Universe. A read that the person asked for by a press is not.
          allowed: item =>
            (!asSteps.includes(stored.origin) || inReach(at, by, run, item)) &&
            isolation.mayRead(at, by, item, checked.readers) === true
        })
        if (!read.ok) return refuse(at, w, operation, read.code)
        const source = read.data[0]?.source
        const textId = newId('text_'),
          body = canonical(read.data),
          bytes = Buffer.from(body)
        const receipt = {
          v: contractVersion,
          id: newId('rcpt_'),
          operation,
          action: row.id,
          version: row.version,
          target: stored.target,
          digest: stored.digest,
          run,
          step,
          epoch: ports.authority.epoch(),
          executor: {kind: 'coordinator', machine: ports.machineId},
          attempt: 1,
          outcome: 'done',
          proof: 'read_back',
          revision: source && source.id === stored.target.id ? source.revision : null,
          evidence: read.evidence,
          approver: null,
          requester: stored.requester,
          at: clock.now()
        }
        w.changes.push({
          table: 'texts',
          id: textId,
          value: {id: textId, author: by.author, text: body, bytes: bytes.length, sha: sha(bytes)}
        })
        w.add([{type: 'read', receipt, data: textId, ...restrictedBy(read.data)}], {run, step, operation})
        w.move(run, step, 'done')
        w.add(activity.read(activityRow(at, stored, 'done', receipt.id)).entries, {run, step, operation})
        close(at, w, run)
      })
    )
  }

  // ------------------------------------------------------------------ the run handle of a driver
  function halt(at, run, stored, point, by, {pause = true} = {}) {
    const running = at.run(run)
    if (running.stop) throw new Halted('stopped', null)
    if (pause && running.paused) throw new Halted('blocked', null)
    const connection = connectionOf(stored.requester)
    if (connection !== 'none') {
      const standing = access.stateOf(at, connection)
      if (standing.state !== 'active') throw new Halted('blocked', standing.code)
    }
    if (ports.authority.epoch() !== stored.admission.epoch) throw new Halted('unavailable', 'coordinator_offline')
    if (!point) return []
    const checked = gate.check(at, callOf({point, requester: by, operation: stored.operation, run}))
    if (!checked.ok) throw new Halted('blocked', checked.code)
    return checked.entries
  }
  // Why a command that has begun may go no further, or null. A pause of the run is no reason: it goes on.
  function cause(at, operation) {
    const stored = at.operation(operation)
    try {
      halt(at, stored.run, stored, 'handover', requesterFor(stored), {pause: false})
    } catch (error) {
      if (error instanceof Halted) return error
      throw error
    }
    return null
  }
  // The question of a machine before each input (Contract O). It reads, writes nothing and never throws.
  function may(operation) {
    const no = (state, code) => ({ok: false, state, code})
    try {
      const stored = view.operation(operation)
      if (!stored || !view.intents(operation).some(i => i.type === 'effect.intended' && !i.settled))
        return no('blocked', 'not_found')
      if (closed) return no('unavailable', 'coordinator_offline')
      if (FINAL.includes(view.run(stored.run).state)) return no('stopped', null)
      halt(view, stored.run, stored, 'handover', requesterFor(stored), {pause: false})
      return {ok: true}
    } catch (error) {
      return error instanceof Halted ? no(error.state, error.code) : no('blocked', 'not_found')
    }
  }
  // A driver that starts after a hold was lifted gets a fresh signal. After a stop or close() it starts ended.
  const signalOf = run => {
    let held = signals.get(run)
    if (!held || held.signal.aborted) {
      signals.set(run, (held = new AbortController()))
      if (closed || view.run(run).stop) held.abort()
    }
    return held
  }
  const sealed = (value, author) => {
    const id = newId('text_'),
      bytes = Buffer.from(value)
    return {id, change: {table: 'texts', id, value: {id, author, text: value, bytes: bytes.length, sha: sha(bytes)}}}
  }
  function handle(operation) {
    const stored = view.operation(operation),
      id = stored.run,
      by = requesterFor(stored)
    const where = {run: id, step: stored.step, operation}
    return Object.freeze({
      id,
      requester: by,
      signal: signalOf(id).signal,
      view: () => view,
      record(fn, {flush = true, point = null, claim = false} = {}) {
        return append(
          by,
          (at, w) => {
            if (!claim) w.add(halt(at, id, stored, point, by), where)
            const made = fn(at)
            if (claim) {
              const other = (made.entries ?? []).find(entry => !claimable(entry, made.entries))
              const row = (made.changes ?? []).find(change => change.table !== 'texts')
              if (other || row)
                throw new Error('A record with claim may not hold ' + (other ? other.type : 'a row of ' + row.table))
            }
            w.add(made.entries ?? [], where)
            w.changes.push(...(made.changes ?? []))
            // A driver moves its own step alone: the run's state follows here.
            if (made.entries?.some(e => e.type === 'state' && e.of !== 'run')) w.roll(id)
            return made.value
          },
          {flush}
        )
      },
      // A progress line is never flushed, and the drivers do not wait for it. One that is lost ends nothing.
      event: (type, value) =>
        append(
          by,
          (at, w) => {
            w.add([{type: 'event', name: type, value}], where)
          },
          {flush: false}
        ).catch(() => {}),
      // Contract 6.8: a command in words is no step. The one typed action that it becomes is.
      step: use =>
        use.action === 'machines.command'
          ? ports
              .command({input: use.input, requester: by, signal: signalOf(id).signal}, typed =>
                runStep(operation, {...use, ...typed})
              )
              .then(made => (made.ok === false ? refusalOf(made) : made))
          : runStep(operation, use),
      text: sealed
    })
  }

  const universeField = home => (home === 'none' ? {} : {universe: home})
  // The origins of an operation that a model or a program of a run asked for.
  const asSteps = ['step', 'bridge']

  // Who drafted the automation or the schedule, as the journal keeps an author: with no label.
  const drafter = author => (author ? {...author, label: 'none'} : null)

  // WHAT A WORKFLOW IS OPENED WITH: the append that leaves nothing to ask opens its run, under the step's operation.
  function openChild(at, w, {operation, run, input, deadline, by}) {
    const of = {scheduled: by.kind === 'schedule' || ofSchedule(at, run), drafted: ofDraft(at, run), runId: run}
    const flow = compiled(at, input, by, of)
    if (!flow.steps) return flow
    const parent = at.run(run),
      child = newId('run_')
    const definition = sealed(canonical(flow.steps), by.author)
    w.changes.push(definition.change)
    const ends = [parent.deadline, deadline].filter(value => value != null)
    w.add(
      [
        {
          type: 'run.opened',
          chat: parent.chat,
          turn: null,
          kind: 'workflow',
          parent: run,
          contract: contractVersion,
          registry: registry.revision,
          asked: flow.steps.map((s, n) => s.index ?? n),
          deadline: ends.length ? Math.min(...ends) : null,
          automation: {id: input.automation, revision: flow.revision, digest: flow.digest, steps: definition.id},
          draftedBy: drafter(flow.draftedBy),
          about: null,
          ...universeField(openingHome(at, {automation: input.automation, parent: run}))
        }
      ],
      {run: child, operation}
    )
    return flow
  }

  // An admitted step of a run that is there already, with its press where it needs one.
  function opened(at, w, checked, row, input, run, index, {bridge = false, by} = {}) {
    const operation = checked.operation
    w.add(checked.entries, {run, step: index, operation})
    w.changes.push(...checked.changes)
    // A page read is no required step.
    w.add([stepOpened(index, row, checked.target, input, !readsAgain(row?.id))], {run, step: index, operation})
    if (checked.needs === 'none') {
      if (row.id === 'automations.run' && !bridge) openChild(at, w, {operation, run, input, deadline: null, by})
      return {operation}
    }
    if (checked.raise) raise(at, w, {run, step: index, operation}, checked.raise)
    w.move(run, index, 'waiting')
    // The turn's own step waits for its own steps. A bridge call comes from a provider that goes on.
    if (isTurn(at.run(run)) && !bridge) w.move(run, 0, 'waiting')
    if (w.stepsOf(run).some(step => step.index !== index && step.required && step.state === 'running')) w.roll(run)
    else w.moveRun(run, 'waiting')
    return {operation, waits: true}
  }

  // Steps 2 to 6 for a step of a run: admit, then do it, unless it has to wait for a person.
  async function runStep(
    owner,
    {action, input, callId = null, place = 0, review: outside = false, index: given, run: under}
  ) {
    const stored = view.operation(owner),
      run = under ?? stored.run,
      by = requesterFor(stored)
    const row = registry.action(action)
    const made = await append(
      by,
      (at, w) => {
        halt(at, run, stored, null, by)
        const index = given ?? freeStep(at, w, run),
          bound = sizeOf(at, row, action, input, by)
        // A workflow from an ask: depth, fan-out and scopes are judged before anything is reserved.
        if (action === 'automations.run' && isTurn(at.run(run))) {
          const bounds = parts.scheduler.child(at, {
            run,
            rights: access.rights(at, by),
            budget: bound,
            expiry: null,
            scopes: [row.scope]
          })
          if (!bounds.ok) return {answer: refusal(bounds.code)}
        }
        // review: the turn read text from outside, so this step waits for the owner whatever the run does.
        const checked = gate.check(
          at,
          callOf({
            requester: by,
            action,
            input,
            fresh: newId('op_'),
            run,
            review: outside,
            origin: ['step', run, index, callId ?? 'none', place],
            ask: bound && {...bound, runs: 0}
          })
        )
        if (!checked.ok) {
          w.add(checked.entries, {run})
          return {answer: refusalOf(checked)}
        }
        const flow =
          action === 'automations.run' && !checked.repeat
            ? compiled(at, input, by, {
                scheduled: by.kind === 'schedule' || ofSchedule(at, run),
                drafted: ofDraft(at, run),
                runId: run
              })
            : null
        if (flow && !flow.steps) {
          return {answer: refusalOf({code: 'invalid_input', at: flow.at?.join(',') ?? 'automation'})}
        }
        // NO REPLAY WITHIN A TURN: the gate answers an earlier use of this turn, and the step says so.
        if (checked.repeat)
          return {operation: checked.repeat, waits: true, asked: isTurn(at.run(run)) ? checked.at : null}
        if (isTypedRead(row) && checked.needs === 'none')
          return {answer: readStep(at, w, checked, row, input, by, run, index)}
        return opened(at, w, checked, row, input, run, index, {by})
      },
      {flush: false}
    )
    if (made.answer) return made.answer
    // An earlier use is waited for while it runs here. One that was halted before its intent goes on in its own step.
    const again =
      made.asked != null &&
      (inFlight.has(made.operation) ||
        (resultOf(view, made.operation).state === 'running' && !view.intents(made.operation).length))
    if (!made.waits || again) await drive(made.operation)
    // The answer of a workflow is the result that a start of its own would have given.
    const child = action === 'automations.run' ? childRun(view, made.operation) : null
    let shown = resultOf(child ? asStarted(made.operation, child) : view, made.operation)
    if (made.asked != null) shown = result({...shown, repeated: {at: made.asked}})
    // A review that was asked for holds the turn, although the draft's own step is done.
    const review =
      view.run(run).state === 'waiting' &&
      shown.state !== 'waiting' &&
      view.waiting({run}).find(h => h.class === 'save')
    if (!review) return shown
    return result({
      ...shown,
      state: 'waiting',
      waiting: {
        for: 'save',
        handoff: review.id,
        target: {kind: review.target.kind, id: review.target.id},
        expires: review.expires,
        link: `luma:/run/${run}`
      },
      next: {who: 'owner', say: nextSentences.save, retry: 'no', ids: [made.operation]}
    })
  }

  // The view in which the step's operation reads as the start of its workflow's run.
  const asStarted = (operation, run) => ({
    ...view,
    operation: id => (id === operation ? {...view.operation(id), run, origin: 'client'} : view.operation(id))
  })

  // ------------------------------------------------------------------ the end of a turn
  // Contract L: what one row cost, never a bill. A cost that the provider reported goes before every estimate. An
  // estimate is at the row's price: input holds what was read from and written to a cache, so only the rest of it costs
  // the input price, and reasoning is part of output.
  function costOf(price, {input, cacheRead, cacheWrite, output, source, cost}, settledAt) {
    if (cost)
      return {currency: cost.currency, amount: cost.amount, source: 'provider', at: settledAt, basis: 'reported'}
    if (price === 'unpriced' || source === 'unknown') return 'unpriced'
    // An unknown cache count is not known apart from input, so those tokens cost the input price.
    const read = cacheRead === 'unknown' ? 0 : cacheRead,
      made = cacheWrite === 'unknown' ? 0 : cacheWrite
    if (![input, read, made, output].every(n => Number.isSafeInteger(n) && n >= 0) || read + made > input)
      return 'unpriced'
    const parts = [
      [input - read - made, price.input],
      [read, price.cacheRead],
      [made, price.cacheWrite],
      [output, price.output]
    ].filter(([count]) => count)
    if (parts.some(([, each]) => each === null)) return 'unpriced'
    const million = parts.reduce((sum, [count, each]) => sum + BigInt(count) * BigInt(each), 0n)
    return {
      currency: price.currency,
      amount: Number((million + 999999n) / 1000000n),
      source: price.source,
      at: price.at,
      basis: 'estimate'
    }
  }
  // One row for each call and launch of the run that has none. An earlier step may have written it, in this append too,
  // and this append may hold the settling of a call.
  function usageRows(at, w, run, operation, entries) {
    const settled = new Map(w.entries.filter(e => e.type === 'call.settled').map(e => [e.call, e.usage]))
    const written = new Set(
      [...journal.after(run, 0), ...w.entries]
        .filter(e => e.type === 'activity' && e.kind === 'usage')
        .map(e => e.row.call)
    )
    // An entry of this append has no time yet: it gets that of now.
    const row = (call, kind, price, usage, settledAt = clock.now()) => {
      const {input, cacheRead, cacheWrite, output, reasoning, source} = usage
      return {
        requester: at.operation(operation).requester,
        run,
        call,
        kind,
        input,
        cacheRead,
        cacheWrite,
        output,
        reasoning,
        source,
        price: costOf(price, usage, settledAt)
      }
    }
    const turns = at.run(run).calls.flatMap(call => {
      const usage = settled.get(call) ?? at.call(call).settled?.usage
      return usage && !written.has(call)
        ? [row(call, 'turn', at.call(call).price, usage, at.call(call).settled?.at)]
        : []
    })
    const launch = at.run(run).launches.findLast(id => at.launch(id).operation === operation)
    const usage = launch && (entries.find(e => e.type === 'launch.settled')?.usage ?? at.launch(launch).settled?.usage)
    return usage && !written.has(launch)
      ? [...turns, row(launch, 'provider', at.launch(launch).price, usage, at.launch(launch).settled?.at)]
      : turns
  }
  // The receipt of the turn's own step: the answer is no effect, so it has no proof.
  function answerReceipt(at, operation, end) {
    const stored = at.operation(operation)
    const text =
      end.reply && (end.changes.find(c => c.table === 'texts' && c.id === end.reply)?.value ?? at.text(end.reply))
    return {
      v: contractVersion,
      id: newId('rcpt_'),
      operation,
      action: stored.action,
      version: stored.version,
      target: stored.target,
      digest: stored.digest,
      run: stored.run,
      step: stored.step,
      epoch: ports.authority.epoch(),
      executor: {kind: 'coordinator', machine: ports.machineId},
      attempt: 1,
      outcome: 'done',
      proof: null,
      revision: null,
      evidence: text ? {kind: 'digest', ref: end.reply, sha: text.sha} : null,
      approver: granted.has(operation) ? approverOf(at, stored, {standing: granted.get(operation)}) : null,
      requester: stored.requester,
      at: clock.now()
    }
  }
  // Contract O, the run handle: a driver never leaves its run at running. A step beside this one that stands at running
  // with no intent and no driver in flight has nobody left to drive it, and nothing of it ran: it fails with busy. A
  // step that was just pressed has a driver that waits for the turn's, and no intent yet.
  function strays(at, w, run, step) {
    for (const s of w
      .stepsOf(run)
      .filter(
        s =>
          s.index !== step &&
          s.state === 'running' &&
          at.operation(s.operation) &&
          !at.intents(s.operation).length &&
          !inFlight.has(s.operation) &&
          !childRun(at, s.operation)
      )) {
      w.move(run, s.index, 'failed', 'busy')
      w.add(activity.effect(activityRow(at, at.operation(s.operation), 'failed')).entries, {
        run,
        step: s.index,
        operation: s.operation
      })
    }
  }
  function ending(at, w, operation, end) {
    const stored = at.operation(operation),
      {run, step} = stored
    const where = {run, step, operation}
    w.add(end.entries, where)
    w.changes.push(...end.changes)
    end = stopWins(at, w, operation, end)
    // A prompt has nobody left to answer it: a driver that ended while its card stood, as at a new epoch, closes it.
    if (end.state !== 'waiting' && !(end.state === 'blocked' && !end.code)) closePrompts(at, w, operation)
    // While another step of it is open the turn is not over, whatever its driver says.
    const open = w.stepsOf(run).some(s => s.index !== step && s.required && ['running', 'waiting'].includes(s.state))
    if (end.state === 'waiting' || (end.state === 'done' && open)) return
    // A paused run: its step waits for the continue and it keeps what it holds.
    if (end.state === 'blocked' && !end.code) {
      if (!at.run(run).paused) return 'continued'
      w.move(run, step, 'blocked')
      w.moveRun(run, 'blocked')
      return
    }
    if (end.state === 'done' && stored.action === 'luma.ask')
      w.add([{type: 'effect.settled', receipt: answerReceipt(at, operation, end)}], where)
    if (operation === at.run(run).operation && ['unknown', 'failed'].includes(end.state)) strays(at, w, run, step)
    w.move(run, step, end.state, end.code)
    w.add(
      activity.effect(activityRow(at, stored, end.state, w.stepsOf(run).find(s => s.index === step).receipt?.id))
        .entries,
      where
    )
    for (const row of usageRows(at, w, run, operation, end.entries)) w.add(activity.usage(row).entries, where)
    // A read of the run has no operation of its own, and its row is what its receipt says. A page wrote its row already.
    for (const {receipt} of w.stepsOf(run).filter(s => !s.required && s.receipt))
      if (!at.operation(receipt.operation))
        w.add(
          activity.read(
            activityRow(
              at,
              {
                requester: stored.requester,
                action: receipt.action,
                target: receipt.target,
                admission: stored.admission
              },
              'done',
              receipt.id
            )
          ).entries,
          where
        )
    if (operation === at.run(run).operation) {
      if (!stays(at, w, operation)) close(at, w, run, {reason: end.code, lost: end.state === 'unknown'})
    } else after(at, w, operation, end.code)
  }
  // It is written once more when the store did not take it: what it says is in hand. After that, recover settles it.
  // once: another reconcile may have written it meanwhile, and then nothing is.
  async function finish(operation, end, first, once) {
    // After close the journal stands as it is, and recover() of the next start goes on from there.
    if (closed) return
    const by = requesterFor(view.operation(operation))
    const caused = at => {
      const stored = at.operation(operation)
      if (end.state !== 'stopped' || at.run(stored.run).stop) return end
      try {
        halt(at, stored.run, stored, null, by)
      } catch (error) {
        if (!(error instanceof Halted)) throw error
        // PAUSE OF A RUN: a driver that ended by itself ends as usual, and its settled launch leaves nothing to go on.
        if (error.state === 'blocked' && !error.code && lastLaunch(at, operation)?.settled) return end
        return {...end, state: error.state, code: error.code}
      }
      return end
    }
    const open = at => {
      const {run, step} = at.operation(operation)
      return (
        !FINAL.includes(at.run(run).state) &&
        ['running', 'waiting', 'unknown'].includes(at.steps(run).find(s => s.index === step).state)
      )
    }
    const write = () =>
      append(by, (at, w) => {
        if (once && !open(at)) return
        first?.(at, w)
        return ending(at, w, operation, caused(at))
      })
    let written
    try {
      written = await write()
    } catch (error) {
      if (error.message !== 'not_stored') throw error
      written = await write().catch(async again => {
        unstored(again)
        // A machine run is the exception to leaving it for recover(): it goes to unknown, and a reconcile settles it.
        if (lastLaunch(view, operation))
          await append(by, (at, w) =>
            ending(at, w, operation, {state: 'unknown', code: 'unknown_outcome', reply: null, entries: [], changes: []})
          ).catch(unstored)
      })
    }
    // It goes on once this driver is no longer in flight.
    if (written === 'continued') {
      const run = view.operation(operation).run
      inFlight
        .get(operation)
        ?.then(() => goOn(run))
        .catch(() => {})
    }
  }

  // The end of a driver that did not end by itself: what Halted says, and for any other fault what the journal proves.
  function thrown(operation, error) {
    const ended = (state, code) => ({state, code, reply: null, entries: [], changes: []})
    if (error instanceof Halted) return ended(error.state, error.code)
    const stored = view.operation(operation)
    const waits = view.steps(stored.run).find(s => s.index === stored.step).state === 'waiting'
    return !waits && view.intents(operation).some(intent => !intent.settled)
      ? ended('unknown', 'unknown_outcome')
      : ended('failed', 'busy')
  }

  async function turn(operation) {
    let call = firstCalls.get(operation)
    firstCalls.delete(operation)
    // A program that took a workflow is not sent the message again.
    if (!call && taken(view, view.operation(operation).run)) call = {whole: true}
    if (!call) {
      // After a press or a continue the route is chosen again, held to the one the card showed.
      const stored = view.operation(operation),
        {run, step} = stored,
        by = requesterFor(stored)
      call = await beforeSending(operation, () =>
        append(by, (at, w) => {
          const checked = handover(at, w, operation)
          if (!checked) return null
          if (checked.standing) granted.set(operation, checked.standing)
          const card = at.answered(operation, ['start'])?.pinned.find(p => p.kind === 'route')
          const first = parts.turns.first(at, {
            run,
            requester: by,
            rights: checked.rights,
            input: askOn('luma.ask', inputOf(stored), ports.machineId),
            chat: at.run(run).chat,
            pinned: card ? {route: card.id, revision: card.revision} : null
          })
          if (!first.ok) {
            const ai =
              first.code === 'unsupported' &&
              gate.aiCard(at, {
                input: askOn('luma.ask', inputOf(stored), ports.machineId),
                target: stored.target,
                requester: by,
                rights: checked.rights,
                operation,
                runId: run,
                chat: at.run(run).chat
              })
            if (!ai) {
              refuse(at, w, operation, first.code)
              return null
            }
            raise(at, w, {run, step, operation}, ai)
            w.move(run, step, 'waiting')
            w.moveRun(run, 'waiting')
            return null
          }
          w.add(first.entries, {run, step, operation})
          return first.call ?? {whole: first.whole}
        })
      )
      if (!call) return
    }
    if (closed) return
    let end
    try {
      end = await (call.whole
        ? parts.turns.whole(handle(operation), call.whole)
        : parts.turns.run(handle(operation), call))
    } catch (error) {
      end = thrown(operation, error)
    }
    await finish(operation, end)
  }

  // ------------------------------------------------------------------ the gate before something leaves the coordinator
  // A stop or a pause that stands holds it here. Answers the gate's yes, or null once the step has ended.
  function handover(at, w, operation, point = 'handover') {
    const stored = at.operation(operation),
      {run, step} = stored,
      running = at.run(run)
    if (running.stop) {
      end(at, w, operation, 'stopped', null)
      return null
    }
    if (running.paused) {
      w.move(run, step, 'blocked')
      w.moveRun(run, 'blocked')
      return null
    }
    const checked = gate.check(at, callOf({point, requester: requesterFor(stored), operation, run}))
    w.add(checked.entries, {run, step, operation})
    if (!checked.ok) {
      refuse(at, w, operation, checked.code, checked.raise)
      return null
    }
    w.changes.push(...(checked.changes ?? []))
    return checked
  }
  const message = (op, body) => ({id: newId('msg_'), op, body})

  // An append that the store did not take before anything was sent ends the step as blocked with busy, as line 6
  // does for a change. The owner can continue a page, a dispatch or a person's step from there. For a turn a continue
  // answers blocked with busy and does nothing, and the owner asks anew (Contract O, 6).
  const unstored = error => {
    if (error.message !== 'not_stored') throw error
  }
  const beforeSending = (operation, write) =>
    write().catch(async error => {
      unstored(error)
      await append(requesterFor(view.operation(operation)), (at, w) => leftOpen(at, w, operation))
      return null
    })

  // ------------------------------------------------------------------ a machine run
  async function dispatch(operation) {
    const stored = view.operation(operation),
      {run, step} = stored,
      by = requesterFor(stored),
      input = inputOf(stored)
    const prepare = last =>
      beforeSending(operation, () =>
        append(by, (at, w) => {
          const checked = handover(at, w, operation)
          if (!checked) return null
          const attempt = 1 + at.run(run).launches.filter(id => at.launch(id).step === step).length
          const approver = checked.needsApprover ? approverOf(at, stored, checked) : null
          const {machine, provider, model = null, effort = null, mode: asked = null} = input
          // Whatever chose it, a run that a device not proven own started never gets full access.
          const mode = fullMode(asked) && ownFull.stranger?.(at, {requester: by, runId: run}) ? 'default' : asked
          // After a press the launch is held to the route that the card showed.
          const card = at.answered(operation, ['start'])?.pinned.find(p => p.kind === 'route')
          const program = ports.catalogue.routes(null).find(one => one.host === machine && one.provider === provider)
          const along = parts.context.along(at, {
            run,
            step,
            requester: by,
            machine,
            goal: input.goal,
            references: input.references ?? [],
            offer: isTurn(at.run(run)) && goneWhole(at, at.run(run)) ? program?.bridge !== false : null
          })
          const made = parts.machine.prepare(at, {
            run,
            step,
            operation,
            launchId: operationId(ports.secret, ['launch', run, step, attempt]),
            attempt,
            requester: by,
            rights: checked.rights,
            choice: card
              ? {route: card.id, revision: card.revision, effort, mode}
              : {machine, provider, model, effort, mode},
            goal: input.goal,
            // The program that takes a message whole has not seen the chat.
            continuity: goneWhole(at, at.run(run))
              ? parts.context.earlier(at, {run, requester: by, chat: at.run(run).chat, machine})
              : null,
            references: input.references ?? [],
            along,
            needsApprover: checked.needsApprover,
            approver
          })
          if (!made.ok) {
            if (made.code === 'stale_revision' && !last) return {stale: machine}
            refuse(at, w, operation, made.code)
            return null
          }
          w.add(made.entries, {run, step, operation})
          if (along.path?.length) w.add([{type: 'event', name: 'walk', value: along.path}], {run})
          if (along.workflows) w.add([{type: 'event', name: 'offer', value: along.workflows.ids}], {run})
          w.changes.push(...made.changes)
          const flow = at.run(run).automation?.id
          const oldLink = !!flow && ownFull.unknown?.(at.row('automations', flow)) === true
          return {launch: made.launch, missed: along.missed, oldLink}
        })
      )
    let prepared = await prepare(false)
    if (prepared?.stale) {
      await ports.catalogue.refresh(prepared.stale)
      prepared = await prepare(true)
    }
    if (!prepared) return
    await driveLaunch(operation, RUN => {
      // The run says what did not fit, as the program is told.
      if (prepared.missed) RUN.event('progress', {text: 'Standing instructions did not fit and were left out.'})
      if (prepared.oldLink) RUN.event('progress', {text: OLD_LINK})
      return parts.machine.dispatch(RUN, prepared.launch)
    })
  }
  async function driveLaunch(operation, go) {
    if (closed) return
    let end
    try {
      end = await go(handle(operation))
    } catch (error) {
      end = thrown(operation, error)
    }
    await finish(operation, end)
  }
  // The journalled LAUNCH with its texts back in it.
  function launchOf(at, launch) {
    const read = id => (id === null ? null : at.text(id).text)
    return {
      ...launch,
      goal: read(launch.goal),
      continuity: read(launch.continuity),
      ...(launch.guidance && {guidance: read(launch.guidance)}),
      inputs: launch.inputs.map(i => ({...i, text: read(i.text)}))
    }
  }
  const lastLaunch = (at, operation) => {
    const intent = at.intents(operation).findLast(i => i.type === 'launch.intended')
    return intent && at.launch(intent.body.launch.operation)
  }
  // A launch that the journal has settled or withdrawn ends its step. Nothing is asked and nothing is sent again.
  async function endLaunched(operation, once = false) {
    const launch = lastLaunch(view, operation)
    await finish(
      operation,
      {...launchEnd(view, launch, launch.settled?.receipt.outcome), reply: null, entries: [], changes: []},
      (at, w) => closePrompts(at, w, operation),
      once
    )
    await acknowledge(launch.launch)
  }

  const commandOf = (
    stored,
    row,
    input,
    approver,
    receiptId,
    deadline = Math.min(clock.now() + row.timeoutMs, stored.deadline ?? Infinity)
  ) => ({
    v: contractVersion,
    operation: stored.operation,
    run: stored.run,
    step: stored.step,
    action: row.id,
    version: row.version,
    target: stored.target,
    digest: stored.digest,
    input,
    requester: stored.requester,
    actor: stored.requester,
    workspace: stored.workspace,
    base: stored.base,
    policy: stored.admission,
    epoch: ports.authority.epoch(),
    deadline,
    receiptId,
    attempt: 1,
    needsApprover: !!approver,
    approver
  })

  // ------------------------------------------------------------------ a command on another machine
  async function sendCommand(operation) {
    const stored = view.operation(operation),
      {run, step} = stored,
      by = requesterFor(stored),
      row = registry.action(stored.action)
    let machine
    const command = await beforeSending(operation, () =>
      append(by, (at, w) => {
        const checked = handover(at, w, operation)
        if (!checked) return null
        const approver = checked.needsApprover ? approverOf(at, stored, checked) : null
        const deadline = Math.min(clock.now() + row.timeoutMs, stored.deadline ?? Infinity)
        const receiptId = newId('rcpt_'),
          input = inputOf(stored)
        // The machine of a command: its target, or else the one that its input names.
        machine = stored.target.kind === 'machine' ? stored.target.id : input.machine
        w.add(
          [
            {
              type: 'effect.intended',
              receiptId,
              digest: stored.digest,
              target: stored.target,
              draft: null,
              executor: {kind: 'machine', machine},
              deadline,
              approver
            }
          ],
          {run, step, operation}
        )
        return commandOf(stored, row, input, approver, receiptId, deadline)
      })
    )
    if (!command || closed) return
    const answer = await ports.link.send(machine, message('do', command)).catch(() => null)
    // A refusal says that nothing was reserved.
    if (answer?.ok === false && answer.code !== 'unknown_outcome') {
      try {
        if (await withdrawFrom(operation, answer.code)) return
      } catch (error) {
        unstored(error)
      }
    }
    // A receipt that the store did not take is a lost reply too.
    if (answer?.receipt)
      try {
        return await append(by, (at, w) => {
          w.add([{type: 'effect.settled', receipt: answer.receipt}], {run, step, operation})
          // What a device said is kept with the step as a read's data is.
          if (row.family === 'devices_run' && answer.data?.length) {
            const data = pageData(answer.data).data
            const kept = sealed(canonical(data), by.author)
            w.changes.push(kept.change)
            w.add([{type: 'read', receipt: answer.receipt, data: kept.id, ...restrictedBy(data)}], {
              run,
              step,
              operation
            })
          }
          conclude(at, w, operation, answer.receipt.outcome)
        })
      } catch (error) {
        unstored(error)
      }
    // It is not known whether it took effect. Ask once. What the store does not take now, a reconcile finds later.
    await append(by, (at, w) => {
      w.move(run, step, 'unknown', 'unknown_outcome')
      w.roll(run, 'unknown_outcome')
      unheld(at, w, run)
    }).catch(unstored)
    await settleOpen(operation).catch(unstored)
  }

  // ------------------------------------------------------------------ a read on a machine
  // Sent as a command but for effect.intended, since nothing of it can have an effect (Contract U, look).
  async function look(operation) {
    const stored = view.operation(operation),
      {run, step} = stored,
      by = requesterFor(stored),
      row = registry.action(stored.action),
      input = inputOf(stored)
    const machine = stored.target.kind === 'machine' ? stored.target.id : input.machine
    const checked = await beforeSending(operation, () => append(by, (at, w) => handover(at, w, operation)))
    if (!checked || closed) return
    const approver = checked.needsApprover ? approverOf(view, stored, checked) : null
    const command = commandOf(stored, row, input, approver, newId('rcpt_'))
    const got = await ports.link.send(machine, message('look', command)).catch(() => null)
    const last = () =>
      append(by, (at, w) => {
        if (!got?.ok) return end(at, w, operation, 'blocked', got?.code ?? 'machine_offline')
        // A tool server's answer has no pages to read on: the model's own size alone cuts it (engine-turns).
        const data = row.id === 'connectors.call' ? got.data : pageData(got.data).data
        const kept = sealed(canonical(data), by.author)
        w.changes.push(kept.change)
        w.add([{type: 'read', receipt: got.receipt, data: kept.id, ...restrictedBy(data)}], {run, step, operation})
        w.move(run, step, 'done')
        w.add(activity.read(activityRow(at, stored, 'done', got.receipt.id)).entries, {run, step, operation})
        if (at.run(run).operation === operation) close(at, w, run)
        else settle(at, w, run, [operation])
      })
    await last().catch(error => {
      unstored(error)
      return append(by, (at, w) => unread(at, w, operation))
    })
  }

  // ------------------------------------------------------------------ one page
  async function page(operation) {
    const stored = view.operation(operation),
      {run, step} = stored,
      by = requesterFor(stored),
      row = registry.action(stored.action)
    const checked = await beforeSending(operation, () => append(by, (at, w) => handover(at, w, operation)))
    if (!checked || closed) return
    // Under a standing grant no request goes to another host than the one it names. A pressed read follows as before.
    const {standing = null} = checked
    const got = await ports.web.fetch(inputOf(stored).address, {
      signal: signalOf(run).signal,
      run,
      only: standing ? standing.covers.host : null
    })
    const last = () =>
      append(by, (at, w) => {
        if (!got.ok) return refuse(at, w, operation, got.code)
        const data = canonical([
          {
            kind: 'page',
            author: {kind: 'external', id: 'none', label: 'none'},
            at: got.at,
            value: {text: got.text},
            source: {kind: 'address', id: stored.target.id, revision: null, sha: got.sha},
            restrictedTo: 'none',
            partial: false,
            omitted: 0,
            sources: []
          }
        ])
        const kept = sealed(data, by.author)
        const receipt = {
          v: contractVersion,
          id: newId('rcpt_'),
          operation,
          action: row.id,
          version: row.version,
          target: stored.target,
          digest: stored.digest,
          run,
          step,
          epoch: ports.authority.epoch(),
          executor: {kind: 'coordinator', machine: ports.machineId},
          attempt: 1,
          outcome: 'done',
          proof: 'read_back',
          revision: null,
          evidence: {kind: 'revision', ref: stored.target.id, sha: got.sha},
          approver: standing ? approverOf(at, stored, checked) : null,
          requester: stored.requester,
          at: clock.now()
        }
        w.changes.push(kept.change)
        w.add([{type: 'read', receipt, data: kept.id}], {run, step, operation})
        w.move(run, step, 'done')
        w.add(activity.read(activityRow(at, stored, 'done', receipt.id)).entries, {run, step, operation})
        const extra = {fetches: 1, webBytes: got.bytes}
        if (at.run(run).operation === operation) close(at, w, run, {extra})
        else settle(at, w, run, [operation], false, extra)
      })
    // A read has no effect to look for: one that was not stored is blocked, and a continue reads the page again.
    await last().catch(error => {
      unstored(error)
      return append(by, (at, w) => unread(at, w, operation))
    })
  }

  // ------------------------------------------------------------------ a workflow
  async function workflow(operation) {
    const stored = view.operation(operation),
      child = childRun(view, operation),
      run = child ?? stored.run,
      by = requesterFor(stored)
    // The step of an ask that opened no run has nothing to drive.
    if (!child && isTurn(view.run(run))) return
    const ended = (state, code) =>
      append(by, (at, w) => {
        if (!['running', 'waiting'].includes(at.run(run).state)) return
        // A step at unknown may still be running: the run stays there until a reconcile settles it.
        if (state === 'stopped' && w.stepsOf(run).some(s => s.state === 'unknown'))
          w.moveRun(run, 'unknown', 'unknown_outcome')
        else {
          strays(at, w, run, null)
          w.moveRun(run, state, code)
        }
        settle(at, w, run, at.run(run).operations)
        w.ended.push(run)
      })
    // Nothing is left to send after an end, so one that the store did not take is written again. After that,
    // recover() settles the run.
    const over = (state, code) =>
      ended(state, code).catch(error => {
        unstored(error)
        return ended(state, code).catch(unstored)
      })
    // A paused run moves alone and keeps what it holds.
    // One whose dispatch ended blocked for a reason shows it and gives back what it holds, its own place too.
    const hold = () =>
      append(by, (at, w) => {
        if (!at.run(run).paused || at.run(run).state !== 'running') return
        if (w.counted(run).some(holdsReason)) close(at, w, run)
        else w.moveRun(run, 'blocked')
      })
    const steps = async () => {
      for (;;) {
        const running = view.run(run)
        if (running.state !== 'running') return
        if (running.stop) return over('stopped', null)
        if (running.paused) return hold()
        // A person's step that runs was never asked, since its answer ends it. The scheduler says what it asks.
        const unasked = view.steps(run).find(s => s.action === 'person.step' && s.state === 'running')
        const next = parts.scheduler.next(unasked ? without(unasked.index) : view, run)
        if ('wait' in next) {
          // A card's answer brings the engine back by itself.
          if (next.wait !== null) return
          await journal.changed(run, new AbortController().signal)
          continue
        }
        if (next.end) return over(next.end.state, next.end.code)
        const {index, action, input} = next.do
        let made
        try {
          if (action === 'person.step') return await ask(operation, index, input, run)
          made = await runStep(operation, {action, input, index, run})
        } catch (error) {
          if (error instanceof Halted)
            return error.state === 'blocked' && !error.code ? hold() : over(error.state, error.code)
          unstored(error)
          if (view.steps(run).some(s => s.index === index)) throw error
          if (view.run(run).stop) return over('stopped', null)
          if (view.run(run).paused) return hold()
          const refused = await openBlocked(operation, next.do, run)
          return refused && over('blocked', refused)
        }
        // Refused at admission: no step was opened, and the scheduler would give it again.
        if (!view.steps(run).some(s => s.index === index)) return over('blocked', made.problem)
        if (['running', 'waiting'].includes(made.state)) return
      }
    }
    try {
      await steps()
    } catch (error) {
      unstored(error)
      await over('blocked', 'busy')
    }
  }
  const without = index => ({...view, steps: id => view.steps(id).filter(s => s.index !== index)})
  const personStep = index => ({
    type: 'step.opened',
    index,
    action: 'person.step',
    title: personTitle,
    required: true,
    machine: null,
    provider: null,
    inputRevision: null
  })
  // The append that would have opened a step was not stored, and nothing was sent: this one opens it and blocks it
  // with busy (Contract O, 6). It reserves nothing, as the owner's continue does. Answers the gate's code if it
  // refuses now.
  function openBlocked(operation, {index, action, input}, run) {
    const stored = view.operation(operation),
      by = requesterFor(stored)
    return append(by, (at, w) => {
      halt(at, run, stored, null, by)
      if (action === 'person.step') {
        w.add([personStep(index)], {run, step: index, operation})
        w.move(run, index, 'blocked', 'busy')
      } else {
        const row = registry.action(action),
          bound = sizeOf(at, row, action, input, by)
        const checked = gate.check(
          at,
          callOf({
            requester: by,
            action,
            input,
            fresh: newId('op_'),
            run,
            origin: ['step', run, index, 'none', 0],
            ask: bound && {...bound, runs: 0}
          })
        )
        const where = {run, step: index, operation: checked.operation}
        if (!checked.ok) {
          w.add(checked.entries, {run})
          return checked.code
        }
        w.add(
          checked.entries.filter(e => e.type !== 'limit.reserved'),
          where
        )
        w.changes.push(...checked.changes)
        w.add([stepOpened(index, row, checked.target, input)], where)
        w.move(run, index, 'blocked', 'busy')
        w.add(
          activity.effect(
            activityRow(
              at,
              {requester: stored.requester, action, target: checked.target, admission: checked.admission},
              'blocked'
            )
          ).entries,
          where
        )
      }
      close(at, w, run, {reason: 'busy'})
    })
  }
  // A person's step is no action: it is opened and asked in one append and passes no gate.
  function ask(operation, index, {title, text}, run) {
    const stored = view.operation(operation),
      by = requesterFor(stored)
    return append(by, (at, w) => {
      halt(at, run, stored, null, by)
      const where = {run, step: index, operation}
      if (!w.stepsOf(run).some(s => s.index === index)) w.add([personStep(index)], where)
      const expires = clock.now() + limits.cardMs
      const made = parts.cards.card(at, {
        class: 'question',
        action: null,
        target: stored.target,
        input: null,
        requester: by,
        launch: null,
        prompt: {id: 'step-' + index, text: title + '\n' + text, choices: []},
        candidates: [],
        references: [],
        chat: at.run(run).chat,
        expires
      })
      raise(at, w, where, {
        class: 'question',
        reason: null,
        target: stored.target,
        card: made.card,
        digest: made.digest,
        pinned: [],
        decline: null,
        prompt: null,
        expires,
        control: 'answer',
        private: false,
        answerers: 'owner',
        candidates: []
      })
      w.move(run, index, 'waiting')
      w.moveRun(run, 'waiting')
    })
  }

  // A step of a turn that was finished after its press ends the turn: its result is the answer, and no model is called.
  async function answeredByStep(run) {
    const running = view.run(run)
    if (running.state !== 'running' || inFlight.has(running.operation)) return
    if (running.kind === 'workflow') return void drive(running.operation)
    if (!isTurn(running)) return
    const steps = view.steps(run)
    if (steps.some(s => s.index && s.required && ['running', 'waiting'].includes(s.state))) return
    // A turn's last card may have been a bridge call's, declined or expired.
    if (
      steps.find(s => s.index === 0).state === 'running' &&
      steps.some(s => s.index && (s.approval || view.operation(s.operation)?.origin === 'bridge'))
    )
      return void (await finish(running.operation, {state: 'done', code: null, reply: null, entries: [], changes: []}))
    // A machine run is the turn's answer: nothing is called about it, after a restart neither.
    const last = steps.findLast(s => s.index && s.required)
    // The workflow that the program took is still to be opened.
    if (last?.action === 'tasks.run' && taken(view, run) && steps.find(s => s.index === 0).state === 'running')
      return void drive(running.operation)
    if (HANDED.includes(last?.action) && steps.find(s => s.index === 0).state === 'running') {
      const done = ['done', 'reported'].includes(last.state)
      const written = await append(luma, (at, w) => {
        if (
          inFlight.has(running.operation) ||
          w.stepsOf(run).find(s => s.index === 0).state !== 'running' ||
          !callAnswered(at, w, run)
        )
          return false
        ending(at, w, running.operation, {
          state: done ? 'done' : last.state,
          code: done ? null : last.reason,
          reply: null,
          entries: [],
          changes: []
        })
        return true
      })
      if (written) return
    }
    // A stop that stands ends the run: a turn that nobody drives, with its own step still at running, ends as stopped.
    if (running.stop && steps.find(s => s.index === 0).state === 'running')
      await append(luma, (at, w) => {
        if (
          !at.run(run).stop ||
          inFlight.has(running.operation) ||
          w.stepsOf(run).find(s => s.index === 0).state !== 'running'
        )
          return
        endWaiting(at, w, run, 'stopped', null)
      })
  }

  function drive(operation, let_ = false) {
    if (inFlight.has(operation)) return inFlight.get(operation)
    const stored = view.operation(operation)
    const row = registry.action(stored.action)
    const owner = view.run(stored.run).operation
    // A step goes on only when what the turn's driver ended with is written.
    const before = operation !== owner && inFlight.get(owner)
    const work = () =>
      closed
        ? Promise.resolve()
        : stored.action === 'luma.ask'
          ? turn(operation)
          : stored.action === 'web.read'
            ? page(operation)
            : stored.action === 'automations.run'
              ? workflow(operation)
              : onMachine(row)
                ? look(operation)
                : row.effect === 'read'
                  ? chosen(operation)
                  : row.executors[0] === 'provider'
                    ? dispatch(operation)
                    : row.executors[0] === 'machine' || row.executors[0] === 'phone'
                      ? sendCommand(operation)
                      : change(operation)
    // let_ says that a press or a continue asks. Only a turn's own tool step waits for the turn's driver then: the
    // step that driver runs itself must not wait for it, and a bridge call is waited for by the driver that runs on.
    const ofTurn = let_ && isTurn(view.run(stored.run)) && stored.origin !== 'bridge'
    const going = (before && ofTurn ? before.then(work, work) : work()).finally(() => inFlight.delete(operation))
    going.catch(() => {})
    inFlight.set(operation, going)
    return going
  }

  // ------------------------------------------------------------------ a typed read
  // Contract M, MACHINES: the machines a grant names are read from the machine part, every other row from the products.
  // step: the run that a model or a program works in, or null for what the person asked by themselves.
  function readItems(at, checked, row, input, by, step = null) {
    if (row.family === 'machines_inspect')
      return parts.machine.inspect(at, {
        action: row.id,
        input,
        requester: by,
        rights: checked.rights,
        via: checked.admission.via
      })
    return products.read(at, {
      action: row.id,
      input,
      target: checked.target,
      requester: by,
      choice: null,
      // True where this step follows text from outside: a link to a page then carries no draft.
      review: !!checked.admission.review,
      allowed: item =>
        (!step || inReach(at, by, step, item)) && isolation.mayRead(at, by, item, checked.readers) === true
    })
  }

  function readNow(at, w, checked, row, input, by) {
    const operation = checked.operation
    const read = readItems(at, checked, row, input, by)
    if (!read.ok) return refusalOf(read)
    const source = read.data[0]?.source
    const receipt = {
      v: contractVersion,
      id: newId('rcpt_'),
      operation,
      action: row.id,
      version: row.version,
      target: checked.target,
      digest: checked.digest,
      run: null,
      step: null,
      epoch: ports.authority.epoch(),
      executor: {kind: 'coordinator', machine: ports.machineId},
      attempt: 1,
      outcome: 'done',
      proof: 'read_back',
      revision: source && source.id === checked.target.id ? source.revision : null,
      evidence: read.evidence,
      approver: null,
      requester: refOf(by),
      at: clock.now()
    }
    const sent = gate.check(
      at,
      callOf({point: 'send', requester: by, action: row.id, input, admission: checked.admission})
    )
    w.add([{type: 'read', receipt, data: null}])
    w.add(
      activity.read(
        activityRow(
          at,
          {requester: refOf(by), action: row.id, target: checked.target, admission: checked.admission},
          'done',
          receipt.id
        )
      ).entries
    )
    w.add(sent.entries)
    if (!sent.ok) return refusal(sent.code)
    return result({
      state: 'done',
      proof: 'read_back',
      ids: {operation: null, run: null, chat: null, receipt: receipt.id, cursor: read.cursor, omitted: read.omitted},
      steps: [
        {
          index: 0,
          action: row.id,
          title: row.title,
          state: 'done',
          proof: 'read_back',
          receipt: receipt.id,
          problem: null,
          required: false
        }
      ],
      waiting: null,
      problem: null,
      next: null,
      repeated: null,
      error: false,
      data: read.data
    })
  }

  // The field of a read entry: what the run may still reach after these ITEMs. Left out where they narrow nothing.
  function restrictedBy(data) {
    const only = restriction(data)
    return only === 'none' ? {} : {restrictedTo: only}
  }
  // A read step: one unflushed append with its receipt. It is not required and takes no reservation.
  function readStep(at, w, checked, row, input, by, run, index) {
    const read = readItems(at, checked, row, input, by, run)
    if (!read.ok) return refusalOf(read)
    const source = read.data[0]?.source
    const receipt = {
      v: contractVersion,
      id: newId('rcpt_'),
      operation: checked.operation,
      action: row.id,
      version: row.version,
      target: checked.target,
      digest: checked.digest,
      run,
      step: index,
      epoch: ports.authority.epoch(),
      executor: {kind: 'coordinator', machine: ports.machineId},
      attempt: 1,
      outcome: 'done',
      proof: 'read_back',
      revision: source && source.id === checked.target.id ? source.revision : null,
      evidence: read.evidence,
      approver: null,
      requester: refOf(by),
      at: clock.now()
    }
    const where = {run, step: index, operation: checked.operation}
    // What a card of the turn is drawn from is kept: a question of the diagrams, a link to a page and a skill's text
    // for another program. No other read step keeps its items.
    const carded =
      ['diagrams.query', 'luma.navigate'].includes(row.id) || (row.id === 'skills.use' && input.request !== undefined)
    const kept = carded ? sealed(canonical(read.data), by.author) : null
    if (kept) w.changes.push(kept.change)
    // to of diagrams.query is a node, so it names no range.
    const {from, to} = input
    const range = typeof from === 'number' || typeof to === 'number' ? {range: {from: from ?? 0, to: to ?? null}} : null
    w.add(
      [
        stepOpened(index, row, checked.target, input, false),
        {type: 'read', receipt, data: kept?.id ?? null, ...range, ...restrictedBy(read.data)}
      ],
      where
    )
    return result({
      state: 'done',
      proof: 'read_back',
      ids: {operation: null, run, chat: null, receipt: receipt.id, cursor: read.cursor, omitted: read.omitted},
      steps: [
        {
          index,
          action: row.id,
          title: row.title,
          state: 'done',
          proof: 'read_back',
          receipt: receipt.id,
          problem: null,
          required: false
        }
      ],
      waiting: null,
      problem: null,
      next: null,
      repeated: null,
      error: false,
      data: read.data
    })
  }

  // ------------------------------------------------------------------ admission
  function refusalOf(checked) {
    const data = checked.candidates?.length
      ? checked.candidates
      : checked.at
        ? [
            {
              kind: 'field',
              author: {kind: 'luma', id: 'none', label: 'none'},
              at: clock.now(),
              value: checked.at,
              source: null,
              restrictedTo: 'none',
              partial: false,
              omitted: 0,
              sources: []
            }
          ]
        : []
    return refusal(checked.code, {
      ids: {operation: checked.operation ?? null},
      data,
      ...(checked.say && {say: checked.say})
    })
  }

  // WHAT A WORKFLOW IS OPENED WITH (Contract O): 'mac' is this coordinator, a phone only shows the step there while
  // the coordinator reasons for it, and a step without a provider takes the saved choice of its machine.
  // The mode is the person's choice too, and only their own run takes it: never a connection's or another account's,
  // and never one of words that a connected program drafted.
  // The computer that a step runs on: a phone's is run by this one.
  const hostOf = machine =>
    !machine || machine === 'mac' || ports.catalogue.machine(machine)?.class === 'phone' ? ports.machineId : machine

  function fill(at, automation, node, by, {scheduled, drafted, mark, runId = null, strange = false}) {
    if (node.kind === 'human' || (node.kind !== 'step' && !node.instructions?.trim())) return node
    let machine = !node.machine || node.machine === 'mac' ? ports.machineId : node.machine
    let device = node.device ?? null
    if (ports.catalogue.machine(machine)?.class === 'phone') {
      device = machine
      machine = ports.machineId
    }
    const filled = {...node, machine, ...(device && {device})}
    const own = !fromConnection(by) && by.account.standing === 'owner' && !drafted && !ofConnection(mark.writer)
    // Words from a device that is not proven own, or that nobody can tell the writer of, and a start by such a device,
    // never run in full: the program keeps its own mode, with its cards.
    const barred = strange || mark.writer === 'unproven' || ownFull.stranger?.(at, {requester: by, runId}) === true
    const held = made => (barred && fullMode(made.mode) ? {...made, mode: 'default'} : made)
    // A start that names full without the allowance has its card, and nothing runs before the yes to it.
    const full = mark.writer !== 'unproven' && (mark.full || fullMode(node.mode))
    if (mark.writer !== 'owner') Object.assign(filled, {writer: mark.writer, ...(full && {full: true})})
    const action = scheduled ? 'automations.schedule' : 'automations.run'
    const purpose = scheduled ? 'reasoning-only' : 'machine-run'
    const withMode = made => {
      const of = {machine, provider: made.provider, automation, action, purpose}
      const otherwise =
        own && !barred ? ownFull(at, {requester: by, runId, automation, machine, provider: made.provider}) : null
      // Also a step that Luma wrote: the owner who starts or saved the workflow gives it their mode.
      const mode = made.mode ?? (own ? ownMode(at, {...of, otherwise}) : null)
      return held(mode === made.mode ? made : {...made, mode})
    }
    if (node.provider) return withMode(filled)
    const {pin} = choiceOf(at, {feature: 'goals', automation, machine, purpose: 'machine-run'})
    if (!pin || (pin.machine && pin.machine !== machine)) return held(filled)
    const {provider, model = null, effort = null, mode = null} = pin
    // The pin's mode is one of the AI of tasks: a schedule takes from it only one that looks and does nothing.
    const pinned = own && (!scheduled || ['plan', 'read-only'].includes(mode)) ? mode : null
    return withMode({
      ...filled,
      provider,
      model: node.model ?? model,
      effort: node.effort ?? effort,
      mode: node.mode ?? pinned
    })
  }
  function compiled(at, input, by, {scheduled = by.kind === 'schedule', drafted = false, runId = null} = {}) {
    const item = products.item(at, {kind: 'automation', id: input.automation})
    if (!item) return {at: ['automation']}
    const nodes = item.body.nodes.map(node =>
      fill(at, input.automation, node, by, {
        scheduled,
        drafted,
        runId,
        strange: ownFull.unknown?.(item) === true,
        mark: markOf(item, node.id)
      })
    )
    const made = parts.scheduler.compile({...item.body, nodes})
    if (made.refused) return {at: made.at}
    // The digest is of the row as it stands: the grant of a connection names that one.
    return {...made, digest: sha(item.body), draftedBy: item.draftedBy}
  }

  // A workflow is compiled before the gate, for the number of steps in the ask.
  const flowOf = (at, action, input, by, of) => (action === 'automations.run' ? compiled(at, input, by, of) : null)
  const sizeOf = (at, row, action, input, by) => askFor(row, input, flowOf(at, action, input, by))

  const chosenAnswer = run =>
    result({
      v: contractVersion,
      state: 'done',
      proof: null,
      ids: {operation: null, run, chat: null, receipt: null, cursor: null, omitted: 0},
      steps: [],
      waiting: null,
      problem: null,
      next: {who: 'agent', say: nextSentences.chosen, retry: 'no', ids: []},
      repeated: null,
      error: false,
      data: []
    })

  // A BRIDGE CALL is a step of the run its provider is inside (Contract M). The run is judged by arrival.
  async function bridged({channel, requester: by, input: request, signal}) {
    const {
      action,
      input = {},
      key = null,
      separateFrom = null,
      wait,
      base = null,
      deadline = null,
      minted = false,
      review = false
    } = request
    const row = registry.action(action),
      run = by.id
    // A task of the owner's own run that names no mode takes their choice, before the gate judges it.
    const owns = !fromConnection(by) && by.account.standing === 'owner'
    const fillMode = at => {
      if (action !== 'tasks.run' || input.mode !== undefined || !owns) return input
      const otherwise = ownFull(at, {requester: by, runId: run, machine: input.machine, provider: input.provider})
      const mode = runMode(at, run, {...input, otherwise})
      return mode ? {...input, mode} : input
    }
    const made = await append(
      by,
      (at, w) => {
        const closedOff = code => {
          w.add(activity.refused(at, {code, connection: connectionOf(by), door: 'bridge'}).entries)
          return {answer: refusal(code)}
        }
        // The launch that the capability was made for, not the newest: a run can have two open at once.
        const {launch} = parts.bridge.find(channel.capability, channel.peer),
          held = launch && at.launch(launch)
        if (!held || held.settled || held.withdrawn) return closedOff('not_connected')
        const input = fillMode(at)
        // A message that went whole can take a workflow that was offered with it. The engine starts it once the program
        // has ended, so both never wait for one computer.
        const turn = at.run(run)
        const offer =
          action === 'automations.run' &&
          isTurn(turn) &&
          goneWhole(at, turn) &&
          turn.offer?.find(one => one.id === input.automation)
        if (offer) {
          try {
            halt(at, run, at.operation(turn.operation), null, by)
          } catch (error) {
            if (!(error instanceof Halted)) throw error
            return closedOff(error.code ?? (error.state === 'stopped' ? 'not_connected' : 'paused'))
          }
          const read = w.stepsOf(run).some(step => ['web.read', 'connectors.call'].includes(step.action))
          if (!turn.use) w.add([{type: 'event', name: 'use', value: {...offer, review: review || read}}], {run})
          return {answer: chosenAnswer(run)}
        }
        const bound = sizeOf(at, row, action, input, by)
        const checked = gate.check(
          at,
          callOf({
            point: 'arrive',
            channel,
            requester: by,
            action,
            input,
            key,
            fresh: newId('op_'),
            separateFrom,
            chat: input.chat ?? null,
            base,
            deadline,
            minted,
            review,
            run,
            origin: ['bridge', run, launch, key],
            ask: bound && {...bound, runs: 0}
          })
        )
        if (!checked.ok) {
          w.add(checked.entries, {run})
          return {answer: refusalOf(checked)}
        }
        if (checked.repeat) {
          w.add(checked.entries, {run})
          return {repeat: checked.repeat, at: checked.at}
        }
        try {
          halt(at, run, at.operation(at.run(run).operation), null, by)
        } catch (error) {
          if (!(error instanceof Halted)) throw error
          return closedOff(error.code ?? (error.state === 'stopped' ? 'not_connected' : 'paused'))
        }
        const index = freeStep(at, w, run)
        if (isTypedRead(row) && checked.needs === 'none') {
          w.add(checked.entries, {run})
          return {answer: readStep(at, w, checked, row, input, by, run, index)}
        }
        return opened(at, w, checked, row, input, run, index, {bridge: true})
      },
      {flush: false}
    )
    if (made.answer) return made.answer
    if (made.repeat) return held(made.repeat, by, wait, signal, {repeatedAt: made.at})
    if (!made.waits) drive(made.operation).catch(() => {})
    return held(made.operation, by, wait, signal)
  }

  async function start(call) {
    if (call.channel?.via === 'bridge') return bridged(call)
    const reading = ports.universeReady?.()
    if (reading) await reading
    const {channel = null, requester: by, input: request, signal} = call
    const {
      action,
      input = {},
      key = null,
      separateFrom = null,
      wait,
      base = null,
      deadline = null,
      minted = false,
      review = false,
      about = null,
      universe = null
    } = request
    const row = registry.action(action)
    const made = await append(
      by,
      (at, w) => {
        const run = newId('run_'),
          fresh = newId('op_')
        const flow = flowOf(at, action, input, by, {
          scheduled: about?.kind === 'schedule' || by.kind === 'schedule',
          drafted: !!(about && products.item(at, about)?.draftedBy)
        })
        const bound = askFor(row, input, flow)
        const home = openingHome(at, {
          automation: flow ? input.automation : null,
          about,
          chat: input.chat ?? null,
          page: universe
        })
        const checked = gate.check(
          at,
          callOf({
            channel,
            requester: by,
            action,
            input,
            key,
            fresh,
            separateFrom,
            chat: input.chat ?? null,
            base,
            deadline,
            minted,
            review,
            run,
            about,
            ask: bound,
            universe: home
          })
        )
        if (!checked.ok) {
          w.add(checked.entries)
          return {answer: refusalOf(checked)}
        }
        if (checked.repeat) {
          w.add(checked.entries)
          return {repeat: checked.repeat, at: checked.at}
        }
        if (isTypedRead(row) && checked.needs === 'none')
          return {answer: (w.add(checked.entries), readNow(at, w, checked, row, input, by))}
        const operation = checked.operation
        // A definition that does not compile is judged after the gate.
        if (flow && !flow.steps) {
          return {answer: refusalOf({code: 'invalid_input', at: flow.at?.join(',') ?? 'automation'})}
        }
        const words = action === 'luma.ask',
          chat = input.chat ?? newId('chat_')
        // A request in words with no press gets its first call now. With no route nothing of the run is written.
        const first =
          words && checked.needs === 'none'
            ? parts.turns.first(at, {
                run,
                requester: by,
                rights: checked.rights,
                input: askOn(action, input, ports.machineId),
                chat,
                pinned: null,
                drafted: about ? products.item(at, about)?.draftedBy : flow?.draftedBy,
                universe: home
              })
            : null
        // Where only the owner's yes to an AI is missing, the message is kept and its card asks for it.
        const ai =
          first && !first.ok && first.code === 'unsupported'
            ? gate.aiCard(at, {
                input: askOn(action, input, ports.machineId),
                target: checked.target,
                requester: by,
                rights: checked.rights,
                operation,
                runId: run,
                chat: input.chat ?? null
              })
            : null
        if (first && !first.ok && !ai) return {answer: first.at ? refusalOf(first) : refusal(first.code)}
        const definition = flow && sealed(canonical(flow.steps), by.author)
        if (definition) w.changes.push(definition.change)
        w.add(
          [
            {
              type: 'run.opened',
              chat,
              turn: words ? newId('turn_') : null,
              kind: flow ? 'workflow' : channel?.via === 'schedule' ? 'schedule' : words ? 'turn' : 'command',
              parent: null,
              contract: contractVersion,
              registry: registry.revision,
              asked: flow ? flow.steps.map((s, n) => s.index ?? n) : [0],
              deadline,
              automation: flow
                ? {id: input.automation, revision: flow.revision, digest: flow.digest, steps: definition.id}
                : null,
              draftedBy: drafter(
                flow?.draftedBy ?? (about?.kind === 'schedule' ? products.item(at, about)?.draftedBy : null)
              ),
              about,
              ...universeField(home)
            }
          ],
          {run, operation}
        )
        w.add(checked.entries, {run, step: 0, operation})
        w.changes.push(...checked.changes)
        // A workflow's steps are opened as the scheduler gives them, and its start card belongs to none.
        const first0 = flow ? null : 0
        if (!flow) {
          const read = askOn(action, input, ports.machineId)
          w.add([stepOpened(0, row, checked.target, read)], {run, step: 0, operation})
        }
        // A press or a choice holds the run. A connection's notes_save waits on the card its draft already has.
        const saves = fromConnection(by) && checked.entries.some(e => e.type === 'operation.reserved' && e.commit)
        if (ai || checked.needs !== 'none' || (saves && !checked.standing)) {
          if (ai || checked.raise) raise(at, w, {run, step: first0, operation}, ai ?? checked.raise)
          w.move(run, 0, 'waiting')
          w.moveRun(run, 'waiting')
          return {operation, waits: true}
        }
        if (first) w.add(first.entries, {run, step: 0, operation})
        return {
          operation,
          call: first?.call ?? (first?.whole && {whole: first.whole}),
          standing: words ? checked.standing : null
        }
      },
      {flush: false}
    )
    if (made.answer) return made.answer
    // A repeat sends no new work: it is read as inspect reads, so that the key keeps its receipt over an epoch change.
    if (made.repeat) return held(made.repeat, by, wait, signal, {repeatedAt: made.at, point: 'held', entry: 'inspect'})
    if (made.standing) granted.set(made.operation, made.standing)
    if (made.call) firstCalls.set(made.operation, made.call)
    if (!made.waits) drive(made.operation)
    return held(made.operation, by, wait, signal)
  }

  // ------------------------------------------------------------------ the press
  const holdingStep = (at, w, operation) => {
    const saver = at.operation(operation)
    return w.stepsOf(saver.run).find(s => s.index === saver.step)
  }
  // Where the commit of a Save stands: with the notes_save that waits on the card while its connection is active,
  // else in step 1 of the owner's own run, else in a run of the owner who pressed.
  const commitOfDraft = draft =>
    operations.commitOf({
      draft: draft.draft,
      patchDigest: draft.patchDigest,
      note: draft.target.id,
      base: draft.base,
      version: registry.action('notes.save').version
    }).operation
  // The run of this commit where an earlier Save of it was refused and left its step blocked.
  function refusedBefore(at, w, commit) {
    const before = at.operation(commit)
    // A connection's run takes no commit of the owner's.
    return before && !fromConnection(at.run(before.run).requester) && holdingStep(at, w, commit)?.state === 'blocked'
      ? {run: before.run, step: before.step}
      : null
  }
  function commitPlace(at, w, handoff, draft, commit) {
    const saver = at
      .saves(draft.draft)
      .find(op => ['waiting', 'blocked'].includes(holdingStep(at, w, op.operation).state))
    if (saver) {
      const connection = connectionOf(saver.requester)
      const standing = access.stateOf(at, connection)
      if (standing.state === 'active') return {run: saver.run, step: saver.step, as: at.operation(saver.operation)}
      if (w.runOf(saver.run).state === 'waiting') endWaiting(at, w, saver.run, 'blocked', standing.code)
    }
    if (!fromConnection(at.operation(handoff.operation).requester)) {
      // The step of this card's draft, under its own operation or under the commit of an earlier Save.
      const own = w
        .stepsOf(handoff.run)
        .find(
          s =>
            s.action === 'notes.save' &&
            ['waiting', 'blocked'].includes(s.state) &&
            [handoff.operation, commit].includes(s.operation)
        )
      return {run: handoff.run, step: own?.index ?? 1}
    }
    const refused = refusedBefore(at, w, commit)
    if (refused) return refused
    const run = newId('run_'),
      origin = at.run(handoff.run)
    return {
      run,
      step: 0,
      opened: {
        chat: origin.chat,
        turn: null,
        kind: 'command',
        parent: handoff.run,
        contract: contractVersion,
        registry: registry.revision,
        asked: [0],
        deadline: null,
        automation: null,
        draftedBy: null,
        ...universeField(openingHome(at, {parent: handoff.run}))
      }
    }
  }

  function save(at, w, handoff, checked, by) {
    const draft = at.draft(draftIdOf(handoff.operation))
    const commit = checked.operation
    const reserved = checked.entries.find(e => e.type === 'operation.reserved')
    const place = commitPlace(at, w, handoff, draft, commit)
    // The commit belongs to who asks for it now: the requester of the notes_save that waits, else the owner who pressed.
    const as = place.as ?? {workspace: by.workspace, account: by.account.id, requester: refOf(by)}
    if (place.opened) {
      w.add([{type: 'run.opened', ...place.opened}], {run: place.run, operation: commit}, as)
      w.add(
        [stepOpened(0, registry.action('notes.save'), reserved.target, {})],
        {run: place.run, step: 0, operation: commit},
        as
      )
    }
    w.add(
      checked.entries.map(entry =>
        entry.type === 'operation.reserved' || entry.type === 'limit.reserved'
          ? {...entry, run: place.run, step: place.step, operation: commit}
          : entry
      ),
      {run: place.run, step: place.step, operation: commit},
      as
    )
    w.changes.push(...checked.changes)
    // An unknown run has no move to running. A draft gets its card back and the card works, so it is blocked first.
    if (w.runOf(place.run).state === 'unknown') w.moveRun(place.run, 'blocked')
    w.move(place.run, place.step, 'running')
    // The steps that wait on another card go on waiting.
    if (w.stepsOf(place.run).some(s => s.index && s.index !== place.step && s.state === 'waiting'))
      w.moveRun(place.run, 'running')
    else resume(w, place.run)
    return commit
  }

  // A Discard reaches the steps that wait on its card, and no other.
  function discard(at, w, handoff) {
    decline(at, w, handoff)
    const draft = at.draft(draftIdOf(handoff.operation)),
      commit = commitOfDraft(draft)
    // A Save that a bridge call brought ends by itself.
    const alone = new Set()
    for (const {run, step} of savesOn(at, w, handoff)) {
      alone.add(run)
      endSave(at, w, run, step, 'denied', 'declined')
    }
    const savers = at.saves(draft.draft)
    const mine = [handoff.operation, commit, ...savers.map(op => op.operation)]
    const waiting = [
      ...savers.map(op => op.run),
      handoff.run,
      ...(at.operation(commit) ? [at.operation(commit).run] : [])
    ]
    closeDraft(w, handoff, 'discarded')
    for (const run of new Set(waiting)) {
      if (alone.has(run) || !['waiting', 'blocked', 'running'].includes(w.runOf(run).state)) continue
      const open = w.stepsOf(run).filter(s => s.index && ['waiting', 'blocked'].includes(s.state))
      const others = open.some(s => s.action === 'notes.save' && !mine.includes(s.operation))
      if (others || w.runOf(run).state === 'running') {
        for (const step of open) if (mine.includes(step.operation)) w.move(run, step.index, 'denied', 'declined')
      } else endWaiting(at, w, run, 'denied', 'declined')
    }
  }
  function decline(at, w, handoff) {
    const {entries, pause} = operations.declined(at, handoff.id)
    w.add(entries, {run: handoff.run, step: handoff.step, operation: handoff.operation})
    // A program that the owner allowed everything is not paused for its No's.
    if (!pause || at.connection(pause)?.access === 'all') return
    const change = access.change(at, {
      op: 'pause',
      id: pause,
      record: null,
      by: 'declines',
      reason: 'declined',
      confirmed: null
    })
    if (change.ok) w.add(change.entries)
  }

  // Line 3: the gate at 'press', the answer, and the states, in one append.
  function press(at, w, {channel, by, input}) {
    const {handoff: id, digest, decision, choice = null, text = null, shown = []} = input
    const handoff = at.handoff(id)
    const checked = gate.check(
      at,
      callOf({
        point: 'press',
        channel,
        requester: by,
        entry: 'answer',
        handoff: id,
        input: {handoff: id, digest, decision, choice, text, shown},
        operation: handoff?.operation ?? null
      })
    )
    if (!checked.ok) {
      w.add(checked.entries)
      return {answer: refusalOf(checked)}
    }
    if (checked.repeat) return {repeat: checked.repeat, at: checked.at}
    const where = {run: handoff.run, step: handoff.step, operation: handoff.operation}
    const no = decision === 'decline' || decision === 'discard'
    const prompt = handoff.class === 'provider-prompt'
    const person = handoff.control === 'answer' && !prompt
    // Contract O: a choice replaces the card, but for a draft's, a provider's prompt and that of a person's step.
    // The provider is told its prompt's choice. A person's card takes text and never a choice.
    if (!no && !prompt && handoff.control === 'choose' && !checked.raise) {
      const made = handoffs.withdraw(at, id, 'replaced')
      w.add([...checked.entries, ...made.entries], where)
      w.changes.push(...checked.changes, ...(made.changes ?? []))
      if (ofBridge(at, handoff)) resumeCard(w, handoff)
      else resume(w, handoff.run)
      return {goes: handoff.operation, shows: handoff.operation}
    }
    // A Save over a note that moved, where every change can be made on the present one: the card is raised again with
    // that revision, and nothing is answered or reserved.
    // The gate has judged by then that the draft can go on over the note that moved.
    const seen = handoff.class === 'save' && handoff.pinned.find(pin => pin.kind === 'note')
    const moved = seen && products.item(at, {kind: 'note', id: seen.id})?.revision !== seen.revision
    if (moved && decision === 'save' && checked.raise) {
      const {card, digest: next, pinned, target, decline: remembered, expires} = checked.raise
      const made = handoffs.replace(at, id, {card, digest: next, pinned, target, decline: remembered, expires})
      w.add(made.entries, where)
      w.changes.push(...made.changes)
      return {answer: refusal('card_changed', {ids: {operation: handoff.operation}})}
    }
    // A card that asks for a yes to an AI shows no route, so a route that has appeared since makes it no older.
    const ai = handoff.class === 'start' ? (JSON.parse(at.text(handoff.card).text).ai ?? null) : null
    if (!no && !prompt && !person && !ai && handoff.class !== 'save') {
      const route = list => canonical((list ?? []).filter(p => p.kind === 'route'))
      if (handoffs.stale(at, handoff.id) || (checked.raise && route(checked.raise.pinned) !== route(handoff.pinned))) {
        const {card, digest: next, pinned, candidates, decline: remembered, expires} = checked.raise
        const made = handoffs.replace(at, id, {card, digest: next, pinned, candidates, decline: remembered, expires})
        w.add(made.entries, where)
        w.changes.push(...made.changes)
        return {answer: refusal('card_changed', {ids: {operation: handoff.operation}})}
      }
    }
    const answered = handoffs.answer(at, {handoff: id, digest, decision, choice, text, shown, requester: by, channel})
    if (!answered.ok) return {answer: refusal(answered.code, {ids: {operation: handoff.operation}})}
    // The yes is the one that Luma intelligence keeps, and only the owner gives it.
    if (ai && !no) {
      const picked = ai.found.find(row => row.id === choice)
      // With no AI picked, one has to be able to answer by now.
      if (picked ? !ownerSurface(by) : aiNeeded(ports.catalogue, ports.machineId))
        return {answer: refusal(picked ? 'needs_person' : 'invalid_input', {ids: {operation: handoff.operation}})}
      if (picked) {
        const yes = chooseSetting(
          at,
          {
            name: `providers.consent.${picked.machine}.${picked.provider}`,
            value: {name: picked.label, to: picked.to}
          },
          {routes: ports.catalogue.routes(null), bound: ports.catalogue.bound, now: clock.now()}
        )
        if (!yes.ok) return {answer: refusal(yes.code, {ids: {operation: handoff.operation}})}
        w.add(yes.entries, where)
        w.changes.push(...yes.changes)
      }
    }
    w.add(answered.entries, where)
    w.changes.push(...answered.changes)
    if (handoff.class === 'save') {
      if (no) {
        discard(at, w, handoff)
        return {shows: handoff.operation}
      }
      const commit = save(at, w, handoff, checked, by)
      return {goes: commit, shows: commit}
    }
    if (no && !prompt) {
      if (ofBridge(at, handoff)) endCard(at, w, handoff, 'denied', 'declined')
      else endWaiting(at, w, handoff.run, 'denied', 'declined')
      // A No in the program's own window is for this question alone: it is not remembered and pauses nothing.
      if (!channel.answeredIn) decline(at, w, handoff)
      return {shows: handoff.operation}
    }
    w.add(checked.entries, where)
    w.changes.push(...checked.changes)
    if (person) {
      // The owner's answer ends the step, and the workflow goes on.
      w.move(handoff.run, handoff.step, 'running')
      w.moveRun(handoff.run, 'running')
      w.move(handoff.run, handoff.step, 'done')
      const run = at.run(handoff.run)
      return {goes: run.operation, shows: run.operation}
    }
    // A card beside a bridge call, or of one, moves its own step alone.
    if (prompt || ofBridge(at, handoff)) resumeCard(w, handoff)
    else resume(w, handoff.run)
    const pressed = at.operation(handoff.operation)
    if (pressed.action === 'automations.run' && isTurn(at.run(handoff.run))) {
      const flow = openChild(at, w, {
        operation: handoff.operation,
        run: handoff.run,
        input: inputOf(pressed),
        deadline: pressed.deadline,
        by: requesterFor(pressed)
      })
      if (!flow.steps) {
        refuse(at, w, handoff.operation, 'invalid_input')
        return {shows: handoff.operation}
      }
    }
    return {goes: prompt ? null : handoff.operation, shows: handoff.operation}
  }

  async function answer({channel = null, requester: by, input, signal}) {
    const made = await append(by, (at, w) => press(at, w, {channel, by, input}))
    if (made.answer) return made.answer
    // A repeat of a press is held like the first.
    if (made.repeat)
      return held(made.repeat, by, undefined, signal, {repeatedAt: made.at, point: 'held', entry: 'answer'})
    if (made.goes) {
      const run = view.operation(made.goes).run
      drive(made.goes, true)
        .then(() => answeredByStep(run))
        .catch(() => {})
    }
    return held(made.shows, by, undefined, signal, {point: 'held', entry: 'answer'})
  }

  // A yes that the owner gave in Luma intelligence answers what of the owner's own was waiting for it.
  async function consented({channel, requester: by}) {
    // Behind the write that gave the yes, so that it is read as written.
    await append(by, () => null)
    for (const waiting of view.waiting({})) {
      if (waiting.class !== 'start' || fromConnection(view.operation(waiting.operation).requester)) continue
      const card = JSON.parse(view.text(waiting.card).text)
      if (!card.ai || aiNeeded(ports.catalogue, ports.machineId)) continue
      const shown = card.files.map(file => file.sha)
      const input = {handoff: waiting.id, digest: waiting.digest, decision: 'approve', shown}
      // Not waited for: the answer is held until the reply has ended.
      answer({channel, requester: by, input}).catch(() => {})
    }
  }

  // ------------------------------------------------------------------ the other entries
  // Each is one flushed transaction: the gate, then what the entry does, then the states it asks for.
  // Contract H: a withdraw or a stop that names the commit of a Save in the owner's own run is one of that run.
  const ENDS = ['withdraw', 'stop']
  // Contract C: a withdraw that names the commit of a bridge Save which a pause holds is one of the bridge call.
  function heldCall(at, w, stored) {
    if (stored.origin !== 'commit') return null
    const step = w.stepsOf(stored.run).find(s => s.index === stored.step)
    if (step?.state !== 'blocked' || step.reason) return null
    // The held step stands under the commit, so the call that waited on the card is found among those of the run.
    return (
      at
        .run(stored.run)
        .operations.map(id => at.operation(id))
        .find(op => op.origin === 'bridge' && op.step === stored.step) ?? null
    )
  }
  function ofRun(at, stored) {
    if (stored.origin !== 'commit' || fromConnection(stored.requester)) return stored
    const own = at.operation(at.run(stored.run).operation)
    return fromConnection(own.requester) ? stored : own
  }
  async function other(entry, {channel = null, requester: by, input}, act) {
    const {operation} = input
    const made = await append(by, (at, w) => {
      const stored = at.operation(operation)
      const checked = gate.check(
        at,
        callOf({channel, requester: by, entry, operation: stored ? operation : null, key: input.key ?? null})
      )
      // carryOn writes the reservation of a continue, with the step it is for.
      w.add(entry === 'continue' ? checked.entries.filter(e => e.type !== 'limit.reserved') : checked.entries)
      if (!checked.ok) return {answer: refusalOf(checked)}
      if (!stored) return {answer: refusal('not_found')}
      const call = entry === 'withdraw' && heldCall(at, w, stored)
      return act(at, w, call || (ENDS.includes(entry) ? ofRun(at, stored) : stored), checked) ?? {}
    })
    if (made.answer) return made.answer
    // Not named then: a transaction answers through a promise.
    // Only what is stored ends a signal.
    for (const id of [made.abort ?? []].flat()) signals.get(id)?.abort()
    if (made.after) await made.after()
    // Contract W, THE ENTRIES THAT START NOTHING: they call the gate once, at 'admit'.
    return reply(operation, by, {judged: true})
  }
  const controlled = (entry, name, args, apply) =>
    other(entry, args, (at, w, stored, checked) => {
      const {requester: by, input} = args
      const answer = parts.control[name](at, {
        operation: stored.operation,
        requester: by,
        text: input.text ?? null,
        own: name === 'steer' ? checked.operation : null
      })
      if (!answer.ok) return {answer: refusal(answer.code, {ids: {operation: stored.operation}})}
      w.add(answer.entries, {run: stored.run, step: stored.step, operation: stored.operation})
      w.changes.push(...answer.changes)
      return apply?.(at, w, stored, answer)
    })

  // A steer that is taken is one row of the owner's activity, under the one who steered. A repeat takes nothing.
  const steer = args =>
    controlled('steer', 'steer', args, (at, w, stored, answer) => {
      if (!answer.entries.length) return
      w.add(
        activity.effect({
          connection: connectionOf(args.requester),
          action: 'luma.steer',
          target: stored.run,
          state: 'done',
          receipt: 'none',
          route: routeOf(args.channel?.via),
          count: 1,
          address: null
        }).entries
      )
    })
  const pause = args =>
    controlled('pause', 'pause', args, (at, w, stored) => {
      if (
        at.run(stored.run).state === 'running' &&
        !w.stepsOf(stored.run).some(s => ['running', 'waiting'].includes(s.state))
      )
        w.moveRun(stored.run, 'blocked')
    })
  const carryOn = args =>
    other('continue', args, (at, w, stored, checked) => {
      const {run} = stored,
        running = at.run(run),
        by = args.requester
      const place = checked.entries.filter(e => e.type === 'limit.reserved')
      // A connection's continue lifts its own pause first, so that no way below can leave it on.
      const own = fromConnection(by) && connectionOf(by)
      if (own && at.connection(own)?.holds.some(h => h.kind === 'pause' && h.by === 'connection')) {
        const change = access.change(at, {
          op: 'resume',
          id: own,
          record: null,
          by: 'connection',
          reason: null,
          confirmed: null
        })
        if (change.ok) w.add(change.entries)
      }
      // AFTER A BLOCKED DISPATCH: a new attempt starts only by the owner, with a new reservation.
      // Paused or not: the continued of this append ends the pause. While a step stands at unknown nothing is opened.
      // Contract W, the same step as the gate: a workflow takes the one at which its run ended, a turn that has ended its
      // newest, a turn that has not ended none, and every other run the step of the operation that is named.
      const counted = w.counted(run)
      const failed =
        ownerSurface(by) &&
        !w.stepsOf(run).some(s => s.state === 'unknown') &&
        (running.kind === 'workflow'
          ? counted.findLast(deadDispatch)
          : isTurn(running)
            ? turnEnded(w.stepsOf(run)) && counted.findLast(deadDispatch)
            : // A continue may name the operation of a step beside the dispatch: the run's own step is the dispatch then.
              [named(run, stored.action === 'tasks.run' ? (stored.step ?? 0) : 0, w)].find(s => s && deadDispatch(s)))
      // Look at the stop first: what was stopped while it could not be sent ends as stopped and raises nothing.
      // One continue of a stopped run ends every blocked dispatch of it, whichever operation it names.
      const dead = w.stepsOf(run).filter(deadDispatch)
      if (
        running.stop &&
        dead.length &&
        ownerSurface(by) &&
        !w.stepsOf(run).some(s => s.state === 'unknown') &&
        !(isTurn(running) && !turnEnded(w.stepsOf(run)))
      ) {
        // A turn's own step goes along where it took the state and the reason of one. Done or reported, it stays.
        const mine = isTurn(running) && w.stepsOf(run).find(s => s.index === 0)
        if (mine && dead.some(step => step.state === mine.state && step.reason === mine.reason))
          w.move(run, 0, 'stopped')
        for (const step of dead) w.move(run, step.index, 'stopped')
        close(at, w, run)
        return {}
      }
      if (failed) {
        const where = {run, step: failed.index, operation: failed.operation}
        w.add([{type: 'continued', by: refOf(by)}], where)
        // A turn that ended on this hand-over takes its own step along, which took the dispatch's state and reason.
        const own = isTurn(running) && failed.index && w.stepsOf(run).find(s => s.index === 0)
        const along = own && own.state === failed.state && own.reason === failed.reason
        if (along) w.move(run, 0, 'running')
        // A launch that has reported is never launched again: its step ends from the receipt that is stored.
        const last = running.launches
          .map(id => at.launch(id))
          .filter(l => l.step === failed.index)
          .at(-1)
        const outcome = last?.settled?.receipt.outcome
        if (outcome === 'reported' || outcome === 'failed') {
          w.add(place, {run, operation: running.operation})
          w.move(run, failed.index, 'running')
          w.moveRun(run, 'running')
          ending(at, w, failed.operation, {state: outcome, code: null, reply: null, entries: [], changes: []})
          return {
            after: async () => {
              await acknowledge(last.launch)
              await answeredByStep(run)
            }
          }
        }
        w.add(place, where)
        w.move(run, failed.index, 'running')
        w.moveRun(run, 'running')
        if (checked.needs !== 'press')
          return {
            after: () => {
              drive(failed.operation, true)
                .then(() => answeredByStep(run))
                .catch(() => {})
            }
          }
        raise(at, w, where, checked.raise)
        w.move(run, failed.index, 'waiting')
        if (along) w.move(run, 0, 'waiting')
        w.moveRun(run, 'waiting')
        return {}
      }
      // A page that was not stored is read again. A person's step that was blocked before it was asked is asked now.
      // Only where the run can go on behind it: a workflow, a page read of its own, or a run whose own step still waits.
      // A person's step is asked only where it was blocked before it was asked, and an expired one is not.
      const goesOn = step =>
        running.kind === 'workflow' ||
        step.operation === running.operation ||
        ['running', 'waiting'].includes(w.stepsOf(run).find(s => s.index === 0)?.state)
      const again =
        !running.paused &&
        running.state === 'blocked' &&
        !w.stepsOf(run).some(deadDispatch) &&
        w
          .stepsOf(run)
          .find(
            s =>
              s.state === 'blocked' &&
              s.reason === 'busy' &&
              ((readsAgain(s.action) && goesOn(s)) || (s.action === 'person.step' && ownerSurface(by)))
          )
      if (again) {
        const operation = again.action === 'person.step' ? running.operation : again.operation
        w.add([{type: 'continued', by: refOf(by)}], {run, step: again.index, operation})
        // The gate reserves the read again, and a place where the run holds none.
        w.add(place, {run, operation})
        w.move(run, again.index, 'running')
        w.moveRun(run, 'running')
        return {
          after: () => {
            drive(operation, true)
              .then(() => answeredByStep(run))
              .catch(() => {})
          }
        }
      }
      // A page behind a run that cannot go on: nothing of the run is written, and the answer is the state that stands.
      const stuck =
        !running.paused &&
        w.stepsOf(run).some(s => s.state === 'blocked' && s.reason === 'busy' && readsAgain(s.action) && !goesOn(s))
      const answer = parts.control.continue(at, {operation: stored.operation, requester: by, text: null, own: null})
      if (!answer.ok) return {answer: refusal(answer.code, {ids: {operation: stored.operation}})}
      // A workflow that a reconcile left at blocked: nothing drives it, and only the owner's continue opens its next
      // step. It says who went on and takes a place again, since the unknown run had given its own back.
      const idle = running.kind === 'workflow' && !running.paused && running.state === 'blocked' && !running.reason
      const still = stuck || (idle && !ownerSurface(by))
      if (idle && !still) {
        w.add([{type: 'continued', by: refOf(by)}], {run, step: stored.step, operation: stored.operation})
        w.add(place, {run, operation: running.operation})
      } else if (!still) w.add(place, {run, step: stored.step, operation: stored.operation})
      w.add(answer.entries, {run, step: stored.step, operation: stored.operation})
      w.changes.push(...answer.changes)
      if (still || running.state !== 'blocked' || running.reason) return {}
      resume(w, run, 'blocked')
      return {after: () => goOn(answer.start ?? run)}
    })
  // The step of the operation that is named, or the one that replaced it.
  function named(run, index, w) {
    const step = w.stepsOf(run).find(s => s.index === index)
    return step && (w.replaced(run, step) ?? step)
  }
  // A dispatch that was taken up again and has no launch since.
  function unsent(run, step) {
    if (registry.action(step.action)?.executors[0] !== 'provider') return false
    const log = journal.after(run, 0).filter(e => e.step === step.index)
    const again = log.findLast(e => e.type === 'state' && e.of === step.index && e.to === 'running')
    return !!again && !log.some(e => e.seq > again.seq && e.type === 'launch.intended')
  }
  // A run that waits and is taken back: its card is closed, nothing starts, and a draft of its own goes with it.
  // closed: the drafts that the control part's own entries have closed already.
  function takeBack(at, w, stored, closed = []) {
    for (const handoff of at.waiting({run: stored.run}))
      if (
        handoff.class === 'save' &&
        !fromConnection(stored.requester) &&
        !closed.includes(draftIdOf(handoff.operation))
      )
        closeDraft(w, handoff, 'discarded')
    endWaiting(at, w, stored.run, 'stopped', null)
  }
  const onItsDraft = (at, stored) =>
    !fromConnection(stored.requester) && at.waiting({run: stored.run}).some(h => h.class === 'save')
  // A commit that a pause holds before its effect never reaches it, so a stop or a withdraw settles its draft here, as
  // a plain stop does. closed: the drafts that the control part's own entries have closed already. only: the index of the
  // one step that is taken back.
  function settleHeld(at, w, run, closed = [], only = null) {
    for (const step of w
      .stepsOf(run)
      .filter(
        s => (only === null || s.index === only) && s.action === 'notes.save' && s.state === 'blocked' && !s.reason
      )) {
      const draft = at.draft(inputOf(at.operation(step.operation)).draft)
      // A card that stands already is not raised a second time.
      if (
        draft &&
        !closed.includes(draft.draft) &&
        !at.waiting({operation: draft.operation}).some(h => h.class === 'save')
      )
        stopCommit(at, w, step.operation)
    }
  }
  // Every run below one, not yet final (Contract O, RACES).
  const below = (at, run) =>
    at.run(run).children.flatMap(id => {
      const {state, reason} = at.run(id)
      const going = ['running', 'waiting'].includes(state) || (state === 'blocked' && !reason)
      return going ? [id, ...below(at, id)] : []
    })
  // A run below as the entries take a stored one: its own run, and no step of it named.
  const headOf = (at, run) => ({...at.operation(at.run(run).operation), run, step: null})
  const withdraw = args =>
    controlled('withdraw', 'withdraw', args, (at, w, stored, answer) => {
      if (answer.state !== 'stopped') return
      const closed = answer.entries.filter(e => e.type === 'draft.closed').map(e => e.draft)
      settleHeld(at, w, stored.run, closed, stored.origin === 'bridge' ? stored.step : null)
      // A bridge call is taken back alone: its provider goes on.
      if (stored.origin === 'bridge' && !closed.length) end(at, w, stored.operation, 'stopped', null)
      else takeBack(at, w, stored, closed)
      // The withdraw goes down, and what stands below neither starts nor goes on.
      const afters = []
      for (const id of stored.origin === 'bridge' ? [] : below(at, stored.run)) {
        w.add([{type: 'stop.asked', by: refOf(args.requester)}], {run: id})
        afters.push(halted(at, w, headOf(at, id), args))
      }
      return together(afters)
    })
  // What several stops leave to be done once their append is stored.
  const together = stops => ({
    abort: stops.flatMap(one => one.abort ?? []),
    after: async () => {
      for (const one of stops) await one.after?.()
    }
  })
  const stop = args =>
    other('stop', args, (at, w, stored) => {
      const {run} = stored,
        down = below(at, run)
      for (const id of [run, ...down]) w.add([{type: 'stop.asked', by: refOf(args.requester)}], {run: id})
      return together([halted(at, w, stored, args), ...down.map(id => halted(at, w, headOf(at, id), args))])
    })
  // What a stop does to one run, its stop.asked already written.
  function halted(at, w, stored, args) {
    const {run} = stored,
      running = at.run(run)
    const abort = run
    const mine = {run, step: stored.step, operation: stored.operation}
    settleHeld(at, w, run)
    // The card of a bridge call closes with its step. The run ends when its launch is settled, and not before.
    for (const handoff of at.waiting({run}).filter(h => ofBridge(at, h))) {
      w.add([{type: 'handoff.closed', handoff: handoff.id, how: 'stopped'}], {...mine, step: handoff.step})
      endCard(at, w, handoff, 'stopped', null)
    }
    // A connection's draft keeps its card. The owner's own goes with the run, its card and all (Contract H).
    const gone = new Set()
    for (const step of bridgeSaves(at, w, run)) {
      if (!fromConnection(at.operation(step.operation).requester))
        for (const card of at.waiting({run}).filter(h => h.class === 'save' && h.operation === step.operation)) {
          w.add([{type: 'handoff.closed', handoff: card.id, how: 'stopped'}], {...mine, step: card.step})
          dropDraft(w, draftIdOf(card.operation), {run, step: card.step, operation: card.operation})
          gone.add(card.id)
        }
      endSave(at, w, run, step, 'stopped', null)
    }
    const cards = at.waiting({run}).filter(h => !ofBridge(at, h) && !gone.has(h.id))
    const prompt = cards.find(h => h.class === 'provider-prompt')
    const state = w.runOf(run).state
    if (state === 'waiting' && prompt) {
      w.add([{type: 'handoff.closed', handoff: prompt.id, how: 'stopped'}], {...mine, step: prompt.step})
      resume(w, run)
    } else if (state === 'waiting' || (state === 'blocked' && onItsDraft(at, stored))) {
      for (const handoff of cards) {
        // The card of a connection's draft stays with the draft.
        if (handoff.class === 'save' && fromConnection(at.draft(draftIdOf(handoff.operation)).requester)) continue
        w.add([{type: 'handoff.closed', handoff: handoff.id, how: 'stopped'}], {...mine, step: handoff.step})
      }
      takeBack(at, w, stored)
    } else if (state === 'blocked' && !running.reason) endWaiting(at, w, run, 'stopped', null)
    else if (state === 'running' && running.launches.length) {
      // A workflow's own operation has no launch: the open one is that of its running step.
      const open = running.launches.map(id => at.launch(id)).findLast(launch => !launch.settled && !launch.withdrawn)
      // Nothing is asked of a machine about a launch that is over. A turn with no driver ends here, and a
      // workflow's scheduler sees the stop.
      if (!open) {
        if (running.kind === 'workflow') w.goOn.add(run)
        if (isTurn(running) && !inFlight.has(running.operation)) {
          w.move(run, 0, 'stopped')
          endWaiting(at, w, run, 'stopped', null)
        }
        return {abort}
      }
      const operation = open.operation
      return {abort, after: () => (closed ? null : parts.machine.stop(handle(operation), operation))}
    }
    return {abort}
  }
  const reconcile = args =>
    other('reconcile', args, (at, w, stored) => ({
      after: async () => {
        // A run with a driver here is left alone. Else each operation that may have run is asked once, the steps of
        // a run that stand at unknown included.
        const {run} = stored
        if ([...inFlight.keys()].some(id => view.operation(id).run === run || childRun(view, id) === run)) return
        const running = view.run(run),
          steps = view.steps(run)
        if (FINAL.includes(running.state)) return
        if (!['running', 'unknown'].includes(running.state) && !steps.some(s => s.state === 'unknown')) return
        const own = steps.find(s => s.index === stored.step)
        const asked = ['running', 'unknown'].includes(own?.state) ? [stored.operation] : []
        if (stored.operation === running.operation)
          asked.push(
            ...steps.filter(s => s.state === 'unknown' && s.operation !== stored.operation).map(s => s.operation)
          )
        for (const operation of asked) {
          const next = await settleOpen(operation)
          if (next)
            drive(next)
              .then(() => answeredByStep(run))
              .catch(() => {})
        }
        await answeredByStep(run)
      }
    }))

  // Answers when the run is final or waits, or when wait has passed on the clock port.
  async function held(operation, by, wait = limits.waitMs.usual / 1000, signal, options) {
    const run = view.operation(operation).run
    // unknown passes while the work on it is still going: the read-back of a lost reply may yet settle it.
    const going = () => {
      const state = resultOf(view, operation)?.state
      return state === 'running' || (state === 'unknown' && inFlight.has(operation))
    }
    if (wait > 0 && going()) {
      const timer = new AbortController()
      const late = clock
        .sleep(wait * 1000, signal ? AbortSignal.any([signal, timer.signal]) : timer.signal)
        .then(() => true)
      // When the work has ended nothing more will change, and its fault is the caller's.
      const ended = inFlight.get(operation)?.then(() => true) ?? new Promise(() => {})
      try {
        while (going()) {
          // A closed journal refuses at once. That ends the wait with its error.
          const changed = journal.changed(run, timer.signal).then(() => false)
          if (await Promise.race([late, changed, ended])) break
        }
      } finally {
        timer.abort()
      }
    }
    return reply(operation, by, options)
  }

  // A tool that maps to an entry passes what it was given. It is judged before anything else (Contract C).
  const TOOL = {
    steer: 'luma.steer',
    answer: 'luma.steer',
    stop: 'luma.stop',
    withdraw: 'luma.stop',
    pause: 'luma.pause',
    continue: 'luma.continue'
  }
  const given = (entry, act) => async args => {
    const row = args.input.given !== undefined && registry.action(TOOL[entry])
    const shape = row && registry.validate(row, args.input.given)
    if (!shape || shape.ok) return act(args)
    const {channel = null, requester: by} = args
    return append(
      by,
      (at, w) => {
        const checked = gate.check(at, callOf({channel, requester: by, entry: 'describe'}))
        w.add(checked.entries)
        if (!checked.ok) return refusalOf(checked)
        w.add(
          activity.refused(at, {code: 'invalid_input', connection: connectionOf(by), door: channel?.via ?? 'none'})
            .entries
        )
        return refusalOf({code: 'invalid_input', at: shape.at})
      },
      {flush: false}
    )
  }
  // Only the host calls this, and it judges nothing. A revocation or a tombstone that nothing has asked about yet is
  // written here, so that holds() ends its cards and runs in the same append. first may add the tombstone.
  const applying = ({requester: by, first = null}) =>
    append(by, (at, w) => {
      const given = first?.(at) ?? null
      w.add(access.applying(at).entries)
      return given
    })
  // Contract O: the owner's change of a connection, with a setting beside it where one is given. holds() ends the
  // cards, runs and bridges of a hold in this same append. It judges no proof, and a refusal writes nothing.
  // 'host' is a change that Luma makes by itself.
  const changeConnection = ({requester: by, change: given = null, setting = null}) =>
    append(
      by === 'host' ? luma : by,
      (at, w) => {
        const answer = given ? access.change(at, given) : {ok: true, entries: []}
        if (!answer.ok) return {ok: false, code: answer.code, at: answer.at}
        w.add(answer.entries)
        if (setting !== null) {
          const {name, value} = typeof setting === 'boolean' ? {name: 'connections', value: setting} : setting
          w.add([{type: 'setting', name, value}])
        }
        return {ok: true, connection: answer.entries.find(entry => entry.type === 'connection')?.record ?? null}
      },
      {lane: 'owner'}
    )
  return Object.freeze({
    change: changeConnection,
    start,
    steer: given('steer', steer),
    pause: given('pause', pause),
    continue: given('continue', carryOn),
    stop: given('stop', stop),
    withdraw: given('withdraw', withdraw),
    answer: given('answer', answer),
    consented,
    reconcile,
    may,
    applying,
    recover,
    close() {
      closed = true
      timer?.abort()
      for (const controller of signals.values()) controller.abort()
    }
  })
}
