// Contract 5.13, LOCAL and THE LIST KEEPS THE NEW CHATS. The adapter of the chats is a double over a list.
import assert from 'node:assert/strict'
import test from 'node:test'
import {createLocal} from '../hub/chat-local.js'
import {CloudTasks} from '../hub/cloud.js'
import {baseId} from '../hub/coordinator.js'
import {localInventory, localWorkStatus, markLocalNote} from '../hub/local-work.js'
import {providerPorts} from '../hub/provider-ports.js'
import {clock} from './support/clock.js'
import {fakeHub, note} from './support/notes-hub.js'
import {tempFolder} from './support/temp.js'

const MACHINE = 'a'.repeat(32)
const held = more => ({chatIds: [], noteIds: [], workflowIds: [], goalIds: [], scheduleIds: [], ...more})
const chatOf = (chatId, ...turns) => ({chatId, turns: turns.map(turn => [turn, 'done'])})
const double = rows => ({
  rows,
  removed: new Set(),
  gone(chat) {
    return this.removed.has(chat)
  },
  localChats() {
    return this.rows
  }
})

// A chat of today's store, which the list must not take while the adapter is there.
const oldRow = {self: baseId, account: 'owner', chatId: 'old-store', turnId: 'turn-old', state: 'complete'}

function world(t, {rows = [], cloud, ...data} = {}) {
  const hub = fakeHub(tempFolder(t), {chatRuns: [oldRow], ...data})
  const chat = double(rows)
  hub.adapters = {chat}
  if (cloud !== undefined) hub.data.cloud = cloud
  return {hub, chat, local: createLocal(hub)}
}

const signedOut = more => ({
  machineId: MACHINE,
  expires: 4_070_908_800_000,
  signedOut: true,
  localWork: held(),
  ...more
})
const listed = hub => hub.data.cloud.localWork.chatIds

test('over a double of the adapter: signed out, one new chat and one older one that goes on are added. Then a note is marked, the owner signs in, presses Keep, signs out and in again: both stay in the list after each step. The same for a first registration. Share empties it', async t => {
  const {hub, local} = world(t, {
    rows: [chatOf('new', 't1'), chatOf('older', 't2', 't3')],
    cloud: signedOut({key: 'k'.repeat(43)}),
    notes: [note('n1', 'a')]
  })
  hub.startClipboard = () => {}
  const cloud = new CloudTasks(hub, {}, async ({op}) =>
    op === 'register'
      ? {key: 'k'.repeat(43), expires: 4_070_908_800_000}
      : {id: MACHINE, expires: hub.data.cloud.expires}
  )
  const both = () => assert.deepEqual(listed(hub), ['new', 'older'])
  const signIn = async () => {
    const entry = {old: hub.data.cloud, pool: cloud.ownerPool(), verifier: 'v', expires: 4_070_908_800_000}
    cloud.signIn = entry
    await cloud.finishSignIn(entry)
    assert.ok(!cloud.signInError)
    assert.equal(cloud.signedIn, true)
  }
  const press = async action => {
    const {revision} = localWorkStatus(hub, cloud.ownerPool())
    await cloud.setup({op: 'localWork', action, revision, machineId: MACHINE})
  }

  local.add('new')
  local.add('older')
  both()
  markLocalNote(hub, baseId, 'n1')
  both()
  await signIn()
  both()
  await press('keep')
  both()
  await cloud.setup({op: 'signOut', machineId: MACHINE})
  both()
  await signIn()
  both()

  delete hub.data.cloud
  await cloud.setup({ticket: 't'.repeat(43)})
  both()

  hub.data.cloud.machineId = MACHINE
  await press('share')
  assert.deepEqual(listed(hub), [])
})

