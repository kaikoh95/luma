// Contract Q: who may do what (hub/connections.js), over the real journal on the store in memory.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registry} from '../../hub/action-registry.js'
import {createAccess} from '../../hub/connections.js'
import {digestOf} from '../../hub/connector-standing.js'
import {bridgeOf, contractVersion, limits, moves, scopes as allScopes} from '../../hub/engine-contract.js'
import {openJournal} from '../../hub/engine-journal.js'
import * as make from '../support/journal-entries.js'
import {createStore} from '../support/store.js'
import {clock} from '../support/clock.js'

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ACCOUNT = uuid(1),
  OTHER = uuid(2),
  MACHINE = uuid(10),
  SECOND = uuid(11),
  HERE = uuid(12)
const yes = {passport: true, owner: true}

const record = x => make.connection({account: ACCOUNT, confirmedBy: ACCOUNT, device: MACHINE, ...x})
const grant = (scope, x) => ({
  scope,
  targets: 'none',
  providers: 'none',
  universes: 'none',
  automations: 'none',
  actions: [],
  ...x
})
const notes = x => grant('notes:read', {actions: ['notes.read', 'notes.search'], ...x})
const tasks = x => grant('tasks:run', {actions: ['tasks.run'], ...x})
const full = () => [notes(), tasks(), grant('ask', {actions: ['luma.ask', 'luma.continue']})]
const hold = (kind, by) => ({kind, by, at: 1})

const channel = (via, x) => ({
  via,
  account: {id: ACCOUNT, standing: 'owner'},
  constellation: 'c-1',
  workspace: 'ws-1',
  machine: MACHINE,
  deviceClass: 'desktop',
  shares: 0,
  label: null,
  handle: null,
  capability: null,
  peer: null,
  insideRun: false,
  proof: null,
  ...x
})

async function world({store = null} = {}) {
  const time = clock({at: 1000})
  store ??= createStore({clock: time})
  const journal = openJournal({store, clock: time, moves, versions: [contractVersion]})
  const revocations = []
  let found = {ok: false}
  const bridge = {find: (capability, peer) => (capability === 'cap' && peer?.pid === 7 ? found : {ok: false})}
  const access = createAccess({
    clock: time,
    registry,
    authority: {revocations: () => revocations},
    bridge,
    machineId: HERE
  })
  const write = entries =>
    journal.transact(() => ({
      entries: entries.map(entry =>
        make.head(entry, {requester: make.ownerRef, run: null, step: null, operation: null, ...entry})
      )
    }))
  const put = (...records) => write(records.map(value => ({type: 'connection', record: value})))
  // What a change says is written, and the change's answer is given back.
  const change = async args => {
    const answer = access.change(journal.view, args)
    if (answer.entries.length) await write(answer.entries)
    return answer
  }
  return {
    time,
    store,
    journal,
    view: journal.view,
    access,
    write,
    put,
    change,
    revocations,
    bridged: value => (found = value),
    state: (id = 'conn_a') => access.stateOf(journal.view, id),
    stored: (id = 'conn_a') => journal.view.connection(id),
    rightsOf: (ch = channel('local', {label: 'mine'})) => {
      const stamped = access.stamp(journal.view, ch)
      assert.equal(stamped.ok, true)
      return access.rights(journal.view, stamped.requester)
    }
  }
}
const names = set => [...set].sort()
const holdsOf = (w, id) => w.stored(id).holds.map(h => h.by)

test('a channel that carries a requester or any other extra field is refused with invalid_input', async () => {
  const w = await world()
  for (const field of ['requester', 'door']) {
    const answer = w.access.stamp(w.view, {...channel('app'), [field]: {}})
    assert.deepEqual([answer.ok, answer.code, answer.at], [false, 'invalid_input', field])
  }
})

test('the app, the portal, a device and a schedule each give a requester of their own kind', async () => {
  const w = await world()
  const made = [
    [channel('app'), 'coordinator', MACHINE],
    [channel('portal', {handle: 'web_1'}), 'web', 'web_1'],
    [channel('device'), 'device', MACHINE],
    [channel('schedule', {handle: 'sched_1'}), 'schedule', 'sched_1']
  ].map(([ch, kind, id]) => {
    const {requester} = w.access.stamp(w.view, ch)
    assert.deepEqual([requester.kind, requester.id, requester.origin], [kind, id, 'none'])
    return requester.kind
  })
  assert.equal(new Set(made).size, 4)
})

test("a schedule channel without its schedule's ID is not_connected", async () => {
  const w = await world()
  for (const handle of [null, 'none']) {
    const answer = w.access.stamp(w.view, channel('schedule', {handle}))
    assert.deepEqual([answer.ok, answer.code], [false, 'not_connected'])
  }
})

test("a provider's tool call acts for the run that its capability and first process name", async () => {
  const w = await world()
  const ref = {...make.actorRef, account: ACCOUNT, machine: MACHINE}
  const x = {requester: ref, run: 'run_1', operation: 'op_1'}
  await w.write([
    make.reserved({...x, step: null, admission: make.admission()}),
    make.runOpened(x),
    make.launchIntended({
      ...x,
      step: 0,
      launch: make.launch({operation: 'op_launch', requester: ref, actor: ref})
    })
  ])
  w.bridged({ok: true, run: 'run_1', launch: 'op_launch'})
  const call = x => channel('bridge', {capability: 'cap', peer: {pid: 7, path: '/synthetic'}, ...x})
  const {requester} = w.access.stamp(w.view, call())
  assert.deepEqual(
    [requester.kind, requester.id, requester.origin, requester.author],
    ['run', 'run_1', {connection: 'conn_a', grant: 2}, {kind: 'provider', id: 'synthetic', label: 'none'}]
  )
  for (const wrong of [call({capability: 'other'}), call({peer: {pid: 8, path: '/synthetic'}})])
    assert.equal(w.access.stamp(w.view, wrong).code, 'not_connected')
})

