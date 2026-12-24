// Contract 5.24, the carrying end: hub/connector-carrier.js on a paired machine. The link is a function in memory,
// and the coordinator behind it is the real createPaired in the first test and a scripted one in the others.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, statSync} from 'node:fs'
import {join} from 'node:path'
import {createCarried, homeTag} from '../../hub/connector-carried.js'
import {createCarrier, homeFile} from '../../hub/connector-carrier.js'
import {connect, pair, serve} from '../../hub/connector-channel.js'
import {createPaired} from '../../hub/connector-paired.js'
import {openEngine} from '../../hub/cutover.js'
import {nextSentences, refusal} from '../../hub/engine-contract.js'
import {prove, sign} from '../../hub/engine-fence.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {clock as scripted, random} from '../support/clock.js'
import {account, connectionRecord, workspace} from '../support/gate.js'
import {keyPair} from '../support/keys.js'
import {tempFolder} from '../support/temp.js'

const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const device = uuid(101)
const LINK = {device, pairing: 'a'.repeat(64)}
const TAG = 'abcd1234'
const FAR = 'ws_far'
const START = 1_800_000_000_000
const labelled = wire => wire.filter(message => message.type !== 'home')
const cut = () => Object.assign(new Error('no answer'), {status: 0})

// A coordinator behind the link, scripted: it answers home as the test sets it, keeps a receipt for each key and
// shows every message that reached the wire.
function coordinator({fence = false} = {}) {
  const keys = {root: keyPair(random('root')), host: keyPair(random('host')), other: keyPair(random('other'))}
  const far = {
    keys,
    wire: [],
    // What the next messages meet: an Error to throw before anything is taken, or after the call was taken.
    fail: null,
    lose: false,
    home: {tag: TAG, workspace: FAR, open: true, epoch: 5},
    statement: fence ? {epoch: 5, by: 'host', prover: 'host'} : null,
    receipts: new Map(),
    stated(id) {
      if (!far.statement) return {statement: null, proof: null}
      const {epoch, by, prover} = far.statement
      return {
        statement: sign(
          {workspace: far.home.workspace, epoch, machine: 'machine_far', key: keys[by].publicKey},
          keys.root.privateKey
        ),
        proof: prove({nonce: id, to: 'connector'}, {privateKey: keys[prover].privateKey})
      }
    },
    async call(message) {
      far.wire.push(message)
      if (far.fail) throw far.fail
      const re = message.id
      if (message.type === 'home') return {v: 1, re, ok: true, home: {...far.home, ...far.stated(re)}}
      if (message.type !== 'call') return {v: 1, re, ok: true, revision: 'r1', tools: ['luma_status']}
      const key = message.input.key ?? null
      if (key !== null && !far.receipts.has(key)) far.receipts.set(key, 'receipt_' + (far.receipts.size + 1))
      if (far.lose) throw cut()
      return {v: 1, re, result: {...refusal('not_found'), ids: {receipt: far.receipts.get(key) ?? null}}}
    }
  }
  return far
}

function carrying(far, {link = () => LINK, kept = null, root = async () => far.keys.root.publicKey, file = null} = {}) {
  const time = scripted({at: START})
  const store = file ?? {
    value: kept,
    load: () => store.value,
    save: value => {
      store.value = value
    }
  }
  const carrier = createCarrier({
    call: far.call,
    link,
    root,
    load: store.load,
    save: store.save,
    clock: time,
    random: random('carrier')
  })
  return {time, store, carrier}
}
const keptOf = (far, over) => ({
  pairing: LINK.pairing,
  tag: TAG,
  workspace: FAR,
  epoch: 5,
  key: far.keys.host.publicKey,
  root: far.keys.root.publicKey,
  ...over
})
const callOf = (carrier, label = 'claude', input = {}) =>
  carrier.carry(TAG).call(label, null, false, 'luma_status', input, new AbortController().signal)

