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

export function createHarness() {
  const clock = {now: () => 1_000_000}
  const rows = {operations: new Map(), texts: new Map(), handoffs: new Map(), runs: new Map()}
  const view = {
    operation: id => rows.operations.get(id) ?? null,
    text: id => rows.texts.get(id) ?? null,
    handoff: id => rows.handoffs.get(id) ?? null,
    run: id => rows.runs.get(id) ?? null,
    connection: () => ({label: 'Agent', reportedName: 'agent', door: 'local', switches: null, holds: []}),
    row: () => null,
    chat: () => null,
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
        actions: new Set(registry.actions.map(row => row.id)),
        scopes: new Set(registry.actions.flatMap(row => [row.scope, row.second])),
        targets: new Map(),
        providers: 'all',
        universes: 'all',
        automations: 'all'
      })
    },
    isolation: {mayRead: () => true},
    registry,
    operations,
    limits: {
      admit: () => ({ok: true}),
      fits: () => ({ok: true}),
      reserve: () => ({reservation: 'reservation_1', entries: []})
    },
    activity: {refused: () => ({entries: []})},
    cards: createCards({registry, limits}),
    routes: {},
    catalogue: {machine: () => ({account}), routes: () => []},
    products: {item: () => null, precheck: () => ({ok: true})},
    authority: {epoch: () => 7},
    clock,
    machineId: 'coordinator_1'
  })

  let count = 0
  // A step of a luma.ask that the owner pressed: for the owner, or for a connected agent. flagged says that text
  // from outside came into the turn before the step was asked for.
  function step(action, input, {requester = owner, flagged = false} = {}) {
    const run = 'run_' + ++count
    const ask = {operation: 'op_ask_' + count, action: 'luma.ask', input: 'text_ask_' + count}
    const connected = requester.origin === 'none' ? 'none' : requester.origin.connection
    ask.admission = {via: connected === 'none' ? 'app' : 'local', connection: connected, epoch: 7, review: false}
    rows.operations.set(ask.operation, ask)
    rows.texts.set(ask.input, {text: JSON.stringify({text: 'Please do the next thing.'})})
    rows.runs.set(run, {
      operation: ask.operation,
      kind: 'turn',
      restrictedTo: 'none',
      addresses: [],
      operations: [],
      calls: [],
      launches: [],
      handoffs: [],
      review: false,
      stop: null,
      chat: null
    })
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
      origin: ['step', run, 0],
      operation: null,
      handoff: null,
      admission: null,
      ask: null,
      about: null
    })
    if (answer.ok && answer.changes.length) keep(answer, action, requester, run)
    return {...answer, run}
  }

  // What the journal would hold after the append of a yes.
  function keep(answer, action, requester, run) {
    for (const change of answer.changes) rows[change.table].set(change.id, change.value)
    const reserved = answer.entries.find(entry => entry.type === 'operation.reserved')
    rows.operations.set(answer.operation, {
      ...reserved,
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
    const handoff = {...raised, id: 'hand_' + operation, operation, run, card: null, state: 'open'}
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

  return {view, gate, step, raise, press}
}
