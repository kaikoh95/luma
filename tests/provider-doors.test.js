// Contract 5.10, THE DOOR: the eight entries of class providers, over a real host, the real catalogue, choices, usage
// view and limits reader, behind the door of hub/cutover.js. The scan and the provider's reading are fakes. All of it is
// synthetic.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openEngine } from '../hub/cutover.js'
import * as actions from '../hub/action-registry.js'
import * as contractWords from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as operations from '../hub/engine-operations.js'
import { realClock } from '../hub/engine-clock.js'
import { createCatalogue } from '../hub/provider-catalogue.js'
import { providerDoors } from '../hub/provider-doors.js'
import { createUsageView } from '../hub/usage-view.js'
import { createLimitsReader } from '../hub/usage-limits.js'
import { doubles } from './simulator/doubles.js'
import { fixture } from './simulator/fixture.js'
import { models } from './simulator/models.js'
import { products } from './simulator/products.js'

const account = fixture.accounts[0].id
const workspace = fixture.workspaces[0].id
const paired = '00000000-0000-4000-8000-000000000002'
const gone = '00000000-0000-4000-8000-000000000003'

const NAMES = ['providers.list', 'providers.models', 'providers.choose', 'providers.refresh', 'providers.usage',
  'providers.sessions', 'providers.session', 'providers.limits']
const CANARIES = ['sk-canary0123456789abcdefgh', 'https://canary-address.example/v1', '/Users/canary/private/store',
  'canary-secrets.json']
const canaryFields = { key: CANARIES[0], baseURL: CANARIES[1], path: CANARIES[2], file: CANARIES[3] }
const hex = value => createHash('sha256').update(value).digest('hex')

const state = (more = {}) => ({ found: true, ready: true, holds: true, reason: null, models: ['synthetic-codex'],
  efforts: ['low', 'high'], modes: [{ id: 'read-only', label: 'Read only' }], revision: 'r1',
  server: { one: false, off: false }, ...canaryFields, ...more })

// Thirty models of one server, so that a page of 25 has a next one.
const localModels = Array.from({ length: 30 }, (_, at) => 'synthetic-' + String(at).padStart(2, '0'))
const scanned = () => ({
  programs: { codex: state(), claude: state({ found: false }), 'gemini-cli': state({ found: false }) },
  clients: [],
  connections: [{ provider: 'openai', id: 'openai', model: 'synthetic-api', models: [], rates: null, to: 'to-openai',
    variants: {}, ...canaryFields }],
  servers: [{ id: 'ollama', detected: true, count: 30, ...canaryFields }],
  models: localModels.map(name => ({ id: 'local:' + name, name, service: 'ollama', ...canaryFields }))
})

