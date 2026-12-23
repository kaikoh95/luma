// Contract 5.1: the host behind one option. A real host over a new temporary folder, the simulator's ports and a
// scripted model. All of it is synthetic.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { classes, openEngine, switches } from '../hub/cutover.js'
import * as actions from '../hub/action-registry.js'
import * as contractWords from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as operations from '../hub/engine-operations.js'
import { doubles } from './simulator/doubles.js'
import { fixture } from './simulator/fixture.js'
import { models } from './simulator/models.js'
import { products } from './simulator/products.js'
import { realClock } from '../hub/engine-clock.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const account = fixture.accounts[0].id
const workspace = fixture.workspaces[0].id
const answers = ['A scripted answer.', 'A second scripted answer.']

function engineFor (more = {}) {
  const stand = doubles({ lib: { contract: contractWords, identity, operations, registry: actions } })
  const scripted = models(answers.map((text, at) => ({ for: { purpose: 'reasoning-only', nth: at + 1 }, text })))
  const ports = { link: stand.ports.link, catalogue: stand.ports.catalogue, web: stand.ports.web, models: scripted,
    products: products({ clock: realClock() }) }
  return { classes: { chat: 'v1' }, account, workspace, program: '1.0.0', ports, ...more }
}

async function folder (t) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-cutover-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function opened (t, more = {}, dir = null) {
  const logged = []
  const host = await openEngine({ dir: dir ?? await folder(t), engine: engineFor(more), log: code => logged.push(code) })
  t.after(() => host.close())
  return Object.assign(host, { logged })
}

const call = (host, entry, input, surface = 'app') => host.door.handle({ surface,
  peer: surface === 'portal' ? { id: 'web-peer-1' } : null, body: { entry, input } })

const ask = text => ({ action: 'luma.ask', input: { text }, wait: 25 })

test('every class at today: openEngine gives null, no engine module is loaded (a child process lists its modules) and no file is made', async t => {
  const dir = await folder(t)
  const script = `
    import {registerHooks} from 'node:module'
    const seen=[]
    registerHooks({load(url,context,next){ seen.push(url); return next(url,context) }})
    const {openEngine,switches}=await import(${JSON.stringify(new URL('../hub/cutover.js', import.meta.url).href)})
    const dir=${JSON.stringify(dir)}
    const results=[await openEngine({dir,engine:null}),
      await openEngine({dir,engine:{classes:{}}}),
      await openEngine({dir,engine:{classes:switches()}})]
    console.log(JSON.stringify({results,seen}))`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30000 })
  assert.equal(child.status, 0, child.stderr)
  const { results, seen } = JSON.parse(child.stdout)
  assert.deepEqual(results, [null, null, null])
  assert.deepEqual(seen.filter(url => url.startsWith('file:')).map(url => url.slice(url.lastIndexOf('/') + 1)),
    ['cutover.js'])
  assert.deepEqual(readdirSync(dir), [])
})

test('the switches: eleven names, today where none is given, an unknown name or value is refused', () => {
  assert.deepEqual(classes, ['references', 'chat', 'notes', 'media', 'diagrams', 'workflows', 'knowledge', 'clipboard',
    'storage', 'providers', 'browser'])
  const made = switches({ notes: 'v1' })
  assert.ok(Object.isFrozen(made) && Object.isFrozen(classes))
  assert.deepEqual(Object.keys(made), [...classes])
  assert.equal(made.notes, 'v1')
  assert.equal(made.chat, 'today')
  for (const given of [{ nothing: 'v1' }, { notes: 'v2' }]) assert.throws(() => switches(given), /invalid_switch/)
})