test('the local door finds a connection by label, the paired by device and label, the hosted by its ID', async () => {
  const w = await world()
  await w.put(
    record({id: 'conn_local', label: 'mine'}),
    record({id: 'conn_paired', door: 'paired', label: 'mine', device: SECOND}),
    record({id: 'conn_hosted', door: 'hosted', label: 'mine', device: 'none'})
  )
  const id = ch => w.access.find(w.view, ch)?.id ?? null
  assert.equal(id(channel('local', {label: 'mine'})), 'conn_local')
  assert.equal(id(channel('paired', {label: 'mine', machine: SECOND})), 'conn_paired')
  assert.equal(id(channel('paired', {label: 'mine', machine: MACHINE})), null)
  assert.equal(id(channel('hosted', {handle: 'conn_hosted', machine: 'none'})), 'conn_hosted')
  assert.equal(id(channel('hosted', {handle: 'conn_local', label: 'mine'})), null)
})

test('a door never finds a connection of another door or of another account', async () => {
  const w = await world()
  await w.put(
    record({id: 'conn_paired', door: 'paired', label: 'phone'}),
    record({id: 'conn_other', account: OTHER, label: 'theirs'})
  )
  assert.equal(w.access.find(w.view, channel('local', {label: 'phone'})), null)
  assert.equal(w.access.find(w.view, channel('hosted', {handle: 'conn_paired'})), null)
  assert.equal(w.access.find(w.view, channel('local', {label: 'theirs'})), null)
  assert.equal(w.access.stamp(w.view, channel('local', {label: 'theirs'})).code, 'not_connected')
})

test('a new connection with the label of an ended one is the one that its door finds', async () => {
  const w = await world()
  await w.put(record({id: 'conn_old', base: 'ended'}), record({id: 'conn_new'}))
  assert.equal(w.access.find(w.view, channel('local', {label: 'mine'})).id, 'conn_new')
})

test('Connections and the hosted door are off until the owner turns them on', async () => {
  const w = await world()
  assert.deepEqual(w.access.settings(w.view), {connections: false, hosted: false})
  await w.write(w.access.set(w.view, {name: 'connections', value: true, confirmed: yes}).entries)
  assert.deepEqual(w.access.settings(w.view), {connections: true, hosted: false})
})

test('turning Connections on needs both confirmations, and turning it off needs none', async () => {
  const w = await world()
  const set = (value, confirmed) => w.access.set(w.view, {name: 'connections', value, confirmed})
  for (const confirmed of [undefined, {owner: true}, {passport: true}]) {
    const answer = set(true, confirmed)
    assert.deepEqual([answer.ok, answer.code, answer.entries], [false, 'needs_person', []])
  }
  assert.equal(set(true, yes).ok, true)
  assert.deepEqual(set(false, undefined).entries, [{type: 'setting', name: 'connections', value: false}])
})

test('a setting with another name, or a value that is not on or off, is refused', async () => {
  const w = await world()
  const set = (name, value) => w.access.set(w.view, {name, value, confirmed: yes})
  const other = set('telemetry', true)
  assert.deepEqual([other.code, other.at, other.entries], ['invalid_input', 'name', []])
  const word = set('hosted', 'on')
  assert.deepEqual([word.code, word.at, word.entries], ['invalid_input', 'value', []])
})

test('a connection held for several reasons shows restored before suspended before paused', async () => {
  const w = await world()
  const reasons = [hold('pause', 'owner'), hold('suspension', 'machine'), hold('restore', 'backup')]
  await w.put(record({holds: reasons}))
  assert.equal(w.state().state, 'restored')
  await w.put(record({holds: reasons.slice(0, 2)}))
  assert.equal(w.state().state, 'suspended')
  await w.put(record({holds: reasons.slice(0, 1)}))
  assert.equal(w.state().state, 'paused')
})

test('a suspended connection answers signed_out while a sign-out holds it, and else paused', async () => {
  const w = await world()
  await w.put(record({holds: [hold('suspension', 'machine'), hold('suspension', 'sign-out')]}))
  assert.deepEqual(w.state(), {state: 'suspended', code: 'signed_out'})
  await w.put(record({holds: [hold('suspension', 'machine')]}))
  assert.deepEqual(w.state(), {state: 'suspended', code: 'paused'})
})

test('a connection that is not confirmed yet, and one that does not exist, answer not_connected', async () => {
  const w = await world()
  await w.put(record({base: 'pending'}))
  assert.deepEqual(w.state(), {state: 'pending', code: 'not_connected'})
  assert.deepEqual(w.state('conn_none'), {state: null, code: 'not_connected'})
})

test('an ended connection takes no further change', async () => {
  const w = await world()
  await w.put(record({base: 'ended'}))
  for (const args of [
    {op: 'end'},
    {op: 'pause', by: 'owner'},
    {op: 'resume', by: 'owner', confirmed: yes},
    {op: 'regrant', confirmed: yes}
  ]) {
    const answer = w.access.change(w.view, {id: 'conn_a', ...args})
    assert.deepEqual([answer.code, answer.entries], ['ended', []])
  }
})

test('one reason holds a connection once, however often it is given', async () => {
  const w = await world()
  await w.put(record())
  for (let i = 0; i < 2; i++) await w.change({op: 'pause', id: 'conn_a', by: 'owner'})
  assert.deepEqual(holdsOf(w), ['owner'])
})

test('a hold for a reason that does not belong to its kind is refused', async () => {
  const w = await world()
  await w.put(record())
  for (const [op, by] of [
    ['pause', 'sign-out'],
    ['suspend', 'owner'],
    ['restore', 'owner']
  ]) {
    const answer = await w.change({op, id: 'conn_a', by})
    assert.deepEqual([answer.code, answer.at], ['invalid_input', 'by'])
  }
  assert.deepEqual(holdsOf(w), [])
})

test("a connection's own continue lifts its own pause and no other", async () => {
  const w = await world()
  await w.put(record({holds: [hold('pause', 'connection'), hold('pause', 'owner'), hold('pause', 'declines')]}))
  assert.equal((await w.change({op: 'resume', id: 'conn_a', by: 'connection'})).ok, true)
  assert.deepEqual(holdsOf(w), ['owner', 'declines'])
})

test("the owner's resume lifts the owner's pause and the pause after three declines, and no other", async () => {
  const w = await world()
  const all = ['owner', 'declines', 'connection', 'idle'].map(by => hold('pause', by))
  await w.put(record({holds: [...all, hold('suspension', 'sign-out')]}))
  assert.equal((await w.change({op: 'resume', id: 'conn_a', by: 'owner', confirmed: {owner: true}})).ok, true)
  assert.deepEqual(holdsOf(w), ['connection', 'idle', 'sign-out'])
})

