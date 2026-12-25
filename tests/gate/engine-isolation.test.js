// Contract Q, the data rule: who may read an item (hub/engine-isolation.js), over the real access and journal.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registry} from '../../hub/action-registry.js'
import {createAccess} from '../../hub/connections.js'
import {bridgeOf, contractVersion, moves, refusal} from '../../hub/engine-contract.js'
import {sha} from '../../hub/engine-identity.js'
import {createIsolation, restriction, turnReaders} from '../../hub/engine-isolation.js'
import {openJournal} from '../../hub/engine-journal.js'
import * as make from '../support/journal-entries.js'
import {createStore} from '../support/store.js'
import {clock} from '../support/clock.js'

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ACCOUNT = uuid(1),
  OTHER = uuid(2),
  M1 = uuid(10),
  M2 = uuid(11)

const grant = (scope, x) => ({
  scope,
  targets: 'none',
  providers: 'none',
  universes: 'none',
  automations: 'none',
  actions: [],
  ...x
})
const READS = ['notes:read', 'media:read', 'universe:read', 'automation:read', 'owner_chats:read']
const allReads = x => READS.map(scope => grant(scope, {universes: ['uni-1'], automations: [], ...x?.[scope]}))

const item = (id, x) => make.item(id, {account: ACCOUNT, author: {kind: 'owner', id: ACCOUNT, label: 'none'}, ...x})
const chatOf = (kind, x) => ({
  kind,
  id: kind === 'connection' ? 'conn_a' : M1,
  account: ACCOUNT,
  machine: M1,
  grant: 'none',
  origin: 'none',
  ...x
})
const theirChat = id => chatOf('connection', {id, origin: {connection: id, grant: 1}})
const byConnection = id => ({kind: 'connection', id, label: 'none'})
const askedBy = id => ({requester: theirChat(id)})

async function world(scopes = allReads()) {
  const time = clock({at: 1000})
  const journal = openJournal({store: createStore({clock: time}), clock: time, moves, versions: [contractVersion]})
  const access = createAccess({clock: time, registry, authority: {revocations: () => []}, bridge: {}})
  const isolation = createIsolation({access})
  const connect = scopes =>
    journal.transact(() => ({
      entries: [
        make.head(
          {type: 'connection', record: make.connection({account: ACCOUNT, device: M1, scopes})},
          {requester: make.ownerRef, run: null, operation: null}
        )
      ]
    }))
  await connect(scopes)
  const universe = (id, x) =>
    journal.transact(() => ({
      changes: [{table: 'universes', id, value: item(id, {kind: 'universe', body: {}, ...x})}]
    }))
  await universe('uni-1')
  const from = (channel, x) =>
    access.stamp(journal.view, {
      via: channel,
      account: {id: ACCOUNT, standing: 'owner'},
      constellation: 'c-1',
      workspace: 'ws-1',
      machine: M1,
      label: 'mine',
      handle: 'web_1',
      ...x
    }).requester
  const who = {connection: from('local'), app: from('app'), portal: from('portal')}
  who.run = bridgeOf(who.app, 'run_1', 'synthetic')
  const read = (requester, value, {readers = [], scope} = {}) =>
    isolation.mayRead(journal.view, requester, value, readers, scope)
  return {...who, read, universe, connect, isolation, view: journal.view}
}

test('a foreign, a withheld, a restricted and a missing item give one and the same answer', async () => {
  const w = await world()
  const answers = [
    item('n1', {account: OTHER}),
    item('n2', {withheld: true}),
    item('n3', {restrictedTo: [M1]}),
    null
  ].map(value => w.read(w.connection, value))
  assert.deepEqual(answers, Array(4).fill('not_found'))
  assert.equal(w.read(w.connection, item('n4')), true)
  assert.equal(refusal(answers[0]).problem, 'not_found')
})

test("an item of another account is hidden from the owner's app too", async () => {
  const w = await world()
  assert.equal(w.read(w.app, item('n1', {account: OTHER})), 'not_found')
  assert.equal(w.read(w.app, item('n1')), true)
})