// The real coordinator's end over a real host in a temporary folder, with a connection 'claude' of the device.
async function realCoordinator(t) {
  const time = scripted({at: START})
  const dir = tempFolder(t)
  const products = {
    item: () => null,
    precheck: () => ({ok: true}),
    read: () => ({ok: false, code: 'not_found'}),
    change: () => ({ok: false, code: 'not_found'}),
    readBack: () => null,
    find: () => null
  }
  const machineOf = id => ({
    id,
    account,
    name: 'Computer',
    online: true,
    platform: 'mac',
    load: null,
    actions: [],
    sessions: []
  })
  const catalogue = {
    list: () => [machineOf(device)],
    machine: machineOf,
    consented: () => true,
    installed: () => ({ok: true}),
    routes: () => []
  }
  const opened = await openEngine({
    dir,
    engine: {
      classes: {references: 'v1'},
      account,
      workspace,
      program: 'test',
      ports: {products, catalogue, clock: time, random: random('paired'), link: {}, models: {}, web: {}},
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)})
    }
  })
  t.after(() => opened.close())
  const {host, constellation} = opened
  const owner = host.stamp({
    via: 'app',
    account: {id: account, standing: 'owner'},
    constellation,
    workspace,
    machine: host.machine,
    deviceClass: 'hub',
    shares: 0,
    label: null,
    handle: null,
    capability: null,
    peer: null,
    insideRun: null,
    proof: null
  }).requester
  const record = connectionRecord({
    id: 'conn_1',
    constellation,
    label: 'claude',
    reportedName: 'claude',
    door: 'paired',
    device,
    registryRevision: host.parts.registry.revision
  })
  const made = await host.change({
    requester: owner,
    change: {op: 'make', id: 'conn_1', record, by: null, confirmed: {passport: true, owner: true}},
    setting: true
  })
  assert.equal(made.ok, true, made.code)
  const paired = createPaired({
    host,
    constellation,
    home: () => ({tag: homeTag(constellation), workspace, open: true, epoch: host.epoch()}),
    prove: () => null,
    watch: () => Promise.resolve(),
    carried: createCarried(),
    clock: time
  })
  return {time, paired, tag: homeTag(constellation)}
}

test('over a pair of channels to the real createPaired: hello, list and a call with label.tag, and the same label without a tag stays on this machine', async t => {
  const there = await realCoordinator(t)
  const wire = []
  const sender = {id: device, native: true, deviceClass: 'desktop', standing: 'owner', shares: 0, accountId: account}
  const carrier = createCarrier({
    call: (message, {signal}) => {
      wire.push(message)
      const bytes = Buffer.byteLength(JSON.stringify(message))
      return there.paired.receive({sender, route: 'direct', message, bytes, signal})
    },
    link: () => LINK,
    root: async () => null,
    load: () => null,
    save: () => {},
    clock: there.time,
    random: random('carrier')
  })
  t.after(() => carrier.close())

  // The hub of the carrying machine: its own parts answer a local name, and say when they were asked.
  const here = {stamped: [], result: refusal('not_found')}
  const parts = {
    contract: {describe: async () => ({problem: null, data: [{kind: 'tools', value: [{name: 'here_only'}]}]})},
    stamp: channel => {
      here.stamped.push(channel.label)
      return {ok: true, requester: {}}
    },
    toolCall: async () => here.result,
    carry: carrier.carry
  }
  const open = () => {
    const [near, far] = pair({peerA: null, peerB: null})
    const channel = {via: 'local', machine: 'machine_here', constellation: 'constellation_here', insideRun: false}
    serve(parts, {channel, stream: far, clock: there.time})
    const launcher = connect({stream: near, clock: there.time})
    t.after(() => launcher.close())
    return launcher
  }

  const tagged = open()
  const hello = await tagged.hello({label: 'claude.' + there.tag, served: 'sha256:a'})
  assert.equal(hello.ok, true)
  const list = await tagged.list('sha256:a')
  assert.ok(list.tools.includes('luma_status'))
  assert.ok(!list.tools.includes('here_only'))
  const call = await tagged.call('luma_status', {})
  assert.equal(call.problem, null)
  assert.equal(call.state, 'done')
  assert.deepEqual(
    labelled(wire).map(message => [message.type, message.label, message.inside]),
    [
      ['hello', 'claude', false],
      ['list', 'claude', false],
      ['call', 'claude', false]
    ]
  )
  // Nothing of the carried name was stamped on this machine.
  assert.deepEqual(here.stamped, [])

  const sentBefore = wire.length
  const plain = open()
  assert.equal((await plain.hello({label: 'claude', served: null})).ok, true)
  assert.deepEqual((await plain.list(null)).tools, ['here_only'])
  assert.deepEqual(await plain.call('luma_status', {}), here.result)
  assert.equal(wire.length, sentBefore)
  assert.ok(here.stamped.length > 0 && here.stamped.every(label => label === 'claude'))
})

