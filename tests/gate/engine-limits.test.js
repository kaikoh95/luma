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

const day = 86400000,
  minute = 60000
const A = 'connection:conn_a',
  B = 'connection:conn_b',
  C = 'connection:conn_c',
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

test('a connection makes at most 60 local calls a minute, or 20 at the paired or hosted door', () => {
  for (const [door, most] of [
    ['local', 60],
    ['paired', 20],
    ['hosted', 20]
  ]) {
    const {bound} = world()
    assert.equal(times(bound, A, door, most), most, door)
    assert.equal(bound.admit(A, door).code, 'limit_reached', door)
  }
})

test('all local connections together make at most 120 calls a minute', () => {
  const {bound} = world()
  for (const key of [A, B]) assert.equal(times(bound, key, 'local', 60), 60)
  assert.equal(bound.admit(C, 'local').code, 'limit_reached')
})

test('a call leaves the count one minute after it was made', async () => {
  const {bound, time} = world()
  times(bound, A, 'local', 60)
  await time.advance(minute - 1)
  assert.equal(bound.admit(A, 'local').code, 'limit_reached')
  await time.advance(1)
  assert.equal(bound.admit(A, 'local').ok, true)
})

test('callers without a connection share one count that takes nothing from the connections', () => {
  const {bound} = world()
  assert.equal(times(bound, 'no-connection', 'local', 61), 60)
  for (const key of [A, B]) assert.equal(times(bound, key, 'local', 60), 60)
})

test("a tool call from a connection's run counts as a local call of that connection", () => {
  const {bound} = world()
  assert.equal(times(bound, A, 'bridge', 30), 30)
  assert.equal(times(bound, A, 'local', 30), 30)
  assert.equal(bound.admit(A, 'local').code, 'limit_reached')
  assert.equal(bound.admit(A, 'bridge').code, 'limit_reached')
  assert.equal(times(bound, B, 'local', 60), 60)
  assert.equal(bound.admit(C, 'bridge').code, 'limit_reached')
})

test("calls of the owner's app, portal, device and schedule have no rate", () => {
  const {bound} = world()
  for (const door of ['app', 'portal', 'device', 'schedule']) assert.equal(times(bound, OWNER, door, 500), 500, door)
})

test('a connection and all connections together hold at most two run places', async () => {
  const w = world()
  await w.reserve(A, {runs: 1})
  assert.equal(w.fits(A, {runs: 1}), 'ok')
  await w.reserve(A, {runs: 1})
  assert.equal(w.fits(A, {runs: 1}), 'limit_reached')
  assert.equal(w.fits(B, {runs: 1}), 'limit_reached')
})

test('a run that waits for its first press holds no run place', async () => {
  const w = world()
  for (let i = 0; i < 3; i++) await w.reserve(A, {runs: 0, raises: 1})
  assert.deepEqual(w.view.running(A), [])
  assert.equal(w.fits(A, {runs: 1}), 'ok')
})

test('a run that waits for a press after it has started keeps its run place', async () => {
  const w = world()
  const common = {requester: make.actorRef, run: 'run_1', operation: 'op_1'}
  await w.write([w.head(make.runOpened(), common)])
  await w.reserve(A, {runs: 1}, {operation: 'op_1', run: 'run_1'})
  await w.write([
    w.head(make.raised(), {...common, step: 0}),
    w.head(make.stateEntry('run', 'running', 'waiting'), common)
  ])
  assert.equal(w.view.run('run_1').state, 'waiting')
  await w.reserve(A, {runs: 1})
  assert.equal(w.fits(A, {runs: 1}), 'limit_reached')
})

test('a finished run gives its place back and counts what it used', async () => {
  const w = world()
  const first = await w.reserve(A, {runs: 1, calls: 6, outputBytes: 500})
  await w.reserve(A, {runs: 1})
  assert.equal(w.fits(A, {runs: 1}), 'limit_reached')
  await w.settle(first.reservation, {calls: 2, outputBytes: 70})
  assert.equal(w.fits(A, {runs: 1}), 'ok')
  const {settled} = w.view.used(A, 0)
  assert.deepEqual([settled.calls, settled.outputBytes], [2, 70])
})

test('a connection raises at most 30 cards a day', async () => {
  const w = world()
  await w.reserve(A, {raises: limits.raisesPerDay - 1})
  assert.equal(w.fits(A, {raises: 1}), 'ok')
  await w.reserve(A, {raises: 1})
  assert.equal(w.fits(A, {raises: 1}), 'limit_reached')
})