test('one class at v1: a start with a scripted model through the door gives its answer, for the app and for the portal\'s owner', async t => {
  const dir = await folder(t)
  const host = await opened(t, {}, dir)
  assert.equal(host.fault, null)
  assert.equal(statSync(join(dir, 'engine')).mode & 0o777, 0o700)
  assert.ok(existsSync(join(dir, 'engine', 'engine.db')))
  assert.deepEqual(host.door.info(), { contract: contractWords.contractVersion, classes: switches({ chat: 'v1' }) })
  for (const [at, surface] of ['app', 'portal'].entries()) {
    const { result } = await call(host, 'start', ask('Question ' + at), surface)
    assert.equal(result.state, 'done', JSON.stringify(result))
    assert.ok(JSON.stringify(result.data).includes(answers[at]), JSON.stringify(result))
  }
})

test('a body with account, machine, requester, proof or surface is refused, and a requester cannot be forged through input', async t => {
  const host = await opened(t)
  const refused = { code: 'invalid_input', status: 400 }
  for (const field of ['account', 'machine', 'requester', 'proof', 'surface']) {
    await assert.rejects(host.door.handle({ surface: 'portal', peer: { id: 'web-peer-1' },
      body: { entry: 'describe', input: {}, [field]: 'forged' } }), refused, field)
  }
  for (const body of [null, [], { entry: 'describe' }, { input: {} }, { entry: 'no.such', input: {} }])
    await assert.rejects(host.door.handle({ surface: 'app', peer: null, body }), refused)
  const forged = { kind: 'connection', id: 'forged', account: { id: account, standing: 'owner' } }
  for (const [entry, input] of [['start', { ...ask('hi'), input: { text: 'hi', requester: forged } }],
    ['references.search', { query: '', requester: forged }]]) {
    const answer = await call(host, entry, input).catch(error => ({ result: { problem: error.code } }))
    assert.equal(answer.result.problem, 'invalid_input', JSON.stringify(answer))
  }
  // Beside the input of the action it names nobody: the run is the door's own.
  const { result } = await call(host, 'start', { ...ask('hi'), requester: forged }, 'portal')
  const made = host.host.view.operation(result.ids.operation)
  assert.deepEqual([made.requester.kind, made.requester.id], ['web', 'web-peer-1'], JSON.stringify(result))
})

test('a card with a connection behind it: approve through the door is needs_person, and through the press line it counts', async t => {
  const input = new PassThrough()
  const host = await opened(t, { press: input })
  const { parts, machine } = host.host
  const [atlas] = fixture.connections
  const yes = { passport: true, owner: true }
  // What the owner does in the Connections setting.
  await parts.journal.transact(view => {
    const made = [parts.access.set(view, { name: 'connections', value: true, confirmed: yes }),
      parts.access.change(view, { op: 'make', id: atlas.id, record: atlas, by: null, reason: null, confirmed: yes })]
    assert.deepEqual(made.filter(answer => !answer.ok), [])
    const head = { epoch: host.host.epoch(), workspace, account, run: null, step: null, operation: null,
      requester: { kind: 'coordinator', id: machine, account, machine, grant: 'none', origin: 'none' } }
    return { entries: made.flatMap(answer => answer.entries).map(entry => ({ ...head, ...entry })) }
  }, { flush: true, lane: 'owner' })
  const channel = { via: atlas.door, account: fixture.accounts[0], constellation: fixture.constellation, workspace,
    machine, deviceClass: 'hub', shares: 0, label: atlas.label, handle: null, capability: null, peer: null,
    insideRun: false, proof: null }
  const who = host.host.stamp(channel)
  assert.equal(who.ok, true, JSON.stringify(who))
  await host.host.toolCall({ channel, requester: who.requester, tool: 'luma_ask',
    input: { text: 'From an agent', key: randomUUID(), wait: 0 }, signal: new AbortController().signal })

  const [waiting] = parts.control.open(host.host.view)
  assert.ok(waiting?.handoff, 'a card waits')
  const card = await host.card(waiting.handoff)
  assert.equal(card?.handoff, waiting.handoff)
  const press = { handoff: card.handoff, digest: card.digest, decision: 'approve', shown: card.files }
  for (const surface of ['app', 'portal']) {
    const { result } = await call(host, 'answer', { ...press, choice: null, text: null }, surface)
    assert.equal(result.problem, 'needs_person', surface + ' ' + JSON.stringify(result))
  }
  input.write(JSON.stringify({ type: 'press', ...press }) + '\n')
  // The line is read on a later turn, and the answer holds until the run is final.
  for (let turn = 0; turn < 500 && host.host.view.run(waiting.run).state !== 'done'; turn++)
    await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(host.host.view.run(waiting.run).state, 'done')
  // The press door's answer replies a moment later. A close before that ends it as a fault of the test's own making.
  await new Promise(resolve => setTimeout(resolve, 100))
  const answered = host.host.view.handoff(card.handoff)
  assert.equal(answered.decision, 'approve')
  assert.equal(answered.proofClass, 'os-prompt')
})