async function rig (t, { detected, connections, scan, readings = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-doors-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const at = { modelCalls: 0, scans: [], reads: [], online: true }
  const stand = doubles({ lib: { contract: contractWords, identity, operations, registry: actions } })
  // Any use of the model port is a model call.
  const port = new Proxy(models([]), { get (target, name) {
    const value = target[name]
    return typeof value !== 'function' ? value : (...args) => { at.modelCalls++; return value.apply(target, args) }
  } })

  let own = null
  const devices = () => [
    { id: own, name: 'Desk', platform: 'macos', accountId: 'owner', shared: false, online: true },
    { id: paired, name: 'Studio', platform: 'macos', accountId: 'owner', shared: false, online: true }
  ]
  const catalogue = createCatalogue({ clock: realClock(), today: { devices, actions: () => [], inventory: () => null },
    scan: async options => {
      at.scans.push(options)
      return scan ? scan(options, at.scans.length) : scanned()
    } })
  const usage = createUsageView({ names: { machine: id => id === own ? 'Desk' : 'Studio', chat: () => 'A synthetic chat' },
    own: () => own })
  const limits = createLimitsReader({ on: true, clock: realClock(), readers: {
    machine: id => id === own ? { own: true, online: at.online, host: true }
      : id === paired ? { own: true, online: true, host: false } : null,
    codex: async machine => {
      at.reads.push(machine)
      return { plan: 'pro', windows: [], missing: ['limits'], account: 'digest', ...readings }
    }
  } })
  const doors = providerDoors({ catalogue, usage, limits, detected,
    connections: connections ?? (() => [{ provider: 'openai', model: 'synthetic-api', hasKey: true, label: CANARIES[2],
      ...canaryFields }]) })

  const ports = { link: stand.ports.link, catalogue: stand.ports.catalogue, web: stand.ports.web, models: port,
    products: products({ clock: realClock() }) }
  const hub = await openEngine({ dir, engine: { classes: { providers: 'v1' }, account, workspace, program: '1.0.0',
    ports, doors } })
  t.after(async () => { catalogue.close(); await hub.close() })
  assert.equal(hub.fault, null)
  own = hub.host.machine

  const { journal } = hub.host.parts
  const append = entries => journal.transact(() => ({ entries: entries.map(entry => ({ epoch: hub.host.epoch(),
    workspace, account, run: null, step: null, operation: null,
    requester: { kind: 'coordinator', id: own, account, machine: own, grant: 'none', origin: 'none' }, ...entry })) }),
  { lane: 'background' })

  // An earlier session of the owner, as the import leaves it.
  const counts = { calls: 1, input: 10, output: 5 }
  const text = identity.canonical({ v: 1, at: 1, counted: 'earlier', accounts: { owner: { total: counts, sessions: [
    { id: 'chat-earlier', category: 'Chat', updatedAt: '2026-01-05T10:00:00.000Z', ...counts,
      models: [{ provider: 'openai', model: 'OpenAI · synthetic-api' }], work: [{ host: 'mac', ...counts }] }] } } })
  await journal.transact(() => ({ changes: [{ table: 'texts', id: 'text_usage', value: { id: 'text_usage',
    author: { kind: 'luma', id: 'none', label: 'none' }, text, bytes: Buffer.byteLength(text),
    sha: 'sha256:' + hex(text) } }] }), { lane: 'owner' })

  catalogue.attach({ own, name: 'Desk', view: hub.host.view, append, connections: scanned().connections })
  await catalogue.refresh(own)

  Object.assign(at, { hub, catalogue, doors, own })
  at.call = async (entry, input = {}, surface = 'app') => (await hub.door.handle({ surface,
    peer: surface === 'portal' ? { id: 'web-peer-1' } : null, body: { entry, input } })).value
  at.choose = (name, value, surface) => at.call('providers.choose', { name, value }, surface)
  at.pin = (provider, model = null, more = {}) => ({ machine: own, provider, model, effort: null, mode: null, ...more })
  at.agree = provider => at.choose(`providers.consent.${own}.${provider}`,
    { name: 'Synthetic', to: catalogue.bound(own, provider) })
  at.session = async () => (await at.call('providers.sessions', {})).items[0].id
  // A right input of each entry.
  at.right = async () => ({
    'providers.list': {},
    'providers.models': { machine: own, provider: 'ollama', cursor: null, query: '' },
    'providers.choose': { name: 'providers.on', value: true },
    'providers.refresh': { machine: own },
    'providers.usage': {},
    'providers.sessions': { cursor: null, query: '', machine: null, provider: null },
    'providers.session': { id: await at.session() },
    'providers.limits': { machine: own, provider: 'codex', refresh: true }
  })
  return at
}

const refusedInput = { code: 'invalid_input', status: 400 }

test('each entry with its right input, an unknown field, a wrong type and a caller who is not the owner', async t => {
  const at = await rig(t)
  const right = await at.right()
  assert.deepEqual(Object.keys(at.doors).sort(), [...NAMES].sort())
  for (const name of NAMES) {
    for (const surface of ['app', 'portal']) assert.ok(await at.call(name, right[name], surface), name + ' ' + surface)
    await assert.rejects(at.call(name, { ...right[name], unknown: 1 }), refusedInput, name + ': unknown field')
    for (const input of [null, [], 'text']) await assert.rejects(at.call(name, input), refusedInput, name)
    for (const field of Object.keys(right[name])) {
      // value takes any JSON form, and choose judges it.
      if (field === 'value') continue
      await assert.rejects(at.call(name, { ...right[name], [field]: 7 }), refusedInput, name + ': ' + field)
    }
  }
  const required = { 'providers.models': ['machine', 'provider'], 'providers.choose': ['name', 'value'],
    'providers.refresh': ['machine'], 'providers.session': ['id'], 'providers.limits': ['machine', 'provider', 'refresh'] }
  for (const [name, fields] of Object.entries(required)) {
    for (const field of fields) {
      const input = { ...right[name] }
      delete input[field]
      await assert.rejects(at.call(name, input), refusedInput, name + ' without ' + field)
    }
  }
  const who = (kind, standing) => ({ kind, id: 'synthetic', account: { id: account, standing } })
  for (const requester of [who('web', 'member'), who('coordinator', 'member'), who('connection', 'owner'),
    who('device', 'owner'), who('web', 'guest')]) {
    for (const name of NAMES) {
      await assert.rejects(async () => at.doors[name].run({ view: at.hub.host.view, host: at.hub.host,
        channel: { via: 'portal' }, requester, input: right[name] }), { code: 'not_owner', status: 403 },
      `${name} ${requester.kind} ${requester.account.standing}`)
    }
  }
})

test('the table passes the rule of openEngine: one entry with through setting, the others reads. write of choose gives its entries and text_choices for one append, and two at once give two in order', async t => {
  // The rig opens a host with the table, so a refused table would have failed there.
  const at = await rig(t)
  for (const [name, entry] of Object.entries(at.doors)) {
    const chooses = name === 'providers.choose'
    assert.deepEqual([entry.read, entry.through, entry.long, entry.lane({})],
      [!chooses, chooses ? 'setting' : null, false, chooses ? 'choices' : null], name)
  }
  assert.deepEqual(at.hub.door.traits({ entry: 'providers.choose', input: {} }),
    { read: false, lane: 'choices', long: false })

  const name = 'route.role.reasoning-only'
  const first = at.pin('ollama', 'synthetic-01')
  const { write } = await at.doors['providers.choose'].run({ view: at.hub.host.view, host: at.hub.host,
    channel: { via: 'app' }, requester: { kind: 'coordinator', id: at.own, account: { id: account, standing: 'owner' } },
    input: { name, value: first } })
  const made = write(at.hub.host.view)
  assert.equal(made.ok, true)
  assert.deepEqual(made.entries.map(entry => [entry.type, entry.name]), [['setting', name]])
  assert.deepEqual(made.changes.map(change => [change.table, change.id]), [['texts', 'text_choices']])
  assert.equal(at.hub.host.view.setting(name) ?? null, null, 'write is pure')

  const [one, two] = await Promise.all([at.choose(name, first),
    at.choose('route.role.machine-run', at.pin('codex', 'synthetic-codex')).catch(error => error),
  ])
  assert.equal(two.code, 'consent_needed')
  await at.agree('codex')
  const [a, b] = await Promise.all([at.choose('route.role.machine-run', at.pin('codex', 'synthetic-codex')),
    at.choose('providers.on', true)])
  const pinOf = (answer, which) => answer.choices.find(choice => choice.name === which).pin
  assert.deepEqual(pinOf(one, name), first)
  // The second one is written over the first, so it has both.
  assert.deepEqual(pinOf(a, 'route.role.machine-run'), at.pin('codex', 'synthetic-codex'))
  assert.deepEqual(pinOf(b, 'route.role.machine-run'), at.pin('codex', 'synthetic-codex'))
  const row = JSON.parse(at.hub.host.view.text('text_choices').text).settings
  assert.deepEqual(row[name], first)
  assert.deepEqual(row['route.role.machine-run'], at.pin('codex', 'synthetic-codex'))
  assert.equal(row['providers.on'], true)
})

test('the two reserved names cannot be written, and a consent only for a pair the catalogue knows', async t => {
  const at = await rig(t)
  for (const name of [`providers.catalogue.${at.own}`, 'providers.imported'])
    for (const value of [null, { v: 1, at: 1, routes: [] }, { at: 1 }])
      await assert.rejects(at.choose(name, value), refusedInput, name)
  assert.equal(at.hub.host.view.setting('providers.imported') ?? null, null)

  for (const [machine, provider] of [[at.own, 'anthropic'], [gone, 'openai']])
    await assert.rejects(at.choose(`providers.consent.${machine}.${provider}`, { name: 'Synthetic', to: 'to-openai' }),
      { code: 'stale_revision' }, provider)
  await at.agree('openai')
  assert.equal(at.hub.host.view.setting(`providers.consent.${at.own}.openai`).name, 'Synthetic')
})

test('no answer holds a key, an address, a path or a name of a file, by canary', async t => {
  const at = await rig(t)
  await at.agree('openai')
  await at.agree('codex')
  const answers = [await at.choose('route.role.reasoning-only', at.pin('openai', 'synthetic-api')),
    await at.choose(`providers.program.${at.own}.codex`, { model: 'synthetic-codex', effort: 'low', modes: {} })]
  for (const [name, input] of Object.entries(await at.right())) answers.push(await at.call(name, input))
  answers.push(await at.call('providers.models', { machine: at.own, provider: 'openai' }))
  const said = JSON.stringify(answers)
  for (const canary of CANARIES) assert.ok(!said.includes(canary), canary)
  const list = await at.call('providers.list')
  assert.deepEqual(list.connections, [{ provider: 'openai', label: 'OpenAI', model: 'synthetic-api', hasKey: true }])
})

test('the six reads and refresh make no model call. refresh answers while the scan still runs', async t => {
  let release
  const held = new Promise(resolve => { release = resolve })
  // The third scan is the one of the button: the first two are those of the start.
  const at = await rig(t, { scan: async (options, nth) => { if (options.asked) await held; return scanned() } })
  t.after(() => release())
  const before = at.scans.length
  const started = await at.call('providers.refresh', { machine: at.own })
  assert.deepEqual(started, { started: true })
  assert.deepEqual(at.scans.slice(before), [{ asked: true }])
  const right = await at.right()
  for (const name of NAMES.filter(name => name !== 'providers.choose' && name !== 'providers.refresh'))
    assert.ok(await at.call(name, right[name]), name)
  assert.equal(at.modelCalls, 0)
})

test('a second providers.refresh of a machine within 5 s starts no scan', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const at = await rig(t)
  const before = at.scans.length
  const press = async () => {
    assert.deepEqual(await at.call('providers.refresh', { machine: at.own }), { started: true })
    await at.catalogue.refresh(at.own)
  }
  const asked = () => at.scans.slice(before).filter(options => options.asked).length
  await press()
  t.mock.timers.tick(4999)
  await press()
  assert.equal(asked(), 1)
  t.mock.timers.tick(1)
  await press()
  assert.equal(asked(), 2)
})

