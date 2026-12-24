// Contract 5.24, the coordinator's end: hub/connector-paired.js over a real host in a temporary folder. The sender is
// plain data, as the caller makes it from an authenticated pairing, and no listener or relay is opened.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createCarried, homeTag} from '../../hub/connector-carried.js'
import {createPaired} from '../../hub/connector-paired.js'
import * as shipped from '../../hub/connector-tools.js'
import {openEngine} from '../../hub/cutover.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {clock as scripted, random} from '../support/clock.js'
import {account, connectionRecord, workspace} from '../support/gate.js'
import {tempFolder} from '../support/temp.js'

const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const deviceA = uuid(101),
  deviceB = uuid(102)
const sender = (id, over) => ({
  id,
  native: true,
  deviceClass: 'desktop',
  standing: 'owner',
  shares: 0,
  accountId: account,
  ...over
})
const NO = id => JSON.stringify({v: 1, re: id, code: 'not_connected'})

async function world(t, {fence = false} = {}) {
  const time = scripted({at: 1_800_000_000_000})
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
    list: () => [machineOf(deviceA)],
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

  // A connection as the owner's two confirmations leave it, with the Connections setting on.
  let made = 0
  async function connect(label, device) {
    const id = 'conn_' + ++made
    const record = connectionRecord({
      id,
      constellation,
      label,
      reportedName: label,
      door: device ? 'paired' : 'local',
      device: device ?? 'none',
      registryRevision: host.parts.registry.revision
    })
    const answer = await host.change({
      requester: owner,
      change: {op: 'make', id, record, by: null, confirmed: {passport: true, owner: true}},
      setting: true
    })
    assert.equal(answer.ok, true, answer.code)
    return id
  }

  // The watch of Contract 5.6 is the caller's: here it lets through, or holds until the test lets go.
  const watch = {gate: null, calls: 0}
  const taken = []
  const queue = createCarried()
  const held = new Map()
  const paired = createPaired({
    host: {
      ...host,
      // A tool that a test holds stays open until the test lets it go.
      toolCall: async call => {
        if (held.has(call.tool)) await held.get(call.tool)
        return host.toolCall(call)
      }
    },
    constellation,
    home: from => ({tag: homeTag(constellation), workspace, open: from.id === deviceA, epoch: host.epoch()}),
    prove: nonce => (fence ? {proof: 'proof of ' + nonce, statement: 'statement'} : null),
    watch: () => {
      watch.calls++
      return watch.gate ?? Promise.resolve()
    },
    carried: {
      ...queue,
      take(call) {
        taken.push(call)
        return queue.take(call)
      }
    },
    clock: time
  })

  let sent = 0
  const send = (from, type, more = {}, bytes = 200) => {
    const id = uuid(++sent)
    const message = {
      v: 1,
      id,
      type,
      ...(type === 'home' ? {} : {label: 'claude', served: null, inside: false}),
      ...more
    }
    return paired.receive({sender: from, route: 'direct', message, bytes, signal: new AbortController().signal})
  }
  const localChannel = label => ({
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
    peer: null,
    insideRun: false,
    proof: null
  })
  return {time, host, constellation, connect, paired, send, watch, taken, queue, held, localChannel}
}

test('with the real engine: a hello, a list and a call of a paired label, and the same label on the coordinator and on two machines as three connections', async t => {
  const w = await world(t)
  const here = await w.connect('claude', null),
    onA = await w.connect('claude', deviceA),
    onB = await w.connect('claude', deviceB)
  assert.equal(new Set([here, onA, onB]).size, 3)

  const hello = await w.send(sender(deviceA), 'hello', {served: 'sha256:a'})
  assert.deepEqual(Object.keys(hello), ['v', 're', 'ok', 'revision', 'tools'])
  assert.equal(hello.ok, true)
  assert.equal(hello.revision, shipped.revision)
  assert.ok(hello.tools.includes('luma_status'))
  const list = await w.send(sender(deviceA), 'list')
  assert.deepEqual(list.tools, hello.tools)
  const call = await w.send(sender(deviceA), 'call', {tool: 'luma_status', input: {}})
  assert.deepEqual(Object.keys(call), ['v', 're', 'result'])
  assert.equal(call.result.problem, null)
  assert.equal(call.result.state, 'done')

  // Each machine reached its own connection, and the coordinator's own one was reached by neither.
  assert.deepEqual([w.paired.seen(onA), w.paired.seen(onB), w.paired.seen(here)], [true, false, false])
  assert.equal(w.paired.served(onA), 'sha256:a')
  await w.send(sender(deviceB), 'hello', {served: 'sha256:b'})
  assert.deepEqual([w.paired.seen(onA), w.paired.seen(onB), w.paired.seen(here)], [true, true, false])
  assert.equal(w.paired.served(onB), 'sha256:b')
  assert.equal(w.host.stamp(w.localChannel('claude')).requester.id, here)
  assert.deepEqual(w.paired.waiting(), {read: 0, work: 0, control: 0})
})