test('a host that cannot start (writer held) leaves a door that answers coordinator_offline', async t => {
  const dir = await folder(t)
  await opened(t, {}, dir)
  const second = await opened(t, {}, dir)
  assert.equal(second.fault, 'writer_held')
  assert.equal(second.host, null)
  assert.deepEqual(second.logged, ['writer_held'])
  for (const [entry, input] of [['describe', {}], ['start', ask('hi')], ['references.search', { query: '' }]]) {
    const { result } = await call(second, entry, input)
    assert.equal(result.problem, 'coordinator_offline', entry)
  }
  assert.equal(await second.card('hand_nothing00'), null)
  await assert.rejects(second.door.handle({ surface: 'app', peer: null, body: { entry: 'describe' } }),
    { code: 'invalid_input' })
  await second.close()
})

test('traits of each of the ten entries as Contract 5.1 lists them', async t => {
  const host = await opened(t)
  const traits = (entry, input = {}) => host.door.traits({ entry, input })
  const read = { read: true, lane: null, long: false }
  const unqueued = { read: false, lane: null, long: false }
  const run = { read: false, lane: 'run:op_1', long: false }
  const engine = { read: false, lane: 'engine', long: false }
  assert.deepEqual(contractWords.entries.map(entry => [entry, traits(entry, { operation: 'op_1' })]), [
    ['describe', read], ['start', engine], ['inspect', read], ['steer', run], ['pause', unqueued],
    ['continue', run], ['stop', unqueued], ['withdraw', unqueued], ['answer', unqueued], ['reconcile', run]])
  assert.deepEqual(traits('start', { action: 'luma.ask', input: { text: 'hi', chat: 'c1' } }),
    { read: false, lane: 'chat:c1', long: true })
  assert.deepEqual(traits('start', { action: 'luma.ask', input: { text: 'hi' } }),
    { read: false, lane: 'engine', long: true })
  assert.deepEqual(traits('start', { action: 'notes.draft.new', input: { chat: 'c1' } }), engine)
  assert.deepEqual(traits('references.search', { query: '' }), read)
})

test('references.resolve and references.search answer through the door over a made-up product', async t => {
  const row = { kind: 'note', id: randomUUID(), revision: 1, title: 'Quarry ledger', account, workspace,
    author: { kind: 'owner', id: account, label: 'none' }, draftedBy: null, withheld: false, restrictedTo: 'none',
    draftOf: 'none', ownerOfChat: 'none', universe: 'none', status: 'known', operation: null, digest: null,
    body: { text: 'A synthetic line about granite.', diagrams: [], published: null } }
  const made = { item: (view, { kind, id }) => kind === 'note' && id === row.id ? row : null }
  const host = await opened(t, { ports: { ...engineFor().ports, products: made } })
  const { parts } = host.host
  await parts.journal.transact(() => ({ changes: [{ table: 'notes', id: row.id, value: row }] }),
    { flush: true, lane: 'owner' })
  const reference = { v: 1, kind: 'note', workspace, id: row.id, universe: null, revision: null, sub: null,
    label: 'Quarry ledger' }
  const found = (await call(host, 'references.resolve', { reference })).value
  assert.equal(found.state, 'ok', JSON.stringify(found))
  assert.equal(found.item.title, 'Quarry ledger')
  assert.equal('body' in found, false)
  const list = (await call(host, 'references.search', { query: 'granite' }, 'portal')).value
  assert.deepEqual(list.items.map(item => item.reference.id), [row.id])
})