test("the owner's resume without the owner's confirmation is refused with needs_person", async () => {
  const w = await world()
  await w.put(record({holds: [hold('pause', 'owner')]}))
  for (const confirmed of [undefined, {passport: true}]) {
    const answer = await w.change({op: 'resume', id: 'conn_a', by: 'owner', confirmed})
    assert.deepEqual([answer.code, answer.entries], ['needs_person', []])
  }
  assert.deepEqual(holdsOf(w), ['owner'])
})

test('signing in again lifts the hold of the sign-out and no other', async () => {
  const w = await world()
  await w.put(record({holds: [hold('suspension', 'sign-out'), hold('suspension', 'machine'), hold('pause', 'owner')]}))
  assert.equal((await w.change({op: 'resume', id: 'conn_a', by: 'sign-out', confirmed: {passport: true}})).ok, true)
  assert.deepEqual(holdsOf(w), ['machine', 'owner'])
})

test("one pass of a new grant lifts idle, machine, account and backup holds and leaves the owner's pause", async () => {
  const w = await world()
  await w.put(
    record({
      holds: [
        hold('pause', 'idle'),
        hold('suspension', 'machine'),
        hold('suspension', 'account-link'),
        hold('restore', 'backup'),
        hold('pause', 'owner')
      ]
    })
  )
  assert.equal((await w.change({op: 'regrant', id: 'conn_a', confirmed: yes})).ok, true)
  assert.deepEqual(holdsOf(w), ['owner'])
})

test('a restored connection cannot be resumed before a new grant, and the attempt changes nothing', async () => {
  const w = await world()
  await w.put(record({holds: [hold('restore', 'backup'), hold('pause', 'owner')]}))
  const before = w.stored()
  for (const by of ['owner', 'declines', 'connection']) {
    const answer = await w.change({op: 'resume', id: 'conn_a', by, confirmed: yes})
    assert.deepEqual([answer.code, answer.entries], ['restored', []])
  }
  assert.deepEqual(w.stored(), before)
})

test('an active connection holds what its record grants, and always status, check and stop', async () => {
  const w = await world()
  await w.put(record({scopes: [notes()]}))
  const rights = w.rightsOf()
  assert.deepEqual(names(rights.scopes), ['notes:read', 'status'])
  assert.deepEqual(names(rights.actions), ['luma.check', 'luma.status', 'luma.stop', 'notes.read', 'notes.search'])
})

test('a connection that the owner paused, or that is pending, suspended, restored or ended, holds no right', async () => {
  const w = await world()
  const states = [
    {holds: [hold('pause', 'owner')]},
    {base: 'pending'},
    {holds: [hold('suspension', 'machine')]},
    {holds: [hold('restore', 'backup')]},
    {base: 'ended'}
  ]
  for (const state of states) {
    await w.put(record({scopes: full(), ...state}))
    const rights = w.rightsOf()
    assert.deepEqual([rights.scopes.size, rights.actions.size], [0, 0])
  }
})

test('a connection that only its own pause holds keeps the action to continue and nothing else', async () => {
  const w = await world()
  await w.put(record({scopes: full(), holds: [hold('pause', 'connection')]}))
  const rights = w.rightsOf()
  assert.deepEqual([names(rights.scopes), names(rights.actions)], [['ask'], ['luma.continue']])
})

test('a new action of Luma and a new machine join no grant that was given before', async () => {
  const w = await world()
  const added = {...registry.action('notes.read'), id: 'notes.new'}
  const later = {
    ...registry,
    actions: [...registry.actions, added],
    action: id => (id === added.id ? added : registry.action(id))
  }
  const access = createAccess({clock: w.time, registry: later, authority: {revocations: () => []}, bridge: {}})
  await w.put(record({scopes: [notes(), tasks({providers: [{machine: MACHINE, provider: 'synthetic'}]})]}))
  const {requester} = access.stamp(w.view, channel('local', {label: 'mine'}))
  const rights = access.rights(w.view, requester)
  assert.equal(rights.actions.has('notes.read'), true)
  assert.equal(rights.actions.has('notes.new'), false)
  assert.deepEqual(names(rights.providers), [`${MACHINE}/synthetic`])
})

test("a run holds the rights of whoever asked for it: the owner's, or those of the connection behind it", async () => {
  const w = await world()
  await w.put(record({scopes: [notes()]}))
  const of = ch => {
    const {requester} = w.access.stamp(w.view, ch)
    return [w.access.rights(w.view, requester), w.access.rights(w.view, bridgeOf(requester, 'run_1', 'synthetic'))]
  }
  const [owner, ownerRun] = of(channel('app'))
  assert.deepEqual(ownerRun, owner)
  assert.equal(ownerRun.providers, 'all')
  const [connection, connectionRun] = of(channel('local', {label: 'mine'}))
  assert.deepEqual(connectionRun, connection)
  assert.equal(connectionRun.scopes.has('tasks:run'), false)
})

test('a grant to read notes that names none covers all notes, and one that names some covers those', async () => {
  const w = await world()
  await w.put(record({scopes: [notes()]}))
  assert.equal(w.rightsOf().targets.get('notes:read'), 'all')
  await w.put(record({scopes: [notes({targets: ['note-1', 'note-2']})]}))
  assert.deepEqual(names(w.rightsOf().targets.get('notes:read')), ['note-1', 'note-2'])
})

test('a workflow that was granted for reading is not granted for running', async () => {
  const w = await world()
  await w.put(
    record({
      scopes: [
        grant('automation:read', {actions: ['automations.read'], automations: ['sha-1']}),
        grant('automation:run', {actions: ['automations.run']})
      ]
    })
  )
  const {automations} = w.rightsOf()
  assert.equal(automations.get('automation:read').has('sha-1'), true)
  assert.equal(automations.get('automation:run')?.has('sha-1') ?? false, false)
})

const pending = x => record({id: 'conn_new', label: 'fresh', holds: [], ...x})
const makeOne = (w, x, confirmed = yes) => w.access.change(w.view, {op: 'make', id: x.id, record: x, confirmed})

test('a connection with an unknown value in a press switch cannot be made', async () => {
  const w = await world()
  const x = pending({switches: {...record().switches, device_action: 'bogus'}})
  const answer = makeOne(w, x)
  assert.deepEqual([answer.code, answer.at, answer.entries], ['invalid_input', 'switches', []])
})

