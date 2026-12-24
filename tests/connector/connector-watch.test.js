// Contract 5.6, WATCH, from part 5i on: devices and share rows, the handles that the portal is told, and the time
// without the portal (Contract 5.25). The real host over the simulated portal, on the scripted clock.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {agentRows} from '../../hub/connector-rows.js'
import {createWatch} from '../../hub/connector-watch.js'
import {startHost} from '../../hub/engine-host.js'
import {createPresence} from '../../hub/engine-press.js'
import {clock, random} from '../support/clock.js'
import {portal as simulatedPortal} from '../support/portal.js'
import {tempFolder} from '../support/temp.js'

const START = 1_767_614_400_000
const MIN = 60_000,
  AFTER = 15 * MIN
const account = '11111111-1111-4111-8111-111111111111',
  workspace = 'ws_1',
  constellation = 'constellation_1'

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

function begin(at, portal) {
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
    fence: false,
    later: true,
    program: 'program_1',
    account,
    workspace,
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

// A host that has joined the record of its portal, and the watch of the door over it.
async function world(t, {devices = null, tells = true} = {}) {
  const at = place(t)
  const portal = simulatedPortal({workspace, clock: at.time})
  const told = []
  const port = {
    ...portal,
    tell: async said => {
      told.push(JSON.stringify(said))
      return portal.tell(said)
    }
  }
  const w = {at, portal, port, told, time: at.time, host: null, watch: null, wakes: 0}
  w.open = async () => {
    const host = await begin(at, port)
    w.host = host
    w.watch = createWatch({
      host: {
        ...host,
        wake() {
          w.wakes++
          return host.wake()
        }
      },
      identity: () => ({signedIn: true, account, registration: null}),
      clock: at.time,
      devices,
      tells
    })
    return host
  }
  t.after(() => w.host.close())
  await w.open()
  await w.host.wake()
  return w
}

// A connection as its record stands in the journal: of the local door, or of a paired device.
async function connect(host, id, {label = 'claude', device = null, away = null} = {}) {
  const record = {
    v: 1,
    id,
    account,
    confirmedBy: account,
    constellation,
    door: device ? 'paired' : 'local',
    device: device ?? host.machine,
    label,
    reportedName: 'agent',
    registryRevision: 1,
    grantRevision: 1,
    base: 'active',
    lastUse: null,
    scopes: ['ask', 'tasks:run'].map(scope => ({
      scope,
      targets: scope === 'ask' ? 'none' : [host.machine],
      providers: scope === 'ask' ? 'none' : [{machine: host.machine, provider: 'codex'}],
      universes: 'none',
      automations: 'none',
      actions: host.parts.registry.actions.filter(row => row.scope === scope).map(row => row.id)
    })),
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
    holds: [],
    away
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

// The connection of the local door asks for a task, which waits for the owner's press.
async function task(host) {
  const channel = {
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
  }
  const waiting = await host.contract.start({
    channel,
    requester: host.stamp(channel).requester,
    input: {
      action: 'tasks.run',
      input: {machine: host.machine, provider: 'codex', goal: 'x'},
      key: 'k'.repeat(22)
    },
    signal: new AbortController().signal
  })
  assert.equal(waiting.state, 'waiting')
  return {run: waiting.ids.run, card: host.view.waiting({connection: 'conn_1'})[0].id}
}

const away = host => host.view.connection('conn_1').holds.filter(hold => hold.by === 'portal-away')
const resume = host =>
  host.change({
    requester: 'host',
    change: {op: 'resume', id: 'conn_1', record: null, by: 'owner', confirmed: {owner: true}}
  })
const device = (id, more = {}) => ({id, accountId: account, platform: 'mac', native: true, shares: 0, ...more})
const live = host =>
  host.view
    .connections()
    .filter(record => record.base !== 'ended')
    .map(record => record.id)

test('a device that is removed, or that gets any share row, loses its connections at the next beat and before its next call. Paired again it has none', async t => {
  let devices = ['dev_1', 'dev_2', 'dev_3', 'dev_4'].map(id => device(id))
  const w = await world(t, {devices: () => devices})
  const {host} = w
  await connect(host, 'conn_0')
  for (const n of [1, 2, 3, 4]) await connect(host, 'conn_' + n, {device: 'dev_' + n})

  // The watch is what the door runs at each beat and before each call.
  await w.watch.watch()
  assert.deepEqual(live(host), ['conn_0', 'conn_1', 'conn_2', 'conn_3', 'conn_4'])

  devices = [device('dev_2', {shares: 1}), device('dev_3', {native: false}), device('dev_4', {accountId: 'another'})]
  await w.watch.watch()
  // The connection of the coordinator's own door has no device to lose.
  assert.deepEqual(live(host), ['conn_0'])

  // Pairing again mints a new ID, and no connection names it.
  devices = [device('dev_5')]
  await w.watch.watch()
  assert.deepEqual(live(host), ['conn_0'])
  assert.deepEqual(
    host.view.connections().filter(record => record.device === 'dev_5'),
    []
  )
})

test('tell goes out at a make, an end and nothing else, never with a label. With tells false it never goes out, and the row says so', async t => {
  const w = await world(t)
  const {host} = w
  const beat = async () => {
    await w.watch.watch()
    await settle()
  }
  await beat()
  const before = w.told.length

  await connect(host, 'conn_1')
  await beat()
  assert.equal(w.told.length, before + 1)
  assert.deepEqual(w.portal.told().live, [{connection: 'conn_1', door: 'local'}])

  // A pause, a resume and a beat with no change tell nothing.
  assert.equal((await host.change({requester: 'host', change: {op: 'pause', id: 'conn_1', by: 'owner'}})).ok, true)
  await beat()
  assert.equal((await resume(host)).ok, true)
  await beat()
  await beat()
  assert.equal(w.told.length, before + 1)

  assert.equal((await host.end('conn_1')).ok, true)
  await beat()
  assert.equal(w.told.length, before + 2)
  assert.deepEqual(w.portal.told().live, [])
  assert.equal(
    w.told.some(said => said.includes('claude')),
    false
  )

  const rows = (one, tells) =>
    agentRows({
      view: one.view,
      access: one.parts.access,
      now: w.time.now(),
      machines: [{id: one.machine, name: 'Mac', here: true, system: 'mac'}],
      served: {},
      seen: {},
      live: {},
      launcher: () => ({node: 'node', script: 'luma-mcp.js'}),
      gates: {sentences: () => []},
      signedIn: true,
      tells,
      contact: one.contact()
    }).rows.map(row => row.told)
  assert.deepEqual(rows(host, true), [true])
  await connect(host, 'conn_2', {label: 'codex'})
  assert.deepEqual(rows(host, true), [true, true])

  const quiet = await world(t, {tells: false})
  await connect(quiet.host, 'conn_1')
  await quiet.watch.watch()
  await settle()
  assert.deepEqual(rows(quiet.host, false), [false])
  assert.equal((await quiet.host.end('conn_1')).ok, true)
  await quiet.watch.watch()
  await settle()
  assert.deepEqual(quiet.told, [])
  // The handle of an ended one is the tombstone, which the portal keeps in every case.
  assert.deepEqual(rows(quiet.host, false), [true])
})

// The task's sentence 'A portal that answers no_record is contact.' is not built (main, 24 December 2026, 22:52).
test('WITHOUT THE PORTAL, on the simulated clock with the real host and the simulated portal: one ms before the limit nothing, at the limit a pause that withdraws the waiting card and stops the run. The same with a restart in between. A computer that slept and gets its answer by the one wake() goes on', async t => {
  const stopped = async (w, restart) => {
    await connect(w.host, 'conn_1', {away: {after: AFTER, since: START}})
    const {run, card} = await task(w.host)
    assert.equal(w.host.contact(), START)
    w.portal.cut()

    await w.time.advance(7 * MIN)
    if (restart) {
      await w.host.close()
      await w.open()
      assert.equal(w.host.contact(), START)
    }
    await w.time.advance(8 * MIN - 1)
    await w.watch.watch()
    assert.deepEqual(away(w.host), [])
    assert.equal(w.host.view.handoff(card).state, 'open')

    await w.time.advance(1)
    await w.watch.watch()
    assert.equal(away(w.host).length, 1)
    assert.equal(away(w.host)[0].kind, 'pause')
    assert.equal(w.host.view.handoff(card).state, 'withdrawn')
    assert.notEqual(w.host.view.run(run).state, 'waiting')
    assert.equal(w.host.parts.access.stateOf(w.host.view, 'conn_1').state, 'paused')
  }
  await stopped(await world(t), false)
  await stopped(await world(t), true)

  // The clock ran on while nothing reached the portal. The portal is there again when the watch looks.
  const slept = await world(t)
  await connect(slept.host, 'conn_1', {away: {after: AFTER, since: START}})
  slept.portal.cut()
  await slept.time.advance(AFTER + MIN + 1)
  assert.equal(slept.host.contact(), START)
  slept.portal.join()
  const before = slept.wakes
  await slept.watch.watch()
  assert.equal(slept.wakes, before + 1)
  assert.equal(slept.host.contact(), slept.time.now())
  assert.deepEqual(away(slept.host), [])
})

test('contact that comes back resumes nothing. The owner’s plain resume does, and while the portal is still away it holds for one more full time. null never pauses. The row says the time that was set', async t => {
  const w = await world(t)
  const {host} = w
  await connect(host, 'conn_1', {away: {after: AFTER, since: START}})
  await connect(host, 'conn_2', {label: 'codex'})
  w.portal.cut()
  await w.time.advance(AFTER)
  await w.watch.watch()
  assert.equal(away(host).length, 1)

  w.portal.join()
  await host.wake()
  assert.equal(host.contact(), w.time.now())
  await w.watch.watch()
  assert.equal(away(host).length, 1)

  // The portal is away again. The owner's press lifts the hold, and a full time begins at the press.
  w.portal.cut()
  await w.time.advance(MIN)
  const pressed = w.time.now()
  assert.equal((await resume(host)).ok, true)
  assert.deepEqual(away(host), [])
  await w.watch.watch()
  await w.time.advance(AFTER - 1)
  await w.watch.watch()
  assert.deepEqual(away(host), [])
  await w.time.advance(1)
  await w.watch.watch()
  assert.equal(away(host).length, 1)
  assert.equal(w.time.now(), pressed + AFTER)

  // No time was set for the second connection, so nothing ever holds it.
  assert.deepEqual(host.view.connection('conn_2').holds, [])

  const {rows} = agentRows({
    view: host.view,
    access: host.parts.access,
    now: w.time.now(),
    machines: [{id: host.machine, name: 'Mac', here: true, system: 'mac'}],
    served: {},
    seen: {},
    live: {},
    launcher: () => ({node: 'node', script: 'luma-mcp.js'}),
    gates: {sentences: () => []},
    signedIn: true,
    contact: host.contact()
  })
  const [first, second] = rows
  assert.deepEqual(first.away, {after: AFTER, contact: host.contact()})
  assert.equal(
    first.holds.some(hold => hold.kind === 'pause' && hold.by === 'portal-away'),
    true
  )
  assert.equal(second.away, null)
})
