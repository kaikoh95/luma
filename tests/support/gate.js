// Two sets of parts for the gate. createHarness: the real gate, registry, cards and operations over a view of plain
// maps, with access, isolation, limits, the catalogue and the products answering yes, so that a test sees what the
// row and the card make of a call. gateWorld: every real part over the real journal, with scripted ports.
import {createAccess} from '../../hub/connections.js'
import {createActivity} from '../../hub/engine-activity.js'
import {createRegistry, registry as shipped, toolRows} from '../../hub/action-registry.js'
import {todayRows} from '../../hub/action-rows-today.js'
import {createCards} from '../../hub/engine-cards.js'
import {actor, asks, bridgeOf, limits, moves, scopes} from '../../hub/engine-contract.js'
import {createGate} from '../../hub/engine-gate.js'
import {createHandoffs} from '../../hub/engine-handoffs.js'
import {canonical, patchDigest, sha} from '../../hub/engine-identity.js'
import {createIsolation} from '../../hub/engine-isolation.js'
import {openJournal} from '../../hub/engine-journal.js'
import {createLimits} from '../../hub/engine-limits.js'
import {createOperations} from '../../hub/engine-operations.js'
import {createRoutes} from '../../hub/engine-routes.js'
import {clock as scripted, random} from './clock.js'
import {callIntended, launch, route as modelRoute} from './journal-entries.js'
import {createStore} from './store.js'

export const machine = 'a11ce000-0000-4000-8000-000000000002'
export const account = 'a11ce000-0000-4000-8000-00000000000a'
export const connection = 'conn_1'

const person = {account: {id: account, standing: 'owner'}, constellation: 'constellation_1', workspace: 'ws_1', machine}
export const owner = {
  ...person,
  kind: 'coordinator',
  id: 'surface_app',
  grant: 'none',
  origin: 'none',
  author: {kind: 'owner', id: account, label: 'none'}
}
export const agent = {
  ...person,
  kind: 'connection',
  id: connection,
  grant: 1,
  origin: {connection, grant: 1},
  author: {kind: 'connection', id: connection, label: 'none'}
}

export const registry = createRegistry([...toolRows, ...todayRows])