test('a connection has at most 3 open cards and all connections 10, and the cards of drafts do not count', async () => {
  const w = world()
  for (let i = 0; i < 5; i++) await w.card(A, {class: 'save'})
  for (let i = 0; i < limits.openCards.each - 1; i++) await w.card(A)
  assert.equal(w.fits(A, {raises: 1}), 'ok')
  await w.card(A)
  assert.equal(w.fits(A, {raises: 1}), 'limit_reached')
  assert.equal(w.fits(B, {raises: 1}), 'ok')
  for (const key of [B, C]) for (let i = 0; i < 3; i++) await w.card(key)
  assert.equal(w.fits('connection:conn_d', {raises: 1}), 'ok')
  await w.card('connection:conn_d')
  assert.equal(w.fits('connection:conn_e', {raises: 1}), 'limit_reached')
})

test('a connection makes at most 50 requests in words a day', async () => {
  const w = world()
  await w.reserve(A, {asks: limits.asksPerDay - 1})
  assert.equal(w.fits(A, {asks: 1}), 'ok')
  await w.reserve(A, {asks: 1})
  assert.equal(w.fits(A, {asks: 1}), 'limit_reached')
})

const staged = (w, n, operation = 'op_draft' + n, bytes = 10) =>
  w.write(
    [
      w.head(
        {
          type: 'draft.staged',
          draft: 'draft_' + n,
          patchDigest: 'p',
          expires: day * 100,
          base: 1,
          target: make.target,
          patch: 'text_' + n,
          author: make.author
        },
        {requester: make.actorRef, operation, run: 'run_' + operation}
      )
    ],
    [make.textRow('text_' + n, 'x', {bytes})]
  )

test('a connection has at most 20 open drafts, those reserved and not staged yet included', async () => {
  const w = world()
  for (let i = 0; i < 10; i++) await staged(w, i)
  for (let i = 0; i < 9; i++) await w.reserve(A, {drafts: 1})
  assert.equal(w.fits(A, {drafts: 1}), 'ok')
  await w.reserve(A, {drafts: 1})
  assert.equal(w.fits(A, {drafts: 1}), 'limit_reached')
})

test('a draft that is stored while its reservation is still open counts once', async () => {
  const w = world()
  for (let i = 0; i < 10; i++) {
    await w.reserve(A, {drafts: 1, draftBytes: 10}, {operation: 'op_draft' + i, run: 'run_op_draft' + i})
    await staged(w, i)
  }
  assert.equal(w.fits(A, {drafts: limits.drafts.open - 10}), 'ok')
  assert.equal(w.fits(A, {drafts: limits.drafts.open - 9}), 'limit_reached')
  assert.equal(w.fits(A, {draftBytes: limits.drafts.bytes - 100}), 'ok')
  assert.equal(w.fits(A, {draftBytes: limits.drafts.bytes - 99}), 'budget_reached')
})

test('open drafts of more than 2 MiB together are refused with budget_reached', async () => {
  const w = world()
  await staged(w, 1, 'op_draft1', limits.drafts.bytes - 1)
  assert.equal(w.fits(A, {draftBytes: 1}), 'ok')
  assert.equal(w.fits(A, {draftBytes: 2}), 'budget_reached')
})

test('a connection asks for at most 30 web addresses and 200 fetches a day', async () => {
  for (const [name, most] of [
    ['addresses', 30],
    ['fetches', 200]
  ]) {
    const w = world()
    await w.reserve(A, {[name]: most - 1})
    assert.equal(w.fits(A, {[name]: 1}), 'ok', name)
    await w.reserve(A, {[name]: 1})
    assert.equal(w.fits(A, {[name]: 1}), 'limit_reached', name)
  }
})

test('web pages of more than 50 MiB a day are refused with budget_reached', async () => {
  const w = world()
  await w.reserve(A, {webBytes: limits.web.bytes - 1})
  assert.equal(w.fits(A, {webBytes: 1}), 'ok')
  assert.equal(w.fits(A, {webBytes: 2}), 'budget_reached')
})

