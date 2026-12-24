import {test} from 'node:test'
import assert from 'node:assert/strict'
import {covers, digestOf, nameOf, read, wordsOf} from '../../hub/connector-standing.js'

const DAY = 86_400_000
const NOW = 1_800_000_000_000
const GIVEN = NOW - DAY
const CONNECTION = 'conn_' + 'a'.repeat(32)
const OTHER = 'conn_' + 'b'.repeat(32)
const MACHINE = '11111111-1111-4111-8111-111111111111'
const ELSEWHERE = '22222222-2222-4222-8222-222222222222'
const ACCOUNT = '33333333-3333-4333-8333-333333333333'
const DEFINITION = 'sha256:' + 'd'.repeat(64)
const NAMES = ['reasoning_start', 'task_and_workflow_start', 'device_action', 'own_note_save', 'web_address']
const DISPATCHES = ['ask', 'task']

const COVERS = {
  ask: ['reasoning_start', {provider: 'codex', machine: MACHINE, model: 'any'}],
  task: ['task_and_workflow_start', {kind: 'task', provider: 'codex', machine: MACHINE, mode: 'plan'}],
  workflow: [
    'task_and_workflow_start',
    {kind: 'workflow', id: 'auto-1', revision: 3, definition: DEFINITION, freeText: false}
  ],
  device: ['device_action', {machine: MACHINE, actions: ['timer', 'launch'], apps: ['com.app.a'], until: NOW + DAY}],
  note: ['own_note_save', {}],
  web: ['web_address', {host: 'docs.example.com'}]
}

function grant(name, what, {id = 'stand_' + 'g'.repeat(22), connection = CONNECTION, at = GIVEN} = {}) {
  const given = {by: ACCOUNT, at, surface: 'app'}
  return {id, connection, covers: what, given, digest: digestOf(id, connection, name, what, given)}
}
const pressed = () => ({version: 2, ...Object.fromEntries(NAMES.map(name => [name, 'press']))})
const standing = (name, ...grants) => ({...pressed(), [name]: {value: 'standing', grants}})
const record = (switches, over = {}) => ({id: CONNECTION, door: 'local', switches, ...over})

const route = {provider: 'codex', host: MACHINE, model: 'm-1', cap: 'enforced'}
const own = {kind: 'connection', id: CONNECTION, label: 'claude'}
const calls = {
  ask: {row: {id: 'luma.ask'}, input: {text: 'hello'}, target: {kind: 'none', id: 'none'}, route, consentedAt: GIVEN},
  task: {
    row: {id: 'tasks.run'},
    input: {machine: MACHINE, provider: 'codex', mode: 'plan', goal: 'build'},
    target: {kind: 'machine', id: MACHINE},
    route,
    consentedAt: GIVEN
  },
  workflow: {
    row: {id: 'automations.run'},
    input: {automation: 'auto-1', revision: 3},
    target: {kind: 'automation', id: 'auto-1'},
    workflow: {id: 'auto-1', revision: 3, definition: DEFINITION, draftedBy: null, freeText: false}
  },
  device: {
    row: {id: 'devices.run.timer'},
    input: {machine: MACHINE, action: 'timer', seconds: 60},
    target: {kind: 'machine', id: MACHINE}
  },
  note: {
    row: {id: 'notes.save'},
    input: {draft: 'draft_1'},
    target: {kind: 'draft', id: 'draft_1'},
    note: {author: own, share: false, ownerEditAt: null}
  },
  web: {
    row: {id: 'web.read'},
    input: {address: 'https://docs.example.com/a'},
    target: {kind: 'address', id: 'addr_1'}
  }
}

// One call that its grant lets through. `over` changes it.
function ask(which, over = {}, {what = COVERS[which][1], at} = {}) {
  const name = COVERS[which][0]
  const call = calls[which]
  return {
    name,
    switches: standing(name, grant(name, what, {at})),
    connection: {id: CONNECTION, door: 'local', state: 'active', machine: MACHINE},
    origin: 'connection',
    route: null,
    consentedAt: null,
    note: null,
    union: [],
    workflow: null,
    hop: null,
    gates: true,
    now: NOW,
    steered: null,
    ...call,
    ...over
  }
}
const yes = (value, what) => assert.equal(covers(value).ok, true, what)
const no = (value, what) => assert.equal(covers(value).ok, false, what)

const changed = (which, field, value) => ({[field]: {...calls[which][field], ...value}})

