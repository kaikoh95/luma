import assert from 'node:assert/strict'
import {join} from 'node:path'
import {test} from 'node:test'
import {createAccess} from '../../hub/connections.js'
import {createRegistry, toolRows} from '../../hub/action-registry.js'
import {createAuthority} from '../../hub/engine-authority.js'
import {openTombstones} from '../../hub/engine-tombstones.js'
import {clock} from '../support/clock.js'
import {connection} from '../support/journal-entries.js'
import {tempFolder} from '../support/temp.js'

const START = 1_800_000_000_000
const row = (id, to, x) => ({id: 'row_' + id + '_' + to, connection: id, to, reason: 'owner', at: START, ...x})
const ended = id => ({id: 'tombstone.' + id, connection: id, to: 'ended', reason: 'owner', at: null})

// The record outside both hosts, as one script: what read answers, and what end and applied were asked.
function scriptedPortal(state = {}) {
  const portal = {
    state: {epoch: 1, tombstones: [], pending: [], ...state},
    offline: false,
    ends: [],
    applications: [],
    answer: {ok: true},
    async read() {
      if (portal.offline) throw new Error('portal_offline')
      return structuredClone(portal.state)
    },
    async end({connection: id}) {
      portal.ends.push(id)
      return {ok: true}
    },
    async applied(asked) {
      portal.applications.push(asked)
      if (portal.answer instanceof Error) throw portal.answer
      return portal.answer
    }
  }
  return portal
}

const plainRecord = x => ({
  epoch: 1,
  phase: 'active',
  pending: [],
  portalRead: null,
  updates: 0,
  update(change) {
    Object.assign(this, change)
    this.updates++
  },
  ...x
})

function setup(t, {portal = scriptedPortal(), record = plainRecord(), now = clock({at: START}), file} = {}) {
  const tombstones = openTombstones({file: file ?? join(tempFolder(t), 'tombstones')})
  t.after(() => tombstones.close())
  const authority = createAuthority({portal, record, tombstones, workspace: 'ws-1', clock: now})
  return {portal, record, tombstones, authority, now}
}

const view = ({settings = [], known = []} = {}) => ({
  setting: name => (settings.includes(name) ? {at: START, seq: 1} : null),
  connection: id => (known.includes(id) ? {id} : null)
})

test('a host without a portal refreshes without an error and counts its record as read', async t => {
  const {authority} = setup(t, {portal: null})
  assert.equal(authority.known(), true)
  assert.deepEqual(await authority.refresh(), {ok: true})
  assert.equal(authority.known(), true)
})

test('a host with a portal counts its record as read only after the portal has answered once', async t => {
  const {authority, portal} = setup(t)
  assert.equal(authority.known(), false)
  portal.offline = true
  await authority.refresh()
  assert.equal(authority.known(), false)
  portal.offline = false
  await authority.refresh()
  assert.equal(authority.known(), true)
})

test('a disconnect at the portal ends the connection at the next refresh', async t => {
  const {authority, portal} = setup(t)
  await authority.refresh()
  assert.deepEqual(authority.revocations(), [])
  portal.state.tombstones = ['conn_a']
  portal.state.pending = [row('conn_a', 'ended')]
  assert.deepEqual(authority.revocations(), [])
  await authority.refresh()
  assert.deepEqual(authority.revocations(), [ended('conn_a'), row('conn_a', 'ended')])
})

test('while the portal cannot be reached, every known end and pause goes on counting', async t => {
  const {authority, portal, record} = setup(t)
  portal.state.tombstones = ['conn_a']
  portal.state.pending = [row('conn_b', 'paused')]
  await authority.refresh()
  const before = authority.revocations()
  portal.offline = true
  assert.deepEqual(await authority.refresh(), {ok: false, code: 'portal_offline'})
  assert.deepEqual(authority.revocations(), before)
  assert.deepEqual(before, [ended('conn_a'), row('conn_b', 'paused')])
  assert.deepEqual(record.pending, [row('conn_b', 'paused')])
  assert.equal(authority.known(), true)
})

test('each connection that was ended for good is given out as an end by the owner, before what is pending', async t => {
  const {authority, portal} = setup(t)
  portal.state.tombstones = ['conn_a', 'conn_b']
  portal.state.pending = [row('conn_c', 'suspended', {reason: 'sign-out'})]
  await authority.refresh()
  assert.deepEqual(authority.revocations(), [
    ended('conn_a'),
    ended('conn_b'),
    row('conn_c', 'suspended', {reason: 'sign-out'})
  ])
})