test('a locked or deleted item is hidden, and so is every entry of such a Universe', async () => {
  const w = await world()
  for (const status of ['locked', 'deleted']) {
    assert.equal(w.read(w.app, item('n1', {status})), 'not_found', status)
    await w.universe('uni-1', {status})
    assert.equal(w.read(w.app, item('e1', {kind: 'universe-entry', universe: 'uni-1'})), 'not_found', status)
  }
})

test('an item withheld from agents is hidden from a connection and readable for the owner', async () => {
  const w = await world()
  const value = item('n1', {withheld: true})
  assert.equal(w.read(w.connection, value), 'not_found')
  assert.equal(w.read(w.app, value), true)
  assert.equal(w.read(w.portal, value), 'not_found')
})

test('a withheld chat and its files are hidden in the portal and readable in the app', async () => {
  const w = await world()
  for (const kind of ['chat', 'file']) {
    const value = item('c1', {kind, withheld: true})
    assert.equal(w.read(w.portal, value), 'not_found', kind)
    assert.equal(w.read(w.app, value), true, kind)
  }
})

test('what is held back on this computer is hidden in the portal, whatever kind it is', async () => {
  const w = await world()
  for (const kind of ['note', 'reference', 'diagram', 'context', 'chat', 'file']) {
    const value = item('x1', {kind, body: {}, withheld: true})
    assert.equal(w.read(w.portal, value), 'not_found', kind)
    assert.equal(w.read(w.app, value), true, kind)
  }
})

test("a connection's draft is read by that connection and by the owner's app and portal alone", async () => {
  const w = await world()
  const draft = item('draft_1', {kind: 'draft', draftOf: 'conn_a', body: {note: 'note-1'}})
  for (const who of [w.connection, w.app, w.portal]) assert.equal(w.read(who, draft), true, who.kind)
  const theirs = {...draft, draftOf: 'conn_b'}
  assert.equal(w.read(w.connection, theirs), 'not_found')
  const device = {...w.app, kind: 'device'}
  const schedule = {...w.app, kind: 'schedule', id: 'sched_1'}
  for (const who of [device, schedule, w.run]) assert.equal(w.read(who, draft), 'not_found', who.kind)
})

test('what a member wrote is hidden from a connection', async () => {
  const w = await world()
  const value = item('n1', {author: {kind: 'member', id: OTHER, label: 'none'}})
  assert.equal(w.read(w.connection, value), 'not_found')
  assert.equal(w.read(w.app, value), true)
})

test('a chat of a paired device or of a web link is hidden from a connection', async () => {
  const w = await world()
  for (const kind of ['device', 'web']) {
    const value = item('c1', {kind: 'chat', ownerOfChat: chatOf(kind)})
    assert.equal(w.read(w.connection, value), 'not_found', kind)
    assert.equal(w.read(w.app, value), true, kind)
  }
  assert.equal(w.read(w.connection, item('c2', {kind: 'chat'})), true)
})

test('a chat or a file that belongs to another connection is hidden from a connection', async () => {
  const w = await world()
  for (const kind of ['chat', 'file']) {
    assert.equal(w.read(w.connection, item('c1', {kind, ownerOfChat: theirChat('conn_b')})), 'not_found', kind)
    assert.equal(w.read(w.connection, item('c2', {kind, author: byConnection('conn_b')})), 'not_found', kind)
    assert.equal(w.read(w.connection, item('c3', {kind, ownerOfChat: theirChat('conn_a')})), true, kind)
  }
})

test('a saved note that another connection wrote stays readable under the grant', async () => {
  const w = await world()
  const note = item('n1', {author: byConnection('conn_b')})
  assert.equal(w.read(w.connection, note), true)
  await w.connect([])
  assert.equal(w.read(w.connection, note), 'not_found')
})

test('a schedule, workflow or goal that another connection asked for is hidden from a connection', async () => {
  const w = await world()
  for (const kind of ['schedule', 'automation', 'goal']) {
    const value = id => item('a1', {kind, body: askedBy(id)})
    await w.connect(allReads({'automation:read': {automations: [sha(value('conn_b').body)]}}))
    assert.equal(w.read(w.connection, value('conn_b')), 'not_found', kind)
    assert.equal(w.read(w.app, value('conn_b')), true, kind)
  }
})