test('canConnect is true in the app and false in the portal', async t => {
  const at = await rig(t)
  assert.equal((await at.call('providers.list', {}, 'app')).canConnect, true)
  assert.equal((await at.call('providers.list', {}, 'portal')).canConnect, false)
})

test('providers.list has each machine with its providers, the choices and the features', async t => {
  const at = await rig(t)
  await at.agree('codex')
  await at.choose(`providers.program.${at.own}.codex`, { model: 'synthetic-codex', effort: 'low', modes: {} })
  await at.choose('route.chat.chat-1', at.pin('ollama'))
  const list = await at.call('providers.list')
  assert.deepEqual([list.on, list.own, list.shown], [true, at.own, null])
  assert.deepEqual(list.machines.map(machine => [machine.id, machine.name, machine.hosts, machine.shared]),
    [[at.own, 'Desk', true, false], [paired, 'Studio', false, false]])
  const [desk] = list.machines
  assert.deepEqual(desk.providers.map(row => row.provider), ['ollama', 'openai', 'codex'])
  const [ollama, , codex] = desk.providers
  assert.equal(ollama.models, 30)
  assert.deepEqual(ollama.state, { found: 'yes', ready: 'yes', allowed: 'yes', available: 'yes' })
  assert.equal(ollama.expires, ollama.seenAt + 2_700_000)
  assert.equal(ollama.program, null)
  assert.deepEqual([codex.label, codex.type, codex.holds, codex.modes, codex.efforts, codex.models],
    ['Codex CLI', 'cli', ['reasoning-only', 'machine-run'], ['default', 'read-only'], ['low', 'high'], 2])
  assert.equal(codex.to, at.catalogue.bound(at.own, 'codex'))
  assert.deepEqual(codex.program, { model: 'synthetic-codex', effort: 'low', modes: {} })
  assert.deepEqual(list.features.map(feature => feature.feature), ['chat', 'notes', 'goals', 'schedules', 'desktop'])
  const names = list.choices.map(choice => choice.name)
  assert.deepEqual(names, ['route.role.reasoning-only', 'route.role.machine-run', 'route.feature.luma.ask',
    'route.feature.notes.draft', 'route.feature.automations.run', 'route.feature.automations.schedule',
    'route.feature.desktop.task', `route.machine.${at.own}`, `route.machine.${paired}`, 'route.chat.chat-1'])
  const chat = list.choices.at(-1)
  assert.deepEqual([chat.pin, chat.level, chat.explained.available], [at.pin('ollama'), 'saved', true])
  assert.deepEqual(list.choices[0], { name: 'route.role.reasoning-only', pin: null, level: null,
    explained: { available: true, reason: null, route: null } })
})

