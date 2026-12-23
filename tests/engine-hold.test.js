// What the owner's pause, suspension and end of a connection carry with them (Contracts O and 4E), over a started
// host with the real parts. All of it is synthetic and lies in a new temporary folder.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as actions from '../hub/action-registry.js'
import * as contractWords from '../hub/engine-contract.js'
import { startHost } from '../hub/engine-host.js'
import * as identity from '../hub/engine-identity.js'
import * as operations from '../hub/engine-operations.js'
import { hostSecrets } from '../hub/host-secrets.js'
import { clock as scriptedClock } from './simulator/clock.js'
import { doubles } from './simulator/doubles.js'
import { fixture } from './simulator/fixture.js'
import { products } from './simulator/products.js'
import { app as appSurface } from './simulator/surfaces.js'
import { presence } from './simulator/web.js'
import { answered } from './simulator/world.js'

const account = fixture.accounts[0].id
const workspace = fixture.workspaces[0].id
const press = { passport: true, owner: true }
const [atlas] = fixture.connections
const idle = async () => { for(let i = 0; i < 50; i++) await new Promise(setImmediate) }

// A host whose model port never answers, so that an approved ask stays running. signals holds what each call got.
async function setup (t) {
  const dir = mkdtempSync(join(tmpdir(), 'luma-hold-'))
  const clock = scriptedClock({ at: fixture.at })
  const stand = doubles({ lib: { contract: contractWords, identity, operations, registry: actions } })
  const signals = []
  const models = { ...stand.ports.models, async *call (request, signal) {
    signals.push(signal)
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
  } }
  const ports = { link: stand.ports.link, catalogue: stand.ports.catalogue, models, web: stand.ports.web,
    products: products({ clock }), presence: presence(), clock }
  const host = await startHost({ dir, secrets: hostSecrets({ dir }), portal: null, fence: false, program: '1.0.0',
    account, workspace, ports })
  t.after(async () => {
    await host.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { host, clock, signals }
}

const channel = (host, via, more = {}) => ({ via, account: fixture.accounts[0], constellation: fixture.constellation,
  workspace, machine: host.machine, deviceClass: 'hub', shares: 0, label: null, handle: null, capability: null,
  peer: null, insideRun: false, proof: null, ...more })
const ownerOf = host => host.stamp(channel(host, 'app')).requester
const headOf = host => ({ epoch: host.epoch(), workspace, account, run: null, step: null, operation: null,
  requester: { kind: 'coordinator', id: host.machine, account, machine: host.machine, grant: 'none', origin: 'none' } })
const logOf = host => host.inside.store.snapshot().log.map(row => JSON.parse(row.text))

async function grant (host, record = atlas) {
  await host.parts.journal.transact(view => {
    const access = host.parts.access
    const answers = [access.set(view, { name: 'connections', value: true, confirmed: press }),
      access.change(view, { op: 'make', id: record.id, record, by: null, reason: null, confirmed: press })]
    assert.deepEqual(answers.filter(answer => !answer.ok), [])
    return { entries: answers.flatMap(answer => answer.entries).map(entry => ({ ...headOf(host), ...entry })) }
  }, { flush: true, lane: 'owner' })
}

function tool (host, name, input) {
  const through = channel(host, 'local', { label: atlas.label })
  const who = host.stamp(through)
  if(!who.ok) return Promise.resolve(contractWords.refusal(who.code))
  return host.toolCall({ channel: through, requester: who.requester, tool: name, input,
    signal: new AbortController().signal })
}
const owner = (world) => appSurface({ contract: world.host.contract, stamp: world.host.stamp,
  toolCall: world.host.toolCall, clock: world.clock, channel: { machine: world.host.machine } })

// A connection with a running ask that has a bridge, a waiting ask on its card, and a draft on its own card.
async function busy (t) {
  const world = await setup(t)
  const { host, clock, signals } = world
  await grant(host)
  const ask = text => answered(clock, tool(host, 'luma_ask', { text, key: randomUUID() }))
  const first = await ask('First question')
  const [card] = await owner(world).waiting()
  owner(world).press({ handoff: card.handoff, decision: 'approve' }).catch(() => {})
  await idle()
  assert.equal(signals.length, 1, 'the approved ask is at its model')
  const waiting = await ask('Second question')
  assert.equal(waiting.state, 'waiting', JSON.stringify(waiting))
  const draft = await answered(clock, tool(host, 'notes_draft', { title: 'Kept', content: 'Words.', key: randomUUID() }))
  assert.equal(draft.state, 'done', JSON.stringify(draft))
  const open = await owner(world).waiting()
  const cardOf = run => open.find(entry => host.view.handoff(entry.handoff).run === run).handoff
  const { capability } = host.parts.bridge.open({ run: first.ids.run, launch: 'launch-1', epoch: host.epoch(),
    connection: atlas.id })
  const bridged = () => host.parts.bridge.find(capability, { pid: 1, path: '/synthetic' }).ok
  assert.equal(bridged(), true)
  return { ...world, running: first.ids.run, signal: signals[0], waiting: waiting.ids.run,
    waitingCard: cardOf(waiting.ids.run), draftCard: cardOf(draft.ids.run), bridged }
}

test('for pause, suspend and end by change: the cards are withdrawn but for the card of a draft, a waiting run is blocked with the right code, a running one gets its signal and its bridge closes, all in one append', async t => {
  const cases = [['pause', 'owner', 'paused', 'owner'], ['suspend', 'sign-out', 'signed_out', 'host'],
    ['end', null, 'ended', 'owner']]
  for(const [op, by, code, who] of cases) await t.test(op, async t => {
    const w = await busy(t)
    const { host } = w
    const before = logOf(host).length
    assert.equal(w.signal.aborted, false)
    const answer = await host.change({ requester: who === 'host' ? 'host' : ownerOf(host),
      change: { op, id: atlas.id, by, record: null, reason: null, confirmed: null } })
    await idle()
    assert.deepEqual([answer.ok, answer.connection.id], [true, atlas.id])
    assert.deepEqual(answer.connection, host.view.connection(atlas.id))
    assert.equal(host.view.handoff(w.waitingCard).state, 'withdrawn')
    assert.notEqual(host.view.handoff(w.draftCard).state, 'withdrawn')
    assert.deepEqual([host.view.run(w.waiting).state, host.view.run(w.waiting).reason], ['blocked', code])
    assert.equal(w.signal.aborted, true)
    assert.equal(w.bridged(), false)
    const [first] = logOf(host).slice(before)
    assert.ok(first.some(entry => entry.type === 'connection'))
    assert.ok(first.some(entry => entry.type === 'handoff.closed' && entry.handoff === w.waitingCard),
      'the card closes in the append that holds the connection')
    assert.ok(first.some(entry => entry.type === 'state' && entry.run === w.waiting && entry.to === 'blocked'))
  })
})

test('end adds the tombstone first, a crash between the steps is made good by the same call, and a second end changes nothing', async t => {
  const w = await busy(t)
  const { host } = w
  // the process ended after the tombstone and before the journal
  host.inside.tombstones.add([atlas.id])
  assert.equal(host.view.connection(atlas.id).base, 'active')
  const ended = await host.end(atlas.id)
  await idle()
  assert.deepEqual([ended.ok, ended.connection.base], [true, 'ended'])
  assert.deepEqual(ended.connection, host.view.connection(atlas.id))
  assert.equal(host.view.handoff(w.waitingCard).state, 'withdrawn')
  assert.equal(w.signal.aborted, true)
  assert.equal(w.bridged(), false)
  const before = [host.inside.store.snapshot(), host.inside.tombstones.list()]
  assert.deepEqual(await host.end(atlas.id), ended)
  assert.deepEqual([host.inside.store.snapshot(), host.inside.tombstones.list()], before)
})

test('an end whose append fails has left its tombstone', async t => {
  const { host } = await setup(t)
  await grant(host)
  host.inside.store.close()
  await assert.rejects(host.end(atlas.id))
  assert.equal(host.inside.tombstones.has(atlas.id), true)
})

test('a setting alone, a change alone and both in one append', async t => {
  const { host } = await setup(t)
  await grant(host)
  const requester = ownerOf(host)
  const appended = async args => {
    const before = logOf(host).length
    const answer = await host.change({ requester, ...args })
    return { answer, appends: logOf(host).slice(before).map(row => row.map(entry =>
      entry.type === 'setting' ? entry.name + '=' + entry.value : entry.type)) }
  }
  const pause = { op: 'pause', id: atlas.id, by: 'owner', record: null, reason: null, confirmed: null }

  const off = await appended({ change: null, setting: false })
  assert.deepEqual(off, { answer: { ok: true, connection: null }, appends: [['connections=false']] })
  const hosted = await appended({ change: null, setting: { name: 'hosted', value: true } })
  assert.deepEqual(hosted.appends, [['hosted=true']])
  const alone = await appended({ change: pause })
  assert.deepEqual(alone.appends, [['connection']])
  const both = await appended({ change: { ...pause, op: 'resume', confirmed: press }, setting: true })
  assert.deepEqual(both.appends, [['connection', 'connections=true']])
  assert.deepEqual([both.answer.ok, both.answer.connection.holds], [true, []])

  const refused = await appended({ change: { ...pause, op: 'resume', by: 'nobody' }, setting: false })
  assert.deepEqual(refused, { answer: { ok: false, code: 'needs_person', at: null }, appends: [] })
})
