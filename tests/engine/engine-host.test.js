// Contract 4E, WITH later, and Contract 5.27, WHAT A HOST DOES WITH EACH ANSWER: a real host in a temporary folder
// over the simulated portal and the scripted clock.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {verify} from '../../hub/engine-fence.js'
import {startHost} from '../../hub/engine-host.js'
import {createPresence} from '../../hub/engine-press.js'
import {clock, random} from '../support/clock.js'
import {portal as simulatedPortal} from '../support/portal.js'
import {tempFolder} from '../support/temp.js'

const START = 1_767_614_400_000
const account = '11111111-1111-4111-8111-111111111111',
  workspace = 'ws_1',
  constellation = 'constellation_1'

// Lets what was started run as far as it can without the clock.
const settle = async () => {
  for (let n = 0; n < 20; n++) await new Promise(setImmediate)
}

// A place that one host after another starts over: a folder, its secrets, one clock.
function place(t) {
  const stored = new Map()
  return {
    dir: tempFolder(t),
    secrets: {get: async name => stored.get(name) ?? null, set: async (name, value) => void stored.set(name, value)},
    time: clock({at: START})
  }
}

function begin(t, at, {portal = null, later = true, fence = false, onStep} = {}) {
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
    item: () => null,
    precheck: () => ({ok: true}),
    read: () => ({ok: false, code: 'not_found'}),
    change: () => ({ok: false, code: 'not_found'}),
    readBack: () => null,
    find: () => null
  }
  return startHost({
    dir: at.dir,
    secrets: at.secrets,
    portal,
    fence,
    later,
    program: 'program_1',
    account,
    workspace,
    onStep,
    ports: {
      clock: at.time,
      random: random('host'),
      link: {},
      models: {},
      products,
      web: {},
      catalogue,
      presence: createPresence()
    }
  }).then(host => {
    machine = host.machine
    return host
  })
}

async function start(t, at, options) {
  const host = await begin(t, at, options)
  t.after(() => host.close())
  return host
}

// The portal with one of its functions held back until the test lets it go.
function slow(portal, name) {
  let open = null,
    reached = null,
    calls = 0
  const arrived = () => reached?.()
  return {
    port: {
      ...portal,
      async [name](...args) {
        calls++
        if (open) {
          arrived()
          await open.promise
        }
        return portal[name](...args)
      }
    },
    calls: () => calls,
    // Resolves when the next call stands at the gate.
    hold() {
      open = Promise.withResolvers()
      return new Promise(resolve => {
        reached = resolve
      })
    },
    go() {
      open?.resolve()
      open = null
    }
  }
}

const scopes = host =>
  ['ask', 'tasks:run'].map(scope => ({
    scope,
    targets: scope === 'ask' ? 'none' : [host.machine],
    providers: scope === 'ask' ? 'none' : [{machine: host.machine, provider: 'codex'}],
    universes: 'none',
    automations: 'none',
    actions: host.parts.registry.actions.filter(row => row.scope === scope).map(row => row.id)
  }))

// A connection of the local door as its record stands in the journal.
async function connect(host, id = 'conn_1') {
  const record = {
    v: 1,
    id,
    account,
    confirmedBy: account,
    constellation,
    door: 'local',
    device: host.machine,
    label: 'claude',
    reportedName: 'agent',
    registryRevision: 1,
    grantRevision: 1,
    base: 'active',
    lastUse: null,
    scopes: scopes(host),
    limits: {},
    switches: {
      version: 1,
      reasoning_start: 'press',
      task_and_workflow_start: 'press',
      device_action: 'press',
      own_note_save: 'press',
      web_address: 'press'
    },
    approved: null,
    holds: []
  }
  const requester = {
    kind: 'coordinator',
    id: host.machine,
    account,
    machine: host.machine,
    grant: 'none',
    origin: 'none'
  }
  const head = {epoch: host.epoch(), workspace, account, requester, run: null, step: null, operation: null}
  await host.parts.journal.transact(
    () => ({
      entries: [
        {...head, type: 'setting', name: 'connections', value: true},
        {...head, type: 'connection', record}
      ]
    }),
    {lane: 'owner'}
  )
  return id
}