test('phone, web pin, a member’s device, a shared one, an unknown label, an ended connection, a machine ID or door in the message: the same answer, equal in every byte, and input is never read (a getter that throws)', async t => {
  const w = await world(t)
  await w.connect('claude', deviceA)
  const gone = await w.connect('gone', deviceA)
  assert.equal((await w.host.end(gone)).ok, true)

  const id = uuid(7)
  // The same message from each, with an input that throws when it is read.
  const ask = (from, more = {}) => {
    const message = {v: 1, id, type: 'call', label: 'claude', served: null, inside: false, tool: 'luma_status', ...more}
    Object.defineProperty(message, 'input', {
      enumerable: true,
      get() {
        throw new Error('The input was read.')
      }
    })
    return w.paired.receive({sender: from, route: 'relay', message, bytes: 200, signal: new AbortController().signal})
  }
  const cases = {
    phone: ask(sender(deviceA, {deviceClass: 'phone'})),
    'web pin': ask(sender(deviceA, {native: false, deviceClass: 'web'})),
    'a browser that says desktop': ask(sender(deviceA, {native: false})),
    'a member’s device': ask(sender(deviceA, {standing: 'member'})),
    'a shared one': ask(sender(deviceA, {shares: 1})),
    'an unknown label': ask(sender(deviceA), {label: 'nobody'}),
    'a label of another machine': ask(sender(deviceB)),
    'an ended connection': ask(sender(deviceA), {label: 'gone'}),
    // A phone that names the machine and the door of a good connection is still the phone.
    'a machine ID and a door in the message': ask(sender(deviceB, {deviceClass: 'phone'}), {
      machine: deviceA,
      door: 'paired'
    })
  }
  for (const [name, answer] of Object.entries(cases)) assert.equal(JSON.stringify(await answer), NO(id), name)
  // The good sender is answered under the same ID, so the no above was not one of the message.
  const good = await w.paired.receive({
    sender: sender(deviceA),
    route: 'relay',
    message: {v: 1, id, type: 'call', label: 'claude', served: null, inside: false, tool: 'luma_status', input: {}},
    bytes: 200,
    signal: new AbortController().signal
  })
  assert.equal(good.result.state, 'done')
  // The row that the stamp writes for a label with no connection is not awaited: it lands before the host closes.
  await w.time.advance(0)
})

test('inside true and null: not_connected on this door', async t => {
  const w = await world(t)
  const onA = await w.connect('claude', deviceA)
  for (const inside of [true, null])
    for (const [type, more] of [
      ['hello', {}],
      ['list', {}],
      ['call', {tool: 'luma_status', input: {}}]
    ]) {
      const answer = await w.send(sender(deviceA), type, {inside, ...more})
      assert.deepEqual(answer, {v: 1, re: answer.re, code: 'not_connected'}, type + ' ' + inside)
    }
  assert.equal(w.paired.seen(onA), false)
  assert.equal((await w.send(sender(deviceA), 'hello')).ok, true)
})

test('a device that is removed while its message waits for watch() gets the one no. served and seen answer for the connection after its hello and not before. The sender’s second message after a disconnect is refused although the first was served', async t => {
  const w = await world(t)
  const onA = await w.connect('claude', deviceA),
    onB = await w.connect('claude', deviceB)

  assert.deepEqual([w.paired.served(onA), w.paired.seen(onA)], [null, false])
  // A call before any hello is answered and leaves no trace of a hello.
  assert.equal((await w.send(sender(deviceA), 'call', {tool: 'luma_status', input: {}})).result.state, 'done')
  assert.deepEqual([w.paired.served(onA), w.paired.seen(onA)], [null, false])
  assert.equal((await w.send(sender(deviceA), 'hello', {served: 'sha256:one'})).ok, true)
  assert.deepEqual([w.paired.served(onA), w.paired.seen(onA)], ['sha256:one', true])
  // A list brings the newer digest, and one without a digest leaves the kept one.
  await w.send(sender(deviceA), 'list', {served: 'sha256:two'})
  await w.send(sender(deviceA), 'list')
  assert.equal(w.paired.served(onA), 'sha256:two')

  // The message waits for the watch. The watch finds the device gone and ends its connection, as Contract 5.6 says.
  let release
  w.watch.gate = new Promise(resolve => {
    release = resolve
  })
  const waiting = w.send(sender(deviceB), 'hello', {served: 'sha256:b'})
  await w.time.advance(0)
  assert.deepEqual(w.paired.waiting(), {read: 1, work: 0, control: 0})
  assert.equal((await w.host.end(onB)).ok, true)
  w.watch.gate = null
  release()
  const answer = await waiting
  assert.equal(JSON.stringify(answer), NO(answer.re))
  assert.deepEqual([w.paired.served(onB), w.paired.seen(onB)], [null, false])
  assert.deepEqual(w.paired.waiting(), {read: 0, work: 0, control: 0})

  // There is no session: the first call was served, the owner disconnects, and the next one is refused.
  const before = w.watch.calls
  assert.equal((await w.send(sender(deviceA), 'call', {tool: 'luma_status', input: {}})).result.state, 'done')
  assert.equal((await w.host.end(onA)).ok, true)
  const second = await w.send(sender(deviceA), 'call', {tool: 'luma_status', input: {}})
  assert.equal(JSON.stringify(second), NO(second.re))
  assert.equal(w.watch.calls, before + 2)
})