test('the link leads to another Constellation: not_connected and nothing is sent', async () => {
  const far = coordinator()
  far.home.tag = 'ffff0000'
  const {carrier} = carrying(far)
  // The first use asks the home, and the name's tag is not the one it says.
  const first = await carrier.carry(TAG).hello('claude', null, false)
  assert.equal(first.code, 'not_connected')
  // From then on no way is given for that tag, and serve answers not_connected itself.
  assert.equal(carrier.carry(TAG), null)
  assert.deepEqual(labelled(far.wire), [])
  carrier.close()
})

test('with the fence: an old host, a wrong proof, another key at the same epoch, a statement that is gone: coordinator_offline and nothing is sent. Without it the call goes and told is false', async () => {
  const cases = {
    'an old host': far => {
      far.home.epoch = 4
      far.statement.epoch = 4
    },
    'a wrong proof': far => {
      far.statement.prover = 'other'
    },
    'another key at the same epoch': far => {
      far.statement.by = 'other'
      far.statement.prover = 'other'
    },
    'a statement that is gone': far => {
      far.statement = null
    }
  }
  for (const [name, change] of Object.entries(cases)) {
    const far = coordinator({fence: true})
    change(far)
    const {carrier, store} = carrying(far, {kept: keptOf(far)})
    assert.equal((await callOf(carrier)).code, 'coordinator_offline', name)
    assert.equal((await carrier.carry(TAG).hello('claude', null, false)).code, 'coordinator_offline', name)
    assert.deepEqual(labelled(far.wire), [], name)
    assert.equal(await carrier.home(), null, name)
    assert.deepEqual(store.value, keptOf(far), name)
    carrier.close()
  }

  // The host that proves the epoch it holds, and then a higher one under a new key.
  const fenced = coordinator({fence: true})
  const proven = carrying(fenced, {kept: keptOf(fenced)})
  assert.equal((await callOf(proven.carrier)).result.problem, 'not_found')
  assert.equal(Object.hasOwn(await proven.carrier.home(), 'told'), false)
  fenced.home.epoch = 6
  fenced.statement = {epoch: 6, by: 'other', prover: 'other'}
  proven.carrier.changed()
  assert.equal((await callOf(proven.carrier)).result.problem, 'not_found')
  assert.deepEqual(proven.store.value, keptOf(fenced, {epoch: 6, key: fenced.keys.other.publicKey}))
  // Ten minutes later the home is asked again by the clock, and a host that no longer proves itself gets nothing.
  fenced.statement.prover = 'host'
  const left = labelled(fenced.wire).length
  await proven.time.advance(600_000)
  assert.equal((await callOf(proven.carrier)).code, 'coordinator_offline')
  assert.equal(labelled(fenced.wire).length, left)
  proven.carrier.close()

  const open = coordinator()
  const plain = carrying(open)
  assert.equal((await callOf(plain.carrier)).result.problem, 'not_found')
  assert.equal((await plain.carrier.home()).told, false)
  assert.equal(labelled(open.wire).length, 1)
  plain.carrier.close()
})

test('the 21st call of one connection and the 51st of the pairing in a minute leave nothing on the wire', async () => {
  const far = coordinator()
  const {carrier, time} = carrying(far)
  for (let n = 0; n < 20; n++) assert.equal((await callOf(carrier, 'claude')).result.problem, 'not_found')
  assert.equal(labelled(far.wire).length, 20)
  assert.equal((await callOf(carrier, 'claude')).code, 'limit_reached')
  assert.equal(labelled(far.wire).length, 20)

  for (let n = 0; n < 20; n++) await callOf(carrier, 'codex')
  for (let n = 0; n < 10; n++) await callOf(carrier, 'gemini')
  assert.equal(labelled(far.wire).length, 50)
  assert.equal((await callOf(carrier, 'cursor')).code, 'limit_reached')
  assert.equal(labelled(far.wire).length, 50)

  // The window slides: a minute later the calls leave again.
  await time.advance(60_000)
  assert.equal((await callOf(carrier, 'claude')).result.problem, 'not_found')
  assert.equal(labelled(far.wire).length, 51)
  carrier.close()
})