// over replaces a port for one test: catalogue, products, routes, limits or registry.
export function createHarness(over = {}) {
  const clock = {now: () => 1_000_000}
  const rows = {operations: new Map(), texts: new Map(), handoffs: new Map(), runs: new Map()}
  // Tables of rows, settings, the runs about a schedule or a goal, and drafts, filled by the test.
  Object.assign(rows, {tables: {}, settings: new Map(), about: new Map(), drafts: new Map()})
  const reg = over.registry ?? registry
  const view = {
    operation: id => rows.operations.get(id) ?? null,
    text: id => rows.texts.get(id) ?? null,
    handoff: id => rows.handoffs.get(id) ?? null,
    run: id => rows.runs.get(id) ?? null,
    connection: () => ({label: 'Agent', reportedName: 'agent', door: 'local', switches: null, holds: []}),
    row: (table, id) => rows.tables[table]?.[id] ?? null,
    setting: name => rows.settings.get(name) ?? null,
    lastHeld: () => null,
    runsAbout: (kind, id) => rows.about.get(kind + ':' + id) ?? [],
    draft: id => rows.drafts.get(id) ?? null,
    saves: () => [],
    chat: () => null,
    call: () => null,
    steps: () => [],
    intents: () => [],
    waiting: () => [],
    reservations: () => [],
    openByDigest: () => [],
    decline: () => ({until: null, recent: 0}),
    answered: () => null,
    launch: () => null
  }
  const operations = createOperations({clock, secret: Buffer.alloc(32, 7), limits})
  const gate = createGate({
    access: {
      settings: () => ({connections: true}),
      stateOf: () => ({}),
      stamp: (_, channel) => ({ok: true, requester: channel.requester}),
      may: () => true,
      standing: () => ({ok: false, why: 'press'}),
      applying: () => ({changed: [], entries: []}),
      rights: () => ({
        actions: new Set(reg.actions.map(row => row.id)),
        scopes: new Set(reg.actions.flatMap(row => [row.scope, row.second])),
        targets: new Map(),
        providers: 'all',
        universes: 'all',
        automations: 'all',
        ...over.rights
      })
    },
    isolation: {mayRead: () => true},
    registry: reg,
    operations,
    limits: {
      admit: () => ({ok: true}),
      fits: () => ({ok: true}),
      reserve: () => ({reservation: 'reservation_1', entries: []}),
      ...over.limits
    },
    activity: {refused: () => ({entries: []})},
    cards: createCards({registry: reg, limits}),
    // The gate asks size for every ask (THE PICKED FILES), so a stand-in that brings none gets the real one.
    routes: {size: createRoutes().size, ...over.routes},
    catalogue: {machine: () => ({account}), routes: () => [], ...over.catalogue},
    products: {item: () => null, precheck: () => ({ok: true}), ...over.products},
    authority: {epoch: () => 7},
    clock,
    machineId: 'coordinator_1'
  })

  let count = 0
  // A step of a luma.ask that the owner pressed: for the owner, or for a connected agent. flagged says that text
  // from outside came into the turn before the step was asked for. words is what was typed, and run goes on in the
  // run of an earlier answer. fields are set on a new run, such as restrictedTo, review or about.
  function step(action, input, {requester = owner, flagged = false, words, run: earlier, fields = {}} = {}) {
    const run = earlier ?? 'run_' + ++count
    if (!earlier) opened(run, {requester, words, fields})
    else count++
    const answer = gate.check(view, {
      point: 'admit',
      channel: null,
      requester,
      entry: 'start',
      action,
      input,
      key: 'k'.repeat(21) + count,
      fresh: 'op_fresh_' + count,
      separateFrom: null,
      chat: null,
      base: null,
      deadline: null,
      minted: false,
      review: flagged,
      run,
      origin: ['step', run, rows.runs.get(run).operations.length],
      operation: null,
      handoff: null,
      admission: null,
      ask: null,
      about: null
    })
    if (answer.ok && answer.changes.length) keep(answer, action, requester, run)
    return {...answer, run}
  }

  // The run of a luma.ask, with the text that was typed.
  function opened(
    run,
    {requester = owner, words = 'Please do the next thing.', action = 'luma.ask', fields = {}} = {}
  ) {
    const ask = {operation: 'op_ask_' + run, action, input: 'text_ask_' + run}
    const connected = requester.origin === 'none' ? 'none' : requester.origin.connection
    ask.admission = {
      via: connected === 'none' ? 'app' : 'local',
      connection: connected,
      epoch: 7,
      review: !!fields.review
    }
    rows.operations.set(ask.operation, ask)
    rows.texts.set(ask.input, {
      text: JSON.stringify(typeof words === 'string' ? {text: words} : words),
      author: requester.author
    })
    rows.runs.set(run, {
      id: run,
      operation: ask.operation,
      kind: 'turn',
      parent: null,
      about: null,
      automation: null,
      draftedBy: null,
      requester: actor(requester),
      restrictedTo: 'none',
      addresses: [],
      operations: [],
      calls: [],
      launches: [],
      handoffs: [],
      steers: [],
      review: false,
      state: 'running',
      reason: null,
      stop: null,
      chat: null,
      ...fields
    })
    return run
  }

  // What the journal would hold after the append of a yes.
  function keep(answer, action, requester, run) {
    for (const change of answer.changes) rows[change.table].set(change.id, change.value)
    const reserved = answer.entries.find(entry => entry.type === 'operation.reserved')
    rows.runs.get(run)?.operations.push(answer.operation)
    rows.operations.set(answer.operation, {
      ...reserved,
      operation: answer.operation,
      step: rows.runs.get(run)?.operations.length - 1,
      action,
      requester: actor(requester),
      workspace: requester.workspace,
      account,
      run,
      admission: answer.admission,
      keySha: answer.keySha
    })
  }

  // The card of an answer of step, as the handoff that the engine raises from it.
  function raise({raise: raised, operation, run}) {
    rows.texts.set('card_' + operation, {text: JSON.stringify(raised.card)})
    const handoff = {...raised, id: 'hand_' + operation, operation, run, card: 'card_' + operation, state: 'open'}
    rows.handoffs.set(handoff.id, handoff)
    return handoff
  }

  // The owner presses on the app. An approval that the gate passes leaves the handoff answered, as the engine does.
  function press(handoff, decision = 'approve') {
    const answer = gate.check(view, {
      point: 'press',
      channel: {via: 'app', requester: owner},
      requester: owner,
      entry: 'answer',
      input: {handoff: handoff.id, digest: handoff.digest, decision},
      handoff: handoff.id,
      run: handoff.run
    })
    if (answer.ok && !answer.repeat) Object.assign(handoff, {state: 'answered', decision, answeredAt: clock.now()})
    return answer
  }

  return {view, rows, gate, step, opened, keep, raise, press}
}

