// One small world: the shipped parts joined over the scripted store, clock, random source, models and machines.
//
//   ids                       {account, workspace, constellation, coordinator, desk, laptop, note, other, workflow, chat}
//   await createWorld({at, epoch, lines, pages, rows, parts})
//     lines: model script (models.js). pages: {address: {text} | {code} | {hold: true, text}}.
//     web: clock => a web port of the test's own in place of the scripted pages, such as the real reader.
//     rows: {table: [row]} seeded beside two notes (ids.note, ids.other), an empty chat (ids.chat) and a workflow (ids.workflow: a claude step on
//           desk, a person's step, a codex step on laptop). Make rows with row() and workflow().
//     parts: {journal: real => part, turns: real => part, machine: real => part, gate: real => part} for a test that needs a fault or work that goes on late.
//     reviews: {action: {connection, owner}} replaces the press rule of that registry row.
//     kinds: clock => [KINDFILE] shipped product files beside the notes. The scripted kind leaves their kinds and
//            actions to them.
//     machines: the list of machines in place of machineList(). gates: what createGates of connector-gates.js
//            answers, for the gate: without it no standing grant is honoured.
//   Machines: coordinator (model routes 'route-model' api and 'route-local' local), desk (claude, with bridge),
//   laptop (codex, no bridge). Connections are on, with one local connection 'agent' granted all but the owner scope.
//
//   world.owner / world.agent     {channel, requester}. The owner channel carries the proof of a press.
//   world.start(action, input, {by, key, wait, ...})   contract.start; a fresh key unless given. Moves the clock.
//   world.ask(text, {by, ...input})                    start('luma.ask', {text, ...})
//   world.answer(result | handoffId, decision = 'approve', {by, choice, text})   the press on the card
//   world.call(entry, input, {by})    any other entry: inspect, stop, pause, continue, steer, withdraw
//   world.tool(channel, {tool, input})   a tool call (bridge channel: {via: 'bridge', capability, peer})
//   world.done(promise)    moves the clock in steps until it settles. world.settle(): lets work run, time stands.
//   world.clock, .store, .models, .machines, .web (.fetched, .release()), .presence (.deny), .authority (.raise(),
//   .revoke(row)), .products (.reads, .scripted.{precheck, read, change} to replace)
//   world.engine, .parts, .view    of the engine that runs now
//   world.entries(type?)   journal entries in the store. world.store.counts() and .fault() for writes.
//   await world.restart({crash = true, recover = true, parts})    new engine over the same store; machines go on
//   await world.close()
//
// Of the scripted product kind (every row and action but notes): diagrams.query without input.diagram answers that two
// items fit, until a choice is given.
import {createHash} from 'node:crypto'
import {contractVersion, limits, moves} from '../../hub/engine-contract.js'
import {newId as identityId, sha} from '../../hub/engine-identity.js'
import {engineParts} from '../../hub/engine-parts.js'
import {notesKind} from '../../hub/products-notes.js'
import {clock as scripted, random as stream} from './clock.js'
import {connection, item} from './journal-entries.js'
import {machines as fleet} from './machines.js'
import {models as modelPort} from './models.js'
import {createStore} from './store.js'

const uuid = (group, n) => group + '-0000-4000-8000-' + String(n).padStart(12, '0')
export const ids = Object.freeze({
  account: uuid('acc00000', 1),
  workspace: uuid('3045ace0', 1),
  constellation: uuid('c0457e11', 1),
  coordinator: uuid('a11ce000', 1),
  desk: uuid('a11ce000', 2),
  laptop: uuid('a11ce000', 3),
  note: uuid('0e000000', 1),
  other: uuid('0e000000', 2),
  workflow: uuid('f1000000', 1),
  chat: uuid('c4a70000', 1)
})
const owns = {kind: 'owner', id: ids.account, label: 'none'}

export const row = (kind, id, title, body, extra = {}) =>
  item(id, {kind, title, body, account: ids.account, workspace: ids.workspace, author: owns, ...extra})

const node = (id, kind, more = {}) => ({
  id,
  kind,
  title: 'Node ' + id,
  instructions: '',
  machine: null,
  provider: null,
  model: null,
  mode: null,
  needs: [],
  ...more
})
export const stepNode = (id, machine, provider, more = {}) =>
  node(id, 'step', {instructions: 'Do ' + id + '.', machine, provider, ...more})