test('localWorkStatus counts them, and its revision moves with a new turn. localChats null (a fault): the list stays as it is', t => {
  const {hub, chat} = world(t, {
    rows: [chatOf('new', 't1'), chatOf('older', 't2')],
    cloud: signedOut({localWork: held({chatIds: ['new', 'older']})})
  })
  const first = localWorkStatus(hub, 'pool')
  assert.equal(first.chats, 2)

  chat.rows = [chatOf('new', 't1'), chatOf('older', 't2', 't4')]
  const second = localWorkStatus(hub, 'pool')
  assert.notEqual(second.revision, first.revision)

  chat.rows = null
  assert.equal(localWorkStatus(hub, 'pool').chats, 2)
  assert.deepEqual(localInventory(hub, hub.data.cloud.localWork).chatIds, ['new', 'older'])
  markLocalNote(hub, baseId, 'n1')
  assert.deepEqual(listed(hub), ['new', 'older'])
})

test('hub.adapters with chat null: the list stays as it is, as with localChats null, and no chat of the old store is put into it', t => {
  const {hub} = world(t, {cloud: signedOut({localWork: held({chatIds: ['new']})})})
  hub.adapters = {chat: null}

  assert.deepEqual(localInventory(hub, hub.data.cloud.localWork).chatIds, ['new'])
  assert.equal(localWorkStatus(hub, 'pool').chats, 1)
  markLocalNote(hub, baseId, 'n1')
  assert.deepEqual(listed(hub), ['new'])
})

test('a first list is made from the chats of the adapter, and none of the old store', t => {
  const {hub} = world(t, {rows: [chatOf('new', 't1')]})
  assert.deepEqual(localInventory(hub).chatIds, ['new'])
})

test('add puts a chat into the list with reviewed false and saves, and has answers from that list', t => {
  const {hub, local} = world(t, {cloud: signedOut({localWork: held({reviewed: true})})})
  assert.equal(local.signedOut(), true)
  assert.equal(local.has('new'), false)

  local.add('new')
  assert.equal(local.has('new'), true)
  assert.equal(hub.data.cloud.localWork.reviewed, false)
  assert.equal(hub.saves, 1)
})

test('add puts nothing into the list while the owner is signed in, and has is false without a registration', t => {
  const {hub, local} = world(t, {cloud: {machineId: MACHINE, expires: 4_070_908_800_000, localWork: held()}})
  assert.equal(local.signedOut(), false)
  local.add('new')
  assert.deepEqual(listed(hub), [])

  delete hub.data.cloud
  assert.equal(local.signedOut(), false)
  local.add('new')
  assert.equal(local.has('new'), false)
})

test('away: true for the portal and for a phone with cloudPin, false for the app and for a phone paired in the same network', t => {
  const {local} = world(t, {devices: [{id: 'relay', cloudPin: 'pin'}, {id: 'near'}]})
  assert.equal(local.away({kind: 'web', id: 'link'}), true)
  assert.equal(local.away({kind: 'device', id: 'relay'}), true)
  assert.equal(local.away({kind: 'coordinator', id: MACHINE}), false)
  assert.equal(local.away({kind: 'device', id: 'near'}), false)
})

test('away is true for a device that has no entry any more', t => {
  const {local} = world(t, {devices: []})
  assert.equal(local.away({kind: 'device', id: 'gone'}), true)
})

test('providerPorts takes names and goes on without it', async () => {
  const usage = {
    requester: {kind: 'coordinator', id: 'machine-1', account: 'owner-id', machine: 'machine-1'},
    run: 'run_1',
    call: 'call_1',
    kind: 'turn',
    input: 1,
    output: 1,
    price: 'unpriced'
  }
  const view = {
    text: () => ({text: '{}'}),
    row: () => null,
    activity: () => [{seq: 1, kind: 'usage', at: 0, row: usage}],
    activitySeq: () => 1,
    run: () => ({chat: 'chat_1', operation: 'op_1'}),
    operation: () => ({admission: {standing: 'owner'}}),
    call: () => ({route: {host: 'machine-1', provider: 'openai', model: 'm-1', type: 'api'}, at: 0})
  }
  const titles = async options => {
    const ports = providerPorts({clock: clock({at: 0}), ...options})
    const found = await ports.doors['providers.sessions'].run({
      view,
      requester: {kind: 'coordinator', account: {id: 'owner-id', standing: 'owner'}},
      input: {cursor: null, query: null, machine: null, provider: null}
    })
    return found.items.map(item => item.title)
  }
  assert.deepEqual(await titles({names: {chat: id => 'Title of ' + id}}), ['Title of chat_1'])
  assert.deepEqual(await titles({}), [null])
})