test('a record with an unknown press switch keeps its reads and loses every action that waits for a press', async () => {
  const w = await world()
  // The journal is not asked to hold such a record: the test's own view shows it.
  const x = record({scopes: full(), switches: {...record().switches, web_address: 'bogus'}})
  const view = {...w.view, connection: () => x}
  const rights = w.access.rights(view, {origin: {connection: 'conn_a'}, account: {id: ACCOUNT}})
  assert.equal(rights.actions.has('notes.read'), true)
  assert.equal(rights.actions.has('luma.status'), true)
  for (const action of ['tasks.run', 'luma.ask']) assert.equal(rights.actions.has(action), false)
})

test('the owner holds every right, a member the rights of Contract 6.5 with no device, and a guest none', async () => {
  const w = await world()
  const of = standing => w.rightsOf(channel('app', {account: {id: ACCOUNT, standing}}))
  const owner = of('owner')
  assert.deepEqual(names(owner.scopes), [...allScopes].sort())
  assert.equal(owner.actions.size, registry.actions.length)
  const member = of('member')
  assert.deepEqual(names(member.scopes), ['ask', 'devices:propose', 'notes:draft', 'notes:read', 'notes:write'])
  assert.deepEqual([member.targets.get('devices:propose').size, member.actions.has('tasks.run')], [0, false])
  const guest = of('guest')
  assert.deepEqual([guest.scopes.size, guest.actions.size], [0, 0])
})

test("a connection's record gives no right to a requester of another account", async () => {
  const w = await world()
  await w.put(record({scopes: full()}))
  const {requester} = w.access.stamp(w.view, channel('local', {label: 'mine'}))
  const other = {...requester, account: {id: OTHER, standing: 'owner'}}
  const rights = w.access.rights(w.view, other)
  assert.deepEqual([rights.scopes.size, rights.actions.size], [0, 0])
})

test('the connections of one machine and user are counted together, and a hosted one alone', async () => {
  const w = await world()
  await w.put(
    record({id: 'conn_a', scopes: [notes()]}),
    record({id: 'conn_b', label: 'two', scopes: [tasks()]}),
    record({id: 'conn_far', label: 'far', door: 'paired', device: SECOND, scopes: [full()[2]]}),
    record({id: 'conn_h1', label: 'h1', door: 'hosted', device: 'none', scopes: [notes()]}),
    record({id: 'conn_h2', label: 'h2', door: 'hosted', device: 'none', scopes: [tasks()]})
  )
  const local = w.access.union(w.view, 'conn_a').actions
  assert.deepEqual([local.has('notes.read'), local.has('tasks.run'), local.has('luma.ask')], [true, true, false])
  const hosted = w.access.union(w.view, 'conn_h1').actions
  assert.deepEqual([hosted.has('notes.read'), hosted.has('tasks.run')], [true, false])
})

test('a paused connection adds nothing to the rights of its machine', async () => {
  const w = await world()
  await w.put(
    record({id: 'conn_a', scopes: [notes()]}),
    record({id: 'conn_b', label: 'two', scopes: [tasks()], holds: [hold('pause', 'owner')]})
  )
  const all = w.access.union(w.view, 'conn_a')
  assert.deepEqual([all.actions.has('tasks.run'), all.scopes.has('tasks:run')], [false, false])
})

const mayOf = async (via, x) => {
  const w = await world()
  await w.put(record())
  const {requester} = w.access.stamp(w.view, channel(via, x))
  const may = who => ['raise', 'answer', 'configure', 'hand-to-person'].filter(right => w.access.may(who, right))
  return {requester, may}
}

test("the owner's app and portal may raise, answer, configure and hand to a person", async () => {
  for (const [via, x] of [
    ['app', {}],
    ['portal', {handle: 'web_1'}]
  ]) {
    const {requester, may} = await mayOf(via, x)
    assert.deepEqual(may(requester), ['raise', 'answer', 'configure', 'hand-to-person'])
  }
})

test('a device of the owner may raise and answer, and neither configure nor hand to a person', async () => {
  const {requester, may} = await mayOf('device')
  assert.deepEqual(may(requester), ['raise', 'answer'])
})

test('a connection, a run, a schedule and a member may only raise', async () => {
  const connection = await mayOf('local', {label: 'mine'})
  const schedule = await mayOf('schedule', {handle: 'sched_1'})
  const member = await mayOf('app', {account: {id: ACCOUNT, standing: 'member'}})
  const app = await mayOf('app')
  for (const who of [
    connection.requester,
    bridgeOf(connection.requester, 'run_1', 'synthetic'),
    bridgeOf(app.requester, 'run_2', 'synthetic'),
    schedule.requester,
    member.requester
  ])
    assert.deepEqual(app.may(who), ['raise'])
})

test("a connection is made only with the owner's and Passport's confirmation", async () => {
  const w = await world()
  for (const confirmed of [undefined, {owner: true}, {passport: true}]) {
    const answer = makeOne(w, pending(), confirmed ?? {})
    assert.deepEqual([answer.code, answer.entries], ['needs_person', []])
  }
  assert.equal((await w.change({op: 'make', id: 'conn_new', record: pending(), confirmed: yes})).ok, true)
  assert.equal(w.state('conn_new').state, 'active')
})

test('an eleventh connection is refused with limit_reached, and an ended one leaves its place', async () => {
  const w = await world()
  const ten = Array.from({length: limits.connections}, (_, i) => record({id: `conn_${i}`, label: `l${'x'.repeat(i)}`}))
  await w.put(...ten)
  assert.equal(makeOne(w, pending()).code, 'limit_reached')
  await w.put({...ten[0], base: 'ended'})
  assert.equal(makeOne(w, pending()).ok, true)
})

test('a grant of the scope that stays with the owner is refused', async () => {
  const w = await world()
  const answer = makeOne(w, pending({scopes: [grant('owner')]}))
  assert.deepEqual([answer.code, answer.at, answer.entries], ['invalid_input', 'scopes', []])
})

test('an action granted under a scope that is not its own is refused', async () => {
  const w = await world()
  const answer = makeOne(w, pending({scopes: [notes({actions: ['tasks.run']})]}))
  assert.deepEqual([answer.code, answer.at, answer.entries], ['invalid_input', 'scopes', []])
})