test('providers.models gives 25 a page, a query narrows them, and a cursor of another query is refused', async t => {
  const at = await rig(t)
  const ask = more => at.call('providers.models', { machine: at.own, provider: 'ollama', ...more })
  const first = await ask({})
  assert.equal(first.items.length, 25)
  const second = await ask({ cursor: first.next })
  assert.deepEqual([second.items.length, second.next], [5, null])
  assert.deepEqual([...first.items, ...second.items].map(item => item.model), localModels)
  assert.deepEqual((await ask({ query: 'SYNTHETIC-2' })).items.map(item => item.model), localModels.slice(20))
  await assert.rejects(ask({ cursor: first.next, query: 'synthetic-2' }), refusedInput)
  await assert.rejects(ask({ cursor: 'nonsense' }), refusedInput)
  const program = await at.call('providers.models', { machine: at.own, provider: 'codex' })
  assert.deepEqual(program.items.map(item => [item.model, item.label]),
    [['undisclosed', 'Agent default'], ['synthetic-codex', 'synthetic-codex']])
  assert.deepEqual(Object.keys(program.items[0]),
    ['route', 'model', 'label', 'efforts', 'takes', 'context', 'price', 'available', 'reason'])
})

test('providers.limits gives the reading, asks only where refresh says so, and gives the reader\'s refusal on', async t => {
  const at = await rig(t)
  const ask = (machine, refresh) => at.call('providers.limits', { machine, provider: 'codex', refresh })
  assert.equal((await ask(at.own, false)).state, 'unavailable')
  assert.deepEqual(at.reads, [])
  const read = await ask(at.own, true)
  assert.deepEqual([read.state, read.plan], ['reported', 'pro'])
  assert.deepEqual(at.reads, [at.own])
  await assert.rejects(ask(gone, true), { code: 'not_owner', status: 403 })
})

