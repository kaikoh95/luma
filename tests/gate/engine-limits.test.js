// Contract L: what a connected agent may spend, wait for and ask for at once (hub/engine-limits.js), with the counters
// read from the real journal on the store in memory.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {contractVersion, limits, moves} from '../../hub/engine-contract.js'
import {openJournal} from '../../hub/engine-journal.js'
import {createLimits} from '../../hub/engine-limits.js'
import * as make from '../support/journal-entries.js'
import {createStore} from '../support/store.js'
import {clock} from '../support/clock.js'

const minute = 60000
const A = 'connection:conn_a',
  OWNER = 'coordinator:m-0'
const nothing = make.amounts()
const ask = x => make.amounts(x)

function world() {
  const time = clock({at: 1000000})
  const store = createStore({clock: time})
  const open = () => openJournal({store, clock: time, moves, versions: [contractVersion]})
  let journal = open(),
    made = 0
  const bound = createLimits({clock: time, limits, newId: prefix => prefix + ++made})
  const head = (entry, x) =>
    make.head(entry, {requester: make.ownerRef, run: null, step: null, operation: null, ...entry, ...x})
  const write = (entries, changes) => journal.transact(() => ({entries: entries.map(e => head(e)), changes}))
  const refOf = actor =>
    actor.startsWith('connection:')
      ? {
          ...make.actorRef,
          id: actor.slice(11),
          origin: {connection: actor.slice(11), grant: 2}
        }
      : make.ownerRef
  // A reservation as the gate makes one, stored under an operation and a run of its own.
  const reserve = async (actor, x, {operation = 'op_' + ++made, run = 'run_' + operation, parent = null} = {}) => {
    const {reservation, entries} = bound.reserve(journal.view, actor, ask(x), parent)
    await write(entries.map(e => head(e, {requester: refOf(actor), operation, run})))
    return {reservation, operation, run}
  }
  const settle = (reservation, used) =>
    write(bound.settle(journal.view, reservation, used === null ? null : ask(used)).entries)
  const fits = (actor, x, own = null) => {
    const answer = bound.fits(journal.view, actor, ask(x), own)
    return answer.ok ? 'ok' : answer.code
  }
  const connect = (...records) => write(records.map(x => ({type: 'connection', record: make.connection(x)})))
  // A card of a connection that waits for the owner.
  const card = async (actor, x) => {
    const n = ++made
    const common = {requester: refOf(actor), operation: 'op_card' + n, run: 'run_card' + n, step: null}
    await write([
      head(make.reserved(), common),
      head(make.raised({}, {handoff: 'hand_' + n, ...x}), {...common, step: 0})
    ])
  }
  const reopen = async () => {
    await journal.close()
    journal = open()
  }
  return {
    time,
    bound,
    head,
    write,
    reserve,
    settle,
    fits,
    connect,
    card,
    reopen,
    get journal() {
      return journal
    },
    get view() {
      return journal.view
    }
  }
}

const times = (bound, key, door, n) => {
  let allowed = 0
  for (let i = 0; i < n; i++) if (bound.admit(key, door).ok) allowed++
  return allowed
}

test('the guard against a program that runs wild stops the 1201st call of a minute', async () => {
  const {bound, time} = world()
  assert.equal(times(bound, A, 'local', limits.callsPerMinute.local), 1200)
  assert.equal(bound.admit(A, 'local').code, 'limit_reached')
  await time.advance(minute)
  assert.equal(bound.admit(A, 'local').ok, true)
})

test("calls of the owner's app, portal, device and schedule have no rate", () => {
  const {bound} = world()
  for (const door of ['app', 'portal', 'device', 'schedule']) assert.equal(times(bound, OWNER, door, 500), 500, door)
})

test('a run that waits for its first press holds no run place', async () => {
  const w = world()
  for (let i = 0; i < 3; i++) await w.reserve(A, {runs: 0, raises: 1})
  assert.deepEqual(w.view.running(A), [])
  assert.equal(w.fits(A, {runs: 1}), 'ok')
})