// ---------------------------------------------------------------- the set for the tests under tests/gate/
export const other = 'a11ce000-0000-4000-8000-000000000003'
export const workspace = 'ws_1'
export const start = 1_700_000_000_000
export const ownerAuthor = {kind: 'owner', id: account, label: 'none'}

const TABLE = {
  note: 'notes',
  draft: 'drafts',
  media: 'media',
  universe: 'universes',
  'universe-entry': 'universes',
  automation: 'automations',
  chat: 'chats',
  file: 'files',
  schedule: 'schedules',
  goal: 'goals'
}

export const item = (kind, id, over) => ({
  kind,
  id,
  revision: 1,
  title: 'Synthetic',
  account,
  workspace,
  author: ownerAuthor,
  draftedBy: null,
  withheld: false,
  restrictedTo: 'none',
  draftOf: 'none',
  ownerOfChat: 'none',
  universe: 'none',
  status: 'known',
  operation: null,
  digest: null,
  body: {text: 'synthetic', diagrams: [], published: null},
  ...over
})

export const route = over => ({
  id: 'route_1',
  revision: 1,
  host: machine,
  provider: 'synthetic',
  model: 'model_1',
  effort: null,
  type: 'api',
  holds: ['reasoning-only', 'machine-run'],
  allowed: 'yes',
  ready: 'yes',
  available: 'yes',
  takes: {images: true, audio: true},
  context: 1_000_000,
  price: null,
  cap: 'bounded',
  ...over
})

export const pressSwitches = {
  version: 1,
  reasoning_start: 'press',
  task_and_workflow_start: 'press',
  device_action: 'press',
  own_note_save: 'press',
  web_address: 'press'
}

const MACHINE_SCOPES = ['tasks:run', 'machines:read', 'devices:propose']

// A grant of every scope but the owner's own, with every action of each, over both machines.
export const fullGrant = (registry = shipped) =>
  scopes
    .filter(scope => scope !== 'owner')
    .map(scope => ({
      scope,
      targets: MACHINE_SCOPES.includes(scope) ? [machine, other] : 'none',
      providers: MACHINE_SCOPES.includes(scope)
        ? [
            {machine, provider: 'synthetic'},
            {machine: other, provider: 'synthetic'}
          ]
        : 'none',
      universes: 'none',
      automations: 'none',
      actions: registry.actions.filter(row => row.scope === scope).map(row => row.id)
    }))

export const connectionRecord = over => ({
  v: 1,
  id: connection,
  account,
  confirmedBy: account,
  constellation: 'constellation_1',
  door: 'local',
  device: 'none',
  label: 'mine',
  reportedName: 'agent',
  scopes: fullGrant(),
  registryRevision: 1,
  grantRevision: 1,
  limits: {},
  switches: {...pressSwitches},
  approved: {by: account, at: 1, surface: 'app'},
  lastUse: null,
  base: 'active',
  holds: [],
  ...over
})

