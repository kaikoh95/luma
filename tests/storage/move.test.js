// Contract 6.6, MOVE: what guards a person's data and access. Two Lumas of made-up data over one portal record.
import assert from 'node:assert/strict'
import {cpSync, existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {engineOf, waitingDevices} from '../../hub/assembly.js'
import {openEngine} from '../../hub/cutover.js'
import {leftBehind} from '../../hub/engine-continuity.js'
import {chatApprovalName} from '../../hub/engine-contract.js'
import {createMoveDoors, finishMove} from '../../hub/engine-transfer.js'
import {firstStart} from '../../hub/first-start.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {assertNotMoving} from '../../hub/portable.js'
import {releaseTag} from '../../web/release.js'
import {clock, random} from '../support/clock.js'
import {account, gateWorld, machine, workspace} from '../support/gate.js'
import {portal} from '../support/portal.js'
import {tempFolder} from '../support/temp.js'

const WRAP = Buffer.alloc(32, 7).toString('base64')
const emptyScan = async () => ({programs: {}, clients: [], models: [], servers: [], connections: []})

function todayHub(dir) {
  const found = {detected: [], discover: rows => (found.detected = rows)}
  const mac = {id: 'mac', name: 'Test Mac', platform: 'macos', accountId: 'owner', shared: false, online: true}
  const phone = {id: 'phone1', accountId: 'owner', name: 'Test phone', platform: 'ios', capabilities: []}
  return {
    file: dir + '/luma.json',
    data: {
      usage: {},
      accounts: [{id: 'owner', role: 'owner', name: 'Owner'}],
      devices: [{...phone, token: 'made-up-token', tokenHash: 'made-up-hash'}],
      shares: [],
      cloud: {key: 'made-up-key'}
    },
    identity: () => ({id: 'owner'}),
    devices: () => [mac],
    device: () => mac,
    ai: {agentVariants: () => [], agentModel: () => ({model: null})},
    agent: {featureRoutes: found, scanInstalled: async () => [], machines: {chatInventory: () => undefined}},
    adapters: null
  }
}

async function opened(t, dir, way) {
  const tick = clock({at: 1_800_000_000_000})
  const start = await firstStart({dir, clock: tick, random: random('ids' + dir.length), wrapKey: WRAP})
  const hub = todayHub(dir)
  const engine = engineOf({
    hub,
    dir,
    start,
    wrapKey: WRAP,
    ports: {
      clock: tick,
      random: random('move'),
      open: {scan: emptyScan, fetcher: async () => assert.fail('no network')}
    }
  })
  const made = {dir, hub, metrics: {}, think: null, keychain: async () => ({key: WRAP}), fetcher: null}
  const record = way?.(start)
  const host = await openEngine({dir, made, engine: {...engine, connector: false, portal: record ?? null}})
  t.after(() => host.close())
  assert.equal(host.fault, null)
  return {start, host, record}
}

const call = async (side, entry, input) =>
  (await side.host.door.handle({surface: 'app', peer: null, body: {entry, input}})).value

test('a move leaves exactly one computer that writes, brings the rows and the household, and no device token', async t => {
  const from = tempFolder(t),
    to = tempFolder(t),
    shared = tempFolder(t)
  const source = await opened(t, from, start => portal({workspace: start.workspace, fence: true}))
  await call(source, 'backup.choose', {folder: shared})
  const carried = source.host.host.view.setting('backup.recovery')
  assert.ok(carried)

  const blank = await opened(t, to)
  const doors = createMoveDoors({
    host: blank.host.host,
    dir: to,
    incoming: join(to, 'engine.move'),
    secrets: folder => hostSecrets({dir: folder, wrapKey: WRAP}),
    portal: () => source.record,
    backups: null,
    open: null
  })
  const asked = (entry, input) =>
    doors[entry].run({
      view: blank.host.host.view,
      channel: {via: 'app'},
      requester: {account: {standing: 'owner'}},
      input
    })
  assert.equal(blank.host.host.inside.program, releaseTag.slice(1))
  const {code} = await asked('move.offer', {})
  const moved = await call(source, 'move.prepare', {code, folder: shared})
  assert.equal(moved.ok, true)
  // The old computer is locked from here on.
  const record = JSON.parse(readFileSync(join(from, 'engine', 'host.json'), 'utf8'))
  assert.equal(record.phase, 'moving')
  await assert.rejects(call(source, 'backup.state', {}))

  assert.deepEqual(await asked('move.accept', {folder: shared}), {ok: true})
  await blank.host.close()
  assertNotMoving(to)
  const data = JSON.parse(readFileSync(join(to, 'luma.json'), 'utf8'))
  assert.equal(data.v1.workspace, source.start.workspace)
  assert.deepEqual(
    data.household.devices.map(device => device.name),
    ['Test phone']
  )
  assert.doesNotMatch(JSON.stringify(data), /made-up-(token|hash|key)/)
  assert.equal(existsSync(join(to, 'engine', 'household.json')), false)

  // Luma reads a folder's secrets once in a process, and a start is a new one: the folder is opened under a new name.
  const restarted = tempFolder(t)
  cpSync(to, restarted, {recursive: true})
  const there = await opened(t, restarted, () => source.record)
  assert.equal(there.host.host.view.setting('backup.recovery'), carried)

  const secrets = hostSecrets({dir: join(from, 'engine'), wrapKey: WRAP})
  const said = await finishMove({dir: join(from, 'engine'), secrets, portal: source.record, accepted: []})
  assert.deepEqual(said, {ok: true})
})

test('a move ends Approve for this chat', async () => {
  const w = await gateWorld()
  // A turn in the chat, as every approval has one behind it.
  await w.seedRun({review: true})
  const name = chatApprovalName('chat_1')
  const head = {
    epoch: w.epoch,
    workspace,
    account,
    run: null,
    step: null,
    operation: null,
    requester: {
      kind: 'coordinator',
      id: machine,
      account,
      machine,
      grant: 'none',
      origin: 'none'
    }
  }
  await w.journal.transact(() => ({
    entries: [{...head, type: 'setting', name, value: {actions: ['notes.save']}}],
    value: null
  }))
  assert.ok(w.view.setting(name))
  await leftBehind({journal: w.journal, access: w.access, head, as: 'move', fence: true, from: machine, epoch: 8})
  assert.equal(w.view.setting(name), null)
})

test('a device that pairs again gets its People grants back only by the match, and only for its own account', () => {
  let saved = 0
  const member = 'member1'
  const hub = {
    save: () => saved++,
    data: {
      accounts: [{id: 'owner'}, {id: member}],
      devices: [
        {id: 'new1', accountId: 'owner', name: 'Phone', capabilities: ['say']},
        {id: 'other', accountId: member, name: 'Theirs', capabilities: ['say']}
      ],
      shares: [],
      household: {
        devices: [{id: 'old1', accountId: 'owner', name: 'Phone', shares: [{accountId: member, capabilities: ['say']}]}]
      }
    }
  }
  const waiting = waitingDevices(hub)
  assert.equal(waiting.match({device: 'other', was: 'old1'}), false)
  assert.deepEqual([hub.data.shares, saved], [[], 0])
  assert.equal(waiting.match({device: 'new1', was: 'old1'}), true)
  assert.deepEqual(hub.data.shares, [{deviceId: 'new1', accountId: member, capabilities: ['say']}])
  assert.deepEqual([waiting.list().waiting, saved], [[], 1])
})