test('a call with a money limit is refused with unpriced_route, because no price is known here', () => {
  const w = world()
  assert.equal(w.fits(A, {money: {currency: 'USD', amount: 1}}), 'unpriced_route')
  assert.equal(w.fits(A, {money: null}), 'ok')
})

test('launches, model calls, run time and output bytes are counted and refuse nothing', async () => {
  const w = world()
  const much = {dispatches: 1e6, calls: 1e6, wallMs: 1e12, outputBytes: 1e12}
  await w.reserve(A, much)
  assert.equal(w.fits(A, much), 'ok')
  const {open} = w.view.used(A, 0)
  assert.deepEqual({...nothing, ...much}, open)
})

test("a step of a workflow counts within its run's reservation, and its card counts beside it", async () => {
  const w = world()
  const parent = await w.reserve(A, {runs: 1, calls: 10, fetches: 5}, {operation: 'op_flow', run: 'run_flow'})
  await w.reserve(A, {calls: 3, fetches: 2, raises: 1}, {run: 'run_flow', parent: parent.reservation})
  const {open} = w.view.used(A, 0)
  assert.deepEqual([open.calls, open.fetches, open.raises], [10, 5, 1])
})

test("the owner's own call is counted and never refused", async () => {
  const w = world()
  const much = {runs: 5, raises: 1000, asks: 1000, fetches: 1000, webBytes: 1e12, localMs: 1e9}
  await w.reserve(OWNER, much)
  assert.equal(w.fits(OWNER, much), 'ok')
  assert.equal(w.view.used(OWNER, 0).open.asks, 1000)
  assert.equal(w.fits(A, {runs: 2}), 'ok')
})

// Takes a slot for each name and notes the order in which they are given.
const queue = take => {
  const order = []
  const releases = {}
  const join = (name, ...args) =>
    take(...args).then(release => {
      order.push(name)
      releases[name] = release
    })
  return {order, releases, join}
}
const given = () => new Promise(setImmediate)

test('the owner takes a free model slot before a connection, and a connection before learning', async () => {
  const {bound} = world()
  const {order, releases, join} = queue(lane => bound.enter('p-1', lane))
  join('first', 'learning')
  for (const [name, lane] of [
    ['learning', 'learning'],
    ['connection', 'connection'],
    ['owner', 'owner']
  ])
    join(name, lane)
  await given()
  for (const name of ['first', 'owner', 'connection']) {
    releases[name]()
    await given()
  }
  assert.deepEqual(order, ['first', 'owner', 'connection', 'learning'])
})

test('calls of one lane take the model slot in the order in which they came', async () => {
  const {bound} = world()
  const {order, releases, join} = queue(() => bound.enter('p-1', 'connection'))
  for (const name of ['one', 'two', 'three']) join(name)
  await given()
  assert.deepEqual(order, ['one'])
  releases.one()
  await given()
  releases.two()
  await given()
  assert.deepEqual(order, ['one', 'two', 'three'])
})

test('each provider connection has a model slot of its own', async () => {
  const {bound} = world()
  const {order, join} = queue(id => bound.enter(id, 'owner'))
  join('a', 'p-1')
  join('b', 'p-2')
  join('c', 'p-1')
  await given()
  assert.deepEqual(order, ['a', 'b'])
})

test('a caller that gives up while it waits for the model slot holds up nobody', async () => {
  const {bound} = world()
  const first = await bound.enter('p-1', 'owner')
  const gives = new AbortController()
  const gone = bound.enter('p-1', 'owner', gives.signal)
  const {order, join} = queue(() => bound.enter('p-1', 'owner'))
  join('next')
  gives.abort(new Error('gave up'))
  await assert.rejects(gone, /gave up/)
  first()
  await given()
  assert.deepEqual(order, ['next'])
})

test('one chat takes one turn at a time, in the order in which they came', async () => {
  const {bound} = world()
  const {order, releases, join} = queue(chat => bound.turn(chat))
  join('one', 'chat_1')
  join('two', 'chat_1')
  join('three', 'chat_1')
  join('other', 'chat_2')
  await given()
  assert.deepEqual(order, ['one', 'other'])
  releases.one()
  await given()
  releases.two()
  await given()
  assert.deepEqual(order, ['one', 'other', 'two', 'three'])
})