test('a label has 1 to 32 small letters, digits and hyphens and does not start with a hyphen', async () => {
  const w = await world()
  for (const label of ['a', 'a'.repeat(32), '7-b']) assert.equal(makeOne(w, pending({label})).ok, true, label)
  for (const label of ['', 'a'.repeat(33), 'Ab', 'a b', 'a_b', '-a']) {
    const answer = makeOne(w, pending({label}))
    assert.deepEqual([answer.code, answer.at], ['invalid_input', 'label'], label)
  }
})

test('labels that a person could take for one another are refused on one machine and door', async () => {
  const w = await world()
  await w.put(record({label: 'mo1-s'}))
  for (const label of ['mols', 'm0is', 'rnols', 'mo15']) {
    const answer = makeOne(w, pending({label}))
    assert.deepEqual([answer.code, answer.at], ['invalid_input', 'label'], label)
  }
})

test('equal labels on two machines or at two doors are two connections', async () => {
  const w = await world()
  await w.put(record({id: 'conn_a', door: 'paired'}))
  assert.equal(makeOne(w, pending({label: 'mine', door: 'paired', device: SECOND})).ok, true)
  assert.equal(makeOne(w, pending({label: 'mine', door: 'local'})).ok, true)
  assert.equal(makeOne(w, pending({label: 'mine', door: 'paired'})).code, 'invalid_input')
})

test('a grant is made narrower without a confirmation, and a narrowing that adds a right is refused', async () => {
  const w = await world()
  await w.put(record({scopes: [notes(), tasks()]}))
  const narrowed = await w.change({op: 'narrow', id: 'conn_a', record: record({scopes: [notes()]})})
  assert.equal(narrowed.ok, true)
  assert.deepEqual(w.stored().scopes, [notes()])
  const added = await w.change({op: 'narrow', id: 'conn_a', record: record({scopes: [notes(), tasks()]})})
  assert.deepEqual([added.code, added.entries], ['needs_person', []])
})

test('a grant is wider with a new scope, action, item, provider, Universe or workflow', async () => {
  const w = await world()
  const base = {
    targets: ['note-1'],
    providers: [{machine: MACHINE, provider: 'synthetic'}],
    universes: ['uni-1'],
    automations: ['sha-1'],
    actions: ['notes.read']
  }
  const given = x => record({scopes: [notes({...base, ...x})]})
  await w.put(given())
  const wider = value => w.access.wider(w.view, {id: 'conn_a', record: value})
  assert.equal(wider(given()), false)
  const added = [
    record({scopes: [notes(base), tasks()]}),
    given({actions: ['notes.read', 'notes.search']}),
    given({targets: ['note-1', 'note-2']}),
    given({providers: [...base.providers, {machine: SECOND, provider: 'synthetic'}]}),
    given({universes: ['uni-1', 'uni-2']}),
    given({automations: ['sha-1', 'sha-2']})
  ]
  for (const value of added) assert.equal(wider(value), true)
})

test('a grant that names single notes is not wider than one that covers all notes', async () => {
  const w = await world()
  await w.put(record({scopes: [notes()]}))
  const named = record({scopes: [notes({targets: ['note-1']})]})
  assert.equal(w.access.wider(w.view, {id: 'conn_a', record: named}), false)
})

test("a change of a connection's limits needs both confirmations", async () => {
  const w = await world()
  await w.put(record())
  const next = record({limits: {asksPerDay: 5}})
  const change = confirmed => w.access.change(w.view, {op: 'narrow', id: 'conn_a', record: next, confirmed})
  for (const confirmed of [undefined, {owner: true}, {passport: true}])
    assert.equal(change(confirmed).code, 'needs_person')
  assert.equal(change(yes).ok, true)
})

test('a changed grant gets the next revision and keeps account, door, device and holds', async () => {
  const w = await world()
  await w.put(record({holds: [hold('pause', 'owner')]}))
  const next = record({account: OTHER, door: 'hosted', device: SECOND, holds: [], scopes: [notes()]})
  assert.equal((await w.change({op: 'widen', id: 'conn_a', record: next, confirmed: yes})).ok, true)
  const now = w.stored()
  assert.deepEqual(
    [now.grantRevision, now.account, now.door, now.device, now.holds, now.scopes],
    [3, ACCOUNT, 'local', MACHINE, [hold('pause', 'owner')], [notes()]]
  )
})

test('a new grant moves a local connection to this machine and leaves a paired one on its device', async () => {
  const w = await world()
  await w.put(record({id: 'conn_a'}), record({id: 'conn_b', label: 'two', door: 'paired'}))
  for (const id of ['conn_a', 'conn_b']) await w.change({op: 'regrant', id, confirmed: yes})
  assert.equal(w.stored('conn_a').device, HERE)
  assert.equal(w.stored('conn_b').device, MACHINE)
})

const revocation = x => ({id: 'rev_1', connection: 'conn_a', to: 'ended', reason: 'owner', at: 500, ...x})

test('a revocation that is not recorded yet already counts for the state, the rights and the union', async () => {
  const w = await world()
  await w.put(record({id: 'conn_a', scopes: [tasks()]}), record({id: 'conn_b', label: 'two', scopes: [notes()]}))
  const {requester} = w.access.stamp(w.view, channel('local', {label: 'mine'}))
  w.revocations.push(revocation())
  assert.deepEqual(w.state(), {state: 'ended', code: 'ended'})
  assert.equal(w.access.rights(w.view, requester).actions.size, 0)
  assert.equal(w.access.union(w.view, 'conn_b').actions.has('tasks.run'), false)
  assert.equal(w.stored().base, 'active')
})

test('a revocation is recorded once, with its time and the newest activity of that moment', async () => {
  const w = await world()
  await w.put(record())
  await w.write([
    {
      type: 'activity',
      kind: 'effect',
      row: {
        connection: 'conn_a',
        action: 'notes.save',
        target: 'note-1',
        state: 'done',
        receipt: 'rcpt_1',
        route: 'direct',
        count: 1,
        address: null
      }
    }
  ])
  const newest = w.view.activity().at(-1).seq
  w.revocations.push(revocation({to: 'paused'}))
  const applied = w.access.applying(w.view)
  assert.deepEqual(applied.changed, ['conn_a'])
  await w.write(applied.entries)
  assert.deepEqual(w.view.setting('revocation.rev_1'), {at: 500, seq: newest})
  assert.deepEqual(w.access.applying(w.view), {entries: [], changed: []})
})

