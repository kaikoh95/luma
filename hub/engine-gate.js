// Contract W: the one gate. Every effect, launch, model call, held read and sent result passes check().
// It reads the channel, performs no effect and never waits. It writes nothing: what must be kept comes back
// as entries and changes, and the caller appends them.
import {allowed as allowedFull, fullMode, hasUnproven, unallowedFull} from './step-marks.js'
import {isSystem} from './universe-walk.js'
import {mayGoWhole} from './engine-routes.js'
import {aiNeeded} from './engine-ai.js'
import {
  limits,
  asks,
  kinds,
  doors,
  actorKey,
  fromConnection,
  requesterOf,
  noEffect,
  replacedBy,
  counted,
  turnEnded,
  deadDispatch,
  approvedForComputer,
  chatApprovalName,
  chatApprovalOf,
  approvedForSite,
  siteOf
} from './engine-contract.js'
import {canonical, sha, patchDigest, checkKey} from './engine-identity.js'
import {exactCall, holdOf, leftOf, withinCeiling} from './automation-holds.js'
import {addressesIn} from './engine-turns.js'
import {
  LUMA_CARDS,
  askOn,
  levels,
  ofDraft,
  ofSchedule,
  ownMode,
  personChoice,
  runMode,
  silences
} from './engine-levels.js'
import {drawnFrom} from './workflow-definition.js'
import {workflowPlan} from '../web/workflow-plan.js'
import {turnReaders} from './engine-isolation.js'
import {inReach} from './universe-reach.js'
import {computersIn, firstUniverse} from './universe-home.js'
import {nameOf} from './connector-standing.js'
import {choiceOf} from './provider-choices.js'
import {noteFacts} from './products-notes.js'

const DAY = 86400000
const DEVICE = {local: 'hub', paired: 'desktop', hosted: 'worker'}
const SIGNED = ['app', 'portal', 'device', 'schedule']
// The entries that start nothing, and the tool row that a connection needs for each.
const NOTHING = {
  describe: null,
  inspect: 'luma.check',
  steer: 'luma.steer',
  pause: 'luma.pause',
  continue: 'luma.continue',
  stop: 'luma.stop',
  withdraw: 'luma.stop',
  reconcile: null,
  answer: 'luma.steer'
}
const ITEM_KINDS = [
  'note',
  'draft',
  'media',
  'universe',
  'universe-entry',
  'automation',
  'chat',
  'file',
  'schedule',
  'goal',
  'diagram'
]
const WORDS = ['luma.ask', 'tasks.run', 'automations.run']
// What writes a note out of what a run read.
const NOTE_DRAFTS = ['notes.draft.new', 'notes.draft.change']
const STEPS = ['step', 'bridge']
const DEAD = ['blocked', 'unavailable']
// The classes of card that ask for a press on an action.
const ASKS = ['start', 'approval']
// The word that levels gets for a start about a schedule or a goal.
const ABOUT_WORD = {schedule: 'automations.schedule', goal: 'automations.run'}
const DEVICE_RUN = 'devices.run.'
// These always need the owner's press.
const ALWAYS_PRESSED = ['devices.run.shortcut', 'devices.run.session']
const CHOSEN = ['devices.run.launch', 'devices.run.timer', 'devices.run.volume', 'devices.run.window']
const ADDRESSED = ['devices.run.open_url', 'devices.run.browse']
// The modes that only look: a model may name one. 'default' is the program's own setting, which can do anything.
const LOOKS = ['plan', 'read-only']
const loose = mode => !mode || mode === 'default'
const wide = mode => !loose(mode) && !LOOKS.includes(mode)
// The steps of a drawn workflow by ID, each with its mode and everything that says what it does and where.
const stepsOf = (drawn, prompt) => {
  try {
    const plan = workflowPlan(typeof drawn === 'string' ? JSON.parse(drawn) : drawn)
    return plan.steps.map(step => {
      const {references = null} = plan.graph.nodes.find(node => node.id === step.id)
      const {kind, id, machine = null, text, labels, choice = null, machineInstructions = null} = step
      const all = [kind, machine, text, labels, choice, machineInstructions, references, prompt]
      return {id, machine, choice, mode: choice?.permission ?? null, all: JSON.stringify(all)}
    })
  } catch {
    // No drawing: nothing that it names can be saved.
    return []
  }
}
// What a run read may be for some computers alone.
const outsideRun = (view, runId, machine) => {
  const restrictedTo = view.run(runId)?.restrictedTo ?? 'none'
  return restrictedTo !== 'none' && !restrictedTo.includes(machine)
}
const NONE = {...asks.command, runs: 0}
const SUMMED = Object.keys(NONE).filter(name => name !== 'money')