test('with press left out card answers and no press can come', async t => {
  const host = await opened(t)
  assert.equal(await host.card('hand_nothing00'), null)
  await host.close()
})

test('an entry with read false and no through is refused at the start, and so is a name that is there twice', async t => {
  const entry = more => ({ read: false, long: false, through: 'contract', lane: () => null, run: async () => null,
    ...more })
  const start = async doors => openEngine({ dir: await folder(t), engine: engineFor({ doors }) })
  for (const wrong of [{ through: null }, { through: 'change' }, { read: true, through: 'contract' }])
    await assert.rejects(start({ 'notes.thing': entry(wrong) }), /invalid_input/, JSON.stringify(wrong))
  for (const name of ['references.resolve', 'start'])
    await assert.rejects(start({ [name]: entry() }), /kind_taken/, name)
})

test('a door entry of its own: its traits, its value and its refusal', async t => {
  const seen = []
  const entry = { read: false, long: true, through: 'contract', lane: input => input.lane,
    async run (given) {
      if (given.input.fail) throw Object.assign(Error('not_found'), { code: 'not_found', status: 404 })
      seen.push(given)
      return { done: true }
    } }
  const host = await opened(t, { doors: { 'notes.thing': entry } })
  assert.deepEqual(host.door.traits({ entry: 'notes.thing', input: { lane: 'note:1' } }),
    { read: false, lane: 'note:1', long: true })
  assert.deepEqual(await call(host, 'notes.thing', {}, 'portal'), { value: { done: true } })
  const [given] = seen
  assert.equal(given.channel.via, 'portal')
  assert.equal(given.channel.handle, 'web-peer-1')
  assert.equal(given.channel.machine, 'none')
  assert.equal(given.requester.kind, 'web')
  assert.equal(given.host, host.host)
  await assert.rejects(call(host, 'notes.thing', { fail: true }), { code: 'not_found', status: 404 })
})

test('the door stamps a channel with the constellation of ENGINE, and with the derived one where ENGINE has none, which is never the workspace\'s ID and the same after a restart', async t => {
  const seen = []
  const doors = { 'notes.channel': { read: true, long: false, through: null, lane: () => null,
    run: async ({ channel, requester }) => { seen.push([channel.constellation, requester.constellation]) } } }
  const both = async host => {
    seen.length = 0
    for (const surface of ['app', 'portal']) await call(host, 'notes.channel', {}, surface)
    return seen.flat()
  }
  const given = await opened(t, { doors, constellation: 'given-constellation' })
  assert.equal(given.constellation, 'given-constellation')
  assert.deepEqual(await both(given), Array(4).fill('given-constellation'))

  const derived = createHash('sha256').update(identity.canonical(['luma.constellation.v1', workspace])).digest('hex')
    .slice(0, 32)
  const dir = await folder(t)
  for (const start of ['first', 'restart']) {
    const host = await opened(t, { doors }, dir)
    assert.equal(host.fault, null, start)
    assert.equal(host.constellation, derived, start)
    assert.notEqual(host.constellation, workspace)
    assert.deepEqual(await both(host), Array(4).fill(derived), start)
    await host.close()
  }
})

test('traits gives each lane without the peer, and null for a body that is not queued', async t => {
  const entry = { read: false, long: false, through: 'contract', lane: input => input.lane, run: async () => null }
  const host = await opened(t, { doors: { 'notes.thing': entry } })
  const lane = (name, input) => host.door.traits({ entry: name, input }).lane
  assert.equal(lane('start', { action: 'luma.ask', input: { text: 'hi', chat: 'c1' } }), 'chat:c1')
  assert.equal(lane('steer', { operation: 'op_1' }), 'run:op_1')
  assert.equal(lane('start', { action: 'notes.draft.new', input: {} }), 'engine')
  assert.equal(lane('notes.thing', { lane: 'note:1' }), 'note:1')
  for (const [name, input] of [['inspect', {}], ['stop', { operation: 'op_1' }], ['answer', {}],
    ['notes.thing', {}], ['references.search', { query: '' }]]) assert.equal(lane(name, input), null, name)
})