export const personNode = id => node(id, 'human', {instructions: 'Say whether to go on.'})
export const resultNode = id => node(id, 'result')
// The nodes in a chain, unless arrows [{from, to}] are given.
export const workflow = (id, nodes, arrows = nodes.slice(1).map((to, n) => ({from: nodes[n].id, to: to.id}))) =>
  row('automation', id, 'Workflow', {id, revision: 1, nodes, arrows, lines: [], layout: {}})

const route = (host, name, type, holds, more = {}) => ({
  id: 'route-' + name,
  provider: name,
  connection: 'pc-' + name,
  type,
  host,
  model: 'model-' + name,
  effort: null,
  holds,
  permissions: ['default'],
  takes: {images: false, audio: false, tools: true, schema: false},
  context: 100000,
  price: 'unpriced',
  cap: 'bounded',
  bridge: false,
  revision: 'r1',
  seenAt: null,
  found: 'yes',
  ready: 'yes',
  allowed: 'yes',
  available: 'yes',
  reason: null,
  ...more
})
// The three machines. A world over a real host names its own coordinator and account.
export const machineList = (own = ids.coordinator, account = ids.account) => [
  {
    id: own,
    name: 'Hub',
    account,
    providers: [route(own, 'model', 'api', ['reasoning-only']), route(own, 'local', 'local', ['reasoning-only'])]
  },
  {
    id: ids.desk,
    name: 'Desk',
    account,
    actions: ['timer', 'volume', 'open_url'],
    providers: [route(ids.desk, 'claude', 'cli', ['machine-run'], {bridge: true})]
  },
  {
    id: ids.laptop,
    name: 'Laptop',
    account,
    providers: [route(ids.laptop, 'codex', 'cli', ['machine-run'])]
  }
]

// ---- the three tiny ports

function webPort(pages, clock) {
  const fetched = [],
    held = []
  return {
    fetched,
    release() {
      for (const resolve of held.splice(0)) resolve()
    },
    async fetch(address) {
      fetched.push(address)
      const page = pages[address]
      if (!page) return {ok: false, code: 'unsupported'}
      if (page.hold) await new Promise(resolve => held.push(resolve))
      if (page.code) return {ok: false, code: page.code}
      const bytes = Buffer.from(page.text)
      const sum = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
      return {ok: true, text: page.text, bytes: bytes.length, sha: sum, at: clock.now()}
    }
  }
}
function presencePort() {
  const port = {
    deny: false,
    check: channel => ({ok: !port.deny && !!channel.proof, proofClass: channel.proof ?? 'none'})
  }
  return port
}
function authorityPort(epoch) {
  const revocations = []
  return {
    epoch: () => epoch,
    revocations: () => structuredClone(revocations),
    raise: () => ++epoch,
    revoke: revocation => void revocations.push(structuredClone(revocation))
  }
}

// ---- the product port: the shipped notes file, and one scripted kind for every other row

const tables = {
  universe: 'universes',
  'universe-entry': 'universes',
  automation: 'automations',
  chat: 'chats',
  file: 'files',
  schedule: 'schedules',
  goal: 'goals'
}
function scriptedKind(clock, actions, taken) {
  const given = (ref, value) => ({
    kind: ref.kind,
    author: owns,
    at: clock.now(),
    value,
    source: {kind: ref.kind, id: ref.id, revision: 1, sha: sha(value)},
    restrictedTo: 'none',
    partial: false,
    omitted: 0,
    sources: []
  })
  // What a change wrote, by its operation: a row of its own in 'goals'.
  const made = (view, operation) => view.row('goals', 'done_' + operation.slice(3))
  const file = {
    name: 'scripted',
    kinds: Object.keys(tables).filter(kind => !taken.includes(kind)),
    actions,
    item: (view, {kind, id}) => view.row(tables[kind], id) ?? null,
    at: (view, ref) => file.item(view, ref),
    precheck(view, {row, input, choice}) {
      if (row.id !== 'diagrams.query' || input.diagram !== undefined || choice !== null) return {ok: true}
      const candidates = ['First', 'Second'].map(title =>
        given({kind: 'note', id: 'fits-' + title.toLowerCase()}, {title})
      )
      return {ok: false, code: 'ambiguous', place: 'query', candidates, at: null}
    },
    read(view, {action, input, choice}) {
      const data = [given({kind: 'file', id: 'read-' + action}, {title: action, input, choice: choice ?? null})]
      return {ok: true, data, omitted: 0, cursor: null, evidence: {kind: 'digest', ref: action, sha: sha(data)}}
    },
    change(view, {command, author}) {
      const input = command.input ?? JSON.parse(view.text(command.textId).text)
      const value = row('goal', 'done_' + command.operation.slice(3), command.action, input, {
        operation: command.operation,
        digest: command.digest,
        author
      })
      const evidence = {kind: 'revision', ref: value.id, sha: sha(value.body)}
      return {ok: true, changes: [{table: 'goals', id: value.id, value}], revision: 1, evidence, data: []}
    },
    readBack(view, {operation}) {
      const found = made(view, operation)
      return found && {revision: found.revision, sha: sha(found.body)}
    },
    find(view, operation) {
      const found = made(view, operation)
      if (!found) return null
      const {id, revision, digest, body} = found
      return {target: {kind: 'goal', id, revision}, revision, sha: sha(body), digest}
    }
  }
  return file
}