test("a pause for an unknown reason counts as the owner's, and a suspension as the account link's", async () => {
  const w = await world()
  await w.put(record({id: 'conn_a'}), record({id: 'conn_b', label: 'two'}))
  w.revocations.push(
    revocation({to: 'paused', reason: 'bogus'}),
    revocation({id: 'rev_2', connection: 'conn_b', to: 'suspended', reason: 'bogus'})
  )
  await w.write(w.access.applying(w.view).entries)
  assert.deepEqual(holdsOf(w, 'conn_a'), ['owner'])
  assert.deepEqual(holdsOf(w, 'conn_b'), ['account-link'])
})

test('a change of a connection records a waiting revocation with it and does not write over it', async () => {
  const w = await world()
  await w.put(record())
  w.revocations.push(revocation({to: 'suspended', reason: 'machine'}))
  assert.equal((await w.change({op: 'pause', id: 'conn_a', by: 'owner'})).ok, true)
  assert.deepEqual(holdsOf(w), ['machine', 'owner'])
  assert.equal(w.view.setting('revocation.rev_1').at, 500)
})

// ---- standing grants and the time without the portal (Contract 5.25)
const NAMES = ['reasoning_start', 'task_and_workflow_start', 'device_action', 'own_note_save', 'web_address']
const pressed = () => ({version: 2, ...Object.fromEntries(NAMES.map(name => [name, 'press']))})
const stand = (name, what, {id = 'stand_' + 'g'.repeat(22), connection = 'conn_a', at = 500} = {}) => {
  const given = {by: ACCOUNT, at, surface: 'app'}
  return {id, connection, covers: what, given, digest: digestOf(id, connection, name, what, given)}
}
const noteGrant = x => stand('own_note_save', {}, x)
const standing = (name, ...grants) => ({...pressed(), [name]: {value: 'standing', grants}})
const without = (value, name) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== name))
const many = n =>
  Array.from({length: n}, (_, at) => noteGrant({id: 'stand_' + String(at).padStart(22, '0'), at: 400 + at}))

// Every form that read of Contract 5.25 refuses, each with one thing wrong.
const badForms = () => [
  ['another version', {...pressed(), version: 3}],
  ['a missing name', without(pressed(), 'own_note_save')],
  ['another name', {...pressed(), whole_workflow: 'press'}],
  ['a standing with no grant behind it', {...pressed(), device_action: 'standing'}],
  ['a value that is no switch', {...pressed(), device_action: 'never'}],
  ['a value that is null', {...pressed(), device_action: null}],
  ['a standing with an empty list', {...pressed(), own_note_save: {value: 'standing', grants: []}}],
  ['21 grants', standing('own_note_save', ...many(21))],
  ['a grant in a record of version 1', {...standing('own_note_save', noteGrant()), version: 1}],
  ['a grant with a field too many', standing('own_note_save', {...noteGrant(), more: 1})],
  ['a grant with a field missing', standing('own_note_save', without(noteGrant(), 'covers'))],
  ['a grant with no given', standing('own_note_save', without(noteGrant(), 'given'))],
  [
    'an id that is there twice',
    {
      ...standing('own_note_save', noteGrant()),
      web_address: {value: 'standing', grants: [stand('web_address', {host: 'docs.example.com'})]}
    }
  ],
  ['a digest that does not fit', standing('own_note_save', {...noteGrant(), digest: 'sha256:' + '0'.repeat(64)})],
  ['a grant of another connection', standing('own_note_save', noteGrant({connection: 'conn_b'}))],
  ['covers that its name does not have', standing('web_address', stand('web_address', {host: 'Docs.Example.com:8080'}))]
]

// Each grant step and the making, with both confirmations, so that only the switches can refuse.
const everyStep = (w, switches) =>
  [
    ['make', pending({switches})],
    ['widen', record({switches})],
    ['narrow', record({switches})],
    ['regrant', record({switches})]
  ].map(([op, value]) => [op, w.access.change(w.view, {op, id: value.id, record: value, confirmed: yes})])

test('a record of version 1 with five times press is good and is written as version 2 at the next change. Each bad form of Contract 5.25 is refused by change and by the journal', async () => {
  const w = await world()
  await w.put(record())
  assert.equal(w.stored().switches.version, 1)
  assert.equal(w.rightsOf().actions.has('luma.status'), true)
  assert.equal((await w.change({op: 'pause', id: 'conn_a', by: 'owner'})).ok, true)
  assert.deepEqual(w.stored().switches, pressed())

  // A grant in its closed form is taken by both.
  const given = record({switches: standing('own_note_save', ...many(20))})
  assert.equal((await w.change({op: 'widen', id: 'conn_a', record: given, confirmed: yes})).ok, true)
  assert.deepEqual(w.stored().switches, given.switches)

  const before = w.stored()
  for (const [what, switches] of badForms()) {
    for (const [op, answer] of everyStep(w, switches))
      assert.deepEqual(
        [answer.code, answer.at, answer.entries],
        ['invalid_input', 'switches', []],
        op + ' with ' + what
      )
    await assert.rejects(w.put(record({switches})), {code: 'invalid_entry'}, what)
  }
  // The hosted door takes no grant, whatever its form.
  const hosted = record({
    id: 'conn_h',
    label: 'far',
    door: 'hosted',
    switches: standing('own_note_save', noteGrant({connection: 'conn_h'}))
  })
  assert.deepEqual(makeOne(w, hosted).at, 'switches')
  await assert.rejects(w.put(hosted), {code: 'invalid_entry'})
  assert.deepEqual(w.stored(), before)
})

// The switches that step 2 named in its check no-standing-grant: a standing with no grant under each name, three
// other values, a name outside the table and a missing one.
const bareSwitches = switches => [
  ...NAMES.map(name => [name + ' standing', {...switches, [name]: 'standing'}]),
  ...[
    ['never', 'never'],
    ['null', null],
    ['true', true]
  ].map(([word, value]) => ['device_action ' + word, {...switches, device_action: value}]),
  ['a name outside the table', {...switches, whole_workflow: 'press'}],
  ['a missing name', without(switches, 'own_note_save')]
]