class No extends Error {
  constructor(code, check, more = {}) {
    super(code)
    this.code = code
    this.check = check
    Object.assign(this, more)
  }
}
const no = (code, check, more) => {
  throw new No(code, check, more)
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const connectionOf = requester => (requester.origin === 'none' ? null : requester.origin.connection)
const ownerSurface = requester =>
  !fromConnection(requester) &&
  ['coordinator', 'web'].includes(requester.kind) &&
  requester.account.standing === 'owner'
// Whoever acts for the owner by hand: the app, the portal and a paired device.
const ownersHand = requester =>
  !fromConnection(requester) &&
  ['coordinator', 'web', 'device'].includes(requester.kind) &&
  requester.account.standing === 'owner'
const shaOf = item => (item.kind === 'draft' ? item.body.patchDigest : sha(item.body))
const textsIn = value =>
  typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(textsIn) : []
const draftOf = operation => 'draft_' + operation.slice(3)
const onMachine = row => row.effect === 'read' && row.executors?.[0] === 'machine'
const final = run => !['running', 'waiting'].includes(run.state) && !(run.state === 'blocked' && !run.reason)
// A step of a workflow hands its result to the next, which carries what was read (Contract W, NEEDS A PRESS).
// The only actions that ask also in the owner's own run in full.
const ALWAYS_ASKS = ['devices.unpair', 'items.delete', 'trust.manage', 'handoffs.standing_approval']
const restrictedStep = (view, runId, row, input) => {
  if (row.id !== 'tasks.run' || !runId) return false
  const run = view.run(runId)
  return run?.kind === 'workflow' && run.restrictedTo !== 'none' && !run.restrictedTo.includes(input.machine)
}

export function createGate(parts) {
  const {
    access,
    isolation,
    registry,
    operations,
    limits: counts,
    activity,
    cards,
    routes,
    catalogue,
    products,
    authority,
    clock,
    machineId,
    ownFull = () => null
  } = parts

  // ---------------------------------------------------------------- what the view says
  const inputOf = (view, operation) => JSON.parse(view.text(operation.input).text)
  const runAdmission = (view, runId) => {
    const run = runId ? view.run(runId) : null
    return run ? (view.operation(run.operation)?.admission ?? null) : null
  }
  const stepState = (view, operation) => view.steps(operation.run).find(step => step.index === (operation.step ?? 0))
  // A notes.save waits on its draft's card: at waiting, or left blocked by a refusal while the card is open.
  const waits = (view, operation, cardOpen) => {
    const step = stepState(view, operation)
    return step?.state === 'waiting' || (cardOpen && step?.state === 'blocked' && !!step.reason)
  }
  // The owner has pressed: the commit runs, or is unknown, or a pause of its run holds it before the effect.
  const underway = (view, operation) => {
    const step = stepState(view, operation)
    return ['running', 'unknown'].includes(step?.state) || (step?.state === 'blocked' && !step.reason)
  }
  const cardOpen = (view, operation) => view.waiting({operation}).some(handoff => handoff.class === 'save')
  const hadCard = (view, operation, classes = ['save']) => {
    const run = view.run(view.operation(operation)?.run)
    return !!run?.handoffs.some(id => {
      const h = view.handoff(id)
      return h.operation === operation && classes.includes(h.class)
    })
  }
  const commitFor = (view, draft) =>
    operations.commitOf({
      draft: draft.draft,
      patchDigest: draft.patchDigest,
      note: draft.target.id,
      base: draft.base,
      version: registry.action('notes.save').version
    })

  // ---------------------------------------------------------------- checks 0 to 3
  function admit0(ctx) {
    const {
      call: {requester, channel}
    } = ctx
    const key = fromConnection(requester) || !doors.includes(channel.via) ? actorKey(requester) : 'no-connection'
    const admitted = counts.admit(key, channel.via)
    if (!admitted.ok) no('limit_reached', '0', {count: admitted.count})
  }

  const switchedOn = (view, door) => {
    const settings = access.settings(view)
    return settings.connections === true && (door !== 'hosted' || settings.hosted === true)
  }

  // Check 1 with a channel. A bridge call of a connection's run holds the line for that connection.
  function channel1(ctx) {
    const {
      view,
      call: {channel, requester}
    } = ctx
    const {via} = channel
    if (doors.includes(via)) {
      if (
        !(
          switchedOn(view, via) &&
          channel.account.standing === 'owner' &&
          channel.deviceClass === DEVICE[via] &&
          channel.shares === 0
        )
      )
        no('not_connected', '1')
      // null: the peer could not be placed, which counts as inside a run
      if (channel.insideRun !== false) no(channel.label ? 'inside_a_run' : 'not_connected', '1')
    } else if (via === 'bridge') {
      const connection = connectionOf(requester)
      if (connection && !switchedOn(view, view.connection(connection)?.door)) no('not_connected', '1')
    } else if (!SIGNED.includes(via)) no('not_connected', '1')
  }

  // Checks 1 and 2 where no channel is judged: from the journalled admission.
  function admission1(ctx, admission) {
    if (!admission) no('not_connected', '1')
    if (admission.connection !== 'none' && !switchedOn(ctx.view, admission.via)) no('not_connected', '1')
  }

  function stamp2(ctx) {
    const stamped = access.stamp(ctx.view, ctx.call.channel)
    if (!stamped.ok || canonical(stamped.requester) !== canonical(ctx.call.requester)) no('not_connected', '2')
  }

  // Check 2's state. stateOf counts a pending revocation as applied, so such a code belongs to check 3.
  function state2(ctx, connection) {
    if (!connection) return
    const {view, call} = ctx
    const {code} = access.stateOf(view, connection)
    if (!code) return
    if (code === 'paused' && call.entry === 'continue' && call.requester.kind === 'connection') {
      const holds = view.connection(connection)?.holds ?? []
      if (holds.length === 1 && holds[0].kind === 'pause' && holds[0].by === 'connection') {
        ctx.ownPause = connection
        return
      }
    }
    const applied = access.applying(view)
    if (!applied.changed.includes(connection)) no(code, '2')
    ctx.applied = applied.entries
    no(code, '3')
  }

  // Line 3. The one place that reads the epoch.
  function revocations3(ctx, epochs) {
    const applied = access.applying(ctx.view)
    ctx.applied = applied.entries
    // A pending pause or suspension of a connection that check 2 let through for its own pause.
    if (applied.changed.includes(ctx.ownPause)) no(access.stateOf(ctx.view, ctx.ownPause).code, '3')
    const epoch = authority.epoch()
    if (epochs.some(held => held !== epoch)) no('coordinator_offline', '3')
    return epoch
  }

  // A step has review where its run has it or RUN.step says so. A bridge call takes that of its launch's operation.
  function reviewOf({view, call: {channel, origin, review}}, run) {
    if (channel?.via !== 'bridge') return !!run?.review || !!review
    const launched = origin?.[0] === 'bridge' ? view.launch(origin[2]) : null
    return !!(view.operation(launched?.operation)?.admission ?? run)?.review
  }

  function admissionNow(ctx, epoch, run) {
    const {
      view,
      call: {channel, requester}
    } = ctx
    const connection = connectionOf(requester)
    return {
      via: channel?.via ?? run.via,
      connection: connection ?? 'none',
      grant: requester.grant,
      epoch,
      registry: registry.revision,
      switches: connection ? (view.connection(connection)?.switches ?? null) : null,
      standing: requester.account.standing,
      constellation: requester.constellation,
      review: reviewOf(ctx, run),
      at: clock.now()
    }
  }

  // The door whose ceiling holds. A bridge admission names none, so the connection's own stands.
  const doorOf = (view, admission, requester) => {
    if (doors.includes(admission.via)) return admission.via
    const connection = connectionOf(requester)
    return connection ? (view.connection(connection)?.door ?? null) : null
  }

  // ---------------------------------------------------------------- check 4
  // Unpairing is asked for by the person in the moment: no schedule, goal or workflow step does it.
  function attended4(view, row, requester, runId) {
    if (row.id !== 'devices.unpair') return
    const unwatched = runId && (ofSchedule(view, runId) || view.run(runId)?.kind === 'workflow')
    if (requester.kind === 'schedule' || unwatched) no('unsupported', '4')
  }

  function offered4(row, requester, asStep, all) {
    // A step of an allowed program's own turn is offered what the owner's turn is. What the program itself calls
    // stays what a tool offers.
    const connected = fromConnection(requester) && !(all && asStep)
    const offered = asStep
      ? row.exposure.models === 'all' || (row.exposure.models === 'owner-turns' && !connected)
      : !connected || (row.exposure.agent === 'typed-tool' && row.review.connection !== 'person')
    if (offered) return
    const stays = row.exposure.agent === 'person' || row.review[connected ? 'connection' : 'owner'] === 'person'
    if (!stays) no('unsupported', '4')
    no('needs_person', '4', {say: registry.pointer?.(row.id) ?? null})
  }

  // 4b and 4c.
  function scope4(row, rights) {
    if (!rights.actions.has(row.id) || !rights.scopes.has(row.scope)) no('scope_needed', '4')
    if (row.second !== 'none' && !rights.scopes.has(row.second)) no('scope_needed', '4')
  }

  // A run in a Universe that leaves a computer out does not get it as target. The first Universe's list holds no run
  // back. A run that is not there yet is judged by the Universe that the call would open it in.
  function leftOut(view, runId, opening, machine) {
    const run = runId ? view.run(runId) : null
    const universe = run ? run.universe : opening
    if (!universe || universe === 'none' || universe === firstUniverse(view)) return false
    const only = computersIn(view, universe)
    return only !== 'none' && !only.includes(machine)
  }

  // 4d: a named machine or provider, then any other target.
  function target4(view, row, rights, requester, input, target, runId = null, opening = null) {
    const {machine, provider, universe} = askOn(row.id, input, machineId)
    if (typeof machine === 'string') {
      const known = catalogue.machine(machine)
      // Contract 6.5: a member acts on a device of another account only as the People grant says, action by action.
      const lent = rights.devices?.get(machine)
      if (!known || (known.account !== requester.account.id && !lent)) no('not_found', '4')
      if (rights.devices && !lent?.has(row.id)) no(lent ? 'scope_needed' : 'not_found', '4')
      const named = rights.targets.get(row.scope)
      const granted =
        named === 'all' ||
        (named
          ? named.has(machine)
          : rights.providers === 'all' || [...rights.providers].some(pair => pair.startsWith(machine + '/')))
      if (!granted) no('target_not_granted', '4')
      if (typeof provider === 'string' && rights.providers !== 'all' && !rights.providers.has(machine + '/' + provider))
        no('target_not_granted', '4')
      if (leftOut(view, runId, opening, machine)) no('target_not_granted', '4')
    }
    if (typeof universe === 'string' && rights.universes !== 'all' && !rights.universes.has(universe))
      no('not_found', '4')
    const outside = id => {
      const set = rights.targets.get(row.scope)
      return !!set && set !== 'all' && !set.has(id)
    }
    if (target.kind === 'automation' && target.id !== 'new') {
      if (rights.automations === 'all') return
      const item = products.item(view, {kind: target.kind, id: target.id})
      if (!item || !rights.automations.get(row.scope)?.has(sha(item.body))) no('not_found', '4')
    } else if (target.kind === 'draft') {
      // A draft is judged by its note. The draft of a new note is left to 5a.
      const note = view.draft(target.id)?.target.id
      if (note && note !== 'new' && outside(note)) no('not_found', '4')
    } else if (
      ['note', 'media'].includes(target.kind) ||
      (target.kind === 'chat' && row.scope === 'owner_chats:read')
    ) {
      if (target.id !== 'new' && outside(target.id)) no('not_found', '4')
    }
  }

  // 4e to 4g
  function ceiling4(view, row, input, door, runId, asStep) {
    if (door && row.door[door] === 'no') no('unsupported', '4')
    if (row.id === 'tasks.run' && door === 'paired' && input.machine === machineId) no('unsupported', '4')
    if (asStep) within4j(view, runId, row, input)
    if (!asStep || row.effect === 'read') return
    const run = view.run(runId)
    const opener = run ? view.operation(run.operation) : null
    if (opener?.action === 'luma.ask' && inputOf(view, opener).answer_only === true) no('unsupported', '4')
    if (row.id !== 'tasks.run' || opener?.action !== 'luma.ask') return
    // A local-only ask hands nothing to a program that is not local, the owner's and a connection's alike.
    if (
      inputOf(view, opener).local_only === true &&
      !catalogue.routes(input.machine).some(route => route.provider === input.provider && route.type === 'local')
    )
      no('unsupported', '4')
    // What a run read goes no further than its restriction: a turn hands over to no machine that it leaves out.
    if (run.restrictedTo !== 'none' && !run.restrictedTo.includes(input.machine)) no('not_found', '5')
  }

  // 4j: a schedule that was imported may use no more than it could before. The later points ask it again.
  const within4j = (view, runId, row, input) => {
    if (!withinCeiling(view, runId, {action: row.id, input, machine: machineId})) no('unsupported', '4')
  }
  // Under a ceiling no action passes it, so an action that no row has asks whether there is one.
  const underCeiling = (view, runId) => !withinCeiling(view, runId, {action: 'none', input: {}, machine: machineId})

  const offeredIds = () => registry.actions.filter(row => row.exposure.models !== 'none').map(row => row.id)

  // The row of the schedule or goal that a start is about, held or not, else not_found.
  function aboutRow(view, requester, {kind, id}) {
    const item = products.item(view, {kind, id})
    if (!item || item.account !== requester.account.id || [item.status, item.body.status].includes('deleted'))
      no('not_found', '4')
    if (holdOf(view, item, {offered: offeredIds()}) !== null) no('not_found', '4')
    return item
  }

  // 4i: a start by a schedule, and a start that the owner makes about a schedule or a goal.
  function start4i(ctx, about) {
    const {view, call} = ctx
    const {requester, channel} = call
    if (channel?.via !== 'schedule') {
      if (!about) return null
      const item = aboutRow(view, requester, about)
      if (about.kind === 'goal' && item.body.status !== 'active') no('not_found', '4')
      return item
    }
    if (about?.kind !== 'schedule' || about.id !== channel.handle) no('not_found', '4')
    const item = aboutRow(view, requester, about)
    const {status, template} = item.body
    let same = false
    try {
      same = sha(call.input) === sha(template.input)
    } catch {}
    if (status !== 'active' || call.action !== template.action || !same) no('not_found', '4')
    if (!checkKey(call.key).ok || !call.key.startsWith('occ_')) no('key_required', '4')
    return item
  }

  // The size, the shape and the text of a start.
  function shape4(row, input) {
    let bytes
    try {
      bytes = Buffer.byteLength(canonical(input))
    } catch {
      no('invalid_input', '4', {at: 'input'})
    }
    if (bytes > (row.size === 'large' ? limits.call.large : limits.call.bytes)) no('invalid_input', '4', {at: 'input'})
    const valid = registry.validate(row, input)
    if (!valid.ok) no('invalid_input', '4', {at: valid.at})
    for (const field of row.freeText)
      for (const text of textsIn(input[field])) {
        const shown = cards.show(text)
        if (!shown.ok) no(shown.code, '4', {at: field})
      }
  }

  // An input whose target cannot even be read is a bad input, and never a fault of Luma.
  function targetFrom(row, input) {
    try {
      return registry.targetOf(row, input)
    } catch {
      no('invalid_input', '4', {at: registry.validate(row, input).at ?? 'input'})
    }
  }

  // ---------------------------------------------------------------- check 5
  // A chat that a connection opened, or that its row gives to one, is gone on in by that connection alone:
  // no owner turn runs there. And a connection goes on in no other chat, one that does not exist included.
  function chat5(view, requester, chat) {
    const first = view.chat(chat)?.runs[0]
    const named = view.row('chats', chat)?.ownerOfChat
    const held = [first && view.run(first).requester, named && named !== 'none' && named].flatMap(who =>
      !who ? [] : who.kind === 'connection' ? [who.id] : who.origin !== 'none' ? [who.origin.connection] : []
    )
    const own = connectionOf(requester)
    if (held.every(connection => connection === own) && (held.length || !own)) return
    no(ownerSurface(requester) ? 'unsupported' : 'not_found', '5')
  }

  // A run can have two launches open on two machines. named is the launch that a bridge call's origin names, where this
  // check has it. Without it the readers are the machines of all open launches, or of the newest where none is open.
  function readers(view, row, input, runId, origin, named = null) {
    if (row.id === 'tasks.run') return [input.machine]
    const run = origin && runId ? view.run(runId) : null
    if (!run) return []
    if (origin === 'bridge') {
      const own = named && view.launch(named)
      if (own) return [own.launch.machine]
      const made = run.launches.map(id => view.launch(id))
      const open = made.filter(launch => !launch.settled && !launch.withdrawn)
      return [...new Set((open.length ? open : made.slice(-1)).map(launch => launch.launch.machine))]
    }
    if (!run.calls.length) return []
    // A step of a turn: the host of its newest call and the machine that the request names (Contract 5.21).
    const asked = view.operation(run.operation)
    return turnReaders({
      host: view.call(run.calls.at(-1)).route.host,
      target: askOn(asked.action, inputOf(view, asked), machineId).machine ?? null,
      coordinator: machineId
    })
  }

  // operation: the one that is judged, null before it is known.
  // step: the run of a step of a model or a program, which is held to its Universe. null for what the person asks.
  function read5(view, requester, row, input, target, to, pinned = [], operation = null, step = null) {
    // The target is judged under the scope of the row, also where a card pinned it, and so is the note that a draft's
    // card pins for its draft. A reference has its reading scope.
    const isTarget = ({kind, id}) => kind === target.kind && id === target.id
    const note = target.kind === 'draft' ? view.draft(target.id)?.target : null
    const pins = pinned.filter(pin => pin.kind !== 'route' && !isTarget(pin))
    const scoped = new Set(pins.filter(pin => pin.kind === note?.kind && pin.id === note.id))
    const refs = [...(input.references ?? []), ...pins]
    if (ITEM_KINDS.includes(target.kind) && target.id !== 'new') refs.push(target)
    for (const ref of refs) {
      const {kind, id} = ref
      // @System names no row. It is the owner's alone.
      if (isSystem(ref) && !fromConnection(requester) && requester.account.standing === 'owner') continue
      // A closed draft has no row: its own connection and the owner do not hear not_found.
      const draft = kind === 'draft' ? view.draft(id) : null
      if (draft?.closed) {
        if (fromConnection(requester) && actorKey(requester) !== actorKey(draft.requester)) no('not_found', '5')
        continue
      }
      let item = products.item(view, {kind, id})
      // The tombstone that a removal left is still the item that this removal is about.
      if (ref === target && operation !== null && item?.status === 'deleted' && item.operation === operation)
        item = {...item, status: 'known'}
      if (step && !inReach(view, requester, step, item)) no('not_found', '5')
      if (isolation.mayRead(view, requester, item, to, ref === target || scoped.has(ref) ? row.scope : null) !== true)
        no('not_found', '5')
    }
  }

  // 5c. A query that two items fit is no refusal: its candidates become a choice.
  // A reference behind its row would make a card that can only be refused later.
  function fresh5(view, input) {
    for (const [index, {kind, id, revision}] of (input.references ?? []).entries()) {
      if (revision === undefined || revision === null) continue
      const item = products.item(view, {kind, id})
      if (item && item.revision !== revision) no('stale_revision', '5', {at: 'references.' + index + '.revision'})
    }
  }

  function precheck5(view, row, input, target, requester, operation) {
    const choice = view.answered(operation, ['ambiguity', 'question'])?.choice ?? null
    const found = products.precheck(view, {row, input, target, requester, choice})
    if (found.ok) return null
    if (found.code === 'ambiguous' && found.place === 'query') return found.candidates
    no(found.code, '5', {
      candidates: found.code === 'ambiguous' ? found.candidates : [],
      at: found.at ?? null,
      say: found.say
    })
  }

  // A turn's step on a device follows the saved destination of whoever asked, and is offered a machine with room once.
  // A plan or a schedule stays on its machine. The refusal names the machines as data.
  function elsewhere5(view, row, input, rights, requester, runId) {
    const run = row.id.startsWith(DEVICE_RUN) ? view.run(runId) : null
    if (run?.kind !== 'turn' || !['coordinator', 'web', 'device'].includes(run.requester.kind)) return
    const may = machine => {
      const other = {...input, machine}
      try {
        target4(view, row, rights, requester, other, targetFrom(row, other), runId)
        return true
      } catch (error) {
        if (error instanceof No) return false
        throw error
      }
    }
    const found = catalogue.elsewhere?.({
      sender: run.requester,
      machine: input.machine,
      action: row.id,
      input,
      chosen: !!inputOf(view, view.operation(run.operation)).machine,
      chat: run.chat ?? run.id,
      may
    })
    if (!found) return
    const candidates = found.machines.map(({id, name}) => ({
      kind: 'machine',
      author: {kind: 'luma', id: 'none', label: 'none'},
      at: clock.now(),
      value: {machine: id, name, ...(found.note && {note: found.note})},
      source: null,
      restrictedTo: 'none',
      partial: false,
      omitted: 0,
      sources: []
    }))
    no(found.code, '5', {candidates, say: found.say})
  }

  // ---------------------------------------------------------------- the press rule and the card
  // flagged: text from outside came into the owner's turn before this step was asked for. 'address' says that the model
  // composed the address of the page.
  function pressNeeded(view, row, requester, input, review, runId, flagged, all) {
    if (row.effect === 'draft') return false
    if (restrictedStep(view, runId, row, input)) return true
    if (flagged && row.effect !== 'read' && !fromConnection(requester)) return true
    if (row.id === 'web.read' && view.run(runId)?.addresses.includes(input.address)) return false
    if (row.id === 'web.read' && flagged === 'address' && !fromConnection(requester)) return true
    // The owner allowed this program all: no card for each call.
    if (all) return false
    if (fromConnection(requester))
      return row.review.connection === 'press' && !(row.id === 'luma.ask' && input.local_only === true)
    const rule = row.review.owner
    return rule === 'today' || rule === 'person' || (rule === 'when-asked' && !!review)
  }

  // ---------------------------------------------------------------- the owner's own run in full
  // Paired means full: in a run of the owner's own nothing asks, but what takes a device or a member away, gives
  // somebody access or deletes for good. A program in a chat counts where it runs in full, by their choice or by
  // default; a model of Luma's own has no mode and counts as full. What a source gave for some computers alone stays.
  function freeRun(view, {row, input, requester, runId, origin}) {
    if (ALWAYS_ASKS.includes(row.id) || !['bridge', 'step'].includes(origin?.[0])) return false
    if (fromConnection(requester) || requester.account.standing !== 'owner') return false
    if (ownFull.mine?.(view, {requester, runId}) !== true) return false
    if (restrictedStep(view, runId, row, input) || underCeiling(view, runId)) return false
    // A workflow that holds words from elsewhere keeps its cards for a model of Luma's own too.
    const flow = view.run(runId)?.automation?.id
    const saved = flow ? view.row('automations', flow) : null
    if (hasUnproven(saved) || ownFull.unknown?.(saved) === true) return false
    const restrictedTo = view.run(runId)?.restrictedTo ?? 'none'
    if (
      restrictedTo !== 'none' &&
      (NOTE_DRAFTS.includes(row.id) || (input.machine && outsideRun(view, runId, input.machine)))
    )
      return false
    if (input.machine && catalogue.machine(input.machine)?.account !== requester.account.id) return false
    if (row.id.startsWith(DEVICE_RUN) && catalogue.allows?.({machine: input.machine, action: row.id, input}) !== true)
      return false
    if (origin[0] === 'step') return true
    const launch = view.launch(origin[2])?.launch
    if (!launch || silences(launch.provider, launch.mode) !== 'full') return false
    if (catalogue.machine(launch.machine)?.account !== requester.account.id) return false
    const of = {machine: launch.machine, provider: launch.provider}
    const own = personChoice(view, runId, {...of, otherwise: ownFull(view, {requester, runId, ...of})})
    return !!own?.confirmed && silences(launch.provider, own.mode) === 'full'
  }

  // ---------------------------------------------------------------- the mode that the person chose
  // A program inside a chat that runs in automatic or in full needs no press for an action of LUMA_CARDS. Only for the
  // owner's own run on the owner's own computers: never a connection, a member or a guest.
  function unaskedByMode(view, {row, input, requester, runId, launchId, review}) {
    const card = LUMA_CARDS[row.id]
    if (!card || card === 'asks' || review) return false
    if (fromConnection(requester) || requester.account.standing !== 'owner') return false
    const launch = view.launch(launchId)?.launch
    const choice = launch && silences(launch.provider, launch.mode)
    if (!choice || (card === 'full' && choice !== 'full')) return false
    // Full access silences a card only where the person pressed for it. A turn with no model call is a chat's message.
    if (choice === 'full') {
      const run = view.run(runId)
      const purpose = run.kind === 'turn' && !run.calls.length ? 'reasoning-only' : 'machine-run'
      const of = {machine: launch.machine, provider: launch.provider}
      const own = personChoice(view, runId, {...of, purpose, otherwise: ownFull(view, {requester, runId, ...of})})
      if (!own?.confirmed || silences(launch.provider, own.mode) !== 'full') return false
    }
    if ([launch.machine, input.machine].some(id => catalogue.machine(id)?.account !== requester.account.id))
      return false
    if (row.id.startsWith(DEVICE_RUN) && catalogue.allows?.({machine: input.machine, action: row.id, input}) !== true)
      return false
    return (
      !ofSchedule(view, runId) &&
      !ofDraft(view, runId) &&
      !underCeiling(view, runId) &&
      !outsideRun(view, runId, input.machine)
    )
  }

  // A mode that does more than asking is the person's word alone. A model that names one gets a card with it: for a
  // task, and for a step that it saves in a workflow. A workflow's own step (no call of a model) has the saved mode.
  function widensMode(view, {row, input, requester, runId, origin, review}) {
    if (row.id === 'automations.run' && startsFull(view, input)) return true
    const byModel = origin?.[0] === 'bridge' || (origin?.[0] === 'step' && origin[3] !== 'none')
    if (!byModel || fromConnection(requester)) return false
    if (row.id === 'workflows.save') return !!loosened(view, input, {runId, origin, review})
    if (row.id !== 'tasks.run' || !input.mode || LOOKS.includes(input.mode)) return false
    if (input.mode === 'default') return !loose(personChoice(view, runId, input)?.mode)
    const of = {
      ...input,
      otherwise: ownFull(view, {requester, runId, machine: input.machine, provider: input.provider})
    }
    if (requester.account.standing !== 'owner' || input.mode !== runMode(view, runId, of)) return true
    // A choice of full access that nobody pressed for names no card away.
    return silences(input.provider, input.mode) === 'full' && !personChoice(view, runId, of)?.confirmed
  }

  // The full mode that a start of this workflow names and nobody allowed, or null.
  const startsFull = (view, input) => unallowedFull(products.item(view, {kind: 'automation', id: input.automation}))

  // Whether the turn that wrote a step runs in this mode by the person's own word: a program in a chat by its launch,
  // and any turn by the choice that a task of it would take. A program in confirmed full access runs in every mode.
  // A turn that read text from outside has nobody's word for a mode: review says so.
  function runsIn(view, {runId, origin, review}, {machine, provider, mode}) {
    if (review) return false
    const withDefault = of => ({...of, otherwise: ownFull(view, {runId, ...of})})
    const launch = origin?.[0] === 'bridge' ? view.launch(origin[2])?.launch : null
    if (launch) {
      const own = personChoice(view, runId, withDefault({machine: launch.machine, provider: launch.provider}))
      if (silences(launch.provider, launch.mode) === 'full' && own?.confirmed) return true
      return launch.machine === machine && launch.provider === provider && launch.mode === mode
    }
    const of = withDefault({machine, provider})
    const own = personChoice(view, runId, of)
    return runMode(view, runId, of) === mode && (silences(provider, mode) !== 'full' || own.confirmed)
  }

  // The first step that this save would let do more than the saved workflow and the person's choice do, or null. A
  // change of anything in a step that has or had a wide mode counts, and so does one that drops a narrow mode.
  // turn: the run and origin of a model's save, for a step that names no mode and takes the person's when it runs.
  function loosened(view, input, turn = null) {
    if (input.remove) return null
    const item = input.automation ? products.item(view, {kind: 'automation', id: input.automation}) : null
    const body = item?.body
    const words = (body?.mode === 'instructions' ? body.nodes[0].instructions : body?.shared) ?? ''
    const draft = input.draft ? view.row('drafts', input.draft) : null
    const given = input.drawn ?? (draft ? drawnFrom(draft.body.steps) : body?.drawn)
    const saved = new Map(stepsOf(body?.drawn, words).map(step => [step.id, step]))
    const hostOf = id => (!id || id === 'mac' || catalogue.machine(id)?.class === 'phone' ? machineId : id)
    const judged = step => {
      let takes = step.mode
      const was = saved.get(step.id)
      if (was?.all === step.all) return null
      const machine = hostOf(step.machine)
      const full = fullMode(step.mode)
      // A turn in the person's confirmed full access writes full with no card.
      if (full && turn && runsIn(view, turn, {machine, provider: step.choice?.id, mode: step.mode})) return null
      const found = () => ({...step, machine, mode: takes})
      if (wide(step.mode)) return found()
      if (!loose(step.mode)) return wide(was?.mode) ? found() : null
      const pin = step.choice
        ? null
        : choiceOf(view, {feature: 'goals', automation: input.automation, machine, purpose: 'machine-run'}).pin
      const provider = step.choice?.id ?? pin?.provider
      const of = {machine, provider, automation: input.automation, action: 'automations.run', purpose: 'machine-run'}
      const own = pin?.mode ?? ownMode(view, of)
      if (step.mode === 'default') return (was?.mode ? was.mode !== 'default' : !loose(own)) ? found() : null
      // One that gave up a wide or a narrow mode takes the person's, and its card says full where that is full.
      const gave = was?.mode && was.mode !== 'default'
      if (!gave && !(turn && wide(own) && !runsIn(view, turn, {machine, provider, mode: own}))) return null
      if (!gave || fullMode(own)) takes = own
      return found()
    }
    const all = stepsOf(given, input.prompt ?? words)
      .map(judged)
      .filter(Boolean)
    // The card says full where one of the steps would have it.
    return all.find(step => fullMode(step.mode)) ?? all[0] ?? null
  }

  // ---------------------------------------------------------------- Approve for this chat (Contract 6.8)
  // The owner's press on one card allowed this action for the rest of the chat: for a step of the owner's own turn in
  // that chat and for nobody else. It has ended with a null setting (Stop, taken back, a move, a sign-out), with the
  // chat, and with a restore of a backup that held it.
  function chatApproved(view, row, requester, runId, origin, machine = null, input = null) {
    if (origin !== 'step' || requester.account.standing !== 'owner') return false
    const action = chatApprovalOf(view, {action: row.id, requester, run: runId, origin})
    if (!action) return false
    const {chat} = view.run(runId)
    const given = view.setting(chatApprovalName(chat))
    if (!given?.actions.includes(action) || given.by.account !== requester.account.id) return false
    if (approvedForComputer(action) && given.machine !== machine) return false
    // A link was approved for its site, and another site asks again.
    if (approvedForSite(action) && given.site !== siteOf(input?.address)) return false
    const mark = view.text('chatmark_' + chat)
    const {deleted = null, gone = null} = mark ? JSON.parse(mark.text) : {}
    const restored = view.setting('restored')
    return deleted === null && gone === null && !(restored && restored.backupAt >= given.at)
  }
  // A draft of a note stands for its Save. What a restricted source or an imported schedule gave keeps its card.
  const savedForChat = (view, row, requester, runId, origin) =>
    NOTE_DRAFTS.includes(row.id) &&
    view.run(runId)?.restrictedTo === 'none' &&
    !underCeiling(view, runId) &&
    chatApproved(view, row, requester, runId, origin)
  // The same press, for an action on the computer of that card. Not what a restriction or an imported ceiling holds.
  const coveredHere = (view, row, input, requester, runId, origin) =>
    approvedForComputer(row.id) &&
    !restrictedStep(view, runId, row, input) &&
    !underCeiling(view, runId) &&
    !outsideRun(view, runId, input.machine) &&
    chatApproved(view, row, requester, runId, origin, input.machine, input)
  // Stop ends it at once: the entry that takes the setting away, for a run of a chat that has one.
  function chatApprovalEnd(view, runId) {
    const chat = view.run(runId)?.chat
    const name = chat ? chatApprovalName(chat) : null
    return name && view.setting(name) != null ? [{type: 'setting', name, value: null}] : []
  }

  // ---------------------------------------------------------------- the two ways round a press on a device
  const askedInRun = (view, runId, action) =>
    !!view
      .run(runId)
      ?.operations.map(id => view.operation(id))
      .some(earlier => earlier?.origin === 'step' && earlier.action === action)

  // THE EXACT INSTRUCTION: what exactCall gives, where the catalogue says that the words are this command.
  const exactly = (view, runId, row, input) =>
    exactCall(view, runId, {action: row.id, input, origin: 'step', machine: machineId})

  function exactAtAdmit(view, runId, row, input) {
    const found = runId ? exactly(view, runId, row, input) : null
    return (
      !!found &&
      catalogue.saysExactly?.({machine: found.machine, words: found.words, action: row.id, input}) === true &&
      !askedInRun(view, runId, row.id) &&
      !runAdmission(view, runId)?.review
    )
  }

  // THE OWNER'S OWN COMMAND. step says that a run asked for it, and else the owner typed it. flagged is CALL.review,
  // and reviewed that of the admission of the run. first says that no operation of the action may stand in the run.
  function ownCommand(view, {row, input, requester, runId, step, flagged, reviewed, first}) {
    if (!row.id.startsWith(DEVICE_RUN) || ALWAYS_PRESSED.includes(row.id) || !ownersHand(requester)) return false
    if (reviewed || !catalogue.saysExactly) return false
    if (catalogue.allows?.({machine: input.machine, action: row.id, input}) !== true) return false
    const run = runId ? view.run(runId) : null
    if (!step) return ['coordinator', 'web'].includes(requester.kind) && !run?.automation && !run?.about
    const asked = run && view.operation(run.operation)
    if (asked?.action !== 'luma.ask' || run.parent || run.automation || run.draftedBy || run.about) return false
    const stored = view.text(asked.input)
    if (stored?.author.kind !== 'owner') return false
    const {text, references} = JSON.parse(stored.text)
    const words = {machine: input.machine, words: text, action: row.id, input, direct: true}
    if (!references?.length && catalogue.saysExactly(words) === true && !(first && askedInRun(view, runId, row.id)))
      return true
    if (flagged || (run.restrictedTo !== 'none' && !run.restrictedTo.includes(input.machine))) return false
    if (CHOSEN.includes(row.id)) return true
    if (!ADDRESSED.includes(row.id)) return false
    const typed = [text]
    for (const steer of run.steers ?? []) {
      const said = view.text(steer.text)
      if (said?.author.kind === 'owner') typed.push(said.text)
    }
    return typed.flatMap(addressesIn).includes(input.address.normalize('NFC'))
  }

  const budgetOf = row => (row.id === 'luma.ask' ? asks.words : asks.dispatch)

  // ---------------------------------------------------------------- a standing grant in place of the press
  function workflowOf(view, row, input, target) {
    const item = row.id === 'automations.run' ? products.item(view, target) : null
    return (
      item && {
        id: item.id,
        revision: item.revision,
        definition: sha(item.body),
        draftedBy: item.draftedBy ?? null,
        freeText: row.freeText.some(field => input[field] !== undefined)
      }
    )
  }

  // Contract 5.25, THE GATE: the facts of one call, as covers of connector-standing.js is asked them. It decides,
  // and this hands over what the view says. Answers the grant, or null where the press stays.
  function standingOf(view, {row, input, target, requester, rights, origin, runId, chat, staged}) {
    const connection = connectionOf(requester)
    const name = nameOf({row, input, target})
    let route = null,
      note = null,
      workflow = null
    if (row.id === 'luma.ask' || row.id === 'tasks.run') {
      // The route in use where the turn has called a model, else the one that would be chosen now.
      const run = runId ? view.run(runId) : null
      if (row.id === 'luma.ask' && run?.calls.length) {
        // The journal keeps of a route what a call needs. The catalogue's record of that same route says the rest.
        const used = view.call(run.calls.at(-1)).route
        route =
          catalogue
            .routes(null)
            .find(one =>
              ['host', 'provider', 'connection', 'model', 'revision'].every(field => one[field] === used[field])
            ) ?? null
      } else {
        try {
          route = routeFor(view, row, input, rights, budgetOf(row), null, {runId, chat, about: null, requester})
        } catch (error) {
          if (!(error instanceof No)) throw error
        }
      }
    }
    if (staged && !staged.closed) {
      // A new note has no row yet: it is the draft's author who makes it.
      note =
        staged.target.id === 'new'
          ? {author: staged.author, share: false, ownerEditAt: null}
          : noteFacts(view, staged.target.id, connection)
    }
    workflow = workflowOf(view, row, input, target)
    const consent = route ? view.setting(`providers.consent.${route.host}.${route.provider}`) : null
    const answer = access.standing(view, {
      name,
      connection,
      steered: null,
      row,
      input,
      target,
      origin,
      route,
      consentedAt: consent?.at ?? null,
      note,
      workflow,
      hop: null,
      now: clock.now()
    })
    return answer.ok ? answer.grant : null
  }

  function pinOf(view, {kind, id, revision}) {
    const item = products.item(view, {kind, id})
    return item ? {kind, id, revision: revision ?? item.revision, sha: shaOf(item)} : null
  }

  // What a call weighs for its route. Only an ask sends a file (THE PICKED FILES), and size alone counts them.
  function sizeOf(view, row, input, requester) {
    if (row.id !== 'luma.ask') return {bytes: Buffer.byteLength(canonical(input)), images: 0, audio: 0}
    const size = routes.size(view, {input, requester})
    if (size.ok === false) no(size.code, '5', {at: size.at})
    return size
  }

  function routeFor(view, row, stored, rights, budget, pinned, {runId, chat, about, requester}) {
    const input = askOn(row.id, stored, machineId)
    const list = catalogue.routes(null)
    if (pinned) {
      const still = routes.changed(list, {id: pinned.id, revision: pinned.revision})
      // The level that chose this route may have set its effort, which the pin keeps.
      if (still.same) return pinned.effort ? {...still.route, effort: pinned.effort} : still.route
    }
    const local = input.local_only === true
    const purpose = row.id === 'luma.ask' ? 'reasoning-only' : 'machine-run'
    const run = runId ? view.run(runId) : null
    const picked = levels(view, {
      action: about ? ABOUT_WORD[about.kind] : row.id,
      chat: run?.chat ?? chat ?? input.chat ?? null,
      automation: run?.automation?.id ?? null,
      machine: input.machine ?? null,
      purpose
    })
    // The pin of the schedule or the goal is its saved choice.
    if (about) {
      const body = products.item(view, about)?.body
      picked.saved = (about.kind === 'schedule' ? body?.template.pin : body?.pin) ?? null
      picked.ofChat = false
    }
    const chosen = routes.choose({
      purpose,
      explicit:
        row.id === 'tasks.run'
          ? {
              machine: input.machine,
              provider: input.provider,
              model: input.model ?? null,
              effort: input.effort ?? null,
              mode: input.mode ?? null
            }
          : null,
      ...picked,
      rights,
      whole: row.id === 'luma.ask' && mayGoWhole({requester, input, rights}),
      dataClass: local ? 'local-only' : 'usual',
      size: sizeOf(view, row, input, requester),
      budget,
      catalogue: local ? list.filter(route => route.type === 'local') : list
    })
    if (!chosen.ok) no(chosen.code, '7', chosen.at && {at: chosen.at})
    return chosen.route
  }

  // Contract H, limited: the machines that alone may read what the owner's run had read when it drafted a note, else
  // null. A saved note carries no restriction, so the owner is told before the Save. A card that is made again says
  // what the first card of the draft said, however much more the run has read since.
  // A step of a workflow that is outside what its run may hand on says so on its card too.
  function limitedOf(view, row, input, requester, review, runId, operation) {
    if (restrictedStep(view, runId, row, input)) return [...view.run(runId).restrictedTo]
    if (!NOTE_DRAFTS.includes(row.id) || fromConnection(requester)) return null
    const run = view.run(runId)
    const earlier = run?.handoffs
      .map(id => view.handoff(id))
      .findLast(h => h.operation === operation && h.class === 'save')
    if (earlier) return JSON.parse(view.text(earlier.card).text).limited ?? null
    return review && run && run.restrictedTo !== 'none' ? [...run.restrictedTo] : null
  }

  // What the owner can say yes to, where a turn of the owner's own has no AI only for want of that yes.
  const aiFor = (row, input, rights) =>
    row.id === 'luma.ask' && !rights.models && input.local_only !== true ? aiNeeded(catalogue, machineId) : null

  // The card of one press, choice or draft, as handoffs.raise takes it.
  function raiseFor(
    view,
    {
      row,
      input,
      target,
      requester,
      rights,
      operation,
      candidates = [],
      asker = false,
      pinned: route = null,
      runId,
      chat,
      review = false,
      budget = budgetOf(row),
      about = null,
      origin = null
    }
  ) {
    const draft = row.effect === 'draft'
    const references = (input.references ?? []).map(ref => pinOf(view, ref)).filter(Boolean)
    const pinned = [...references]
    let ai = null
    if (draft) {
      if (target.kind === 'note' && target.id !== 'new') pinned.push(pinOf(view, target))
      pinned.push({kind: 'draft', id: draftOf(operation), revision: 1, sha: patchDigest(input)})
    } else if (candidates.length && ITEM_KINDS.includes(target.kind) && target.id !== 'new') {
      pinned.push(pinOf(view, {kind: target.kind === 'diagram' ? 'note' : target.kind, id: target.id}))
    }
    const stands = chat ?? view.run(runId)?.chat ?? null
    if (stands && view.row('chats', stands)) pinned.push(pinOf(view, {kind: 'chat', id: stands}))
    let launch = null
    // A save that widens a step shows the step's computer, program and mode beside the drawing itself.
    const widened = row.id === 'workflows.save' ? loosened(view, input, {runId, origin, review}) : null
    if (widened)
      launch = {
        machine: widened.machine,
        provider: widened.choice?.id ?? null,
        model: null,
        effort: null,
        mode: widened.mode ?? 'default',
        routeRevision: null
      }
    if (!candidates.length && WORDS.includes(row.id)) {
      if (row.id === 'automations.run') {
        launch = {
          machine: null,
          provider: null,
          model: null,
          effort: null,
          mode: startsFull(view, input),
          routeRevision: null
        }
      } else {
        const opened = runId ? view.run(runId) : null
        const subject = about ?? (opened?.operation === operation ? opened.about : null)
        let chosen = null
        try {
          chosen = routeFor(view, row, input, rights, budget, route, {runId, chat, about: subject, requester})
        } catch (error) {
          ai = error instanceof No && error.code === 'unsupported' ? aiFor(row, input, rights) : null
          if (!ai) throw error
        }
        if (chosen) {
          launch = {
            machine: chosen.host,
            provider: chosen.provider,
            model: chosen.model,
            effort: input.effort ?? chosen.effort,
            mode: row.id === 'luma.ask' ? 'reasoning-only' : (input.mode ?? 'default'),
            routeRevision: chosen.revision
          }
          pinned.push({kind: 'route', id: chosen.id, revision: chosen.revision, sha: null})
        }
      }
    }
    const kind = candidates.length
      ? asker
        ? 'ambiguity'
        : 'question'
      : draft
        ? 'save'
        : WORDS.includes(row.id)
          ? 'start'
          : 'approval'
    // A staged draft has its own time, and its card ends with it.
    const expires =
      (draft ? view.draft(draftOf(operation))?.expires : null) ??
      clock.now() +
        (draft ? limits.drafts.days * DAY : row.id.startsWith('devices.run.') ? limits.deviceCardMs : limits.cardMs)
    // Always allow stands on the card of a connected program's own call, and on no other.
    const connection = requester.kind === 'connection' && !candidates.length ? connectionOf(requester) : null
    const always =
      connection &&
      access.always(view, {
        connection,
        row,
        input,
        target,
        launch,
        note:
          draft && target.kind === 'note'
            ? target.id === 'new'
              ? {author: {kind: 'connection', id: connection}, share: false, ownerEditAt: null}
              : noteFacts(view, target.id, connection)
            : null,
        workflow: workflowOf(view, row, input, target),
        now: clock.now()
      })
    const made = cards.card(view, {
      class: kind,
      always,
      action: row.id,
      target,
      input,
      requester,
      launch,
      prompt: null,
      candidates,
      references,
      chat: stands,
      ai,
      limited: limitedOf(view, row, input, requester, review, runId, operation),
      forChat: candidates.length
        ? null
        : chatApprovalOf(view, {
            action: row.id,
            requester,
            run: runId,
            // A card that is made again reads the origin of the operation that is held by then.
            origin: origin ?? view.operation(operation)?.origin
          }),
      expires
    })
    if (!made.ok) no(made.code, '7')
    return {
      class: kind,
      reason: candidates.length ? 'ambiguous' : null,
      target,
      card: made.card,
      digest: made.digest,
      pinned: pinned.filter(Boolean),
      decline:
        !candidates.length && fromConnection(requester)
          ? operations.declineDigest({action: row, target, shown: made.shown})
          : null,
      prompt: null,
      expires,
      control: candidates.length ? 'choose' : draft ? 'save-discard' : 'press',
      private: false,
      answerers: kind === 'ambiguity' ? 'asker' : 'owner',
      candidates
    }
  }

  // The Review changes card of a staged draft.
  // revision is that of a note that moved and that the draft goes on over.
  function draftRaise(view, draftId, rights, revision = null) {
    const draft = view.draft(draftId)
    const staged = view.operation(draft.operation)
    return raiseFor(view, {
      row: registry.action(staged.action),
      input: inputOf(view, staged),
      target: revision === null ? staged.target : {...staged.target, revision},
      requester: requesterOf(staged, staged.admission),
      rights,
      operation: draft.operation,
      runId: staged.run,
      chat: staged.chat,
      review: staged.admission.review
    })
  }

  // ---------------------------------------------------------------- the answers
  const yes = (ctx, fields) => ({
    ok: true,
    admission: null,
    rights: null,
    operation: null,
    digest: null,
    keySha: null,
    target: null,
    needs: 'none',
    needsApprover: false,
    raise: null,
    reservation: null,
    readers: [],
    changes: [],
    ...fields,
    entries: [...ctx.applied, ...(fields.entries ?? [])]
  })
  const repeated = (ctx, repeat, at) => ({ok: true, repeat, at, entries: ctx.applied})

  const headed = (entries, head) =>
    entries.map(entry => {
      const made = {...entry}
      for (const [name, value] of Object.entries(head))
        if (made[name] === undefined || made[name] === null) {
          if (value) made[name] = value
          else delete made[name]
        }
      return made
    })

  // An operation that was denied, or that is over with no intent in the journal, is known to have had no effect.
  const hadNone = (view, operation) => noEffect(view, stepState(view, operation), operation.operation)

  // The steps of a run without those that a later one replaced (engine-contract.js, replacedBy).
  const liveSteps = (view, runId) => counted(view, view.run(runId), view.steps(runId))

  // No replay within a turn: the newest operation of this turn that asked for the same and may have had its effect.
  function askedInTurn(view, runId, action, digest) {
    const run = view.run(runId)
    if (!run || view.operation(run.operation)?.action !== 'luma.ask') return null
    return (
      run.operations
        .map(id => view.operation(id))
        .findLast(earlier => earlier.action === action && earlier.digest === digest && !hadNone(view, earlier)) ?? null
    )
  }

  // ---------------------------------------------------------------- 'admit', and a bridge call at 'arrive'
  function admit(ctx) {
    const {view, call} = ctx
    const {requester, channel, origin} = call
    const asStep = STEPS.includes(origin?.[0])
    let run = null
    if (channel) {
      admit0(ctx)
      channel1(ctx)
      if (channel.via === 'bridge') run = runAdmission(view, call.run)
      stamp2(ctx)
    } else {
      run = origin && origin[0] !== 'bridge' ? runAdmission(view, call.run) : null
      admission1(ctx, run)
    }
    if (call.point === 'arrive' || channel?.via === 'bridge') {
      const live = view.run(call.run)
      if (!live || live.stop) no('not_connected', '2')
    }
    state2(ctx, connectionOf(requester))
    const epoch = revocations3(ctx, run ? [run.epoch] : [])
    const admission = admissionNow(ctx, epoch, run)

    const about = call.about ?? null
    const row = registry.action(call.action)
    if (!row) no('invalid_input', '4', {at: 'action'})
    if (about && fromConnection(requester)) no('invalid_input', '4', {at: 'about'})
    // What a restricted source gave becomes a note only by the owner's Save (Contract W, 7).
    if (
      NOTE_DRAFTS.includes(row.id) &&
      !fromConnection(requester) &&
      (view.run(call.run)?.restrictedTo ?? 'none') !== 'none'
    )
      admission.review = true
    // A workflow's draft is always shown (Contract 5.18, 4).
    if (row.id === 'automations.draft') admission.review = true
    const rights = access.rights(view, requester)
    offered4(row, requester, asStep, rights.all)
    attended4(view, row, requester, call.run)
    scope4(row, rights)
    const input = isObject(call.input) ? call.input : {}
    target4(view, row, rights, requester, input, targetFrom(row, input), call.run, call.universe)
    ceiling4(view, row, input, doorOf(view, admission, requester), call.run, asStep)
    // 4h: of all steps only one of an ask opens a child run.
    const opener = view.operation(view.run(call.run)?.operation)?.action
    if (row.id === 'automations.run' && asStep && !(origin[0] === 'step' && opener === 'luma.ask'))
      no('unsupported', '4')
    const subject = origin ? null : start4i(ctx, about)
    shape4(row, call.input)

    let target = targetFrom(row, input)
    if (call.base !== null) {
      // A card never shows one revision while the command carries another.
      if ((target.revision ?? null) !== null) no('invalid_input', '4', {at: 'base'})
      target = {...target, revision: call.base}
    }
    // The commit that Luma takes itself is named by its draft and not by a key.
    const commitStep = origin?.[0] === 'commit'
    const staged = row.id === 'notes.save' ? view.draft(input.draft) : null
    const commit = staged ? commitFor(view, staged) : null
    if (commitStep) target = commit.target
    if (row.id === 'luma.ask' && input.chat) {
      const mark = view.text('chatmark_' + input.chat)
      const {deleted = null, gone = null} = mark ? JSON.parse(mark.text) : {}
      if (deleted !== null || gone !== null) no('not_found', '5')
      chat5(view, requester, input.chat)
    }
    const to = readers(
      view,
      row,
      input,
      call.run,
      asStep ? origin[0] : null,
      origin?.[0] === 'bridge' ? origin[2] : null
    )
    // The ID of the operation is computed first, so that the one who sent a removal again, with its key, may read the
    // row that it left. Its refusal waits for its turn below.
    const named =
      origin ??
      (requester.kind === 'connection'
        ? ['connection', requester.id, call.key]
        : requester.kind === 'schedule'
          ? ['schedule', requester.id, call.key]
          : ['client', requester.account.id, requester.workspace, call.key])
    const identified = commitStep
      ? null
      : operations.identify({
          requester,
          action: row,
          input,
          target,
          key: call.key,
          fresh: call.fresh,
          origin: named,
          minted: call.minted
        })
    const read = commitStep ? {kind: 'draft', id: input.draft} : target
    const held = identified?.ok ? identified.operation : null
    read5(view, requester, row, input, read, to, [], held, asStep ? call.run : null)
    if (
      !commitStep &&
      staged &&
      fromConnection(staged.requester) &&
      !(fromConnection(requester) && actorKey(requester) === actorKey(staged.requester))
    )
      no('needs_person', '5')

    let operation,
      digest,
      keySha = null
    if (commitStep) {
      ;({operation, digest} = commit)
      if (view.operation(operation) && view.intents(operation).length)
        return repeated(ctx, operation, view.operation(operation).at)
    } else {
      if (!identified.ok) no(identified.code, '5')
      ;({operation, digest, keySha} = identified)
      const seen = operations.repeatOf(view, {operation, digest, action: row, version: row.version, chat: call.chat})
      if (!seen.ok) no(seen.code, '5')
      if (seen.repeat) return repeated(ctx, seen.repeat, seen.at)
      const first = origin?.[0] === 'step' && row.effect !== 'read' && askedInTurn(view, call.run, row.id, digest)
      if (first) return repeated(ctx, first.operation, first.at)
    }

    let saveWaits = false
    if (staged && !commitStep) {
      if (staged.closed === 'saved')
        return repeated(ctx, commit.operation, view.operation(commit.operation)?.at ?? clock.now())
      if (staged.closed === 'discarded') no('declined', '5')
      if (staged.closed === 'expired') no('expired', '5')
      const held = view.operation(commit.operation)
      if (held && underway(view, held)) return repeated(ctx, held.operation, held.at)
      saveWaits = cardOpen(view, staged.operation)
      const earlier = view.saves(input.draft).find(other => waits(view, other, saveWaits))
      if (earlier) return repeated(ctx, earlier.operation, earlier.at)
      if (saveWaits && !fromConnection(requester) && !fromConnection(staged.requester))
        return repeated(ctx, staged.operation, view.operation(staged.operation).at)
    }

    // After the repeat, so that the same slot finds its run while that is still open.
    if (about?.kind === 'schedule' && view.runsAbout('schedule', about.id).some(id => !final(view.run(id))))
      no('limit_reached', '5', {at: 'schedule'})

    fresh5(view, input)
    sizeOf(view, row, input, requester)
    const candidates = precheck5(
      view,
      row,
      input,
      commitStep ? {kind: 'draft', id: input.draft, revision: null} : target,
      requester,
      operation
    )
    elsewhere5(view, row, input, rights, requester, call.run)

    // A read on a machine is judged like web.read, whatever its retry says.
    const reads = row.effect === 'read' && row.retry !== 'keyed' && !onMachine(row)
    // RUN.step alone sets the flag, and it holds whatever the run says.
    const flagged = origin?.[0] === 'step' && call.review
    // What a restricted source or an imported schedule may not save by itself is a note that waits.
    if (asStep && row.id === 'notes.draft.new' && underCeiling(view, call.run)) admission.review = true
    const exact = origin?.[0] === 'step' && exactAtAdmit(view, call.run, row, input)
    if (exact && row.effect === 'draft') admission.review = false
    // Approve for this chat: the draft is saved by the order of an owner without review, as if none was asked for.
    if (admission.review && savedForChat(view, row, requester, call.run, origin?.[0])) admission.review = false
    const covered = !call.review && !admission.review && coveredHere(view, row, input, requester, call.run, origin?.[0])
    const allowed = covered || (row.effect !== 'draft' && chatApproved(view, row, requester, call.run, origin?.[0]))
    const unpressed =
      exact ||
      ((origin?.[0] === 'step' || (!origin && call.entry === 'start')) &&
        ownCommand(view, {
          row,
          input,
          requester,
          runId: call.run,
          step: !!origin,
          flagged: call.review,
          reviewed: origin ? runAdmission(view, call.run)?.review : admission.review,
          first: true
        }))
    const free = !candidates && freeRun(view, {row, input, requester, runId: call.run, origin})
    // A note that is drafted in such a run is saved, as one that nobody asked to see.
    if (free && NOTE_DRAFTS.includes(row.id)) admission.review = false
    const unasked =
      free ||
      (!candidates &&
        origin?.[0] === 'bridge' &&
        unaskedByMode(view, {row, input, requester, runId: call.run, launchId: origin[2], review: admission.review}))
    // Kept, so that the hand-over and the effect judge as this did.
    if (unasked || covered) admission.unasked = true
    // What takes a device away is never a model's word alone.
    const alwaysAsked = ALWAYS_ASKS.includes(row.id) && ['bridge', 'step'].includes(origin?.[0])
    let needs = candidates
      ? 'choice'
      : alwaysAsked ||
          (!free && widensMode(view, {row, input, requester, runId: call.run, origin, review: admission.review})) ||
          (!unasked &&
            !unpressed &&
            !allowed &&
            pressNeeded(view, row, requester, input, admission.review, call.run, flagged, rights.all))
        ? 'press'
        : 'none'
    // NEEDS A PRESS: asked here, once, and nowhere else at this point.
    const standing =
      needs === 'press' && fromConnection(requester)
        ? standingOf(view, {
            row,
            input,
            target,
            requester,
            rights,
            origin: named[0],
            runId: call.run,
            chat: call.chat,
            staged
          })
        : null
    if (standing && !(row.id === 'automations.run' && startsFull(view, input))) needs = 'none'
    // A commit that Luma takes for a connection with no press behind it stands on a grant alone.
    else if (commitStep && needs === 'press' && fromConnection(requester)) no('scope_needed', '7')
    const asker = needs === 'choice' && !origin
    let ask = call.ask
    // A call that a grant let through counts as one card of the day. Its commit is the same call.
    if (standing && ask && !commitStep) ask = {...ask, raises: 1}
    if (needs !== 'none') {
      const raises = saveWaits || asker ? 0 : 1
      // A read of a run that puts a card to the owner counts that card and nothing else.
      ask = ask ? {...ask, runs: 0, raises} : (needs === 'choice' || reads) && asStep ? {...NONE, raises} : null
    }
    // A goal has what is left of its budget: one that is spent starts nothing.
    const left = about?.kind === 'goal' && subject ? leftOf(view, subject) : null
    if (left && Object.values(left).includes(0)) no('budget_reached', '6')
    const workflow = asStep && view.run(call.run)?.kind === 'workflow' ? view.run(call.run).operation : null
    const actor = actorKey(requester)
    if (ask) {
      const fits = counts.fits(view, actor, ask, workflow)
      if (!fits.ok) no(fits.code, '6')
    }

    const carded = row.effect === 'draft' && (fromConnection(requester) || admission.review)
    let raise = null
    if (candidates || carded || (needs === 'press' && !saveWaits)) {
      raise = raiseFor(view, {
        row,
        input,
        target,
        requester,
        rights,
        operation,
        candidates: candidates ?? [],
        asker,
        origin: origin?.[0],
        runId: call.run,
        chat: call.chat,
        review: admission.review,
        budget: call.ask ?? budgetOf(row),
        about
      })
    }

    // A card stands on a reserved operation, a read's too.
    const writes = !reads || needs !== 'none'
    const entries = [],
      changes = []
    let reservation = null
    if (writes) {
      const conflict = operations.conflictOf(view, {
        requester,
        operation,
        digest,
        origin: reads && !asStep ? 'none' : named[0],
        separateFrom: call.separateFrom
      })
      if (!conflict.ok) no(conflict.code, '7', {operation: conflict.operation ?? null})
      const made = operations.reserve(view, {
        operation,
        action: row,
        version: row.version,
        target,
        digest,
        input,
        chat: call.chat,
        origin: reads && !asStep ? null : named,
        keySha,
        minted: call.minted,
        separateFrom: call.separateFrom,
        deadline: call.deadline,
        base: call.base,
        admission,
        requester,
        run: call.run,
        commit: commit && !commitStep ? commit.operation : null
      })
      entries.push(...headed(made.entries, {run: call.run}))
      changes.push(...made.changes)
      if (ask) {
        const parent = workflow
          ? (view.reservations(workflow).find(held => held.parent === null)?.reservation ?? null)
          : null
        const held = counts.reserve(view, actor, ask, parent)
        reservation = held.reservation
        entries.push(...headed(held.entries, {run: call.run, operation}))
      }
    }
    const needsApprover = !!standing || (commitStep ? hadCard(view, staged.operation) : needs === 'press')
    return yes(ctx, {
      ...(standing && {standing}),
      admission,
      rights,
      operation,
      digest,
      keySha,
      target,
      needs,
      needsApprover,
      raise,
      reservation,
      readers: to,
      entries,
      changes
    })
  }

  // ---------------------------------------------------------------- the entries that start nothing
  function nothing(ctx) {
    const {view, call} = ctx
    const {requester, entry} = call
    const channel = ['admit', 'arrive'].includes(call.point) ? call.channel : null
    const connection = connectionOf(requester)
    if (channel) {
      admit0(ctx)
      channel1(ctx)
      stamp2(ctx)
    } else if (call.point === 'admit' || call.point === 'arrive') no('not_connected', '1')
    else if (connection && !switchedOn(view, view.connection(connection)?.door)) no('not_connected', '1')
    state2(ctx, connection)
    // A bridge call is of its run, whose epoch must still stand. At 'held' no channel says that it was one,
    // and the requester does: the engine hands in the run for a direct caller too.
    const bridged = channel?.via === 'bridge' || (call.point === 'held' && requester.kind === 'run')
    const run = bridged ? runAdmission(view, call.run) : null
    const epoch = revocations3(
      ctx,
      [run, call.admission].filter(Boolean).map(held => held.epoch)
    )
    const held = call.admission ?? {via: (connection && view.connection(connection)?.door) || 'app'}
    const admission = admissionNow(ctx, epoch, channel ? run : held)
    const rights = access.rights(view, requester)
    const connected = fromConnection(requester)
    const toolName = entry === 'inspect' && call.operation === null ? 'luma.status' : NOTHING[entry]
    if (connected && toolName) scope4(registry.action(toolName), rights)

    let stored = null
    if (call.operation !== null) {
      stored = view.operation(call.operation)
      // A repeat that admit gave to the owner keeps that reach: a paired device hears the card of the owner's own
      // draft. Only the engine says repeated, of the operation that admit answered with.
      const given =
        call.point === 'held' && call.repeated === true && !connected && requester.account.standing === 'owner'
      if (!stored || !(given ? stored.account === requester.account.id : reaches(view, requester, stored)))
        no('not_found', '5')
    }
    if (entry === 'reconcile' && !ownerSurface(requester)) no('needs_person', '4')
    const answer = {
      admission,
      rights,
      operation: call.operation,
      digest: stored?.digest ?? null,
      keySha: stored?.keySha ?? null,
      target: stored?.target ?? null
    }

    // What a press returns is read like an inspect, so that the one who pressed hears it after an epoch change.
    if ((entry === 'inspect' || entry === 'answer') && connected && stored) {
      const row = registry.action(stored.action),
        input = inputOf(view, stored)
      scope4(row, rights)
      target4(view, row, rights, requester, input, stored.target, stored.run)
      ceiling4(view, row, input, doorOf(view, admission, requester), stored.run, false)
      read5(view, requester, row, input, stored.target, [], [], stored.operation)
    }
    if (entry === 'steer') {
      const row = registry.action('luma.steer')
      const identified = operations.identify({
        requester,
        action: row,
        input: call.input ?? {},
        target: {kind: 'run', id: stored?.run ?? 'none', revision: null},
        key: call.key,
        fresh: call.fresh,
        origin:
          requester.kind === 'connection'
            ? ['connection', requester.id, call.key]
            : ['client', requester.account.id, requester.workspace, call.key],
        minted: call.minted
      })
      if (!identified.ok) no(identified.code, '5')
      answer.operation = identified.operation
    }
    if (entry === 'continue' && stored) {
      // A page may be read again by whoever may continue it. A dispatch is the owner's to try again.
      const page = pageAgain(view, stored)
      if (page) return yes(ctx, {...answer, ...page})
      // The place goes back to a run for any hand of the owner. Another attempt stays with the app and the portal.
      const back = ownersHand(requester) && placeBack(view, stored)
      if (back) return yes(ctx, {...answer, ...back})
      if (ownerSurface(requester)) return yes(ctx, {...answer, ...attempt(view, stored)})
    }
    // Contract 6.8: the owner's Stop of a run ends the approval of its chat.
    if (['stop', 'withdraw'].includes(entry) && stored && ownersHand(requester))
      return yes(ctx, {...answer, entries: chatApprovalEnd(view, stored.run)})
    return yes(ctx, answer)
  }

  function reaches(view, requester, stored) {
    // Nobody reaches an operation of another account: the app of one machine is one actor for every account on it.
    if (stored.account !== requester.account.id) return false
    if (requester.kind === 'run') return stored.run === requester.id
    if (ownerSurface(requester)) return true
    const actor = actorKey(requester)
    if (actorKey(stored.requester) === actor) return true
    if (stored.origin !== 'commit' || !fromConnection(requester)) return false
    const draft = view.draft(inputOf(view, stored).draft)
    return !!draft && actorKey(draft.requester) === actor
  }

  // Whether the run holds a run place.
  const holds = (view, run) => !!view.run(run)?.operations.some(id => view.reservations(id).some(held => held.runs > 0))

  // The reservation for a page that a continue reads again, or null where the continue is of something else. A blocked
  // dispatch goes before a page. A page is read again only where it was cut, and only for a run that waits for it: a run
  // of the page alone, one whose own step is running or waiting, or a workflow. It is nothing where a step may still be
  // running or the run's own step is over.
  function pageAgain(view, stored) {
    const steps = liveSteps(view, stored.run)
    // A page is read again where it was cut, and a read on a machine also where the machine did not answer.
    const machineRead = step => {
      const row = registry.action(step.action)
      return !!row && onMachine(row)
    }
    const page = steps.find(
      step => DEAD.includes(step.state) && (machineRead(step) || (step.action === 'web.read' && step.reason === 'busy'))
    )
    if (!page || steps.some(deadDispatch)) return null
    if (steps.some(step => step.state === 'unknown')) return {}
    const own = steps.find(step => step.index === 0)
    if (view.run(stored.run).kind !== 'workflow' && own !== page && !['running', 'waiting'].includes(own?.state))
      return DEAD.includes(own?.state) ? null : {}
    const read = view.operation(page.operation ?? stored.operation)
    return place(
      view,
      requesterOf(read, read.admission),
      {...asks.address, addresses: 0, fetches: machineRead(page) ? 0 : 1, runs: holds(view, stored.run) ? 0 : 1},
      read.operation,
      stored.run
    )
  }

  // The run place for a workflow or a turn that a reconcile left blocked, and for a workflow that goes on from a
  // person's step, the last that it opened, blocked with busy. Each gave its place back and nothing is dispatched.
  // Else null: a place that nothing goes on with would never come back.
  function placeBack(view, stored) {
    const run = view.run(stored.run),
      steps = view.steps(stored.run)
    if (run.state !== 'blocked' || holds(view, stored.run)) return null
    const settled =
      run.reason === null &&
      (run.kind === 'turn' ? !turnEnded(steps) : run.kind === 'workflow' && !steps.some(deadDispatch))
    const last = steps.at(-1)
    const asked =
      run.kind === 'workflow' && last?.action === 'person.step' && last.state === 'blocked' && last.reason === 'busy'
    if (!settled && !asked) return null
    const own = view.operation(run.operation)
    return place(view, requesterOf(own, own.admission), {...NONE, runs: 1}, run.operation, stored.run)
  }

  // The owner's continue of a blocked dispatch: the reservation of the next attempt and, where one is owed, its card.
  function attempt(view, stored) {
    const run = view.run(stored.run),
      steps = view.steps(stored.run)
    if (run.kind === 'turn' && !turnEnded(steps)) return {}
    // A workflow takes the step at which its run ended, and a turn its newest blocked dispatch, whichever operation is
    // named. A machine run takes the step of the named operation and no other, or the one that replaced it.
    let step
    if (run.kind === 'workflow' || run.kind === 'turn') step = liveSteps(view, stored.run).findLast(deadDispatch)
    else {
      // A continue may name the operation of a step beside the dispatch: the run's own step is the dispatch then.
      const named = steps.find(found => found.index === (stored.action === 'tasks.run' ? (stored.step ?? 0) : 0))
      step = named && (replacedBy(view, run, steps, named) ?? named)
    }
    if (!step || !deadDispatch(step)) return {}
    const dispatch = view.operation(step.operation ?? stored.operation)
    if (reported(view, run, step)) {
      // Nothing to dispatch: the engine takes the stored report. A workflow goes on behind it and needs its place.
      if (run.kind !== 'workflow') return {}
      // One run place, as at a press.
      return place(view, requesterOf(dispatch, dispatch.admission), {...NONE, runs: 1}, run.operation, stored.run)
    }
    const row = registry.action(dispatch.action),
      input = inputOf(view, dispatch)
    const requester = requesterOf(dispatch, dispatch.admission)
    const rights = access.rights(view, requester)
    scope4(row, rights)
    target4(view, row, rights, requester, input, dispatch.target, stored.run)
    ceiling4(view, row, input, doorOf(view, dispatch.admission, requester), stored.run, false)
    if (STEPS.includes(dispatch.origin)) within4j(view, stored.run, row, input)
    const readBy = readers(view, row, input, stored.run, null)
    const under = STEPS.includes(dispatch.origin) ? stored.run : null
    read5(view, requester, row, input, dispatch.target, readBy, [], dispatch.operation, under)
    fresh5(view, input)
    precheck5(view, row, input, dispatch.target, requester, dispatch.operation)
    // A card that stood for this dispatch and was never pressed is owed again.
    const owed =
      dispatch.admission.review ||
      restrictedStep(view, stored.run, row, input) ||
      hadCard(view, dispatch.operation, ASKS)
    const press = (fromConnection(requester) && !rights.all) || (owed && !view.answered(dispatch.operation, ['start']))
    const ask = press ? {...asks.dispatch, runs: 0, raises: 1} : asks.dispatch
    const held = place(view, requester, ask, dispatch.operation, stored.run)
    const raise = press
      ? raiseFor(view, {
          row,
          input,
          target: dispatch.target,
          requester,
          rights,
          operation: dispatch.operation,
          runId: stored.run,
          chat: dispatch.chat,
          review: dispatch.admission.review
        })
      : null
    return {...held, needs: press ? 'press' : 'none', needsApprover: press, raise}
  }

  // A launch that has reported is never launched again.
  function reported(view, run, step) {
    const newest = run.launches.map(id => view.launch(id)).findLast(launch => (launch.step ?? 0) === step.index)
    return ['reported', 'failed'].includes(newest?.settled?.receipt.outcome)
  }

  // A reservation that fits, under the operation that it is for.
  function place(view, requester, ask, operation, run) {
    const actor = actorKey(requester)
    const fits = counts.fits(view, actor, ask, null)
    if (!fits.ok) no(fits.code, '6')
    const held = counts.reserve(view, actor, ask, null)
    return {reservation: held.reservation, entries: headed(held.entries, {run, operation})}
  }

  // ---------------------------------------------------------------- the later points
  const sumOf = held => {
    const sum = {...NONE}
    for (const row of held) for (const name of SUMMED) sum[name] += row[name]
    // Its card was counted when it was raised.
    return {...sum, raises: 0}
  }

  function later(ctx) {
    const {view, call} = ctx
    const {point, requester} = call
    const stored = call.operation ? view.operation(call.operation) : null
    if (call.operation && !stored) no('not_found', '5')
    const row = registry.action(stored?.action ?? call.action)
    const input = stored ? inputOf(view, stored) : call.input
    const target = stored?.target ?? targetFrom(row, input)
    const admission = stored?.admission ?? call.admission
    const connection = connectionOf(requester)
    admission1(ctx, admission)
    if (point === 'arrive') {
      const run = view.run(stored?.run ?? call.run)
      if (run?.stop) no('not_connected', '2')
    }
    state2(ctx, connection)
    revocations3(ctx, [admission.epoch])

    const origin = stored?.origin ?? call.origin?.[0]
    const asStep = STEPS.includes(origin)
    const commitStep = origin === 'commit'
    const staged = row.id === 'notes.save' ? view.draft(input.draft) : null
    const rights = access.rights(view, requester)
    offered4(row, requester, asStep, rights.all)
    scope4(row, rights)
    target4(view, row, rights, requester, input, target, stored?.run ?? call.run, call.universe)
    const runId = stored?.run ?? call.run
    ceiling4(view, row, input, doorOf(view, admission, requester), runId, asStep)

    const approvalOf = commitStep ? staged?.operation : stored?.operation
    const approved = approvalOf ? view.answered(approvalOf, ['start', 'approval', 'save']) : null
    const to = readers(view, row, input, runId, asStep ? origin : null)
    const step = asStep ? runId : null
    read5(view, requester, row, input, target, to, approved?.pinned, stored?.operation ?? null, step)
    if (point === 'effect' && stored) {
      // What an approved card pins is judged below, as card_changed.
      if (!approved?.pinned) fresh5(view, input)
      precheck5(
        view,
        row,
        input,
        commitStep ? {kind: 'draft', id: input.draft, revision: null} : target,
        requester,
        stored.operation
      )
    }

    const held = stored ? view.reservations(stored.operation) : []
    if (held.length) {
      const fits = counts.fits(view, actorKey(requester), sumOf(held), stored.operation)
      if (!fits.ok) no(fits.code, '6')
    }

    // A step that the flag held is known by its card, so that every point sees the same.
    const pressed = !!stored && hadCard(view, stored.operation, ASKS)
    // An operation on a device that got no card is asked again whether it may still go without one.
    const unpressed =
      !!stored &&
      !pressed &&
      row.id.startsWith(DEVICE_RUN) &&
      ((origin === 'step' && !!exactly(view, runId, row, input)) ||
        ownCommand(view, {
          row,
          input,
          requester,
          runId,
          step: origin === 'step',
          flagged: admission.review,
          reviewed: admission.review,
          first: false
        }))
    // The person's mode let it through, unless what its run read has been restricted since.
    const free =
      admission.unasked === true &&
      !outsideRun(view, runId, input.machine) &&
      (origin !== 'step' ||
        freeRun(view, {row, input, requester, runId, origin: [origin]}) ||
        coveredHere(view, row, input, requester, runId, origin))
    const need = commitStep
      ? !!approvalOf && hadCard(view, approvalOf)
      : !free &&
        !unpressed &&
        (pressNeeded(view, row, requester, input, admission.review, runId, undefined, rights.all) || pressed)
    let raise = null,
      standing = null
    if (point === 'handover' || point === 'effect') {
      if (stored?.deadline && clock.now() > stored.deadline) no('expired', 'press')
      if (need && !['approve', 'save', 'choose'].includes(approved?.decision)) {
        // No press stands behind it. Where it never had a card to press, a standing grant let it through, and that
        // is asked anew: one that was taken back hands nothing over.
        const uncarded = !!stored && !approved && !pressed && fromConnection(requester)
        if (!uncarded) no('needs_person', 'press')
        standing = standingOf(view, {
          row,
          input,
          target,
          requester,
          rights,
          origin,
          runId,
          chat: stored.chat,
          staged
        })
        if (!standing) no('scope_needed', 'press')
      }
      for (const pin of approved?.pinned ?? []) {
        if (pin.kind === 'route' || (pin.kind === 'draft' && view.draft(pin.id)?.closed)) continue
        // A draft's card stays when its chat moves: only its note can make the Save stale.
        if (pin.kind === 'chat' && approved.decision === 'save') continue
        const item = products.item(view, {kind: pin.kind, id: pin.id})
        if (!item || shaOf(item) !== pin.sha || (pin.revision !== null && item.revision !== pin.revision))
          no('card_changed', 'press')
      }
    }
    if (point === 'effect' && stored) {
      if (row.effect === 'draft' && (fromConnection(requester) || admission.review)) {
        raise = raiseFor(view, {
          row,
          input,
          target,
          requester,
          rights,
          operation: stored.operation,
          runId,
          chat: stored.chat,
          review: admission.review
        })
      } else if (commitStep && staged && !hadCard(view, staged.operation)) raise = draftRaise(view, input.draft, rights)
    }
    return yes(ctx, {
      ...(standing && {standing}),
      readers: to,
      admission,
      rights,
      operation: stored?.operation ?? null,
      digest: stored?.digest ?? null,
      keySha: stored?.keySha ?? null,
      target,
      needsApprover: need,
      raise
    })
  }

  // ---------------------------------------------------------------- 'press'
  function press(ctx) {
    const {view, call} = ctx
    const presser = call.requester,
      {input} = call
    admit0(ctx)
    channel1(ctx)
    stamp2(ctx)
    state2(ctx, connectionOf(presser))

    const handoff = view.handoff(call.handoff ?? input.handoff)
    const raised = handoff ? view.operation(handoff.operation) : null
    const connected = fromConnection(presser)
    // access.may judges the standing and not the account, so another account is kept out here.
    if (
      !raised ||
      raised.account !== presser.account.id ||
      (connected && actorKey(raised.requester) !== actorKey(presser))
    )
      no('not_found', 'press')
    const chooses = connected && input.decision === 'choose' && handoff.class === 'ambiguity'
    if (access.may(presser, 'answer') !== true && !chooses) no('needs_person', 'press')

    const draftId = handoff.class === 'save' ? draftOf(handoff.operation) : null
    const draft = draftId ? view.draft(draftId) : null
    if (handoff.state === 'answered') {
      if (input.digest !== handoff.digest) no('card_changed', 'press')
      const repeat = draft && handoff.decision === 'save' ? commitFor(view, draft).operation : handoff.operation
      return repeated(ctx, repeat, handoff.answeredAt)
    }
    if (['withdrawn', 'replaced'].includes(handoff.state) || input.digest !== handoff.digest)
      no('card_changed', 'press')
    if (handoff.state === 'expired' || clock.now() > handoff.expires) no('expired', 'press')

    const known = {operation: raised.operation, digest: raised.digest, keySha: raised.keySha, target: raised.target}
    if (['decline', 'discard'].includes(input.decision))
      return yes(ctx, {...known, admission: raised.admission, rights: access.rights(view, presser)})
    // The draft of a workflow is saved by workflows.save from its page, and notes.save refuses it always.
    if (handoff.class === 'save' && raised.target.kind === 'automation') no('unsupported', 'press')

    // On a draft's card the connection is judged only while its notes_save waits there and it is active.
    let save = null,
      judged,
      admission,
      row,
      args,
      target,
      own = null
    if (draft) {
      const open = cardOpen(view, draft.operation)
      save = view.saves(draftId).find(found => waits(view, found, open)) ?? null
      const theirs = save ? connectionOf(save.requester) : null
      if (theirs && !access.stateOf(view, theirs).code) own = save
      judged = own ? requesterOf(own, own.admission) : presser
      row = registry.action('notes.save')
      args = {draft: draftId}
      target = {kind: 'draft', id: draftId, revision: null}
    } else {
      judged = requesterOf(raised, raised.admission)
      row = registry.action(raised.action)
      args = inputOf(view, raised)
      target = raised.target
      state2(ctx, connectionOf(judged))
    }
    const epoch = revocations3(ctx, [raised.admission.epoch, ...(own ? [own.admission.epoch] : [])])
    admission = own ? own.admission : draft ? admissionNow(ctx, epoch, null) : raised.admission

    const asStep = !draft && STEPS.includes(raised.origin)
    const rights = access.rights(view, judged)
    offered4(row, judged, asStep, rights.all)
    scope4(row, rights)
    target4(view, row, rights, judged, args, target, handoff.run)
    ceiling4(view, row, args, doorOf(view, admission, judged), handoff.run, asStep)
    const to = readers(view, row, args, handoff.run, asStep ? raised.origin : null)
    read5(view, judged, row, args, target, to, handoff.pinned, raised.operation, asStep ? handoff.run : null)
    let moved = null
    if (draft && input.decision === 'save') {
      precheck5(view, row, args, target, judged, raised.operation)
      // It said ok over a note that moved since the card: every change of the draft can be made on the present one.
      // Nothing is reserved: the card is raised again with that revision.
      const seen = handoff.pinned.find(pin => pin.kind === 'note' && pin.id === draft.target.id)
      const now = seen && products.item(view, {kind: 'note', id: seen.id})?.revision
      if (seen && now !== seen.revision) moved = now
    }
    // A card that the gate would make again with a moved reference could only be refused later. A provider's
    // prompt and a person's step ask about something else, and their work has begun.
    else if (handoff.class !== 'provider-prompt' && handoff.control !== 'answer') fresh5(view, args)

    if (moved !== null)
      return yes(ctx, {...known, admission, rights, readers: to, raise: draftRaise(view, draftId, rights, moved)})

    const commit = draft && input.decision === 'save' ? commitFor(view, draft) : null
    const paying = save?.operation ?? raised.operation
    const runId = draft ? (save?.run ?? (holds(view, raised.run) ? raised.run : call.run)) : handoff.run
    const actor = actorKey(judged)
    const lets =
      ['approve', 'save', 'choose'].includes(input.decision) &&
      handoff.control !== 'answer' &&
      handoff.class !== 'provider-prompt' &&
      row.effect !== 'read'
    const placed = lets && !holds(view, runId)
    if (lets) {
      const ask = {...sumOf(view.reservations(paying)), runs: placed ? 1 : 0}
      const fits = counts.fits(view, actor, ask, paying)
      if (!fits.ok) no(fits.code, '6')
    }

    const entries = [],
      changes = []
    let reservation = null
    // The yes to a start that names full allows it for those steps from now on.
    if (raised.action === 'automations.run' && input.decision === 'approve' && startsFull(view, args)) {
      const flow = view.row('automations', args.automation)
      changes.push({table: 'automations', id: flow.id, value: {...flow, stepMarks: allowedFull(flow)}})
    }
    const answered = commit
      ? {operation: commit.operation, digest: commit.digest, keySha: null, target: commit.target}
      : known
    if (placed) {
      const held = counts.reserve(view, actor, {...NONE, runs: 1}, null)
      reservation = held.reservation
      entries.push(...headed(held.entries, {run: runId, operation: answered.operation}))
    }
    if (commit) {
      const made = operations.reserve(view, {
        operation: commit.operation,
        action: row,
        version: row.version,
        target: commit.target,
        digest: commit.digest,
        input: args,
        chat: save?.chat ?? null,
        origin: 'commit',
        keySha: null,
        minted: false,
        separateFrom: null,
        deadline: null,
        base: draft.base,
        admission,
        requester: judged,
        run: runId,
        commit: null
      })
      entries.push(...headed(made.entries, {run: runId}))
      changes.push(...made.changes)
    }

    // The card as it would be made now. The gate cannot make a provider's prompt or a person's step.
    let raise = null
    if (handoff.class !== 'provider-prompt' && handoff.control !== 'answer') {
      // The journal's route pin holds no effort, so it is read from the card that showed it. The mode of a card comes
      // from its action and input, which stand.
      const pin = handoff.pinned.find(pin => pin.kind === 'route')
      const pinned = pin ? {...pin, effort: JSON.parse(view.text(handoff.card).text).effort} : null
      if (draft) raise = draftRaise(view, draftId, rights)
      else if (handoff.control === 'choose') {
        const candidates = precheck5(view, row, args, target, judged, null)
        if (candidates)
          raise = raiseFor(view, {
            row,
            input: args,
            target,
            requester: judged,
            rights,
            operation: raised.operation,
            candidates,
            asker: handoff.class === 'ambiguity',
            runId: handoff.run,
            chat: raised.chat
          })
      } else {
        raise = raiseFor(view, {
          row,
          input: args,
          target,
          requester: judged,
          rights,
          operation: raised.operation,
          pinned,
          runId: handoff.run,
          chat: raised.chat,
          review: admission.review
        })
      }
    }
    return yes(ctx, {
      ...answered,
      admission,
      rights,
      raise,
      reservation,
      readers: to,
      entries,
      changes,
      needsApprover: !!commit
    })
  }

  // ---------------------------------------------------------------- the one door
  function judge(ctx) {
    const {call} = ctx
    // Nothing is looked up for a kind that does not exist.
    if (!kinds.includes(call.requester.kind)) no('not_connected', '2')
    if (call.point === 'press') return press(ctx)
    if (Object.hasOwn(NOTHING, call.entry) && call.action === null) return nothing(ctx)
    if ((call.point === 'admit' || call.point === 'arrive') && call.operation === null) return admit(ctx)
    return later(ctx)
  }

  // A commit that is refused and whose draft has had no card brings that card.
  function uncarded(ctx) {
    const {view, call} = ctx
    const stored = call.operation ? view.operation(call.operation) : null
    const commit = call.origin?.[0] === 'commit' || (stored?.origin === 'commit' && call.point === 'effect')
    if (!commit) return null
    const draftId = stored ? inputOf(view, stored).draft : call.input?.draft
    const draft = view.draft(draftId)
    if (!draft || draft.closed || clock.now() > draft.expires || hadCard(view, draft.operation)) return null
    // A card that cannot be made does not take the place of the refusal.
    try {
      return draftRaise(view, draftId, access.rights(view, call.requester))
    } catch (error) {
      if (error instanceof No) return null
      throw error
    }
  }

  function refusal(ctx, error) {
    const {view, call} = ctx
    const {channel, requester} = call
    const door = channel?.via ?? call.admission?.via ?? runAdmission(view, call.run)?.via ?? 'app'
    // The answer to another paired machine or to the hosted door does not tell the causes apart before the payload is
    // read. The activity row, which the owner alone reads, has the real code.
    const hidden = ['paired', 'hosted'].includes(channel?.via) && ['0', '1', '2'].includes(error.check)
    const code = hidden ? 'not_connected' : error.code
    const connection = kinds.includes(requester.kind) ? (connectionOf(requester) ?? 'none') : 'none'
    // A count of 0 is a refusal over the rate that has no row of its own (Contract L, OVER THE RATE).
    const row =
      error.count === 0
        ? {entries: []}
        : activity.refused(view, {code: error.code, connection, door, count: error.count})
    return {
      ok: false,
      code,
      check: error.check,
      at: error.at ?? null,
      operation: error.operation ?? null,
      candidates: error.candidates ?? [],
      entries: [...row.entries, ...ctx.applied],
      raise: uncarded(ctx),
      ...(error.say ? {say: error.say} : {})
    }
  }

  return Object.freeze({
    // The start card of a turn that no AI can answer yet, or null where a yes would change nothing.
    aiCard(view, {input, target, requester, rights, operation, runId, chat}) {
      const row = registry.action('luma.ask')
      if (!aiFor(row, input, rights)) return null
      try {
        return raiseFor(view, {row, input, target, requester, rights, operation, runId, chat})
      } catch (error) {
        if (!(error instanceof No)) throw error
        return null
      }
    },
    check(view, call) {
      const ctx = {view, call, applied: []}
      try {
        return judge(ctx)
      } catch (error) {
        if (!(error instanceof No)) throw error
        return refusal(ctx, error)
      }
    }
  })
}