const appChannel = machine => ({ via: 'app', account: { id: account, standing: 'owner' }, constellation: 'constellation-1',
  workspace, machine, deviceClass: 'hub', shares: 0, label: null, handle: null, capability: null, peer: null,
  insideRun: null, proof: null })

test('attach is called once, after the host and before openEngine answers, with made as it was given. Its close runs before that of the host, and a rejection is told as fault', async t => {
  const made = { dir: 'a', hub: {}, metrics: {}, think: {}, keychain: {}, fetcher: {} }
  const seen = [], order = []
  const open = given => given.host.stamp(appChannel(given.host.machine)).ok
  const attach = async given => {
    await new Promise(setImmediate)
    seen.push(given)
    order.push(['attach', open(given)])
    return { close: async () => { order.push(['close', open(given)]) } }
  }
  const host = await openEngine({ dir: await folder(t), engine: engineFor({ attach }), made })
  t.after(() => host.close())
  assert.equal(seen.length, 1)
  assert.equal(seen[0].host, host.host)
  assert.equal(seen[0].made, made)
  await host.close()
  await host.close()
  assert.deepEqual(order, [['attach', true], ['close', true]])
  assert.equal(open(seen[0]), false)

  const dir = await folder(t)
  const failed = await opened(t, { attach: async () => { throw Error('port_failed') } }, dir)
  assert.equal(failed.fault, 'port_failed')
  assert.equal(failed.host, null)
  assert.deepEqual(failed.logged, ['port_failed'])
  assert.equal((await call(failed, 'describe', {})).result.problem, 'coordinator_offline')
  // The host of the failed start was closed: the folder is free.
  assert.equal((await opened(t, {}, dir)).fault, null)
})

test('an entry of the way setting appends its settings and texts in one flushed append in lane owner, for the app and the portal\'s owner alone. Another type of entry or another table is invalid_input and nothing is written', async t => {
  const textOf = (id, text, author) => ({ table: 'texts', id,
    value: { id, author, text, bytes: Buffer.byteLength(text), sha: identity.sha(Buffer.from(text)) } })
  const entry = { read: false, long: false, through: 'setting', lane: () => 'choices',
    async run ({ input, requester, host }) {
      if (input.drain) await host.drain()
      return { write: () => input.refuse ? { ok: false, code: input.refuse } : {
        ok: true, value: { saved: input.name },
        entries: [{ type: input.type ?? 'setting', name: input.name, value: 'chosen' }],
        changes: [textOf('text_' + input.name, 'A synthetic choice.', requester.author),
          ...input.table ? [{ table: input.table, id: 'x', value: null }] : []] } }
    } }
  const host = await opened(t, { doors: { 'providers.choose': entry } })
  const { parts, view } = host.host
  const journal = parts.journal, appends = []
  parts.journal = { ...journal, view, transact: (fn, options) => { appends.push(options); return journal.transact(fn, options) } }
  t.after(() => { parts.journal = journal })

  for (const surface of ['app', 'portal']) {
    assert.deepEqual(await call(host, 'providers.choose', { name: surface }, surface), { value: { saved: surface } })
    assert.equal(view.setting(surface), 'chosen')
    assert.equal(view.text('text_' + surface).text, 'A synthetic choice.')
  }
  assert.deepEqual(appends, [{ flush: true, lane: 'owner' }, { flush: true, lane: 'owner' }])

  const nothing = name => {
    assert.equal(view.setting(name) ?? null, null, name)
    assert.equal(view.text('text_' + name) ?? null, null, name)
  }
  await assert.rejects(call(host, 'providers.choose', { name: 'device' }, 'device'), { code: 'invalid_input' })
  await assert.rejects(call(host, 'providers.choose', { name: 'type', type: 'event' }),
    { code: 'invalid_input', status: 400 })
  await assert.rejects(call(host, 'providers.choose', { name: 'table', table: 'notes' }),
    { code: 'invalid_input', status: 400 })
  await assert.rejects(call(host, 'providers.choose', { name: 'refused', refuse: 'not_found' }), { code: 'not_found' })
  // Only while the doors stand open: they shut here between run and the append.
  await assert.rejects(call(host, 'providers.choose', { name: 'shut', drain: true }), { code: 'coordinator_offline' })
  for (const name of ['device', 'type', 'table', 'refused', 'shut']) nothing(name)
})