test('one grant for each of the five names covers exactly what it names. A table changes one field of the call at a time, and each change is a no', () => {
  for (const which of Object.keys(COVERS)) yes(ask(which), which)
  const table = [
    ['ask', {route: {...route, provider: 'claude'}}],
    ['ask', {route: {...route, host: ELSEWHERE}}],
    ['ask', {route: null}],
    ['ask', {consentedAt: null}],
    ['task', changed('task', 'input', {provider: 'claude'})],
    ['task', changed('task', 'input', {machine: ELSEWHERE})],
    ['task', changed('task', 'input', {mode: 'full'})],
    ['task', changed('task', 'input', {mode: undefined})],
    ['task', {connection: {id: CONNECTION, door: 'local', state: 'active', machine: ELSEWHERE}}],
    ['task', {connection: {id: CONNECTION, door: 'local', state: 'active'}}],
    ['task', {route: {...route, host: ELSEWHERE}}],
    ['workflow', changed('workflow', 'workflow', {id: 'auto-2'})],
    ['device', changed('device', 'input', {machine: ELSEWHERE})],
    ['device', {row: {id: 'devices.run.volume'}}],
    ['note', changed('note', 'note', {author: {...own, id: OTHER}})],
    ['note', {note: null}],
    ['web', changed('web', 'input', {address: 'https://other.example.com/a'})]
  ]
  for (const [which, over] of table) no(ask(which, over), `${which} ${JSON.stringify(over)}`)

  const model = {provider: 'codex', machine: MACHINE, model: 'm-1'}
  yes(ask('ask', {}, {what: model}))
  no(ask('ask', {route: {...route, model: 'm-2'}}, {what: model}))
  for (const which of Object.keys(COVERS)) {
    no(ask(which, {name: NAMES.find(name => name !== COVERS[which][0])}), 'another name')
    no(ask(which, {switches: pressed()}), 'pressed')
  }
  const launch = {row: {id: 'devices.run.launch'}, input: {machine: MACHINE, action: 'launch', app: 'com.app.a'}}
  yes(ask('device', launch))
  no(ask('device', {...launch, input: {...launch.input, app: 'com.app.b'}}))
})

test('nameOf gives one of the five names, and null where the press stays', () => {
  const named = id => nameOf({row: {id}, input: {}, target: {kind: 'none', id: 'none'}})
  for (const [id, name] of [
    ['luma.ask', 'reasoning_start'],
    ['luma.steer', 'reasoning_start'],
    ['tasks.run', 'task_and_workflow_start'],
    ['automations.run', 'task_and_workflow_start'],
    ['devices.run.timer', 'device_action'],
    ['devices.run.volume', 'device_action'],
    ['devices.run.window', 'device_action'],
    ['devices.run.launch', 'device_action'],
    ['notes.save', 'own_note_save'],
    ['web.read', 'web_address']
  ])
    assert.equal(named(id), name, id)
  for (const id of [
    'devices.run.clipboard',
    'devices.run.reminder',
    'browser.act',
    'beam.act',
    'beam.replay',
    'desktop.activate',
    'screens.control',
    'constructor'
  ])
    assert.equal(named(id), null, id)
})

test('each line of NEVER has a case that would be a yes without it: gates false, hosted, step, schedule, launch, bridge, child, steer to a machine task, another route, not active, given later', () => {
  const steer = {
    row: {id: 'luma.steer'},
    input: {operation: 'op_1', text: 'go on'},
    target: {kind: 'run', id: 'run_1'},
    steered: {task: false, grant: 'reasoning_start'}
  }
  yes(ask('ask', steer))
  no(ask('ask', {...steer, steered: {task: true, grant: 'reasoning_start'}}), 'steer to a machine task')
  no(ask('ask', {...steer, steered: {task: false, grant: null}}), 'a run that was pressed')
  no(ask('ask', {...steer, steered: null}), 'nothing known of the run')

  for (const which of Object.keys(COVERS)) {
    no(ask(which, {gates: false}), 'gates false')
    no(ask(which, {connection: {id: CONNECTION, door: 'hosted', state: 'active', machine: MACHINE}}), 'hosted')
    // A child of an asked run is a step that Luma takes, so its origin is 'step'.
    for (const origin of ['step', 'schedule', 'launch', 'bridge']) no(ask(which, {origin}), origin)
    for (const state of ['pending', 'paused', 'suspended', 'restored', 'ended'])
      no(ask(which, {connection: {id: CONNECTION, door: 'local', state, machine: MACHINE}}), state)
    no(ask(which, {now: GIVEN - 1}), 'given later')
    yes(ask(which, {now: GIVEN}), 'given now')
  }
  for (const which of DISPATCHES) no(ask(which, {route: {...route, provider: 'claude'}}), 'another route')
})

test('a route with cap bounded or metered is a no for both dispatches. A made-up route with cap enforced is a yes. A consent after the grant is a no', () => {
  for (const which of DISPATCHES) {
    yes(ask(which), 'enforced')
    for (const cap of ['bounded', 'metered']) no(ask(which, {route: {...route, cap}}), cap)
    no(ask(which, {consentedAt: GIVEN + 1}), 'consent after the grant')
  }
})