test('a write of providers.shown drops from enabled the IDs that are no longer detected before the 24 are counted, as today\'s cap counts them', async t => {
  const here = Array.from({ length: 24 }, (_, at) => 'installed-here-' + at)
  const stale = Array.from({ length: 10 }, (_, at) => 'installed-gone-' + at)
  const at = await rig(t, { detected: () => here.map(id => ({ id, kind: 'skill', name: id, via: 'codex' })) })
  const answer = await at.choose('providers.shown', { custom: [], enabled: [...stale, ...here] })
  assert.ok(answer.choices)
  assert.deepEqual((await at.call('providers.list')).shown, { custom: [], enabled: here })
  // An ID that is not detected does not count.
  await at.choose('providers.shown', { custom: [], enabled: [...here, 'installed-here-24'] })
  assert.deepEqual((await at.call('providers.list')).shown.enabled, here)
  // With no word on what is detected, nothing is dropped and the 24 count every ID.
  const blind = await rig(t)
  await assert.rejects(blind.choose('providers.shown', { custom: [], enabled: [...stale, ...here] }),
    { code: 'invalid_input' })
  // A wrong form stays wrong.
  for (const value of [7, { custom: [] }, { custom: [], enabled: 'all' }])
    await assert.rejects(at.choose('providers.shown', value), { code: 'invalid_input' })
})