test('a connection reads its own chat and what it asked for without a reading grant', async () => {
  const w = await world([])
  assert.equal(w.read(w.connection, item('c1', {kind: 'chat', ownerOfChat: theirChat('conn_a')})), true)
  for (const kind of ['schedule', 'automation', 'goal'])
    assert.equal(w.read(w.connection, item('a1', {kind, body: askedBy('conn_a')})), true, kind)
})

test('a connection reads each kind of item only with the reading scope of that kind', async () => {
  const w = await world([])
  const body = {}
  const kinds = [
    ['note', 'notes:read'],
    ['media', 'media:read'],
    ['universe', 'universe:read'],
    ['universe-entry', 'universe:read'],
    ['automation', 'automation:read'],
    ['schedule', 'automation:read'],
    ['goal', 'automation:read'],
    ['chat', 'owner_chats:read'],
    ['file', 'owner_chats:read']
  ]
  for (const [kind, scope] of kinds) {
    const value = item(kind === 'universe' ? 'uni-1' : 'x1', {
      kind,
      body,
      universe: kind === 'universe-entry' ? 'uni-1' : 'none'
    })
    // A grant of automations names its workflows by digest and its schedules and goals by ID.
    const only = held => [grant(held, {targets: ['x1', 'uni-1'], universes: ['uni-1'], automations: [sha(body)]})]
    await w.connect(only(scope))
    assert.equal(w.read(w.connection, value), true, kind)
    for (const other of READS.filter(name => name !== scope)) {
      await w.connect(only(other))
      assert.equal(w.read(w.connection, value), 'not_found', kind + ' under ' + other)
    }
  }
})

test("the right to ask in words opens none of the owner's items to a connection", async () => {
  const w = await world([grant('ask', {universes: ['uni-1'], actions: ['luma.ask']})])
  for (const kind of ['note', 'chat', 'file', 'media', 'schedule']) {
    const value = item('x1', {kind, body: {}})
    assert.equal(w.read(w.connection, value), 'not_found', kind)
    assert.equal(w.read(w.connection, value, {scope: 'ask'}), 'not_found', kind)
  }
})

test('a grant that names single notes reads those notes and no other', async () => {
  const w = await world([grant('notes:read', {targets: ['n1']})])
  assert.equal(w.read(w.connection, item('n1')), true)
  assert.equal(w.read(w.connection, item('n2')), 'not_found')
})

test('a workflow is read by the version that was granted, and a changed one is hidden', async () => {
  const body = {steps: ['first']}
  const w = await world([grant('automation:read', {automations: [sha(body)]})])
  assert.equal(w.read(w.connection, item('a1', {kind: 'automation', body})), true)
  assert.equal(w.read(w.connection, item('a1', {kind: 'automation', body: {steps: ['second']}})), 'not_found')
})

test('a change of a note is judged by the scope for drafts and not by the scope for reading', async () => {
  const w = await world([grant('notes:read')])
  const note = item('n1')
  assert.equal(w.read(w.connection, note, {scope: 'notes:draft'}), 'not_found')
  await w.connect([grant('notes:draft')])
  assert.equal(w.read(w.connection, note, {scope: 'notes:draft'}), true)
  assert.equal(w.read(w.connection, note), 'not_found')
})

test('a restricted item is hidden from every connection', async () => {
  const w = await world()
  const value = item('n1', {restrictedTo: [M1]})
  for (const readers of [[], [M1]]) assert.equal(w.read(w.connection, value, {readers}), 'not_found')
  assert.equal(w.read(bridgeOf(w.connection, 'run_2', 'synthetic'), value, {readers: [M1]}), 'not_found')
})

test("a restricted item is read in an owner's run only where every reading machine is named", async () => {
  const w = await world()
  const value = item('n1', {restrictedTo: [M1]})
  assert.equal(w.read(w.run, value, {readers: [M1]}), true)
  for (const readers of [[M2], [M1, M2]]) assert.equal(w.read(w.run, value, {readers}), 'not_found')
})