test('a workflow that the connection drafted, another revision or definition, free text without the mark: no', () => {
  yes(ask('workflow'))
  yes(ask('workflow', changed('workflow', 'workflow', {draftedBy: {...own, id: OTHER}})))
  no(ask('workflow', changed('workflow', 'workflow', {draftedBy: own})))
  no(ask('workflow', changed('workflow', 'workflow', {revision: 4})))
  no(ask('workflow', changed('workflow', 'workflow', {definition: 'sha256:' + 'e'.repeat(64)})))
  const free = changed('workflow', 'workflow', {freeText: true})
  no(ask('workflow', free))
  yes(ask('workflow', free, {what: {...COVERS.workflow[1], freeText: true}}))
  yes(ask('workflow', {}, {what: {...COVERS.workflow[1], kind: 'goal'}}), 'a goal')
})

test('device: the second before until yes, at until no. Clipboard and reminder never', () => {
  const until = COVERS.device[1].until
  yes(ask('device', {now: until - 1000}))
  no(ask('device', {now: until}))
  for (const action of ['clipboard', 'reminder'])
    no(ask('device', {row: {id: 'devices.run.' + action}, input: {machine: MACHINE, action}}), action)
})

test("note: a share, a member's share and an owner's edit each end it, and it does not begin again", () => {
  yes(ask('note'))
  // A public share and a member's share both arrive as `share`, which noteFacts of products-notes.js fills.
  no(ask('note', changed('note', 'note', {share: true})), 'a share')
  const edited = changed('note', 'note', {ownerEditAt: GIVEN - DAY})
  no(ask('note', edited), "an owner's edit")
  no(ask('note', edited, {at: NOW}), 'a later grant does not begin it again')
})

test('web: a hop to another host, a port, a number address, a sub-domain: no. Each of the seven private scopes in the union: no', () => {
  yes(ask('web', {hop: 'https://docs.example.com/b'}))
  const bad = [
    'https://other.example.com/a',
    'https://docs.example.com:8443/a',
    'https://93.184.216.34/a',
    'https://www.docs.example.com/a',
    'http://docs.example.com/a',
    'https://user@docs.example.com/a',
    'not an address'
  ]
  for (const address of bad) {
    no(ask('web', {hop: address}), 'hop ' + address)
    no(ask('web', {input: {address}}), address)
  }
  yes(ask('web', {union: ['ask', 'web:read', 'notes:draft', 'notes:write', 'machines:read']}))
  for (const scope of [
    'notes:read',
    'media:read',
    'owner_chats:read',
    'automation:read',
    'universe:read',
    'interactive:propose',
    'tasks:run'
  ])
    no(ask('web', {union: ['web:read', scope]}), scope)
})

