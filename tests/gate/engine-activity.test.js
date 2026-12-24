// Contract L, the activity list (hub/engine-activity.js): rows stored by the real journal on the store in memory.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createActivity} from '../../hub/engine-activity.js'
import {contractVersion, limits, moves} from '../../hub/engine-contract.js'
import {openJournal} from '../../hub/engine-journal.js'
import * as make from '../support/journal-entries.js'
import {createStore} from '../support/store.js'
import {clock, random} from '../support/clock.js'

const day = 86400000,
  minute = 60000
// A whole day and a whole minute start here.
const start = 1000 * day

const row = x => ({
  connection: 'conn_a',
  action: 'notes.read',
  target: 'note-1',
  state: 'done',
  receipt: 'rcpt_1',
  route: 'direct',
  count: 1,
  address: null,
  ...x
})
const address = domain => ({domain, digest: 'digest-1', length: 30})
const surface = (kind, x) => ({kind, account: {standing: 'owner'}, origin: 'none', ...x})
const owner = surface('coordinator')

function world() {
  const time = clock({at: start})
  const journal = openJournal({store: createStore({clock: time}), clock: time, moves, versions: [contractVersion]})
  const activity = createActivity({clock: time, secret: random('activity')(32)})
  const write = answer => {
    const entries = answer.entries.map(entry =>
      make.head(entry, {requester: make.ownerRef, run: null, operation: null})
    )
    return journal.transact(() => ({entries}))
  }
  const list = (who = owner) => activity.list(journal.view, who)
  const refuse = x =>
    write(activity.refused(journal.view, {code: 'not_found', connection: 'conn_a', door: 'local', ...x}))
  return {time, journal, activity, write, list, refuse}
}

const refusedAt = (answer, at) => {
  assert.deepEqual([answer.ok, answer.code, answer.at, answer.entries], [false, 'invalid_input', at, []])
}

test('an activity row with an unknown or a missing field is refused and the field is named', () => {
  const {activity} = world()
  for (const kind of ['effect', 'read']) {
    refusedAt(activity[kind](row({note: 'x'})), 'row.note')
    const {count, ...without} = row()
    refusedAt(activity[kind](without), 'row.count')
  }
})

test('an activity row refuses free text where an ID or a fixed word belongs', () => {
  const {activity} = world()
  for (const field of ['connection', 'action', 'target', 'receipt', 'state', 'route'])
    refusedAt(activity.effect(row({[field]: 'some words of a person'})), 'row.' + field)
})

test('an activity row takes a web host of at most two parts, such as example.com, and refuses a longer one', () => {
  const {activity} = world()
  for (const domain of ['example.com', 'localhost', 'a_b.example'])
    assert.deepEqual(activity.effect(row({address: address(domain)})).entries[0].row.address, address(domain))
  for (const domain of ['www.example.com', 'a.b.example.com', 'example.com/path'])
    refusedAt(activity.effect(row({address: address(domain)})), 'row.address.domain')
})

test('an activity row takes an IP address whole and drops the last dot of a host', () => {
  const {activity} = world()
  const kept = domain => activity.effect(row({address: address(domain)})).entries?.[0]?.row.address.domain
  for (const ip of ['192.168.10.1', '[::1]', '[2001:db8::1]']) assert.equal(kept(ip), ip)
  assert.equal(kept('example.com.'), 'example.com')
})

test('reads of one connection and one action within a minute are listed as one row with their count', async () => {
  const w = world()
  await w.write(w.activity.read(row()))
  await w.time.advance(minute - 1)
  await w.write(w.activity.read(row({count: 2})))
  await w.write(w.activity.read(row({action: 'notes.search'})))
  await w.write(w.activity.read(row({connection: 'conn_b'})))
  await w.time.advance(1)
  await w.write(w.activity.read(row()))
  assert.deepEqual(
    w.list().map(r => [r.connection, r.action, r.count]),
    [
      ['conn_a', 'notes.read', 3],
      ['conn_a', 'notes.search', 1],
      ['conn_b', 'notes.read', 1],
      ['conn_a', 'notes.read', 1]
    ]
  )
})

test('each effect keeps a row of its own for 90 days and is then no longer listed', async () => {
  const w = world()
  await w.write(w.activity.effect(row({action: 'notes.save'})))
  await w.write(w.activity.effect(row({action: 'notes.save'})))
  await w.time.advance(limits.activityDays * day)
  assert.deepEqual(
    w.list().map(r => r.count),
    [1, 1]
  )
  await w.time.advance(1)
  assert.deepEqual(w.list(), [])
})

test('refused calls without a connection are listed as one counted row a day', async () => {
  const w = world()
  const none = {connection: 'none', code: 'not_connected'}
  await w.refuse(none)
  await w.time.advance(day - 1)
  await w.refuse({...none, door: 'hosted'})
  await w.time.advance(1)
  await w.refuse(none)
  assert.deepEqual(
    w.list().map(r => [r.connection, r.count]),
    [
      ['none', 2],
      ['none', 1]
    ]
  )
})

test('a refused row names its code only for a connection that met a limit', async () => {
  const w = world()
  const cases = [
    {code: 'limit_reached'},
    {code: 'budget_reached'},
    {code: 'unpriced_route'},
    {code: 'not_found'},
    {code: 'limit_reached', connection: 'none'}
  ]
  for (const x of cases) await w.refuse(x)
  assert.deepEqual(
    w.list().map(r => r.code ?? null),
    ['limit_reached', 'budget_reached', 'unpriced_route', null, null]
  )
})

test('a refused row says whether the call came direct, by relay, by the hosted door or from a run', async () => {
  const w = world()
  for (const door of ['app', 'local', 'portal', 'device', 'paired', 'hosted', 'bridge']) await w.refuse({door})
  assert.deepEqual(
    w.list().map(r => r.route),
    ['direct', 'direct', 'relay', 'relay', 'relay', 'hosted', 'bridge']
  )
})

test("only the owner's app and portal can list the activity", async () => {
  const w = world()
  await w.write(w.activity.effect(row()))
  for (const kind of ['coordinator', 'web']) assert.equal(w.list(surface(kind)).length, 1, kind)
  const others = [
    surface('device'),
    surface('schedule'),
    surface('run'),
    surface('connection', {origin: {connection: 'conn_a', grant: 1}}),
    surface('coordinator', {origin: {connection: 'conn_a', grant: 1}}),
    surface('web', {account: {standing: 'member'}})
  ]
  for (const who of others) assert.deepEqual(w.list(who), [])
})

test('a usage row of an unknown kind is refused, and the activity list shows no usage', async () => {
  const w = world()
  const usage = x => ({
    requester: make.actorRef,
    run: 'run_1',
    call: 'call_1',
    kind: 'turn',
    ...make.usage(),
    price: 'unpriced',
    ...x
  })
  refusedAt(w.activity.usage(usage({kind: 'bogus'})), 'row.kind')
  await w.write(w.activity.usage(usage()))
  assert.equal(w.journal.view.activity().length, 1)
  assert.deepEqual(w.list(), [])
})

test('the server log takes a code and opaque IDs and drops everything else', t => {
  const error = t.mock.method(console, 'error', () => {})
  const {activity} = world()
  activity.log('paused', ['conn_a', 'words of a person', 'op_1', 7, null])
  activity.log('words of a person', [])
  assert.deepEqual(
    error.mock.calls.map(call => call.arguments),
    [['luma paused conn_a op_1'], ['luma unknown']]
  )
})