const channel = host => ({
  via: 'local',
  account: {id: account, standing: 'owner'},
  constellation,
  workspace,
  machine: host.machine,
  deviceClass: 'hub',
  shares: 0,
  label: 'claude',
  handle: null,
  capability: null,
  peer: {pid: 1, path: '/agent'},
  insideRun: false,
  proof: null
})
// What the connection asks over its own door.
const call = (host, name, input = {}) =>
  host.contract[name]({
    channel: channel(host),
    requester: host.stamp(channel(host)).requester,
    input,
    signal: new AbortController().signal
  })
const task = host =>
  call(host, 'start', {
    action: 'tasks.run',
    input: {machine: host.machine, provider: 'codex', goal: 'x'},
    key: 'k'.repeat(22)
  })

const owner = host => ({
  kind: 'coordinator',
  id: 'surface_coordinator',
  account: {id: account, standing: 'owner'},
  constellation,
  workspace,
  machine: host.machine,
  grant: 'none',
  origin: 'none',
  author: {kind: 'owner', id: account, label: 'none'}
})

test('later: with a portal that never answers the doors are open in under 2.5 s of the simulated clock, and a local call works', async t => {
  const at = place(t)
  const never = Promise.withResolvers()
  const silent = {...simulatedPortal({workspace}), read: () => never.promise}
  let host = null
  const starting = begin(t, at, {portal: silent}).then(made => {
    host = made
  })
  t.after(async () => {
    never.reject(new Error('portal_offline'))
    await starting
    await host.close()
  })
  while (!host && at.time.now() - START < 10_000) await at.time.advance(100)
  assert.ok(host)
  assert.ok(at.time.now() - START < 2500, String(at.time.now() - START))
  assert.equal(host.epoch(), 1)
  assert.equal(host.contact(), 0)
  assert.equal(host.prove({nonce: 'n', to: 'm'}), null)
  await connect(host)
  assert.equal((await task(host)).state, 'waiting')
})

test('join after a crash at each of its two writes: one epoch, one statement. A record of another machine: retired. An own epoch 5 with no record: promoted to 5', async t => {
  const at = place(t)
  const portal = simulatedPortal({workspace, fence: true, missing: 'record_missing'})
  // The first write, at the portal: it is cut off between open and promote.
  let cut = true
  const first = await begin(t, at, {
    fence: true,
    portal: {
      ...portal,
      async promote(asked) {
        if (cut) throw new Error('portal_offline')
        return portal.promote(asked)
      }
    }
  })
  assert.deepEqual(await first.join(), {ok: false, code: 'portal_offline'})
  assert.equal(first.prove({nonce: 'n', to: 'm'}), null)
  await first.close()
  cut = false
  // The second, in the host's own record: the process ends between the promotion and the write.
  const crashed = Promise.withResolvers()
  const second = await begin(t, at, {
    fence: true,
    portal,
    onStep: async name => {
      if (name !== 'start.join.promoted') return
      crashed.resolve()
      throw new Error('crash')
    }
  })
  await crashed.promise
  assert.equal(second.inside.record.statement, null)
  assert.equal((await portal.read({workspace})).epoch, 1)
  await second.close()
  const third = await start(t, at, {fence: true, portal})
  assert.deepEqual(await third.join(), {ok: true})
  const there = await portal.read({workspace})
  assert.equal(there.epoch, 1)
  assert.equal(third.epoch(), 1)
  assert.deepEqual(third.inside.record.statement, there.statement)
  assert.equal(verify(third.prove({nonce: 'n', to: 'm'}).statement, portal.root), true)

  // A record of another machine at the epoch that this host took without asking.
  const taken = simulatedPortal({workspace})
  const destination = {machine: 'another-machine', key: 'another-key'}
  await taken.open({workspace, transfer: 'first_another', kind: 'first', from: 0, destination})
  await taken.promote({workspace, transfer: 'first_another', from: 0, to: 1, destination})
  const other = await start(t, place(t), {portal: taken})
  await other.wake()
  assert.equal(other.fault, 'host_retired')
  assert.equal(other.inside.record.phase, 'retired')
  assert.equal((await call(other, 'describe')).problem, 'coordinator_offline')
  assert.deepEqual((await taken.read({workspace})).host, destination)

  // An own epoch 5 where the portal has no record.
  const none = simulatedPortal({workspace, missing: 'record_missing'})
  none.cut()
  const fifth = await start(t, place(t), {portal: none})
  fifth.inside.record.update({epoch: 5})
  none.join()
  assert.deepEqual(await fifth.join(), {ok: true})
  assert.equal((await none.read({workspace})).epoch, 5)
  assert.equal(fifth.epoch(), 5)
})