test('read refuses the whole record for each bad form of Contract 5.25, and version 1 with five times press is good', () => {
  const press = Object.fromEntries(NAMES.map(name => [name, 'press']))
  assert.deepEqual(read(record({version: 1, ...press})), {ok: true, switches: pressed()})
  assert.deepEqual(read(record(pressed())), {ok: true, switches: pressed()})
  assert.equal(read(record(pressed(), {door: 'hosted'})).ok, true)

  const all = NAMES.map(name => {
    const [, what] = Object.values(COVERS).find(([of]) => of === name)
    return [name, {value: 'standing', grants: [grant(name, what, {id: 'stand_' + name.slice(0, 22).padEnd(22, '_')})]}]
  })
  const full = {version: 2, ...Object.fromEntries(all)}
  assert.equal(read(record(full)).ok, true)

  const refused = (value, what) => assert.deepEqual(read(value), {ok: false, code: 'scope_needed'}, what)
  const [name, what] = COVERS.web
  const good = grant(name, what)
  const withGrants = grants => record({...pressed(), [name]: {value: 'standing', grants}})
  const withCovers = (of, value) => record(standing(of, grant(of, value)))
  assert.equal(read(withGrants([good])).ok, true)

  refused(record({...pressed(), version: 3}), 'another version')
  refused(record({version: 1, ...press, web_address: 'standing'}), 'version 1 with another value')
  refused(record({...full, version: 1}), 'version 1 with a grant')
  const {web_address: left, ...missing} = pressed()
  refused(record(missing), 'a missing name')
  refused(record({...pressed(), tabs: 'press'}), 'another name')
  refused(record(null), 'no switches')
  for (const value of ['standing', null, {value: 'standing'}, {value: 'press', grants: [good]}])
    refused(record({...pressed(), [name]: value}), 'no SWITCH ' + JSON.stringify(value))
  refused(withGrants([]), 'no grant')
  const ids = Array.from({length: 21}, (_, i) => grant(name, what, {id: 'stand_' + String(i).padStart(22, '0')}))
  refused(withGrants(ids), '21 grants')
  assert.equal(read(withGrants(ids.slice(1))).ok, true, '20 grants')

  refused(withGrants([{...good, extra: 1}]), 'a field too many')
  for (const field of Object.keys(good)) {
    const {[field]: gone, ...rest} = good
    refused(withGrants([rest]), 'missing ' + field)
  }
  refused(withGrants([good, good]), 'an id twice')
  const [, note] = COVERS.note
  refused(
    record({...standing(name, good), own_note_save: {value: 'standing', grants: [grant('own_note_save', note)]}}),
    'an id under two names'
  )
  refused(withGrants([{...good, digest: 'sha256:' + '0'.repeat(64)}]), 'a digest that does not fit')
  refused(record(standing('own_note_save', grant(name, {}))), 'a digest of another name')
  refused(withGrants([grant(name, what, {connection: OTHER})]), 'another connection')
  refused(record(standing(name, good), {door: 'hosted'}), 'hosted')
  refused(withGrants([grant(name, what, {id: 'stand_short'})]), 'a bad id')
  for (const given of [
    {by: ACCOUNT, at: GIVEN},
    {by: ACCOUNT, at: GIVEN, surface: 'device'},
    {by: ACCOUNT, at: 'today', surface: 'app'},
    {by: 'me', at: GIVEN, surface: 'app'}
  ]) {
    const id = good.id
    const digest = digestOf(id, CONNECTION, name, what, given)
    refused(withGrants([{id, connection: CONNECTION, covers: what, given, digest}]), 'given ' + JSON.stringify(given))
  }

  const device = COVERS.device[1]
  const {apps, ...noApps} = device
  const badCovers = {
    reasoning_start: [
      {provider: 'codex', machine: MACHINE},
      {provider: '', machine: MACHINE, model: 'any'},
      {provider: 'codex', machine: 'mac', model: 'any'}
    ],
    task_and_workflow_start: [
      {kind: 'task', provider: 'codex', machine: MACHINE},
      {kind: 'other', provider: 'codex', machine: MACHINE, mode: 'plan'},
      {...COVERS.workflow[1], revision: 0},
      {...COVERS.workflow[1], definition: 'abc'},
      {...COVERS.workflow[1], freeText: 'yes'}
    ],
    device_action: [
      {...device, actions: []},
      {...device, actions: ['clipboard']},
      {...device, actions: ['timer', 'timer'], apps: undefined},
      noApps,
      {...device, apps: []},
      {...device, actions: ['timer']},
      {...device, until: GIVEN + 367 * DAY},
      {...device, until: '2027-01-01'}
    ],
    own_note_save: [{note: 'n'}],
    web_address: [
      'Docs.example.com',
      '*.example.com',
      'example.com:443',
      '10.0.0.1',
      '0x7f.1',
      'localhost',
      'example.com.',
      'a b.com'
    ].map(host => ({host}))
  }
  for (const [of, values] of Object.entries(badCovers))
    for (const value of values)
      refused(withCovers(of, JSON.parse(JSON.stringify(value))), of + ' ' + JSON.stringify(value))
  assert.equal(read(withCovers('device_action', {...device, until: GIVEN + 366 * DAY})).ok, true)
})

test('the words of a grant say what it covers, with its machine by name and its end date', () => {
  const machines = [{id: MACHINE, name: 'Studio'}]
  const titles = {automations: {[DEFINITION]: 'Morning'}}
  const words = which => wordsOf(COVERS[which][0], COVERS[which][1], {machines, titles})
  assert.equal(words('ask'), 'Ask codex on Studio, with any model')
  assert.equal(words('task'), 'Run a task with codex on Studio in mode plan')
  assert.equal(words('workflow'), 'Start the workflow Morning at revision 3, with no free text')
  assert.equal(words('device'), 'Start a timer and open com.app.a on Studio, until 2027-01-16')
  assert.equal(
    words('note'),
    'Save a new note from its own draft, and later changes to it, until the note is shared or the owner edits it'
  )
  assert.equal(words('web'), 'Read addresses on docs.example.com')
})

test('a steer or a choice without the facts of a reasoning run, and a task without the machine of its connection, are each a no', () => {
  const base = {row: {id: 'luma.steer'}, target: {kind: 'run', id: 'run_1'}}
  const inputs = [
    {operation: 'op_1', text: 'go on'},
    {operation: 'op_1', question: 'q_1', choice: 'c_1'}
  ]
  const run = {task: false, grant: 'reasoning_start'}
  for (const input of inputs) {
    yes(ask('ask', {...base, input, steered: run}))
    for (const steered of [undefined, null, {...run, task: true}, {...run, grant: null}])
      no(ask('ask', {...base, input, steered}), JSON.stringify(steered))
  }
  const connection = {id: CONNECTION, door: 'local', state: 'active'}
  for (const machine of [undefined, null, ELSEWHERE])
    no(ask('task', {connection: {...connection, machine}}), String(machine))
})