test('no link: coordinator_offline. An unknown op: update_needed. A reply that is lost: the same key gives the stored receipt', async () => {
  const far = coordinator()
  const none = carrying(far, {link: () => null})
  assert.equal((await callOf(none.carrier)).code, 'coordinator_offline')
  assert.equal(none.carrier.open(), false)
  assert.equal(await none.carrier.home(), null)
  assert.deepEqual(far.wire, [])
  none.carrier.close()

  // An older coordinator answers the op as a path that it does not have.
  const old = coordinator()
  old.fail = Object.assign(new Error('not found'), {status: 404})
  const older = carrying(old)
  assert.equal((await older.carrier.carry(TAG).hello('claude', null, false)).code, 'update_needed')
  assert.equal((await callOf(older.carrier)).code, 'update_needed')
  assert.deepEqual(labelled(old.wire), [])
  older.carrier.close()

  const {carrier} = carrying(far)
  far.lose = true
  const lost = await callOf(carrier, 'claude', {key: 'key-1'})
  assert.deepEqual(lost.result, refusal('coordinator_offline', {say: 'cut'}))
  assert.equal(lost.result.next.say, nextSentences.cut)
  assert.equal(lost.result.next.retry, 'same-key')
  // It left once, and the carrier sends nothing again by itself.
  assert.equal(labelled(far.wire).length, 1)
  far.lose = false
  const again = await callOf(carrier, 'claude', {key: 'key-1'})
  assert.equal(again.result.ids.receipt, 'receipt_1')
  assert.equal(far.receipts.size, 1)
  assert.equal(labelled(far.wire).length, 2)
  carrier.close()
})

test('another workspace under a known pairing, and a cut link: coordinator_offline and nothing is sent. With the portal away the kept root still serves, and a wrong proof asks for the root once more. The file of the home has mode 0600 and no label, right or content', async t => {
  const moved = coordinator()
  moved.home.workspace = 'ws_other'
  const known = carrying(moved, {kept: keptOf(moved, {key: null, root: null})})
  assert.equal((await callOf(known.carrier)).code, 'coordinator_offline')
  assert.deepEqual(labelled(moved.wire), [])
  known.carrier.close()

  const far = coordinator({fence: true})
  let asked = 0
  const away = async () => {
    asked++
    throw new Error('portal_offline')
  }
  const dir = tempFolder(t)
  const file = homeFile(dir)
  file.save(keptOf(far))
  const {carrier} = carrying(far, {root: away, file})
  assert.equal((await callOf(carrier, 'claude', {text: 'what the agent wrote'})).result.problem, 'not_found')
  assert.equal(asked, 0)
  assert.equal(carrier.open(), true)

  // The link is cut: nothing leaves, for a call neither.
  far.fail = cut()
  carrier.changed()
  assert.equal((await callOf(carrier)).code, 'coordinator_offline')
  assert.equal((await carrier.carry(TAG).list('claude', null, false)).code, 'coordinator_offline')
  assert.equal(labelled(far.wire).length, 1)

  far.fail = null
  far.statement.prover = 'other'
  assert.equal((await callOf(carrier)).code, 'coordinator_offline')
  assert.equal(asked, 1)
  assert.equal(labelled(far.wire).length, 1)

  // A higher epoch is written to the file of the home.
  far.statement = {epoch: 7, by: 'host', prover: 'host'}
  far.home.epoch = 7
  assert.equal((await callOf(carrier)).result.problem, 'not_found')
  carrier.close()
  const path = join(dir, 'connector-home.json')
  assert.equal(statSync(path).mode & 0o777, 0o600)
  const text = readFileSync(path, 'utf8')
  assert.deepEqual(JSON.parse(text), keptOf(far, {epoch: 7}))
  assert.deepEqual(file.load(), keptOf(far, {epoch: 7}))
  for (const word of ['claude', 'luma_status', 'what the agent wrote', 'receipt']) assert.ok(!text.includes(word), word)
})