// A new world over a copy of this one's store, with the record written into it behind every part.
async function planted(w, changed) {
  const store = w.store.copy()
  const {entries} = store.open()
  const seeded = entries.findLast(entry => entry.type === 'connection' && entry.record.id === 'conn_a')
  await store.append({
    entries: [{...seeded, seq: entries.at(-1).seq + 1, record: {...seeded.record, ...changed}}],
    changes: [],
    flush: true
  })
  store.close()
  return world({store})
}
const waitsForPress = rights => [...rights.actions].filter(id => registry.action(id).review.connection === 'press')
const noteSave = {
  name: 'own_note_save',
  connection: 'conn_a',
  steered: null,
  row: {id: 'notes.save'},
  input: {draft: 'draft_1'},
  target: {kind: 'draft', id: 'draft_1'},
  origin: 'request',
  route: null,
  consentedAt: null,
  note: {author: {kind: 'connection', id: 'conn_a', label: 'none'}, share: false, ownerEditAt: null},
  workflow: null,
  hop: null,
  gates: true,
  now: 1000
}

test('standing-needs-a-grant: the cases of no-standing-grant stay, a bare standing with no grant behind it among them. The one that wrote such a record through the journal now plants it in the store. Only that check and its line in the list change', async () => {
  const w = await world()
  await w.put(record({scopes: full()}))
  const clean = w.stored().switches

  // Made: the one maker of a record takes no such switch, on any of its grant steps.
  for (const [what, switches] of bareSwitches(clean))
    for (const [op, answer] of everyStep(w, switches))
      assert.deepEqual([answer.ok, answer.entries.length], [false, 0], op + ' with ' + what)

  // Stored: the journal writes none of them.
  for (const [what, switches] of bareSwitches(clean))
    await assert.rejects(w.put(record({scopes: full(), switches})), {code: 'invalid_entry'}, what)
  assert.deepEqual(w.stored().switches, clean)

  // Honoured: with clean switches the actions wait for their press. With a planted record none of them is held,
  // the reads stay, and no grant is found.
  assert.notDeepEqual(waitsForPress(w.rightsOf()), [])
  for (const [what, switches] of bareSwitches(clean)) {
    const world2 = await planted(w, {switches})
    assert.deepEqual(world2.stored().switches, switches, what)
    const rights = world2.rightsOf()
    assert.deepEqual(waitsForPress(rights), [], what)
    assert.equal(rights.actions.has('notes.read'), true, what)
    assert.equal(world2.access.standing(world2.view, noteSave).ok, false, what)

    // Restored: the grant steps, which alone lift the hold of a restore, refuse the record as it stands.
    if (!what.endsWith(' standing')) continue
    const restored = await planted(w, {switches, holds: [hold('restore', 'backup')]})
    const answer = restored.access.change(restored.view, {op: 'regrant', id: 'conn_a', record: null, confirmed: yes})
    assert.deepEqual([answer.ok, answer.at], [false, 'switches'], what)
    assert.equal(restored.state().state, 'restored', what)
  }
})

const MIN = 60_000
const away = (after, since) => ({after, since})

test("away: null where the field is missing, and any other time is refused. Longer and null need the confirmation, shorter does not. since is new after a resume by the owner and after the grant steps. portal-away is lifted by the owner's plain resume together with declines, and not while a hold restore stands", async () => {
  const w = await world()
  // The record of the support file has no such field.
  assert.equal(Object.hasOwn(record(), 'away'), false)
  await w.put(record())
  assert.equal(w.stored().away, null)
  const set = (value, confirmed) =>
    w.change({op: 'narrow', id: 'conn_a', record: {...record(), away: value}, confirmed})
  const wider = value => w.access.wider(w.view, {id: 'conn_a', record: {...record(), away: value}})

  // The first one only takes away, so it is not wider and needs nobody.
  assert.equal(wider(away(60 * MIN, 0)), false)
  assert.equal((await set(away(60 * MIN, 0))).ok, true)
  assert.deepEqual(w.stored().away, away(60 * MIN, 1000))

  for (const bad of [
    away(5 * MIN, 0),
    away(0, 0),
    away('3600000', 0),
    {after: 60 * MIN},
    {...away(60 * MIN, 0), more: 1},
    3600000,
    false
  ]) {
    const answer = await set(bad, yes)
    assert.deepEqual([answer.code, answer.at, answer.entries], ['invalid_input', 'away', []], JSON.stringify(bad))
    await assert.rejects(w.put({...record(), away: bad}), {code: 'invalid_entry'}, JSON.stringify(bad))
  }

  // Longer, and none in place of one, are wider. Shorter and the same are not.
  assert.deepEqual(
    [wider(away(1440 * MIN, 0)), wider(null), wider(away(15 * MIN, 0)), wider(away(60 * MIN, 0))],
    [true, true, false, false]
  )
  for (const value of [away(1440 * MIN, 0), null]) {
    const answer = await set(value)
    assert.deepEqual([answer.code, answer.entries], ['needs_person', []])
  }
  await w.time.advance(50)
  assert.equal((await set(away(15 * MIN, 0))).ok, true)
  assert.deepEqual(w.stored().away, away(15 * MIN, 1050))
  // A change that leaves the time as it is leaves since too.
  await w.time.advance(50)
  assert.equal((await set(away(15 * MIN, 7))).ok, true)
  assert.deepEqual(w.stored().away, away(15 * MIN, 1050))
  assert.equal((await set(away(1440 * MIN, 0), yes)).ok, true)
  assert.deepEqual(w.stored().away, away(1440 * MIN, 1100))

  // The hold, and what lifts it.
  assert.equal((await w.change({op: 'pause', id: 'conn_a', by: 'portal-away'})).ok, true)
  assert.deepEqual([holdsOf(w), w.state()], [['portal-away'], {state: 'paused', code: 'paused'}])
  await w.change({op: 'pause', id: 'conn_a', by: 'declines'})
  await w.change({op: 'pause', id: 'conn_a', by: 'connection'})
  for (const by of ['connection', 'declines']) {
    await w.change({op: 'resume', id: 'conn_a', by, confirmed: {owner: true}})
    assert.equal(holdsOf(w).includes('portal-away'), true, by)
  }
  // A resume by declines begins a full time too.
  await w.time.advance(100)
  await w.change({op: 'pause', id: 'conn_a', by: 'declines'})
  assert.equal((await w.change({op: 'resume', id: 'conn_a', by: 'declines', confirmed: {owner: true}})).ok, true)
  assert.deepEqual([holdsOf(w), w.stored().away.since], [['portal-away'], 1200])
  await w.change({op: 'pause', id: 'conn_a', by: 'declines'})
  assert.equal((await w.change({op: 'resume', id: 'conn_a', by: 'owner'})).code, 'needs_person')
  await w.time.advance(100)
  assert.equal((await w.change({op: 'resume', id: 'conn_a', by: 'owner', confirmed: {owner: true}})).ok, true)
  assert.deepEqual([holdsOf(w), w.stored().away], [[], away(1440 * MIN, 1300)])

  // While a hold restore stands the owner's resume lifts nothing. The grant steps then begin a full time.
  await w.change({op: 'pause', id: 'conn_a', by: 'portal-away'})
  await w.change({op: 'restore', id: 'conn_a', by: 'backup'})
  const refused = await w.change({op: 'resume', id: 'conn_a', by: 'owner', confirmed: yes})
  assert.deepEqual([refused.code, holdsOf(w)], ['restored', ['portal-away', 'backup']])
  await w.time.advance(100)
  assert.equal((await w.change({op: 'regrant', id: 'conn_a', confirmed: yes})).ok, true)
  assert.deepEqual([holdsOf(w), w.stored().away], [['portal-away'], away(1440 * MIN, 1400)])
})

