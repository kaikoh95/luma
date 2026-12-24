import {test} from 'node:test'
import assert from 'node:assert/strict'
import {startHost} from '../../hub/engine-host.js'
import {sha, canonical} from '../../hub/engine-identity.js'
import {createCards} from '../../hub/engine-cards.js'
import {limits as usual} from '../../hub/engine-contract.js'
import {createPresence, pressJob} from '../../hub/engine-press.js'
import {createProofs} from '../../hub/connector-proof.js'
import {createGates} from '../../hub/connector-gates.js'
import {createSetup} from '../../hub/connector-setup.js'
import {clock, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const account = '11111111-1111-4111-8111-111111111111',
  workspace = 'ws_1',
  constellation = 'constellation_1'
const DAY = 86400000
const none = {targets: 'none', providers: 'none', universes: 'none', automations: 'none'}
const grant = (scope, more = {}) => ({scope, ...none, ...more})
const tasks = machine => grant('tasks:run', {providers: [{machine, provider: 'codex'}]})

const owner = (kind = 'coordinator', standing = 'owner') => ({
  kind,
  id: 'surface_' + kind,
  account: {id: account, standing},
  constellation,
  workspace,
  machine: kind === 'coordinator' ? 'mac_1' : 'none',
  grant: 'none',
  origin: 'none',
  author: {kind: 'owner', id: account, label: 'none'}
})

// A real host over a folder of the test's own, with made-up ports, and a setup beside it.
async function world(t, {products: items = {}} = {}) {
  const time = clock({at: 1767614400000}),
    bytes = random('setup')
  const stored = new Map()
  let machine = null
  const catalogue = {
    machine: id => ({id, account}),
    routes: () => [
      {
        id: 'route_1',
        revision: 1,
        host: machine,
        provider: 'codex',
        model: 'undisclosed',
        type: 'local',
        holds: ['machine-run', 'reasoning-only'],
        allowed: 'yes',
        ready: 'yes',
        available: 'yes',
        takes: {images: false, audio: false},
        context: 100000,
        price: 'unpriced'
      }
    ]
  }
  const products = {
    item: (view, {kind, id}) => items[kind + ':' + id] ?? null,
    precheck: () => ({ok: true}),
    read: () => ({ok: false, code: 'not_found'}),
    change: () => ({ok: false, code: 'not_found'}),
    readBack: () => null,
    find: () => null
  }
  const presence = createPresence()
  const host = await startHost({
    dir: tempFolder(t),
    secrets: {get: async name => stored.get(name) ?? null, set: async (name, value) => void stored.set(name, value)},
    portal: null,
    fence: false,
    program: 'program_1',
    account,
    workspace,
    ports: {clock: time, random: bytes, link: {}, models: {}, products, web: {}, catalogue, presence}
  })
  t.after(() => host.close())
  machine = host.machine

  const who = {signedIn: true, account: 'uaccount_1', registration: 'registration_1'}
  const asked = []
  const challenges = {
    async open(ask) {
      let pass, fail
      const done = new Promise((resolve, reject) => {
        pass = () => resolve({signedInAt: time.now(), approvedAt: time.now()})
        fail = code => reject(Object.assign(Error(code), {code}))
      })
      asked.push({ask, pass, fail})
      return {code: 'ABCD-1234', url: 'https://portal.example/approve', expires: time.now() + 300000, done, cancel() {}}
    }
  }
  const proofs = createProofs({challenges, clock: time, random: bytes})
  const served = {},
    seen = {},
    live = {}
  let synced = 0
  const door = {
    sync: async () => void synced++,
    served: id => served[id] ?? null,
    seen: id => seen[id] ?? false,
    live: id => live[id] ?? null
  }
  const machines = () => [{id: host.machine, name: 'This Mac', here: true}]
  const gates = createGates({system: 'macos', results: {}})
  const press = pressJob({
    contract: host.contract,
    stamp: host.stamp,
    presence,
    sentences: () => []
  })
  const made = {
    host,
    proofs,
    identity: () => ({...who}),
    door,
    gates,
    press,
    machines,
    launcher: () => ({node: '/app/node', script: '/app/luma-agent.js'}),
    clock: time,
    random: bytes
  }
  const setup = createSetup(made)
  t.after(() => setup.close())

  const run = (name, input, {surface = 'app', requester} = {}) =>
    setup.entries[name].run({
      view: host.view,
      host,
      products,
      channel: channelFor(surface),
      requester: requester ?? owner(surface === 'app' ? 'coordinator' : 'web'),
      input,
      signal: new AbortController().signal
    })
  function channelFor(via) {
    return {
      via,
      account: {id: account, standing: 'owner'},
      constellation,
      workspace,
      machine: via === 'app' ? host.machine : 'none',
      deviceClass: via === 'app' ? 'hub' : 'web',
      shares: 0,
      label: null,
      handle: via === 'app' ? null : 'web_1',
      capability: null,
      peer: null,
      insideRun: null,
      proof: null
    }
  }

  // Gives the proofs that a job waits for and lets its commit settle.
  async function prove(state, {os = true, challenge = true} = {}) {
    if (os && state.waits.includes('os')) proofs.yes({handoff: state.id, digest: proofs.card(state.id).digest})
    if (challenge && state.waits.includes('challenge')) asked.at(-1).pass()
    await time.advance(0)
    await time.advance(0)
    return proofs.state(state.id)
  }

  const connect = async (label = 'claude', scopes = [grant('ask')], surface = 'app') => {
    const state = await run('agents.connect', {machine: host.machine, label, scopes, limits: null}, {surface})
    const ended = await prove(state)
    assert.equal(ended.state, 'done', ended.code)
    return ended.value.id
  }
  const record = id => host.view.connection(id)
  const set = change => host.change({requester: 'host', change})
  // What a connection asks over its own door.
  const agentStarts = (label, action, input) =>
    host.contract.start({
      channel: {
        via: 'local',
        account: {id: account, standing: 'owner'},
        constellation,
        workspace,
        machine: host.machine,
        deviceClass: 'hub',
        shares: 0,
        label,
        handle: null,
        capability: null,
        peer: {pid: 1, path: '/agent'},
        insideRun: false,
        proof: null
      },
      requester: host.stamp({
        via: 'local',
        account: {id: account, standing: 'owner'},
        constellation,
        workspace,
        machine: host.machine,
        deviceClass: 'hub',
        shares: 0,
        label,
        handle: null,
        capability: null,
        peer: {pid: 1, path: '/agent'},
        insideRun: false,
        proof: null
      }).requester,
      input: {action, input, key: 'k'.repeat(22)},
      signal: new AbortController().signal
    })

  return {
    host,
    time,
    who,
    asked,
    proofs,
    setup,
    made,
    run,
    prove,
    connect,
    record,
    set,
    agentStarts,
    served,
    seen,
    live,
    synced: () => synced
  }
}

const refused = code => error => error.code === code
const workflow = (id, title, revision = 1) => ({
  ['automation:' + id]: {kind: 'automation', id, revision, title, body: {id, revision, nodes: []}}
})

test('connect-needs-fresh-proof: the app needs os and challenge, the portal the challenge. With one missing there is no record and the setting stays off. With both the record and the setting come in one append', async t => {
  const w = await world(t)
  const input = label => ({machine: w.host.machine, label, scopes: [grant('ask')], limits: null})
  const app = await w.run('agents.connect', input('claude'))
  assert.deepEqual(app.waits, ['os', 'challenge'])
  await w.prove(app, {challenge: false})
  assert.equal(w.host.view.connections().length, 0)
  const portal = await w.run('agents.connect', input('codex'), {surface: 'portal'})
  assert.deepEqual(portal.waits, ['challenge'])
  const other = await w.run('agents.connect', input('gemini'))
  await w.prove(other, {os: false})
  assert.equal(w.host.view.connections().length, 0)
  assert.equal(w.host.view.setting('connections'), null)

  const state = await w.run('agents.connect', input('other'))
  const before = w.host.parts.journal.after(null, 0).length
  const ended = await w.prove(state)
  assert.equal(ended.state, 'done', ended.code)
  const added = w.host.parts.journal.after(null, 0).slice(before)
  const types = added.map(entry => entry.type)
  assert.ok(types.includes('connection') && types.includes('setting'))
  assert.equal(new Set(added.filter(e => ['connection', 'setting'].includes(e.type)).map(e => e.at)).size, 1)
  assert.equal(w.host.view.setting('connections'), true)
  assert.equal(w.record(ended.value.id).approved.surface, 'app')
})

test('approval-kinds-separate: a field proof, confirmed or surface in an input is invalid_input', async t => {
  const w = await world(t)
  const inputs = {
    'agents.connect': {machine: w.host.machine, label: 'a', scopes: [grant('ask')], limits: null},
    'agents.change': {connection: 'conn_x', revision: 1, scopes: [grant('ask')], limits: null},
    'agents.resume': {connection: 'conn_x'},
    'agents.pause': {connection: 'all'},
    'agents.disconnect': {connection: 'conn_x'},
    'agents.setting': {on: true},
    'agents.press': {handoff: 'h', digest: 'd', decision: 'approve', choice: null, text: null, shown: []},
    'agents.cancel': {id: 'press_x'}
  }
  for (const [name, input] of Object.entries(inputs))
    for (const field of ['proof', 'confirmed', 'surface'])
      await assert.rejects(w.run(name, {...input, [field]: true}), refused('invalid_input'), name + ' ' + field)
  await assert.rejects(
    w.run('agents.connect', {...inputs['agents.connect'], scopes: [{...grant('ask'), confirmed: true}]}),
    refused('invalid_input')
  )
})

test('access-raised: a widening and a changed limit repeat both proofs, a narrowing needs none and holds at the next check. After it the same request works. A change and a resume by the grant steps write a new approved', async t => {
  const w = await world(t)
  const id = await w.connect('claude', [grant('ask')])
  const first = w.record(id).approved.at
  await w.time.advance(1000)
  const wide = await w.run('agents.change', {
    connection: id,
    revision: 1,
    scopes: [grant('ask'), tasks(w.host.machine)],
    limits: null
  })
  assert.deepEqual(wide.waits, ['os', 'challenge'])
  assert.equal((await w.prove(wide)).state, 'done')
  assert.ok(w.record(id).approved.at > first)

  await w.time.advance(1000)
  const bigger = {...usual, raisesPerDay: usual.raisesPerDay + 1}
  const limit = await w.run('agents.change', {
    connection: id,
    revision: 2,
    scopes: [grant('ask'), tasks(w.host.machine)],
    limits: bigger
  })
  assert.deepEqual(limit.waits, ['os', 'challenge'])
  assert.equal((await w.prove(limit)).state, 'done')

  const approved = w.record(id).approved.at
  const narrow = await w.run('agents.change', {connection: id, revision: 3, scopes: [grant('ask')], limits: null})
  assert.ok(narrow.report)
  assert.equal(w.record(id).approved.at, approved)
  const after = await w.agentStarts('claude', 'tasks.run', {machine: w.host.machine, provider: 'codex', goal: 'x'})
  assert.equal(after.code ?? after.problem, 'scope_needed')

  await w.time.advance(1000)
  const again = await w.run('agents.change', {
    connection: id,
    revision: 4,
    scopes: [grant('ask'), tasks(w.host.machine)],
    limits: null
  })
  await w.prove(again)
  const works = await w.agentStarts('claude', 'tasks.run', {machine: w.host.machine, provider: 'codex', goal: 'x'})
  assert.equal(works.state, 'waiting', works.code ?? works.problem)

  await w.set({op: 'pause', id, record: null, by: 'idle', confirmed: null})
  await w.time.advance(1000)
  const resume = await w.run('agents.resume', {connection: id})
  const before = w.record(id).approved.at
  assert.equal((await w.prove(resume)).state, 'done')
  assert.ok(w.record(id).approved.at > before)
})

test('a grant that moved while the job was open is stale_revision or card_changed, and nothing is written', async t => {
  const w = await world(t)
  const id = await w.connect('claude', [grant('ask'), grant('web:read')])
  const wide = await w.run('agents.change', {
    connection: id,
    revision: 1,
    scopes: [grant('ask'), grant('web:read'), grant('notes:read')],
    limits: null
  })
  await w.run('agents.change', {connection: id, revision: 1, scopes: [grant('ask')], limits: null})
  const stored = structuredClone(w.record(id))
  const ended = await w.prove(wide)
  assert.equal(ended.state, 'refused')
  assert.equal(ended.code, 'stale_revision')
  assert.deepEqual(w.record(id), stored)
  await assert.rejects(
    w.run('agents.change', {connection: id, revision: 1, scopes: [grant('ask')], limits: null}),
    refused('stale_revision')
  )
})

test('resume of each hold needs what the table of needs says, and lifts no other hold', async t => {
  const w = await world(t)
  const id = await w.connect('claude')
  const holds = () => w.record(id).holds.map(hold => hold.by)
  const hold = (op, by) => w.set({op, id, record: null, by, confirmed: null})

  for (const by of ['owner', 'declines']) {
    await hold('pause', by)
    const app = await w.run('agents.resume', {connection: id})
    assert.deepEqual(app.waits, ['os'])
    assert.equal((await w.prove(app)).state, 'done')
    assert.deepEqual(holds(), [])
    await hold('pause', by)
    const portal = await w.run('agents.resume', {connection: id}, {surface: 'portal'})
    assert.deepEqual(portal.waits, ['challenge'])
    assert.equal((await w.prove(portal)).state, 'done')
  }
  for (const [op, by] of [
    ['pause', 'idle'],
    ['suspend', 'machine'],
    ['suspend', 'account-link'],
    ['restore', 'backup']
  ]) {
    await hold('pause', 'owner')
    await hold(op, by)
    const app = await w.run('agents.resume', {connection: id})
    assert.deepEqual(app.waits, ['os', 'challenge'], by)
    assert.equal((await w.prove(app)).state, 'done', by)
    assert.deepEqual(holds(), ['owner'], by)
    const rest = await w.run('agents.resume', {connection: id})
    await w.prove(rest)
  }
  await assert.rejects(w.run('agents.resume', {connection: id}), refused('invalid_input'))
  await hold('suspend', 'sign-out')
  await assert.rejects(w.run('agents.resume', {connection: id}), refused('signed_out'))
})

test('pause, pause all, disconnect and off each give a report with what was stopped, withdrawn, delivered and spent. Off with a run at work stops it at its next check', async t => {
  const w = await world(t)
  const one = await w.connect('claude', [grant('ask'), tasks(w.host.machine)])
  const two = await w.connect('codex')
  const three = await w.connect('gemini')
  const waiting = await w.agentStarts('claude', 'tasks.run', {machine: w.host.machine, provider: 'codex', goal: 'x'})
  assert.equal(waiting.state, 'waiting')
  const card = w.host.view.waiting({connection: one})[0].id
  const keys = ['stopped', 'withdrawn', 'delivered', 'spent']

  const {report} = await w.run('agents.pause', {connection: one})
  for (const key of keys) assert.ok(key in report, key)
  assert.equal(report.state, 'paused')
  assert.equal(report.stopped.length, 1)
  assert.deepEqual(report.withdrawn, [card])
  assert.deepEqual(report.spent, {calls: 0, input: 0, output: 0})

  const {reports} = await w.run('agents.pause', {connection: 'all'})
  assert.equal(reports.length, 3)
  for (const each of reports) for (const key of keys) assert.ok(key in each, key)

  const gone = await w.run('agents.disconnect', {connection: two})
  assert.equal(gone.report.state, 'ended')
  for (const key of keys) assert.ok(key in gone.report, key)

  const off = await w.run('agents.setting', {on: false})
  assert.equal(off.reports.length, 2)
  for (const each of off.reports) for (const key of keys) assert.ok(key in each, key)
  assert.equal(w.host.view.setting('connections'), false)
  assert.ok(w.synced() > 0)
  assert.equal(w.record(three).base, 'active')

  // A run at work: the next check after off refuses it.
  const resume = await w.run('agents.setting', {on: true})
  await w.prove(resume)
  const free = await w.connect('other', [grant('ask'), tasks(w.host.machine)])
  const at = await w.agentStarts('other', 'tasks.run', {machine: w.host.machine, provider: 'codex', goal: 'y'})
  assert.equal(at.state, 'waiting', free)
  const last = await w.run('agents.setting', {on: false})
  // Its card still waits, so the report names none as withdrawn.
  assert.equal(w.host.view.waiting({connection: free}).length, 1)
  assert.deepEqual(last.reports.find(each => each.connection === free).withdrawn, [])
  const next = await w.agentStarts('other', 'tasks.run', {machine: w.host.machine, provider: 'codex', goal: 'z'})
  assert.equal(next.code ?? next.problem, 'not_connected')
})

test('a requester that is a member, a device, a run or a connection gets needs_person on every entry', async t => {
  const w = await world(t)
  const conn = {...owner('connection'), id: 'conn_1', grant: 1, origin: {connection: 'conn_1', grant: 1}}
  const others = [
    owner('coordinator', 'member'),
    owner('device'),
    {...owner('run'), origin: conn.origin},
    conn,
    {...owner(), origin: conn.origin}
  ]
  assert.ok(Object.keys(w.setup.entries).length === 11)
  for (const name of Object.keys(w.setup.entries))
    for (const requester of others)
      await assert.rejects(
        w.run(name, {}, {requester}),
        error => error.code === 'needs_person' && error.status === 403,
        name
      )
  w.who.signedIn = false
  await assert.rejects(
    w.run('agents.connect', {machine: w.host.machine, label: 'a', scopes: [grant('ask')], limits: null}),
    refused('signed_out')
  )
})

test('with a new action in the registry: a narrowing needs no proof and does not hold it, a changed limit does not add it, and accept names it in its lines and needs both proofs', async t => {
  const w = await world(t)
  const id = await w.connect('claude', [grant('ask'), grant('notes:read')])
  const whole = w.record(id)
  const scopes = whole.scopes.map(entry =>
    entry.scope === 'notes:read' ? {...entry, actions: entry.actions.slice(1)} : entry
  )
  const missing = whole.scopes.find(entry => entry.scope === 'notes:read').actions[0]
  await w.set({op: 'widen', id, record: {...whole, scopes}, by: null, confirmed: {passport: true, owner: true}})
  const revision = () => w.record(id).grantRevision
  const held = () => w.record(id).scopes.flatMap(entry => entry.actions)

  const narrow = await w.run('agents.change', {
    connection: id,
    revision: revision(),
    scopes: [grant('notes:read')],
    limits: null
  })
  assert.ok(narrow.report)
  assert.ok(!held().includes(missing))

  const limit = await w.run('agents.change', {
    connection: id,
    revision: revision(),
    scopes: [grant('notes:read')],
    limits: {...usual, asksPerDay: 1}
  })
  await w.prove(limit)
  assert.ok(!held().includes(missing))

  const accept = await w.run('agents.change', {
    connection: id,
    revision: revision(),
    scopes: [grant('notes:read', {accept: true})],
    limits: null
  })
  assert.deepEqual(accept.waits, ['os', 'challenge'])
  const lines = w.proofs.card(accept.id).lines.filter(line => line.label === 'New')
  assert.equal(lines.length, 1)
  await w.prove(accept)
  assert.ok(held().includes(missing))
})

test('a hold that came while a resume was open, and a grant that moved, give card_changed and lift nothing', async t => {
  const w = await world(t)
  const id = await w.connect('claude', [grant('ask'), grant('web:read')])
  const hold = (op, by) => w.set({op, id, record: null, by, confirmed: null})
  await hold('pause', 'owner')
  const first = await w.run('agents.resume', {connection: id})
  await hold('pause', 'idle')
  const ended = await w.prove(first)
  assert.equal(ended.code, 'card_changed')
  assert.equal(w.record(id).holds.length, 2)

  const second = await w.run('agents.resume', {connection: id})
  await w.run('agents.change', {
    connection: id,
    revision: w.record(id).grantRevision,
    scopes: [grant('ask')],
    limits: null
  })
  const late = await w.prove(second)
  assert.equal(late.code, 'card_changed')
  assert.equal(w.record(id).holds.length, 2)
})

test('the record passes the row check of the real journal, and a card of the new connection is drawn by the real hub/engine-cards.js', async t => {
  const w = await world(t)
  const id = await w.connect('claude')
  const record = w.record(id)
  assert.equal(record.door, 'local')
  assert.equal(record.device, 'none')
  assert.equal(record.reportedName, 'claude')
  assert.equal(record.confirmedBy, 'uaccount_1')
  assert.equal(record.grantRevision, 1)
  assert.equal(record.lastUse, null)
  assert.ok(id.startsWith('conn_'))

  const cards = createCards({registry: w.host.parts.registry, limits: usual})
  const drawn = cards.card(w.host.view, {
    class: 'start',
    action: 'luma.ask',
    target: {kind: 'none', id: 'none'},
    input: {text: 'Hello'},
    requester: {...owner('connection'), id, grant: 1, origin: {connection: id, grant: 1}},
    launch: null,
    prompt: null,
    candidates: [],
    references: [],
    chat: null,
    limited: [],
    expires: w.time.now() + 1000
  })
  assert.ok(drawn.ok !== false)
  assert.ok(canonical(drawn).includes('claude'))
})

test('news: new and changed from the records, the same after a new createSetup over the same store, none for an ended connection or after 24 hours', async t => {
  const w = await world(t)
  const one = await w.connect('claude')
  const two = await w.connect('codex')
  await w
    .run('agents.change', {connection: two, revision: 1, scopes: [grant('ask')], limits: {...usual, line: 1}})
    .then(state => w.prove(state))
  const gone = await w.connect('gemini')
  await w.run('agents.disconnect', {connection: gone})
  const news = w.setup.news()
  assert.deepEqual(
    news.map(item => [item.connection, item.label, item.what]),
    [
      [one, 'claude', 'new'],
      [two, 'codex', 'changed']
    ]
  )
  assert.deepEqual(createSetup(w.made).news(), news)
  await w.time.advance(DAY)
  assert.deepEqual(w.setup.news(), [])
})

test('live from a made-up door: current, old and unknown reach the row', async t => {
  const w = await world(t)
  const ids = [await w.connect('claude'), await w.connect('codex'), await w.connect('gemini')]
  Object.assign(w.served, {[ids[0]]: 'sha:a', [ids[1]]: 'sha:a'})
  Object.assign(w.live, {[ids[0]]: 'sha:a', [ids[1]]: 'sha:b', [ids[2]]: 'sha:b'})
  const {rows} = await w.run('agents.list', {})
  assert.deepEqual(
    rows.map(row => row.tools),
    ['current', 'old', 'unknown']
  )
})

test('a scope that needs named items and names none is invalid_input with that field, for each of them. tasks:run records the machines of its providers as targets, and the real gate lets the run through', async t => {
  const w = await world(t)
  const needs = [
    ['machines:read', 'targets'],
    ['devices:propose', 'targets'],
    ['interactive:propose', 'targets'],
    ['tasks:run', 'providers'],
    ['universe:read', 'universes'],
    ['automation:read', 'automations'],
    ['automation:run', 'automations']
  ]
  for (const [scope, field] of needs)
    for (const value of ['none', []])
      await assert.rejects(
        w.run('agents.connect', {
          machine: w.host.machine,
          label: 'a',
          scopes: [grant(scope, {[field]: value})],
          limits: null
        }),
        error => error.code === 'invalid_input' && error.at === field,
        scope
      )
  const id = await w.connect('claude', [grant('ask'), tasks(w.host.machine)])
  const stored = w.record(id).scopes.find(entry => entry.scope === 'tasks:run')
  assert.deepEqual(stored.targets, [w.host.machine])
  const answer = await w.agentStarts('claude', 'tasks.run', {machine: w.host.machine, provider: 'codex', goal: 'x'})
  assert.equal(answer.state, 'waiting', answer.code ?? answer.problem)
})

test('a workflow named by its ID is recorded by the digest of its present body, and its title stands in the lines. An ID that is not there and a digest that the stored grant lacks are invalid_input, and one that it has is kept', async t => {
  const items = workflow('flow_1', 'Nightly build')
  const w = await world(t, {products: items})
  const run = (scopes, label = 'claude') =>
    w.run('agents.connect', {machine: w.host.machine, label, scopes, limits: null})
  const state = await run([grant('automation:read', {automations: ['flow_1']})])
  const lines = w.proofs.card(state.id).lines
  assert.ok(lines.some(line => line.label === 'Access' && line.text.includes('Nightly build')))
  const id = (await w.prove(state)).value.id
  const digest = sha(items['automation:flow_1'].body)
  assert.deepEqual(w.record(id).scopes.find(e => e.scope === 'automation:read').automations, [digest])

  for (const bad of ['flow_9', 'sha256:' + '0'.repeat(64)])
    await assert.rejects(
      run([grant('automation:read', {automations: [bad]})], 'codex'),
      error => error.code === 'invalid_input' && error.at === 'automations'
    )
  const kept = await w.run('agents.change', {
    connection: id,
    revision: 1,
    scopes: [grant('automation:read', {automations: [digest]})],
    limits: null
  })
  assert.ok(kept.report)
  assert.deepEqual(w.record(id).scopes.find(e => e.scope === 'automation:read').automations, [digest])
})

test('a press job through the real pressJob: a decline ends done with answered decline, an approval whose work is refused ends done with that problem in its result, and a stale card ends refused', async t => {
  const w = await world(t)
  await w.connect('claude', [grant('ask'), tasks(w.host.machine)])
  async function card(goal) {
    const made = await w.host.contract.start({
      ...(await startCall(w, goal))
    })
    assert.equal(made.state, 'waiting', made.code)
    const handoff = w.host.view.waiting({}).at(-1)
    return {handoff: handoff.id, digest: handoff.digest}
  }
  const answer = async ({handoff, digest}, decision) => {
    const state = await w.run('agents.press', {handoff, digest, decision, choice: null, text: null, shown: []})
    return w.prove(state)
  }

  const declined = await answer(await card('a'), 'decline')
  assert.equal(declined.state, 'done', declined.code)
  assert.equal(declined.value.answered, 'decline')

  const approved = await answer(await card('b'), 'approve')
  assert.equal(approved.state, 'done', approved.code)
  assert.equal(approved.value.answered, 'approve')
  assert.ok(approved.value.result.problem, 'the machine port is made up, so the work is refused')

  const stale = await card('c')
  const state = await w.run('agents.press', {...stale, decision: 'approve', choice: null, text: null, shown: []})
  await w.run('agents.pause', {connection: 'all'})
  const ended = await w.prove(state)
  assert.equal(ended.state, 'refused')
})

async function startCall(w, goal) {
  const channel = {
    via: 'local',
    account: {id: account, standing: 'owner'},
    constellation,
    workspace,
    machine: w.host.machine,
    deviceClass: 'hub',
    shares: 0,
    label: 'claude',
    handle: null,
    capability: null,
    peer: {pid: 1, path: '/agent'},
    insideRun: false,
    proof: null
  }
  return {
    channel,
    requester: w.host.stamp(channel).requester,
    input: {
      action: 'tasks.run',
      input: {machine: w.host.machine, provider: 'codex', goal},
      key: goal.repeat(22)
    },
    signal: new AbortController().signal
  }
}

test('two workflows, or two revisions of one, with the same title stand each with the first 8 characters of its digest behind the title, and a title that stands once has none', async t => {
  const items = {...workflow('flow_1', 'Build'), ...workflow('flow_2', 'Build'), ...workflow('flow_3', 'Deploy')}
  const w = await world(t, {products: items})
  const state = await w.run('agents.connect', {
    machine: w.host.machine,
    label: 'claude',
    scopes: [grant('automation:read', {automations: ['flow_1', 'flow_2', 'flow_3']})],
    limits: null
  })
  const text = w.proofs.card(state.id).lines.find(line => line.label === 'Access').text
  const short = id => sha(items['automation:' + id].body).slice(7, 15)
  assert.ok(text.includes(`Build (${short('flow_1')})`))
  assert.ok(text.includes(`Build (${short('flow_2')})`))
  assert.ok(text.endsWith('Deploy'))
})

test("the lines of a press job for a card with an empty limited have 'Source limited to' with 'no single machine'", async () => {
  const card = {
    handoff: 'hand_123456789',
    state: 'open',
    control: 'press',
    digest: 'sha256:x',
    card: {
      v: 1,
      title: 't',
      label: 'l',
      agent: null,
      action: null,
      target: {kind: 'none', id: 'none', name: null},
      addresses: [],
      text: null,
      fields: [],
      patch: null,
      machine: null,
      provider: null,
      model: null,
      effort: null,
      mode: null,
      ceiling: {hold: 'none'},
      reads: null,
      bytes: null,
      references: [],
      choices: [],
      limited: [],
      files: [],
      control: 'press'
    }
  }
  const press = pressJob({
    contract: {inspect: async () => ({data: [{kind: 'card', value: card}]})},
    stamp: () => ({ok: true, requester: {}}),
    presence: createPresence(),
    sentences: () => []
  })
  const job = await press({
    channel: {via: 'app'},
    input: {handoff: card.handoff, digest: card.digest, decision: 'approve', choice: null, text: null, shown: []}
  })
  assert.deepEqual(
    job.lines.filter(line => line.label === 'Source limited to'),
    [{label: 'Source limited to', text: 'no single machine'}]
  )
})

test('a sign-out between the check of the identity and the end of the append of a new connection: it has the hold sign-out, and signing in again lifts it', async t => {
  const w = await world(t)
  const change = w.host.change
  const host = {
    ...w.host,
    change: async request => {
      const done = await change(request)
      if (request.change?.op === 'make') w.who.signedIn = false
      return done
    }
  }
  const setup = createSetup({...w.made, host})
  const state = await setup.entries['agents.connect'].run({
    view: w.host.view,
    host,
    channel: {via: 'app'},
    requester: owner(),
    input: {machine: w.host.machine, label: 'claude', scopes: [grant('ask')], limits: null}
  })
  const ended = await w.prove(state)
  assert.equal(ended.state, 'done', ended.code)
  assert.deepEqual(
    ended.value.holds.map(hold => hold.by),
    ['sign-out']
  )
  w.who.signedIn = true
  const {createWatch} = await import('../../hub/connector-watch.js')
  await createWatch({host: w.host, identity: () => ({...w.who}), clock: w.time}).watch()
  assert.deepEqual(w.record(ended.value.id).holds, [])
})

test("a job that takes in new actions has one line 'New' for each, with the words of its scope and the title of its row, and no ID", async t => {
  const w = await world(t)
  const id = await w.connect('claude', [grant('notes:read'), grant('ask')])
  const whole = w.record(id)
  const scopes = whole.scopes.map(entry => (entry.scope === 'notes:read' ? {...entry, actions: []} : entry))
  const missing = whole.scopes.find(entry => entry.scope === 'notes:read').actions
  await w.set({op: 'widen', id, record: {...whole, scopes}, by: null, confirmed: {passport: true, owner: true}})
  const state = await w.run('agents.change', {
    connection: id,
    revision: w.record(id).grantRevision,
    scopes: [grant('notes:read', {accept: true}), grant('ask')],
    limits: null
  })
  const lines = w.proofs.card(state.id).lines.filter(line => line.label === 'New')
  assert.equal(lines.length, missing.length)
  for (const [index, action] of missing.entries()) {
    const row = w.host.parts.registry.actions.find(row => row.id === action)
    assert.equal(lines[index].text, 'Read notes and diagrams: ' + row.title)
    assert.ok(!lines[index].text.includes(action))
  }
})