test('explain gets the catalogue\'s name of the machine, and the sentence of a pin whose route is gone names that machine', async t => {
  let found = scanned()
  const at = await rig(t, { scan: async () => found })
  await at.choose('route.role.reasoning-only', at.pin('ollama', 'synthetic-03'))
  found = { ...found, models: found.models.filter(row => row.id !== 'local:synthetic-03') }
  await at.catalogue.refresh(at.own)
  const [planner] = (await at.call('providers.list')).choices
  assert.equal(planner.explained.available, false)
  assert.equal(planner.explained.reason, 'This model is no longer offered on Desk. Choose another.')
  assert.deepEqual(planner.pin, at.pin('ollama', 'synthetic-03'))
})

test('the answer of providers.choose explains each pin as providers.list does straight after, for a consent given and taken away and for providers.on both ways', async t => {
  const at = await rig(t)
  const consent = `providers.consent.${at.own}.openai`
  const agreed = { name: 'Synthetic', to: at.catalogue.bound(at.own, 'openai') }
  await at.choose(consent, agreed)
  await at.choose('route.chat.chat-1', at.pin('openai', 'synthetic-api'))
  // What the pages read of each pin. A route's seenAt and expires move with the scans alone.
  const said = choices => choices.map(({ name, explained }) => [name, explained.available, explained.reason,
    explained.route?.allowed ?? null])
  for (const [name, value, available] of [[consent, null, false], [consent, agreed, true], ['providers.on', false, false],
    ['providers.on', true, true]]) {
    const { choices } = await at.choose(name, value)
    assert.deepEqual(said(choices), said((await at.call('providers.list')).choices), `${name} ${value}`)
    assert.equal(choices.find(choice => choice.name === 'route.chat.chat-1').explained.available, available, name)
  }
})

test('a long query still gets its second page', async t => {
  const long = 'synthetic-' + 'a'.repeat(121)
  const found = { ...scanned(), models: Array.from({ length: 30 }, (_, at) =>
    long + '-' + String(at).padStart(2, '0')).map(name => ({ id: 'local:' + name, name, service: 'ollama' })) }
  const at = await rig(t, { scan: async () => found })
  assert.equal(long.length, 131)
  const ask = cursor => at.call('providers.models', { machine: at.own, provider: 'ollama', query: long, cursor })
  const first = await ask(null)
  assert.equal(first.items.length, 25)
  assert.equal((await ask(first.next)).items.length, 5)
})

test('providers.list gives detected as the rows that were handed in, with id, kind, name and via and no other field, and null where nothing is known', async t => {
  const rows = [{ id: 'installed-one', kind: 'skill', name: 'Synthetic skill', via: 'codex', ...canaryFields },
    { id: 'installed-two', kind: 'connector', name: 'Synthetic connector', via: 'claude' }]
  const at = await rig(t, { detected: () => rows })
  assert.deepEqual((await at.call('providers.list')).detected,
    [{ id: 'installed-one', kind: 'skill', name: 'Synthetic skill', via: 'codex' },
      { id: 'installed-two', kind: 'connector', name: 'Synthetic connector', via: 'claude' }])
  for (const port of [undefined, () => null]) {
    const blind = await rig(t, { detected: port })
    assert.equal((await blind.call('providers.list')).detected, null)
  }
})

test('a write of providers.shown keeps in enabled an ID that is not detected now, as long as the whole value passes. Only where it does not are such IDs left out', async t => {
  const rows = ['installed-here'].map(id => ({ id, kind: 'skill', name: id, via: 'codex' }))
  const at = await rig(t, { detected: () => rows })
  const own = { id: 'custom-one', kind: 'skill', name: 'Synthetic', via: 'codex', detail: '', origin: 'custom', enabled: false }
  const kept = { custom: [own], enabled: ['installed-away', 'installed-here', 'custom-one'] }
  await at.choose('providers.shown', kept)
  assert.deepEqual((await at.call('providers.list')).shown, kept)
  const away = Array.from({ length: 24 }, (_, at) => 'installed-away-' + at)
  await at.choose('providers.shown', { custom: [own], enabled: [...away, 'installed-here', 'custom-one'] })
  assert.deepEqual((await at.call('providers.list')).shown.enabled, ['installed-here', 'custom-one'])
})