function productPort(clock, registry, more) {
  const shipped = [notesKind({clock}), ...more]
  const named = shipped.flatMap(file => file.actions)
  const others = registry.actions.map(action => action.id).filter(id => !named.includes(id))
  const scriptedFile = scriptedKind(
    clock,
    others,
    shipped.flatMap(file => file.kinds)
  )
  const port = engineParts.products({kinds: [...shipped, scriptedFile]})
  const counted = {
    ...port,
    reads: 0,
    scripted: scriptedFile,
    read(view, request) {
      counted.reads++
      return port.read(view, request)
    }
  }
  return counted
}

// ---- the world

function agentRecord(registry, rows) {
  const scopes = new Map()
  for (const {id, scope} of registry.actions) {
    if (scope === 'owner') continue
    if (!scopes.has(scope)) scopes.set(scope, [])
    scopes.get(scope).push(id)
  }
  const onMachines = ['machines:read', 'devices:propose', 'tasks:run', 'interactive:propose']
  const automations = rows.automations.map(held => sha(held.body))
  return connection({
    id: 'conn_agent',
    account: ids.account,
    confirmedBy: ids.account,
    constellation: ids.constellation,
    label: 'agent',
    scopes: [...scopes].map(([scope, actions]) => ({
      scope,
      targets: onMachines.includes(scope) ? [ids.desk, ids.laptop] : 'none',
      providers:
        scope === 'tasks:run'
          ? [
              {machine: ids.desk, provider: 'claude'},
              {machine: ids.laptop, provider: 'codex'}
            ]
          : 'none',
      universes: 'none',
      automations: scope.startsWith('automation:') ? automations : 'none',
      actions
    }))
  })
}

const never = () => new Promise(() => {})
// A port as one engine sees it. After a restart it answers nothing to the engine before, also not to a call in flight.
function guard(port, door, dead = {}) {
  const held = value => {
    if (typeof value?.then === 'function')
      return value.then(
        done => (door.shut ? never() : done),
        error => (door.shut ? never() : Promise.reject(error))
      )
    if (typeof value?.[Symbol.asyncIterator] !== 'function') return value
    return {
      [Symbol.asyncIterator]() {
        const from = value[Symbol.asyncIterator]()
        return {
          next: () => (door.shut ? never() : held(from.next())),
          return: async given => (await from.return?.(given)) ?? {done: true}
        }
      }
    }
  }
  return Object.fromEntries(
    Object.entries(port).map(([name, fn]) => [
      name,
      typeof fn === 'function' ? (...args) => (door.shut ? (dead[name] ?? never)() : held(fn.apply(port, args))) : fn
    ])
  )
}