const DEVICE_CLASS = {local: 'hub', paired: 'desktop', hosted: 'worker', portal: 'web', bridge: 'hub'}

export const channel = (via, over) => ({
  via,
  account: {id: account, standing: 'owner'},
  constellation: 'constellation_1',
  workspace,
  machine,
  deviceClass: DEVICE_CLASS[via] ?? 'desktop',
  shares: 0,
  label: ['local', 'paired'].includes(via) ? 'mine' : null,
  handle: {portal: 'web_1', schedule: 'sched_1', hosted: connection}[via] ?? null,
  capability: via === 'bridge' ? 'capability_1' : null,
  peer: null,
  insideRun: false,
  proof: {app: 'os-prompt', portal: 'passport-session'}[via] ?? null,
  ...over
})

const VIA_OF = {coordinator: 'app', web: 'portal', device: 'device', schedule: 'schedule', run: 'bridge'}

// The real parts over the real journal. Each part is a plain object, so that a test can put a fixed answer in the
// place of one function.
// gates: what createGates of connector-gates.js answers. Without it no standing grant is honoured.
export async function gateWorld({registry = shipped, connect = true, gates = null} = {}) {
  const clock = scripted({at: start})
  const bytes = random('gate')
  const newId = prefix => prefix + bytes(16).toString('hex')
  const store = createStore({clock})
  const journal = openJournal({store, clock, moves, versions: [1, 0]})
  const view = journal.view
  const w = {clock, store, journal, view, newId, registry, epoch: 7, revocations: [], found: null, routes: [route()]}

  w.authority = {epoch: () => w.epoch, revocations: () => w.revocations}
  w.bridge = {find: () => (w.found ? {ok: true, ...w.found} : {ok: false, code: 'not_connected'})}
  w.presence = {check: () => ({ok: true, proofClass: 'os-prompt'})}
  w.catalogue = {
    machine: id => (id === machine || id === other ? {account} : null),
    routes: () => w.routes
  }
  w.products = {
    item: (held, {kind, id}) => (TABLE[kind] ? held.row(TABLE[kind], id) : null),
    precheck: () => ({ok: true})
  }
  w.access = {...createAccess({clock, registry, authority: w.authority, bridge: w.bridge, machineId: machine})}
  w.isolation = {...createIsolation({access: w.access})}
  w.limits = {...createLimits({clock, limits, newId})}
  w.activity = {...createActivity({clock, secret: bytes(32)})}
  w.cards = {...createCards({registry, limits})}
  w.routing = {...createRoutes()}
  w.operations = {...createOperations({clock, secret: bytes(32), limits})}
  w.handoffs = {...createHandoffs({clock, access: w.access, presence: w.presence, newId})}
  w.gate = createGate({
    access: w.access,
    isolation: w.isolation,
    registry,
    operations: w.operations,
    limits: w.limits,
    activity: w.activity,
    cards: w.cards,
    routes: w.routing,
    catalogue: w.catalogue,
    products: w.products,
    authority: w.authority,
    clock,
    machineId: machine,
    gates
  })

  // What every entry of the journal starts with.
  const head = ({requester = w.owner, run = null, step = null, operation = null} = {}) => ({
    epoch: w.epoch,
    workspace,
    account,
    requester: actor(requester),
    run,
    step,
    operation
  })
  w.head = head
  w.append = (entries, changes = [], at = {}) =>
    journal.transact(() => ({entries: entries.map(entry => ({...head(at), ...entry})), changes, value: null}))

  w.owner = w.access.stamp(view, channel('app')).requester
  w.portal = w.access.stamp(view, channel('portal')).requester
  w.device = w.access.stamp(view, channel('device')).requester
  w.schedule = w.access.stamp(view, channel('schedule')).requester

  w.set = (name, value) => w.append([{type: 'setting', name, value}])
  w.connection = async over => {
    const record = connectionRecord({scopes: fullGrant(registry), ...over})
    await w.append([{type: 'connection', record}])
    return record
  }
  w.patch = (over, id = connection) => w.append([{type: 'connection', record: {...view.connection(id), ...over}}])
  w.hold = (kind, by, id = connection) =>
    w.patch({holds: [...view.connection(id).holds, {kind, by, at: clock.now()}]}, id)
  w.requester = (via, over) => w.access.stamp(view, channel(via, over)).requester
  w.put = (kind, id, over) => {
    const value = item(kind, id, over)
    return w.append([], [{table: TABLE[kind], id, value}])
  }

  await w.set('connections', true)
  await w.set('hosted', true)
  if (connect) {
    await w.connection()
    w.agent = w.requester('local')
    await w.put('chat', 'chat_agent', {ownerOfChat: actor(w.agent)})
  }
  await w.put('chat', 'chat_1')

  // A CALL of a start by the owner's app, unless a test says otherwise.
  w.call = (over = {}) => {
    const requester = over.requester ?? w.owner
    const via = requester.kind === 'connection' ? 'local' : VIA_OF[requester.kind]
    return {
      point: 'admit',
      channel: channel(via),
      requester,
      entry: 'start',
      action: 'files.write',
      input: {chat: requester.origin === 'none' ? 'chat_1' : 'chat_agent', name: 'a.txt', content: 'x'},
      key: newId('k').slice(0, 22),
      fresh: newId('op_'),
      separateFrom: null,
      chat: null,
      base: null,
      deadline: null,
      minted: false,
      review: false,
      run: newId('run_'),
      origin: null,
      operation: null,
      handoff: null,
      admission: null,
      ask: asks.command,
      ...over
    }
  }

  // The check alone, in a transaction, with nothing stored.
  w.check = call => journal.transact(held => ({value: w.gate.check(held, call)}))

  const opened = (run, at, {kind = 'command', chat = 'chat_1'} = {}) => ({
    type: 'run.opened',
    ...head(at),
    run,
    chat,
    turn: null,
    kind,
    parent: null,
    contract: 1,
    registry: 1,
    asked: [0],
    deadline: null,
    automation: null,
    draftedBy: null
  })
  const stepped = (at, index, action) => ({
    type: 'step.opened',
    ...head({...at, step: index}),
    index,
    action,
    title: 'Step',
    required: true,
    machine: 'none',
    provider: 'none',
    inputRevision: null
  })

  // Stores what the engine would store with a yes.
  w.keep = async (call, answer, {kind, chat, step = 0} = {}) => {
    const at = {requester: call.requester, run: call.run, operation: answer.operation, step}
    const entries = view.run(call.run) ? [] : [opened(call.run, {...at, step: null}, {kind, chat})]
    entries.push(...answer.entries.map(entry => ({...head(at), ...entry})))
    if (answer.operation && !view.steps(call.run).some(found => found.index === step))
      entries.push({...stepped(at, step, call.action), operation: answer.operation})
    await journal.transact(() => ({entries, changes: answer.changes, value: null}))
  }
  w.admit = async (call, options) => {
    const answer = await w.check(call)
    if (!answer.ok) throw new Error('refused: ' + answer.code + ' at ' + answer.check + ' ' + answer.at)
    if (!answer.repeat) await w.keep(call, answer, options)
    return {...answer, run: call.run}
  }

  // One change of state of a step, or of the run with step 'run'.
  w.move = (run, of, to, reason = null) => {
    const from = of === 'run' ? view.run(run).state : view.steps(run).find(step => step.index === of).state
    const at = {run, step: of === 'run' ? null : of}
    return w.append([{type: 'state', of, from, to, reason}], [], at)
  }

  // A run that stands with its own operation, as a turn of luma.ask does once it was admitted.
  w.seedRun = async ({
    requester = w.owner,
    action = 'luma.ask',
    input = {text: 'Please do the next thing.'},
    kind = 'turn',
    review = false,
    epoch = w.epoch,
    chat = requester.origin === 'none' ? 'chat_1' : 'chat_agent'
  } = {}) => {
    const run = newId('run_'),
      operation = newId('op_')
    const via = requester.origin === 'none' ? VIA_OF[requester.kind] : 'local'
    const admission = {
      via,
      connection: requester.origin === 'none' ? 'none' : requester.origin.connection,
      grant: requester.grant,
      epoch,
      registry: 1,
      switches: null,
      standing: 'owner',
      constellation: 'constellation_1',
      review,
      at: clock.now()
    }
    const text = canonical(input),
      id = 'text_' + operation.slice(3)
    const at = {requester, run, operation}
    await journal.transact(() => ({
      entries: [
        opened(run, at, {kind, chat}),
        {
          type: 'operation.reserved',
          ...head(at),
          action,
          version: 1,
          target: {kind: 'none', id: 'none', revision: null},
          digest: 'digest_' + run,
          input: id,
          chat: null,
          origin: 'client',
          keySha: null,
          minted: false,
          separateFrom: null,
          deadline: null,
          base: null,
          commit: null,
          admission
        },
        stepped(at, 0, action)
      ],
      changes: [
        {
          table: 'texts',
          id,
          value: {id, author: requester.author, text, bytes: Buffer.byteLength(text), sha: sha(Buffer.from(text))}
        }
      ],
      value: null
    }))
    return {run, operation, admission, requester}
  }

  // A step that Luma takes itself in a seeded run.
  w.stepCall = (seeded, over) =>
    w.call({
      requester: seeded.requester,
      channel: null,
      run: seeded.run,
      origin: ['step', seeded.run, 1, 'none', 0],
      key: null,
      ...over
    })

  // A tool call that a provider makes inside a seeded run.
  w.bridgeCall = (seeded, over) =>
    w.call({
      requester: bridgeOf(seeded.requester, seeded.run, 'synthetic'),
      run: seeded.run,
      origin: ['bridge', seeded.run, 'op_launch', 'k'.repeat(22)],
      ...over
    })

  // A launch of the run, open until it is settled, and with it the capability of its tool calls.
  w.seedLaunch = async (seeded, {operation = 'op_launch', on = machine, under = seeded.operation} = {}) => {
    const started = launch({
      operation,
      run: seeded.run,
      machine: on,
      provider: 'synthetic',
      workspace,
      requester: actor(seeded.requester),
      actor: actor(seeded.requester)
    })
    await w.append([{type: 'launch.intended', launch: started, attempt: 1, label: null}], [], {
      requester: seeded.requester,
      run: seeded.run,
      step: 0,
      operation: under
    })
    w.found = {run: seeded.run, launch: operation}
  }

  // A model call of the run on a host, which may narrow where what was read can go.
  w.seedCall = async (seeded, {host = machine, restrictedTo = 'none'} = {}) => {
    const id = newId('call_')
    const entry = callIntended({call: id, restrictedTo, route: modelRoute({host})})
    await journal.transact(() => ({
      entries: [
        {...entry, ...head({requester: seeded.requester, run: seeded.run, step: 0, operation: seeded.operation})}
      ],
      changes: [],
      value: null
    }))
    return id
  }

  // The card of an answer, raised through the real handoffs, with its step and run moved to waiting.
  w.raise = async (call, answer, {step = 0, wait = true} = {}) => {
    const at = {requester: call.requester, run: call.run, operation: answer.operation, step}
    const id = await journal.transact(held => {
      const made = w.handoffs.raise(held, {run: call.run, step, operation: answer.operation, ...answer.raise})
      if (!made.ok) throw new Error('not raised: ' + made.code)
      const entries = made.entries.map(entry => ({...head(at), ...entry}))
      if (wait && held.run(call.run).state === 'running')
        entries.push(
          {type: 'state', ...head(at), of: step, from: 'running', to: 'waiting', reason: null},
          {type: 'state', ...head({...at, step: null}), of: 'run', from: 'running', to: 'waiting', reason: null}
        )
      return {entries, changes: made.changes, value: made.handoff}
    })
    return view.handoff(id)
  }

  w.answer = async (handoff, {decision = 'approve', requester = w.owner, via, over, ...more} = {}) => {
    const made = await journal.transact(held => {
      const found = w.handoffs.answer(held, {
        handoff: handoff.id,
        digest: handoff.digest,
        decision,
        choice: null,
        text: null,
        shown: [],
        requester,
        channel: channel(via ?? VIA_OF[requester.kind], over),
        ...more
      })
      const at = {requester, run: handoff.run, step: handoff.step, operation: handoff.operation}
      return {
        entries: found.entries.map(entry => ({...head(at), ...entry})),
        changes: found.changes ?? [],
        value: found
      }
    })
    return made
  }

  w.pressCall = (handoff, {requester = w.owner, decision = 'approve', digest = handoff.digest, ...over} = {}) =>
    w.call({
      point: 'press',
      requester,
      entry: 'answer',
      action: null,
      input: {handoff: handoff.id, digest, decision, choice: null, text: null, shown: []},
      handoff: handoff.id,
      key: null,
      run: handoff.run,
      ask: null,
      ...over
    })
  w.press = (handoff, options) => w.check(w.pressCall(handoff, options))

  // Stores what the engine stores with a press that passed: its entries, its rows and the step of a commit.
  w.keepPress = async (handoff, answer, {requester = w.owner, step = 1} = {}) => {
    const at = {requester, run: handoff.run, operation: answer.operation, step}
    const entries = answer.entries.map(entry => ({...head(at), ...entry}))
    if (entries.some(entry => entry.type === 'operation.reserved'))
      entries.push({...stepped(at, step, 'notes.save'), operation: answer.operation})
    await journal.transact(() => ({entries, changes: answer.changes, value: null}))
  }

  // The same call at a later point, as the engine asks it from the journal.
  w.later = (call, answer, point, over) => ({
    ...call,
    point,
    channel: null,
    operation: answer.operation,
    key: null,
    ask: null,
    admission: answer.admission,
    ...over
  })

  // A staged draft of a change to a note: the admitted call, then the draft's entry and row.
  w.stageDraft = async ({requester = w.owner, note = 'note_1', over, ...options} = {}) => {
    if (!view.row('notes', note)) await w.put('note', note)
    const input = {note, base_revision: 1, content: 'new text'}
    const call = w.call({requester, action: 'notes.draft.change', input, ask: asks.draft, ...over})
    const answer = await w.admit(call, options)
    const draft = 'draft_' + answer.operation.slice(3),
      patch = 'text_patch_' + answer.operation.slice(3),
      digest = patchDigest(input),
      expires = clock.now() + limits.drafts.days * 86_400_000
    const text = canonical(input)
    await journal.transact(() => ({
      entries: [
        {
          type: 'draft.staged',
          ...head({requester, run: call.run, step: 0, operation: answer.operation}),
          draft,
          patchDigest: digest,
          expires,
          base: 1,
          target: {kind: 'note', id: note, revision: 1},
          patch,
          author: requester.author
        }
      ],
      changes: [
        {
          table: 'texts',
          id: patch,
          value: {
            id: patch,
            author: requester.author,
            text,
            bytes: Buffer.byteLength(text),
            sha: sha(Buffer.from(text))
          }
        },
        {
          table: 'drafts',
          id: draft,
          value: item('draft', draft, {
            author: requester.author,
            draftOf: requester.origin === 'none' ? 'none' : requester.origin.connection,
            body: {note, patchDigest: digest, diagrams: [], published: null}
          })
        }
      ],
      value: null
    }))
    return {draft, patchDigest: digest, call, answer}
  }

  return w
}