test('a connection has ten minutes of local model time a day, and then hears limit_reached', async () => {
  const w = world()
  await w.reserve(A, {localMs: 10 * minute - 1})
  assert.equal(w.fits(A, {localMs: 1}), 'ok')
  await w.reserve(A, {localMs: 1})
  assert.equal(w.fits(A, {localMs: 1}), 'limit_reached')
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

const two = x => [
  {id: 'conn_a', device: 'm-1', ...x},
  {id: 'conn_b', device: 'm-1', label: 'two', ...x}
]

test('the connections of one machine share one daily figure, ended ones included', async () => {
  const w = world()
  const [a, b] = two()
  await w.connect({...a, base: 'ended'}, b, {id: 'conn_c', door: 'paired', device: 'm-2', label: 'far'})
  await w.reserve(A, {asks: limits.asksPerDay})
  assert.equal(w.fits(B, {asks: 1}), 'limit_reached')
  assert.equal(w.fits(C, {asks: 1}), 'ok')
})

test('a hosted connection is counted by itself, because it has no machine', async () => {
  const w = world()
  await w.connect(...two({door: 'hosted', device: 'none'}))
  await w.reserve(A, {asks: limits.asksPerDay})
  assert.equal(w.fits(A, {asks: 1}), 'limit_reached')
  assert.equal(w.fits(B, {asks: 1}), 'ok')
})

test('a daily count falls away 24 hours after its use was settled', async () => {
  const w = world()
  const {reservation} = await w.reserve(A, {asks: limits.asksPerDay})
  await w.time.advance(60 * minute)
  await w.settle(reservation, {asks: limits.asksPerDay})
  await w.time.advance(day)
  assert.equal(w.fits(A, {asks: 1}), 'limit_reached')
  await w.time.advance(1)
  assert.equal(w.fits(A, {asks: 1}), 'ok')
})

test('the counts of a connection stand after the journal was closed and opened again', async () => {
  const w = world()
  await w.reserve(A, {asks: limits.asksPerDay})
  await w.reopen()
  // A new part too, so that nothing is left in memory.
  const bound = createLimits({clock: w.time, limits, newId: () => 'resv_new'})
  assert.equal(bound.fits(w.view, A, ask({asks: 1}), null).code, 'limit_reached')
})

test('an open reservation counts at its bound until the real use is known', async () => {
  const w = world()
  const {reservation} = await w.reserve(A, {webBytes: limits.web.bytes})
  await w.time.advance(2 * day)
  assert.equal(w.fits(A, {webBytes: 1}), 'budget_reached')
  await w.settle(reservation, {webBytes: 10})
  assert.equal(w.fits(A, {webBytes: 1}), 'ok')
})

test('use that is unknown counts at its bound until a later figure replaces it', async () => {
  const w = world()
  const {reservation} = await w.reserve(A, {webBytes: limits.web.bytes})
  await w.settle(reservation, null)
  assert.equal(w.fits(A, {webBytes: 1}), 'budget_reached')
  await w.settle(reservation, {webBytes: 10})
  assert.equal(w.fits(A, {webBytes: 1}), 'ok')
})

test('two calls at one moment cannot both take the last place', async () => {
  const w = world()
  await w.reserve(A, {runs: 1})
  const call = n =>
    w.journal.transact(view => {
      const answer = w.bound.fits(view, A, ask({runs: 1}), null)
      if (!answer.ok) return {value: answer.code}
      const {entries} = w.bound.reserve(view, A, ask({runs: 1}), null)
      return {entries: entries.map(e => w.head(e, {operation: 'op_at' + n, run: 'run_at' + n})), value: 'ok'}
    })
  assert.deepEqual(await Promise.all([call(1), call(2)]), ['ok', 'limit_reached'])
})

test('a second look at a call leaves out its own reservation, but not the card that it raised', async () => {
  const w = world()
  await w.reserve(A, {runs: 1})
  await w.reserve(A, {runs: 1, raises: limits.raisesPerDay}, {operation: 'op_own'})
  assert.equal(w.fits(A, {runs: 1}), 'limit_reached')
  assert.equal(w.fits(A, {runs: 1}, 'op_own'), 'ok')
  assert.equal(w.fits(A, {raises: 1}, 'op_own'), 'limit_reached')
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

test('a connection holds at most two waiting reads and all connections four, and the owner has no limit', () => {
  const {bound} = world()
  for (const key of [A, A, B, B]) assert.equal(bound.hold(key).ok, true)
  assert.equal(bound.hold(A).code, 'limit_reached')
  assert.equal(bound.hold(C).code, 'limit_reached')
  for (let i = 0; i < 10; i++) assert.equal(bound.hold(OWNER).ok, true)
})

test('a waiting read gives its place back once, also when it is released twice', () => {
  const {bound} = world()
  const first = bound.hold(A)
  bound.hold(A)
  first.release()
  first.release()
  assert.equal(bound.hold(A).ok, true)
  assert.equal(bound.hold(A).code, 'limit_reached')
})