export async function createWorld({
  at = 1_796_083_200_000,
  epoch = 1,
  lines,
  pages = {},
  web: ownWeb = null,
  rows = {},
  parts: swaps = {},
  reviews = {},
  kinds = () => [],
  machines: listed = machineList(),
  gates = null
} = {}) {
  const clock = scripted({at}),
    random = stream('world'),
    store = createStore({clock}),
    newId = prefix => identityId(prefix, random),
    secret = Buffer.alloc(32, 7)
  // reviews: {action: review} replaces the press rule of a row, for the few titles that no shipped row meets.
  const registry = engineParts.registry(
    [...engineParts.toolRows, ...engineParts.todayRows].map(one =>
      reviews[one.id] ? {...one, review: reviews[one.id]} : one
    )
  )
  const seeded = {
    ...rows,
    notes: [
      row('note', ids.note, 'Release plan', {text: 'The release goes out after QA.', diagrams: [], published: null}),
      row('note', ids.other, 'Travel list', {text: 'Pack the charger.', diagrams: [], published: null}),
      ...(rows.notes ?? [])
    ],
    chats: [row('chat', ids.chat, 'Planning', {rows: []}), ...(rows.chats ?? [])],
    automations: [
      workflow(ids.workflow, [
        stepNode('n1', ids.desk, 'claude'),
        personNode('n2'),
        stepNode('n3', ids.laptop, 'codex'),
        resultNode('n4')
      ]),
      ...(rows.automations ?? [])
    ]
  }
  const models = modelPort(lines, {clock}),
    web = ownWeb ? ownWeb(clock) : webPort(pages, clock),
    presence = presencePort(),
    authority = authorityPort(epoch),
    products = productPort(clock, registry, kinds(clock))
  let current = null
  const machines = fleet(listed, {
    clock,
    epoch,
    may: operation => current.engine.may(operation),
    bridgeCall: (channel, call) => tool(channel, call)
  })

  function start() {
    const door = {shut: false}
    const shut = () => {
      if (door.shut) throw new Error('writer_held')
    }
    const ownStore = {
      open() {
        shut()
        return store.open()
      },
      async append(batch) {
        shut()
        return store.append(batch)
      },
      close() {
        shut()
        store.close()
      }
    }
    const time = guard(clock, door, {now: clock.now, every: () => () => {}})
    const ports = {
      store: ownStore,
      clock: time,
      random,
      newId,
      secret,
      machineId: ids.coordinator,
      link: guard(machines.link, door),
      models: guard(models, door),
      products,
      web: guard(web, door),
      catalogue: guard(machines.catalogue, door, {
        list: () => [],
        routes: () => [],
        machine: () => null,
        refresh: never
      }),
      presence,
      authority
    }
    const made = engineParts,
      {link, catalogue} = ports
    const parts = {registry}
    const swap = (name, real) => swaps[name]?.(real) ?? real
    parts.journal = swap('journal', made.journal({store: ownStore, clock: time, moves, versions: [contractVersion]}))
    parts.bridge = made.bridge({random, clock: time})
    const {bridge} = parts
    const access = (parts.access = made.access({
      clock: time,
      random,
      registry,
      authority,
      bridge,
      machineId: ids.coordinator
    }))
    const isolation = (parts.isolation = made.isolation({access}))
    const operations = (parts.operations = made.operations({clock: time, secret, limits}))
    parts.limits = made.limits({clock: time, limits, newId})
    parts.activity = made.activity({clock: time, secret})
    const cards = (parts.cards = made.cards({registry, limits}))
    const routes = (parts.routes = made.routes({clock: time}))
    parts.context = made.context({isolation, access, registry, products, clock: time})
    const handoffs = (parts.handoffs = made.handoffs({
      clock: time,
      access,
      operations,
      cards,
      presence,
      newId,
      limits
    }))
    parts.gate = made.gate({
      access,
      isolation,
      registry,
      operations,
      limits: parts.limits,
      activity: parts.activity,
      cards,
      routes,
      catalogue,
      products,
      authority,
      clock: time,
      machineId: ids.coordinator,
      gates
    })
    parts.gate = swap('gate', parts.gate)
    parts.turns = swap(
      'turns',
      made.turns({
        context: parts.context,
        routes,
        limits: parts.limits,
        models: ports.models,
        catalogue,
        registry,
        newId,
        clock: time
      })
    )
    parts.machine = swap(
      'machine',
      made.machine({
        access,
        isolation,
        products,
        handoffs,
        cards,
        routes,
        bridge,
        link,
        catalogue,
        clock: time,
        newId,
        limits
      })
    )
    parts.scheduler = made.scheduler()
    parts.control = made.control({clock: time, operations, handoffs, limits})
    parts.reconcile = made.reconcile({link, models: ports.models, products, clock: time, newId})
    const engine = (parts.engine = made.engine({ports, parts}))
    parts.contract = made.contract({engine, parts, ports})
    parts.stamp = made.stamp({parts})
    parts.toolCall = made.toolCall({contract: parts.contract, parts})
    return {door, parts, engine}
  }
  current = start()

  // The setting, the agent's connection and the rows, in one write.
  const head = {
    epoch,
    workspace: ids.workspace,
    account: ids.account,
    run: null,
    step: null,
    operation: null,
    requester: {
      kind: 'coordinator',
      id: ids.coordinator,
      account: ids.account,
      machine: ids.coordinator,
      grant: 'none',
      origin: 'none'
    }
  }
  await current.parts.journal.transact(
    () => ({
      entries: [
        {...head, type: 'setting', name: 'connections', value: true},
        {...head, type: 'connection', record: agentRecord(registry, seeded)}
      ],
      changes: Object.entries(seeded).flatMap(([table, list]) => list.map(value => ({table, id: value.id, value})))
    }),
    {flush: true, lane: 'owner'}
  )

  const person = {
    account: {id: ids.account, standing: 'owner'},
    constellation: ids.constellation,
    workspace: ids.workspace,
    machine: ids.coordinator
  }
  const stamped = channel => ({
    channel,
    get requester() {
      const answer = current.parts.stamp(channel)
      if (!answer.ok) throw new Error('world: stamp ' + answer.code)
      return answer.requester
    }
  })
  const owner = stamped({via: 'app', ...person, proof: 'os-prompt'})
  const agent = stamped({via: 'local', ...person, label: 'agent', deviceClass: 'hub', shares: 0, insideRun: false})

  const settle = async () => {
    for (let i = 0; i < 40; i++) await clock.advance(0)
  }
  // Time stands while work can go on by itself. Only a call that waits on the clock moves it.
  async function done(promise, {ms = 120000} = {}) {
    let there = false
    const end = () => {
      there = true
    }
    promise.then(end, end)
    for (let passed = 0; ; passed += 100) {
      for (let i = 0; i < 40 && !there; i++) await clock.advance(0)
      if (there) return promise
      if (passed >= ms) throw new Error('world: no reply in ' + ms + ' ms of the clock')
      await clock.advance(100)
    }
  }
  const tool = (channel, call) => {
    const from = current.parts.stamp(channel)
    if (!from.ok) return Promise.resolve({ok: false, code: from.code})
    const signal = new AbortController().signal
    return current.parts.toolCall({channel, requester: from.requester, signal, ...call})
  }
  const call = (entry, input, {by = owner, signal = new AbortController().signal} = {}) =>
    done(current.parts.contract[entry]({channel: by.channel, requester: by.requester, input, signal}))
  let keys = 0
  const startRun = (action, input = {}, {by = owner, signal, ...more} = {}) =>
    call('start', {action, input, key: uuid('4e700000', ++keys), ...more}, {by, signal})

  function answer(card, decision = 'approve', {by = owner, choice = null, text = null, shown = []} = {}) {
    const {view} = current.parts.journal
    const id = typeof card === 'string' ? card : card.waiting?.handoff
    const handoff = view.handoff(id)
    if (!handoff) throw new Error('world: no card ' + id)
    return call('answer', {handoff: id, digest: handoff.digest, decision, choice, text, shown}, {by})
  }

  async function restart({crash = true, recover = true, parts} = {}) {
    current.door.shut = true
    if (crash) store.crash()
    else store.close()
    if (parts) swaps = parts
    current = start()
    if (recover) await done(current.engine.recover())
    return current.engine
  }

  const entries = type =>
    store
      .bytes()
      .toString()
      .split('\n')
      .filter(Boolean)
      .flatMap(line => JSON.parse(line).entries)
      .filter(entry => !type || entry.type === type)

  return {
    ids,
    owner,
    agent,
    clock,
    store,
    models,
    machines,
    web,
    presence,
    authority,
    products,
    newId,
    secret,
    get engine() {
      return current.engine
    },
    get parts() {
      return current.parts
    },
    get view() {
      return current.parts.journal.view
    },
    start: startRun,
    ask: (text, {by, wait, ...input} = {}) => startRun('luma.ask', {text, ...input}, {by, wait}),
    answer,
    call,
    tool,
    done,
    settle,
    entries,
    restart,
    async close() {
      current.engine.close()
      await current.parts.journal.close()
    }
  }
}