test('a grant that is new or changed is wider and needs both confirmations, and one that is gone is not and needs none', async () => {
  const w = await world()
  const first = noteGrant()
  const second = stand('web_address', {host: 'docs.example.com'}, {id: 'stand_' + 'h'.repeat(22)})
  const withGrants = switches => record({switches})
  await w.put(record())
  const wider = switches => w.access.wider(w.view, {id: 'conn_a', record: withGrants(switches)})
  assert.equal(wider(standing('own_note_save', first)), true)
  const unconfirmed = await w.change({op: 'narrow', id: 'conn_a', record: withGrants(standing('own_note_save', first))})
  assert.deepEqual([unconfirmed.code, unconfirmed.entries], ['needs_person', []])
  const both = {...standing('own_note_save', first), web_address: {value: 'standing', grants: [second]}}
  assert.equal((await w.change({op: 'widen', id: 'conn_a', record: withGrants(both), confirmed: yes})).ok, true)
  assert.equal(w.stored().grantRevision, 3)

  assert.equal(wider(both), false)
  assert.equal(wider(standing('own_note_save', noteGrant({at: 600}))), true)
  assert.equal(wider(standing('own_note_save', first)), false)
  assert.equal(
    (await w.change({op: 'narrow', id: 'conn_a', record: withGrants(standing('own_note_save', first))})).ok,
    true
  )
  assert.equal((await w.change({op: 'narrow', id: 'conn_a', record: withGrants(pressed())})).ok, true)
  assert.deepEqual([w.stored().switches, w.stored().grantRevision], [pressed(), 5])
})

test("access.standing gives covers the device of a paired connection and the coordinator's machine of a local one", async () => {
  const w = await world()
  const task = machine => ({kind: 'task', provider: 'codex', machine, mode: 'plan'})
  const grantOf = (id, machine) => stand('task_and_workflow_start', task(machine), {connection: id})
  const one = (id, machine, x) =>
    record({id, scopes: [tasks()], switches: standing('task_and_workflow_start', grantOf(id, machine)), ...x})
  await w.put(
    one('conn_a', HERE),
    one('conn_b', SECOND, {label: 'two', door: 'paired', device: SECOND}),
    // A grant that names the device of a local record and not the machine of the coordinator.
    one('conn_c', MACHINE, {label: 'three'})
  )
  const ask = (connection, machine) => ({
    name: 'task_and_workflow_start',
    connection,
    steered: null,
    row: {id: 'tasks.run'},
    input: {machine, provider: 'codex', mode: 'plan', goal: 'build'},
    target: {kind: 'machine', id: machine},
    origin: 'request',
    route: {provider: 'codex', host: machine, model: 'm-1', cap: 'enforced'},
    consentedAt: 400,
    note: null,
    workflow: null,
    hop: null,
    gates: true,
    now: 1000
  })
  const local = w.access.standing(w.view, ask('conn_a', HERE))
  assert.deepEqual(local, {ok: true, grant: grantOf('conn_a', HERE)})
  const paired = w.access.standing(w.view, ask('conn_b', SECOND))
  assert.deepEqual(paired, {ok: true, grant: grantOf('conn_b', SECOND)})
  assert.deepEqual(w.access.standing(w.view, ask('conn_c', MACHINE)), {ok: false, why: 'machine'})

  // The state and the union are the connection's own too: a paused one has no grant, and a pending revocation counts.
  assert.deepEqual(w.access.standing(w.view, ask('conn_x', HERE)), {ok: false, why: 'connection'})
  assert.deepEqual(w.access.standing(w.view, {...ask('conn_a', HERE), connection: undefined}), {
    ok: false,
    why: 'connection'
  })
  w.revocations.push(revocation({to: 'paused'}))
  assert.deepEqual(w.access.standing(w.view, ask('conn_a', HERE)), {ok: false, why: 'state'})
})

test("access.standing hands the scopes of the machine's union to covers, so a web grant ends where a private read is held beside it", async () => {
  const w = await world()
  const web = stand('web_address', {host: 'docs.example.com'})
  const reader = grant('web:read', {actions: ['web.read']})
  await w.put(record({scopes: [reader], switches: standing('web_address', web)}))
  const ask = {
    name: 'web_address',
    connection: 'conn_a',
    steered: null,
    row: {id: 'web.read'},
    input: {address: 'https://docs.example.com/a'},
    target: {kind: 'address', id: 'addr_1'},
    origin: 'request',
    route: null,
    consentedAt: null,
    note: null,
    workflow: null,
    hop: null,
    gates: true,
    now: 1000
  }
  assert.deepEqual(w.access.standing(w.view, ask), {ok: true, grant: web})
  await w.put(record({id: 'conn_b', label: 'two', scopes: [notes()]}))
  assert.deepEqual(w.access.standing(w.view, ask), {ok: false, why: 'union'})
})
