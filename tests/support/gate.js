// The real gate, registry, cards and operations over a view of plain maps. Access, isolation, limits, the
// catalogue and the products answer yes, so that a test sees what the row and the card make of a call.
import {createRegistry, toolRows} from '../../hub/action-registry.js'
import {todayRows} from '../../hub/action-rows-today.js'
import {createCards} from '../../hub/engine-cards.js'
import {actor, limits} from '../../hub/engine-contract.js'
import {createGate} from '../../hub/engine-gate.js'
import {createOperations} from '../../hub/engine-operations.js'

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
    routes: over.routes ?? {},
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