test('the size and the class of a call come from the row of its tool, a place is taken before the watch and freed in every case', async t => {
  const w = await world(t)
  await w.connect('claude', deviceA)
  const classes = () => w.taken.splice(0).map(call => [call.class, call.action ?? null, call.pairing, call.connection])

  assert.deepEqual(await w.send(sender(deviceA), 'call', {tool: 'luma_status', input: {}}, 550_001), {
    v: 1,
    re: uuid(1),
    code: 'invalid_input'
  })
  assert.equal((await w.send(sender(deviceA), 'hello', {}, 550_001)).code, 'invalid_input')
  assert.ok((await w.send(sender(deviceA), 'call', {tool: 'files_write', input: {}}, 550_000)).result)
  assert.equal((await w.send(sender(deviceA), 'call', {tool: 'files_write', input: {}}, 550_001)).code, 'invalid_input')
  assert.ok((await w.send(sender(deviceA), 'call', {tool: 'notes_draft', input: {}}, 550_000)).result)
  assert.ok((await w.send(sender(deviceA), 'call', {tool: 'notes_read', input: {}}, 550_000)).result)
  assert.ok((await w.send(sender(deviceA), 'call', {tool: 'no_such_tool', input: {}}, 550_000)).result)
  assert.equal(w.watch.calls, 4)
  assert.deepEqual(classes(), [
    ['control', 'luma.status', deviceA, 'claude'],
    ['read', null, deviceA, 'claude'],
    ['work', 'files.write', deviceA, 'claude'],
    ['work', 'files.write', deviceA, 'claude'],
    ['work', 'notes.draft.new', deviceA, 'claude'],
    ['read', 'notes.read', deviceA, 'claude'],
    ['work', null, deviceA, 'claude']
  ])
  assert.deepEqual(w.paired.waiting(), {read: 0, work: 0, control: 0})
  // An input that is no object is refused after the stamp, and its place is free again.
  assert.equal((await w.send(sender(deviceA), 'call', {tool: 'luma_status', input: 'text'})).code, 'invalid_input')
  assert.deepEqual(w.paired.waiting(), {read: 0, work: 0, control: 0})
})

test('a read and the owner’s stop are answered while five calls of work of the same machine wait, and a sixth call of work is busy', async t => {
  const w = await world(t)
  await w.connect('claude', deviceA)
  let release
  w.held.set(
    'files_write',
    new Promise(resolve => {
      release = resolve
    })
  )
  const work = []
  for (let n = 0; n < 4; n++) work.push(w.send(sender(deviceA), 'call', {tool: 'files_write', input: {}}))
  await w.time.advance(0)
  assert.deepEqual(w.paired.waiting(), {read: 0, work: 4, control: 0})
  assert.ok((await w.send(sender(deviceA), 'call', {tool: 'notes_read', input: {}})).result)
  assert.equal((await w.send(sender(deviceA), 'list')).ok, true)
  work.push(w.send(sender(deviceA), 'call', {tool: 'files_write', input: {}}))
  await w.time.advance(0)
  assert.equal((await w.send(sender(deviceA), 'call', {tool: 'files_write', input: {}})).code, 'busy')
  assert.equal((await w.send(sender(deviceA), 'call', {tool: 'notes_read', input: {}})).code, 'busy')
  assert.ok((await w.send(sender(deviceA), 'call', {tool: 'luma_stop', input: {}})).result)
  release()
  for (const answer of await Promise.all(work)) assert.ok(answer.result)
  assert.deepEqual(w.paired.waiting(), {read: 0, work: 0, control: 0})
})

test('a message of another form is invalid_input, and home answers the tag, the workspace and the proof of this host', async t => {
  const w = await world(t, {fence: true})
  await w.connect('claude', deviceA)
  for (const more of [
    {v: 2},
    {type: 'cancel_wait'},
    {machine: deviceA},
    {door: 'paired'},
    {label: 7},
    {served: 7},
    {inside: 'no'},
    {id: 'one'},
    {tool: 'luma_status'}
  ])
    assert.equal((await w.send(sender(deviceA), 'hello', more)).code, 'invalid_input', JSON.stringify(more))
  assert.equal((await w.send(sender(deviceA), 'call', {tool: 'luma_status'})).code, 'invalid_input')
  assert.equal((await w.send(sender(deviceA), 'home', {label: 'claude'})).code, 'invalid_input')

  const home = await w.send(sender(deviceA), 'home')
  assert.deepEqual(home, {
    v: 1,
    re: home.re,
    ok: true,
    home: {
      tag: homeTag(w.constellation),
      workspace,
      open: true,
      epoch: w.host.epoch(),
      statement: 'statement',
      proof: 'proof of ' + home.re
    }
  })
  assert.equal((await w.send(sender(deviceB), 'home')).home.open, false)
  const refused = await w.send(sender(deviceA, {shares: 2}), 'home')
  assert.equal(JSON.stringify(refused), NO(refused.re))
  assert.equal(w.taken.length, 0)
})