test("a restricted item with named machines is readable on the owner's own screen, where no other machine reads it", async () => {
  const w = await world()
  assert.equal(w.read(w.app, item('n1', {restrictedTo: [M2]}), {readers: []}), true)
})

test('an item whose restriction names no machine is read by nobody, whatever reads it', async () => {
  const w = await world()
  const value = item('n1', {restrictedTo: []})
  for (const who of [w.app, w.portal, w.run, w.connection])
    for (const readers of [[], [M1]]) assert.equal(w.read(who, value, {readers}), 'not_found', who.kind)
})

test('an entry is hidden where its Universe is withheld or restricted, whatever its own fields say', async () => {
  const w = await world()
  const entry = item('e1', {kind: 'universe-entry', universe: 'uni-1'})
  assert.equal(w.read(w.connection, entry), true)
  await w.universe('uni-1', {withheld: true})
  assert.equal(w.read(w.connection, entry), 'not_found')
  await w.universe('uni-1', {restrictedTo: [M2]})
  assert.equal(w.read(w.connection, entry), 'not_found')
  assert.equal(w.read(w.run, entry, {readers: [M1]}), 'not_found')
  assert.equal(w.read(w.run, entry, {readers: [M2]}), true)
})

test('an entry of a Universe that the grant does not name is hidden from a connection', async () => {
  const w = await world()
  await w.universe('uni-2')
  const entry = universe => item('e1', {kind: 'universe-entry', universe})
  assert.equal(w.read(w.connection, entry('uni-1')), true)
  assert.equal(w.read(w.connection, entry('uni-2')), 'not_found')
})

test('restrictions that meet leave the machines that all of them name, and none where they share none', () => {
  const only = (...list) => ({restrictedTo: list})
  assert.equal(restriction([{restrictedTo: 'none'}, {}]), 'none')
  assert.deepEqual(restriction([only(M1, M2), {restrictedTo: 'none'}, only(M2)]), [M2])
  assert.deepEqual(restriction([only(M1), only(M2)]), [])
})

test('turnReaders over its table: each machine once, null left out', () => {
  const table = [
    [{host: M1, target: M2, coordinator: M1}, [M1, M2]],
    [{host: M2, target: M2, coordinator: M1}, [M2]],
    [{host: M2, target: null, coordinator: M1}, [M2, M1]],
    [{host: M1, target: null, coordinator: M1}, [M1]],
    [{host: M1, target: null, coordinator: null}, [M1]],
    [{host: null, target: M2, coordinator: M1}, [M2]],
    [{host: null, target: null, coordinator: null}, []]
  ]
  for (const [asked, readers] of table) assert.deepEqual(turnReaders(asked), readers)
})

test('a Universe’s computers hide its own items, but no old note of the first one and nothing from a program', async () => {
  const w = await world()
  const first = {kind: 'universe', body: {origin: 'local', first: true}}
  await w.universe('home', {...first, status: 'locked'})
  assert.equal(w.read(w.app, item('n1')), true, 'a locked Universe does not close notes')
  assert.equal(w.read(w.app, item('e1', {kind: 'universe-entry', universe: 'home'})), 'not_found')
  await w.universe('home', {...first, restrictedTo: [M1]})
  await w.universe('uni-2', {kind: 'universe', body: {origin: 'local'}, restrictedTo: [M1]})
  const second = item('n3', {universe: 'uni-2'})
  assert.equal(w.read(w.app, item('n1'), {readers: [M2]}), true, 'an old note stays')
  assert.equal(w.read(w.connection, item('n1')), true)
  assert.equal(w.read(w.app, second, {readers: [M2]}), 'not_found', 'a left-out computer gets no note of it')
  assert.equal(w.read(w.app, second, {readers: [M1]}), true)
  assert.equal(w.read(w.connection, second), true, 'the grant still reads it')
  const member = {...w.app, account: {id: OTHER, standing: 'member'}}
  const theirs = item('n2', {account: OTHER, author: {kind: 'member', id: OTHER, label: 'none'}})
  assert.equal(w.read(member, theirs, {readers: [M2]}), true, "a member's row is judged as before")
})