test('today of ENGINEHOST is frozen, has only classes at v1, and each function is called once with {host}, with host null at a fault', async t => {
  const calls = []
  const way = name => given => { calls.push([name, given]); return { name } }
  const today = { notes: way('notes'), chat: way('chat') }
  const dir = await folder(t)
  const host = await opened(t, { classes: { notes: 'v1' }, today }, dir)
  assert.ok(Object.isFrozen(host.today))
  assert.deepEqual(host.today, { notes: { name: 'notes' } })
  assert.deepEqual(calls, [['notes', { host: host.host }]])
  calls.length = 0
  const second = await opened(t, { classes: { notes: 'v1' }, today }, dir)
  assert.equal(second.fault, 'writer_held')
  assert.deepEqual(second.today, { notes: { name: 'notes' } })
  assert.deepEqual(calls, [['notes', { host: null }]])
  const without = await opened(t)
  assert.ok(Object.isFrozen(without.today))
  assert.deepEqual(without.today, { chat: null })
})

test('an entry with long \'file\' and one of the way notes pass the start, traits answers \'file\' for the first, and a made-up way is refused with invalid_input', async t => {
  const entry = more => ({ read: false, long: false, through: 'notes', lane: () => 'notes', run: async () => null, ...more })
  const host = await opened(t, { doors: { 'notes.piece': entry({ long: 'file' }), 'notes.submit': entry() } })
  assert.equal(host.door.traits({ entry: 'notes.piece', input: {} }).long, 'file')
  await assert.rejects(openEngine({ dir: await folder(t), engine: engineFor({ doors: { 'notes.thing': entry({ through: 'made-up' }) } }) }),
    { code: 'invalid_input' })
  // A body without input answers, also where the entry's lane reads it.
  const reads = await opened(t, { doors: { 'notes.begin': entry({ lane: input => 'note:' + input.id }) } })
  assert.equal(reads.door.traits({ entry: 'notes.begin' }).lane, null)
})

test('an engine file that cannot be loaded leaves today\'s hub running, with a fault and a door that is offline', async t => {
  for (const file of ['engine-contract.js', 'engine-identity.js', 'references.js', 'engine-host.js']) {
    const dir = await folder(t)
    const script = `
      import {registerHooks} from 'node:module'
      registerHooks({load(url,context,next){
        if(url.endsWith(${JSON.stringify('/hub/' + file)})) throw Error('a file that cannot be loaded')
        return next(url,context)
      }})
      const {openEngine}=await import(${JSON.stringify(new URL('../hub/cutover.js', import.meta.url).href)})
      const engine={classes:{chat:'v1'},account:${JSON.stringify(account)},workspace:${JSON.stringify(workspace)},
        program:'1.0.0',ports:{},today:{chat:({host})=>({host})}}
      const logged=[]
      const host=await openEngine({dir:${JSON.stringify(dir)},engine,log:code=>logged.push(code)})
      const answers=[]
      for(const [entry,input] of [['describe',{}],['references.search',{query:''}]])
        answers.push(await host.door.handle({surface:'app',peer:null,body:{entry,input}}))
      const rejected=[]
      for(const wrong of [{classes:{chat:'v2'}},{doors:{'notes.thing':{read:false,through:null}}}])
        await openEngine({dir:${JSON.stringify(dir)},engine:{...engine,...wrong}}).catch(error=>rejected.push(error.message))
      const card=await host.card('hand_nothing00')
      await host.close()
      console.log(JSON.stringify({fault:host.fault,host:host.host,today:host.today,logged,answers,rejected,card}))`
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30000 })
    assert.equal(child.status, 0, file + ' ' + child.stderr)
    const offline = { result: contractWords.refusal('coordinator_offline') }
    assert.deepEqual(JSON.parse(child.stdout), { fault: 'a file that cannot be loaded', host: null,
      today: { chat: { host: null } }, logged: ['host_failed'], answers: [offline, offline],
      rejected: ['invalid_switch', 'invalid_input'], card: null }, file)
  }
})