// A hub with the calls that reach the relay, which answers as a sign-in and a registration that succeed.
function relay(t, data) {
  const made = world(t, data)
  // The fake hub is registered by itself. Without a registration of the test there is none, and so no list.
  if (!data?.cloud) delete made.hub.data.cloud
  made.hub.startClipboard = () => {}
  made.hub.hostPlatform = 'macos'
  const sent = []
  const cloud = new CloudTasks(made.hub, {}, async ({op}) => {
    sent.push(op)
    if (op === 'register') return {key: 'k'.repeat(43), expires: 4_070_908_800_000}
    if (op === 'verifyDevice') return {ok: true}
    return {id: MACHINE, expires: 4_070_908_800_000}
  })
  const signIn = async () => {
    // The wait for the answer of the relay is called by hand, so that the test can await it.
    const finish = cloud.finishSignIn
    cloud.finishSignIn = async () => {}
    await cloud.startSignIn()
    cloud.finishSignIn = finish
    await cloud.finishSignIn(cloud.signIn)
    assert.ok(!cloud.signInError)
  }
  return {...made, cloud, sent, signIn}
}

test('a chat that was added and is not in localChats stays in the list after a mark of a note, a sign-in, Keep, and out and in again, and one for which gone is true leaves it', async t => {
  const {hub, chat, local, cloud, signIn} = relay(t, {
    rows: [chatOf('older', 't1')],
    cloud: signedOut({key: 'k'.repeat(43)}),
    notes: [note('n1', 'a'), note('n2', 'b')]
  })
  const both = () => assert.deepEqual(listed(hub), ['older', 'new'])
  const press = async action => {
    const {revision} = localWorkStatus(hub, cloud.ownerPool())
    await cloud.setup({op: 'localWork', action, revision, machineId: MACHINE})
  }

  local.add('older')
  local.add('new')
  both()
  markLocalNote(hub, baseId, 'n1')
  both()
  await signIn()
  both()
  await press('keep')
  both()
  await cloud.setup({op: 'signOut', machineId: MACHINE})
  both()
  await signIn()
  both()

  await cloud.setup({op: 'signOut', machineId: MACHINE})
  chat.removed.add('new')
  markLocalNote(hub, baseId, 'n2')
  assert.deepEqual(listed(hub), ['older'])
})

test('without a list of before, localInventory throws 503 with the adapter null and with localChats null: startSignIn and setup with a ticket reject, nothing was sent and cloud is unchanged', async t => {
  for (const fault of [null, double(null)]) {
    const {hub, cloud, sent} = relay(t)
    hub.adapters = {chat: fault}

    assert.throws(() => localInventory(hub), {status: 503})
    await assert.rejects(cloud.startSignIn(), {status: 503})
    await assert.rejects(cloud.setup({ticket: 't'.repeat(43)}), {status: 503})
    assert.deepEqual(sent, [])
    assert.equal(hub.data.cloud, undefined)
    assert.equal(cloud.signIn ?? null, null)
    assert.ok(!cloud.enabling)
  }
})

test('with a list of before, a sign-in goes through a fault of the chats and the list is the same', async t => {
  for (const fault of [null, double(null)]) {
    const {hub, cloud, signIn} = relay(t, {
      cloud: signedOut({key: 'k'.repeat(43), localWork: held({chatIds: ['new']})})
    })
    hub.adapters = {chat: fault}

    await signIn()
    assert.equal(cloud.signedIn, true)
    assert.deepEqual(listed(hub), ['new'])
  }
})