test('an end is in its own file before it is recorded as pending, so a crash between them still ends it', async t => {
  const file = join(tempFolder(t), 'tombstones')
  const portal = scriptedPortal({pending: [row('conn_a', 'ended')]})
  const record = plainRecord()
  record.update = () => {
    throw new Error('crash')
  }
  const first = setup(t, {portal, record, file})
  await assert.rejects(first.authority.refresh(), /crash/)
  first.tombstones.close()
  assert.deepEqual(record.pending, [])
  const next = setup(t, {portal: null, record: plainRecord(), file})
  assert.deepEqual(next.authority.revocations(), [ended('conn_a')])
})

test('an end for good ends an active, a paused and a restored connection, and a second read adds nothing', async t => {
  const {authority, portal} = setup(t)
  const held = kind => [{kind, by: kind === 'pause' ? 'owner' : 'backup', at: START}]
  const connections = new Map(
    [
      connection({id: 'conn_a'}),
      connection({id: 'conn_b', holds: held('pause')}),
      connection({id: 'conn_c', holds: held('restore')})
    ].map(record => [record.id, record])
  )
  const settings = new Map()
  const journal = {
    connection: id => connections.get(id) ?? null,
    connections: () => [...connections.values()],
    setting: name => settings.get(name) ?? null,
    activity: () => []
  }
  const access = createAccess({
    clock: clock({at: START}),
    registry: createRegistry(toolRows),
    authority,
    bridge: null
  })
  const apply = () => {
    const applied = access.applying(journal)
    for (const entry of applied.entries)
      if (entry.type === 'connection') connections.set(entry.record.id, entry.record)
      else settings.set(entry.name, entry.value)
    return applied
  }
  assert.deepEqual(
    ['conn_a', 'conn_b', 'conn_c'].map(id => access.stateOf(journal, id).state),
    ['active', 'paused', 'restored']
  )
  portal.state.tombstones = ['conn_a', 'conn_b', 'conn_c']
  await authority.refresh()
  assert.deepEqual(apply().changed, ['conn_a', 'conn_b', 'conn_c'])
  for (const id of ['conn_a', 'conn_b', 'conn_c']) assert.equal(connections.get(id).base, 'ended')
  await authority.refresh()
  assert.deepEqual(apply(), {entries: [], changed: []})
})

test('an end that the portal does not name is sent at every refresh until the portal names it', async t => {
  const {authority, portal, tombstones} = setup(t)
  tombstones.add(['conn_a'])
  await authority.refresh()
  await authority.refresh()
  assert.deepEqual(portal.ends, ['conn_a', 'conn_a'])
  portal.state.tombstones = ['conn_a']
  await authority.refresh()
  await authority.refresh()
  assert.deepEqual(portal.ends, ['conn_a', 'conn_a'])
})

test('a higher epoch at the portal retires this host, and nothing else is changed or sent', async t => {
  const {authority, portal, record, tombstones} = setup(t)
  tombstones.add(['conn_a'])
  portal.state = {epoch: 2, tombstones: ['conn_b'], pending: [row('conn_c', 'paused')]}
  assert.deepEqual(await authority.refresh(), {ok: false, code: 'coordinator_offline'})
  assert.equal(record.phase, 'retired')
  assert.deepEqual([record.epoch, record.pending, record.portalRead], [1, [], null])
  assert.deepEqual(tombstones.list(), ['conn_a'])
  assert.deepEqual(portal.ends, [])
  assert.deepEqual(portal.applications, [])
})

test('a refresh records by the given clock when the portal last answered', async t => {
  const {authority, record, now} = setup(t)
  await authority.refresh()
  assert.equal(record.portalRead, START)
  await now.advance(60_000)
  await authority.refresh()
  assert.equal(record.portalRead, START + 60_000)
})

test('a pending revocation is confirmed only once this host has recorded it', async t => {
  const {authority, portal, record} = setup(t)
  portal.state.pending = [row('conn_a', 'paused'), row('conn_b', 'suspended')]
  await authority.refresh()
  await authority.confirm(view({known: ['conn_a', 'conn_b']}))
  assert.deepEqual(portal.applications, [])
  await authority.confirm(view({known: ['conn_a', 'conn_b'], settings: ['revocation.row_conn_a_paused']}))
  assert.deepEqual(portal.applications, [{workspace: 'ws-1', ids: ['row_conn_a_paused'], epoch: 1}])
  assert.deepEqual(record.pending, [row('conn_b', 'suspended')])
})

test('a pending revocation of a connection that this host does not know is confirmed and dropped', async t => {
  const {authority, portal, record} = setup(t)
  portal.state.pending = [row('conn_gone', 'ended')]
  await authority.refresh()
  await authority.confirm(view())
  assert.deepEqual(portal.applications, [{workspace: 'ws-1', ids: ['row_conn_gone_ended'], epoch: 1}])
  assert.deepEqual(record.pending, [])
})