test('a revocation ends the connection, withdraws its cards, stops its run and closes its bridge in one append, and state says applied', async t => {
  const at = place(t)
  const portal = simulatedPortal({workspace, clock: at.time})
  const host = await start(t, at, {portal})
  await host.wake()
  const id = await connect(host)
  const waiting = await task(host)
  assert.equal(waiting.state, 'waiting')
  const [card] = host.view.waiting({connection: id})
  const run = waiting.ids.run
  const since = seq => [...host.parts.journal.after(null, seq), ...host.parts.journal.after(run, seq)]
  const before = Math.max(...since(0).map(entry => entry.seq))

  const row = portal.disconnect(id)
  assert.equal(portal.state(id), 'not yet reached')
  await host.wake()

  assert.equal(host.view.connection(id).base, 'ended')
  assert.equal(host.view.handoff(card.id).state, 'withdrawn')
  assert.notEqual(host.view.run(run).state, 'waiting')
  assert.notEqual(host.view.setting('revocation.' + row.id), null)
  assert.equal(portal.state(id), 'applied')
  // One append: what ended the connection and what followed it for its run stand one behind the other, at one time.
  const written = since(before).sort((a, b) => a.seq - b.seq)
  assert.ok(written.some(entry => entry.type === 'connection'))
  assert.ok(written.some(entry => entry.type === 'setting' && entry.name === 'revocation.' + row.id))
  assert.ok(written.some(entry => entry.run === run))
  assert.deepEqual(
    written.map(entry => entry.seq),
    written.map((entry, n) => before + 1 + n)
  )
  assert.equal(new Set(written.map(entry => entry.at)).size, 1)
  assert.equal((await call(host, 'describe')).problem, 'ended')
})

test('a wake that comes during a refresh is not lost. 60 s without a wake, 5 s with the hosted door on', async t => {
  const at = place(t)
  const portal = simulatedPortal({workspace, clock: at.time})
  const reads = slow(portal, 'read')
  const host = await start(t, at, {portal: reads.port})
  await host.wake()

  // The owner ends a connection while a refresh is under way: the wake that it causes reads once more.
  const from = reads.calls()
  const reached = reads.hold()
  const running = host.wake()
  await reached
  portal.disconnect('conn_gone')
  const woken = [host.wake(), host.wake()]
  reads.go()
  await Promise.all([running, ...woken])
  assert.equal(reads.calls(), from + 2)
  assert.equal(portal.state('conn_gone'), 'applied')

  // Without a wake the host asks each minute.
  const quiet = reads.calls()
  await at.time.advance(59_999)
  assert.equal(reads.calls(), quiet)
  await at.time.advance(1)
  assert.equal(reads.calls(), quiet + 1)

  // While the hosted door is on, every 5 s.
  await host.tell([{connection: 'conn_1', door: 'hosted'}], 'route_1')
  assert.deepEqual(portal.told(), {live: [{connection: 'conn_1', door: 'hosted'}], route: 'route_1'})
  await at.time.advance(10_000)
  assert.equal(reads.calls(), quiet + 3)
  await host.tell([], null)
  await at.time.advance(59_999)
  assert.equal(reads.calls(), quiet + 3)
  await at.time.advance(1)
  assert.equal(reads.calls(), quiet + 4)
})