test('one of the ten on a drained or closed host answers coordinator_offline and does not throw', async t => {
  const host = await opened(t)
  const offline = { result: contractWords.refusal('coordinator_offline') }
  const both = async state => {
    for (const [entry, input] of [['describe', {}], ['start', ask('hi')]])
      assert.deepEqual(await call(host, entry, input), offline, state + ' ' + entry)
  }
  assert.deepEqual(await host.host.drain(), { ready: true })
  await both('drained')
  host.host.resume()
  await host.close()
  await both('closed')
})

test('a function of today that throws leaves a fault and a closed host, and the next start over the same folder opens', async t => {
  const calls = [], order = []
  const today = {
    notes: ({ host }) => { calls.push(['notes', !!host]); return { host } },
    chat: ({ host }) => { calls.push(['chat', !!host]); throw Error('adapter_failed') } }
  const attach = async () => ({ close: async () => { order.push('closed') } })
  const dir = await folder(t)
  const failed = await opened(t, { classes: { notes: 'v1', chat: 'v1' }, today, attach }, dir)
  assert.equal(failed.fault, 'adapter_failed')
  assert.equal(failed.host, null)
  assert.deepEqual(failed.logged, ['adapter_failed'])
  assert.deepEqual(order, ['closed'])
  // With a fault the way of each class is made with no host.
  assert.deepEqual(failed.today, { chat: null, notes: { host: null } })
  assert.deepEqual(calls, [['notes', true], ['chat', true], ['notes', false], ['chat', false]])
  assert.equal((await call(failed, 'describe', {})).result.problem, 'coordinator_offline')
  assert.equal((await opened(t, {}, dir)).fault, null)
})

test('a class at v1 is null in today where ENGINE.today has no function for it and where its function throws with host null too. A class at today has no key', async t => {
  const way = ({ host }) => ({ host: !!host })
  const today = { notes: () => { throw Error('adapter_failed') }, media: way, diagrams: way }
  const host = await opened(t, { classes: { notes: 'v1', chat: 'v1', media: 'v1' }, today })
  assert.equal(host.fault, 'adapter_failed')
  assert.ok(Object.isFrozen(host.today))
  assert.deepEqual(host.today, { chat: null, notes: null, media: { host: false } })
  const started = await opened(t, { classes: { chat: 'v1', media: 'v1' }, today })
  assert.equal(started.fault, null)
  assert.deepEqual(started.today, { chat: null, media: { host: true } })
})

test('no installed app sets the engine option', () => {
  const server = readFileSync(join(root, 'hub/server.js'), 'utf8')
  const main = server.slice(server.indexOf('if (process.argv[1]'))
  assert.ok(main.length > 100 && main.length < server.length)
  assert.equal(/\bengine\s*[:,}]|openEngine/.test(main), false, 'the main block of hub/server.js')
  // The files that git tracks: build output lies beside them and is large.
  const tracked = spawnSync('git', ['ls-files', '-z', 'mac', 'windows', 'scripts'], { cwd: root, encoding: 'utf8', timeout: 30000 })
  assert.equal(tracked.status, 0, tracked.stderr)
  const files = tracked.stdout.split('\0').filter(Boolean)
  assert.ok(files.length > 10)
  for (const file of files)
    assert.equal(/openEngine|cutover\.js|\bengine\s*:\s*\{/.test(readFileSync(join(root, file), 'utf8')), false, file)
})