test('a confirmation that fails is sent again the next time', async t => {
  const {authority, portal, record} = setup(t)
  portal.state.pending = [row('conn_a', 'paused')]
  await authority.refresh()
  portal.answer = new Error('portal_offline')
  await authority.confirm(view())
  assert.deepEqual(record.pending, [row('conn_a', 'paused')])
  assert.equal(record.phase, 'active')
  portal.answer = {ok: true}
  await authority.confirm(view())
  assert.equal(portal.applications.length, 2)
  assert.deepEqual(portal.applications[1], portal.applications[0])
  assert.deepEqual(record.pending, [])
})

test('a retired host confirms nothing and drops nothing', async t => {
  const {authority, portal, record} = setup(t)
  portal.state.pending = [row('conn_a', 'paused')]
  await authority.refresh()
  record.phase = 'retired'
  await authority.confirm(view())
  assert.deepEqual(portal.applications, [])
  assert.deepEqual(record.pending, [row('conn_a', 'paused')])
})

test('a host that hears at a confirmation that it was replaced retires and keeps its rows', async t => {
  const {authority, portal, record} = setup(t)
  portal.state.pending = [row('conn_a', 'paused')]
  await authority.refresh()
  portal.answer = {ok: false, code: 'epoch_moved'}
  await authority.confirm(view())
  assert.equal(record.phase, 'retired')
  assert.deepEqual(record.pending, [row('conn_a', 'paused')])
})

test('applied that answers each code of 5.27 and one that nobody knows: only epoch_moved retires. The rows stand and go out at the next beat', async t => {
  const codes = [
    'record_missing',
    'record_full',
    'invalid_input',
    'transfer_used',
    'transfer_aborted',
    'transfer_unknown',
    'transfer_promoted',
    'a_code_of_tomorrow'
  ]
  const {authority, portal, record, now} = setup(t)
  portal.state.pending = [row('conn_a', 'paused')]
  await authority.refresh()
  for (const code of codes) {
    portal.answer = {ok: false, code}
    await now.advance(1000)
    await authority.confirm(view())
    assert.equal(record.phase, 'active', code)
    assert.deepEqual(record.pending, [row('conn_a', 'paused')], code)
    assert.equal(record.portalRead, now.now(), code)
  }
  assert.equal(portal.applications.length, codes.length)
  for (const sent of portal.applications) assert.deepEqual(sent, portal.applications[0])
  assert.deepEqual(authority.revocations(), [row('conn_a', 'paused')])

  portal.answer = {ok: false, code: 'epoch_moved'}
  await authority.confirm(view())
  assert.equal(record.phase, 'retired')
  assert.deepEqual(record.pending, [row('conn_a', 'paused')])
})

test('a record that is missing, by its code or as epoch 0, keeps the own rows, sends no end and counts as read and as contact', async t => {
  const {authority, portal, record, tombstones, now} = setup(t)
  portal.state.pending = [row('conn_a', 'paused')]
  await authority.refresh()
  tombstones.add(['conn_b'])
  await now.advance(1000)
  portal.state = {ok: false, code: 'record_missing'}
  assert.deepEqual(await authority.refresh(), {ok: true, missing: true})
  assert.deepEqual(record.pending, [row('conn_a', 'paused')])
  assert.equal(record.portalRead, START + 1000)
  assert.equal(record.phase, 'active')
  await now.advance(1000)
  portal.state = {epoch: 0, host: null, statement: null, tombstones: [], pending: []}
  assert.deepEqual(await authority.refresh(), {ok: true, missing: true})
  assert.deepEqual(record.pending, [row('conn_a', 'paused')])
  assert.equal(record.portalRead, START + 2000)
  assert.deepEqual(portal.ends, [])
  assert.equal(authority.known(), true)
})

test('another refusal of a read changes nothing but the time of the last contact, and a portal that cannot be reached not even that', async t => {
  const {authority, portal, record, now} = setup(t)
  portal.state.pending = [row('conn_a', 'paused')]
  await authority.refresh()
  await now.advance(1000)
  portal.state = {ok: false, code: 'a_code_of_tomorrow'}
  assert.deepEqual(await authority.refresh(), {ok: false, code: 'portal_offline'})
  assert.deepEqual(
    [record.phase, record.pending, record.portalRead],
    ['active', [row('conn_a', 'paused')], START + 1000]
  )
  await now.advance(1000)
  portal.offline = true
  assert.deepEqual(await authority.refresh(), {ok: false, code: 'portal_offline'})
  assert.equal(record.portalRead, START + 1000)
})