test('the beat after a time offline holds the calls of the doors until applying is over', async t => {
  const at = place(t)
  const portal = simulatedPortal({workspace, clock: at.time})
  const confirms = slow(portal, 'applied')
  const host = await start(t, at, {portal: confirms.port})
  await host.wake()
  const id = await connect(host)

  portal.cut()
  await at.time.advance(60_000)
  portal.disconnect(id)
  portal.join()
  const reached = confirms.hold()
  const beat = host.wake()
  await reached
  // The portal was read and the end is written. The call still waits for the end of the beat.
  assert.equal(host.view.connection(id).base, 'ended')
  let answer = null
  const asked = call(host, 'describe').then(given => {
    answer = given
  })
  await settle()
  assert.equal(answer, null)
  confirms.go()
  await beat
  await asked
  assert.equal(answer.problem, 'ended')
})

test('with later false the start asks the portal for its epoch before the doors open, and the beat is 5 s', async t => {
  const at = place(t)
  const portal = simulatedPortal({workspace, fence: true})
  const reads = slow(portal, 'read')
  const host = await start(t, at, {portal: reads.port, later: false, fence: true})
  const there = await portal.read({workspace})
  assert.equal(there.epoch, 1)
  assert.deepEqual(host.inside.record.statement, there.statement)
  assert.equal(verify(host.prove({nonce: 'n', to: 'm'}).statement, portal.root), true)
  const from = reads.calls()
  await at.time.advance(5000)
  assert.equal(reads.calls(), from + 1)
  await assert.rejects(begin(t, place(t), {portal: null, later: false, fence: true}), /fence_needs_portal/)
})

test('contact: a good read and a refusal each count, portal_offline does not. It is the same after a restart, null with portal null', async t => {
  const at = place(t)
  const portal = simulatedPortal({workspace})
  let refuse = false
  const port = {...portal, read: async asked => (refuse ? {ok: false, code: 'record_full'} : portal.read(asked))}
  portal.cut()
  const first = await begin(t, at, {portal: port})
  assert.equal(first.contact(), 0)

  portal.join()
  await at.time.advance(60_000)
  assert.equal(first.contact(), START + 60_000)

  refuse = true
  await at.time.advance(60_000)
  assert.equal(first.contact(), START + 120_000)

  refuse = false
  portal.cut()
  await at.time.advance(60_000)
  assert.equal(first.contact(), START + 120_000)
  await first.close()

  const second = await start(t, at, {portal: port})
  assert.equal(second.contact(), START + 120_000)
  const alone = await start(t, place(t), {})
  assert.equal(alone.contact(), null)
})

test('while the host holds, a choice of the owner in lane owner is stored at once, and a call of a connection that came before it still waits', async t => {
  const at = place(t)
  const portal = simulatedPortal({workspace, clock: at.time})
  const confirms = slow(portal, 'applied')
  const host = await start(t, at, {portal: confirms.port})
  await host.wake()
  await connect(host)
  portal.disconnect('conn_gone')

  // online(true) holds from now until its refresh and one applying have ended.
  const reached = confirms.hold()
  const beat = host.online(true)
  let answer = null
  const asked = call(host, 'describe').then(given => {
    answer = given
  })
  await reached
  const stored = await host.change({requester: owner(host), change: null, setting: false})
  assert.equal(stored.ok, true)
  assert.equal(host.view.setting('connections'), false)
  await settle()
  assert.equal(answer, null)
  confirms.go()
  await beat
  await asked
  assert.notEqual(answer, null)
})

test('a record that is gone keeps the own rows, and the host makes it again at the next beat and sends its tombstones', async t => {
  const at = place(t)
  const lost = simulatedPortal({workspace})
  const again = simulatedPortal({workspace, missing: 'record_missing'})
  let there = lost
  const port = Object.fromEntries(
    ['read', 'open', 'promote', 'end', 'applied', 'tell'].map(name => [name, asked => there[name](asked)])
  )
  const host = await start(t, at, {portal: port})
  await host.wake()
  const id = await connect(host)
  assert.equal((await host.end(id)).ok, true)
  assert.deepEqual((await lost.read({workspace})).tombstones, [id])

  there = again
  await host.wake()
  assert.equal(host.fault, null)
  assert.deepEqual(await again.read({workspace}), {ok: false, code: 'record_missing'})
  await host.wake()
  assert.equal((await again.read({workspace})).epoch, 1)
  assert.deepEqual((await again.read({workspace})).tombstones, [id])
})
