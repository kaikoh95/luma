import assert from 'node:assert/strict'
import {test} from 'node:test'
import {join, todayTurn, turnOfRun} from '../../hub/chat-join.js'

const HOUR = 3600000
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const said = (text, cut = false) => ({text, cut})
const old = (turn, at, more = {}) => ({
  turn,
  at,
  source: 'coordinator',
  self: 'mac',
  ask: said('ask ' + turn),
  answer: null,
  other: [],
  state: 'done',
  detail: '',
  machine: null,
  parent: null,
  delegates: [],
  usage: null,
  execution: null,
  was: null,
  ...more
})
const MARK = {v: 1, title: null, archived: false, deleted: null, gone: null}
const batch = (source, turns) => ({source, chat: 'c1', title: null, archived: null, turns})
const joined = (...batches) => batches.reduce((row, one) => join(row, MARK, one).row, null)
const ids = row => row.body.turns.map(turn => turn.turn)
const orders = ([a, b, c]) => [
  [a, b, c],
  [a, c, b],
  [b, a, c],
  [b, c, a],
  [c, a, b],
  [c, b, a]
]

// The coordinator cut the ask, the app the answer, and the portal has other words for the ask.
const three = [
  batch('coordinator', [old('t1', 1000, {ask: said('What is', true), answer: said('It is four.')}), old('t2', 2000)]),
  batch('app', [
    old('t1', 1000 + HOUR, {ask: said('What is two and two?'), answer: said('It is', true)}),
    old('t3', 3000 + HOUR)
  ]),
  batch('portal', [old('t1', 900, {ask: said('What’s 2+2?'), answer: said('It is four.')})])
]

test('one chat in all three sources, each cut at another place: one row, the longer text on each side, the shorter kept beside it unless it is its beginning', () => {
  const row = joined(...three)
  const [first] = row.body.turns
  assert.deepEqual(first.ask, {text: 'What is two and two?', cut: false, source: 'app'})
  assert.deepEqual(first.answer, {text: 'It is four.', cut: false, source: 'coordinator'})
  assert.deepEqual(first.other, [{source: 'portal', side: 'ask', text: 'What’s 2+2?', cut: false}])
  assert.equal(first.source, 'coordinator')
  assert.equal(first.at, 1000)
  assert.deepEqual(
    row.body.rows.slice(0, 2).map(one => [one.author.kind, one.text]),
    [
      ['owner', 'What is two and two?'],
      ['provider', 'It is four.']
    ]
  )
})

test('the order of each source holds with a browser clock that is an hour wrong', () => {
  const row = joined(batch('coordinator', [old('t1', 1000), old('t2', 2000), old('t4', 4000)]))
  const slow = [old('t2', 2000 - HOUR), old('t3', 3000 - HOUR), old('t4', 4000 - HOUR)]
  assert.deepEqual(ids(join(row, MARK, batch('app', slow)).row), ['t1', 't2', 't3', 't4'])
  const fast = [old('t1', 1000 + HOUR), old('t2', 2000 + HOUR)]
  assert.deepEqual(ids(join(row, MARK, batch('portal', fast)).row), ['t1', 't2', 't4'])
})

test('the same batch twice, and the three sources in all six orders: the same row each time', () => {
  const row = joined(...three)
  const again = join(row, MARK, three[1])
  assert.equal(again.changed, false)
  assert.equal(again.row, row)
  for (const order of orders(three)) assert.deepEqual(joined(...order).body, row.body)
})

test('a deleted chat is refused, also in part. A chat that only one source has is kept and named', () => {
  const mark = {...MARK, deleted: {at: 5, turns: ['t1']}}
  const out = join(null, mark, batch('app', [old('t1', 1), old('t9', 9)]))
  assert.equal(out.changed, false)
  assert.equal(out.row, null)
  assert.deepEqual(out.report.refused, [
    {turn: 't1', code: 'deleted'},
    {turn: 't9', code: 'deleted'}
  ])

  const alone = join(null, MARK, batch('portal', [old('t1', 1), old('t2', 2)]))
  assert.deepEqual(ids(alone.row), ['t1', 't2'])
  assert.deepEqual(alone.report, {added: 2, joined: 0, longer: 0, refused: []})
})

test('a new row without `of` is withheld. With `of`, a chat whose first turn is a phone’s or the portal’s names it in `ownerOfChat`, one of the dashboard gives none, and a name that stands stays', () => {
  const bare = join(null, MARK, batch('app', [old('t1', 1)])).row
  assert.deepEqual(
    [bare.withheld, bare.ownerOfChat, bare.account, bare.revision, bare.id],
    [true, 'none', 'owner', 1, 'c1']
  )

  const of = {
    account: 'owner',
    workspace: 'w1',
    author: {kind: 'owner', id: 'o1', label: 'none'},
    withheld: false,
    refOf: turn => (turn.self === 'mac' ? 'none' : {kind: 'device', id: turn.self})
  }
  const make = self => join(null, MARK, batch('coordinator', [old('t1', 1, {self})]), of).row
  assert.deepEqual(make('phone').ownerOfChat, {kind: 'device', id: 'phone'})
  assert.deepEqual(make('portal').ownerOfChat, {kind: 'device', id: 'portal'})
  assert.equal(make('mac').ownerOfChat, 'none')
  assert.equal(make('mac').withheld, false)

  const later = join(make('phone'), MARK, batch('app', [old('t0', 0, {self: 'portal'})]), of).row
  assert.deepEqual(later.ownerOfChat, {kind: 'device', id: 'phone'})
})

test('a reply that comes before its question ends in the question’s turn, and the body is that of the other order', () => {
  const asked = '11111111-2222-4333-a444-555555555555',
    reply = '11111111-2222-8333-a444-555555555555'
  const question = batch('portal', [old(asked, 1)])
  const answer = batch('portal', [old(reply, 2, {ask: null, answer: said('Four.')})])
  assert.deepEqual(ids(joined(answer)), [reply])
  const early = joined(answer, question)
  assert.deepEqual(ids(early), [asked])
  assert.equal(early.body.turns[0].answer.text, 'Four.')
  assert.deepEqual(early.body, joined(question, answer).body)
})

// A view of one run, with the functions of Contract J that the join reads.
function viewOf({state = 'done', reason = null, requester = {kind: 'coordinator', id: 'm1'}, calls = [], rows = {}}) {
  const run = {
    id: 'run_a',
    operation: 'op_' + 'a'.repeat(32),
    turn: 'turn_' + 'b'.repeat(32),
    chat: 'c1',
    kind: 'turn',
    parent: null,
    children: [],
    requester,
    state,
    reason,
    at: 1000,
    seq: 1,
    handoffs: [],
    operations: [],
    calls: calls.map(call => call.call),
    launches: []
  }
  const texts = {
    text_in: {text: JSON.stringify({text: 'What is two and two?'})},
    text_out: {text: 'Four.'},
    ...rows
  }
  const view = {
    run: () => run,
    steps: () => [{index: 0, machine: 'm1'}],
    operation: () => ({action: 'luma.ask', input: 'text_in'}),
    text: id => texts[id] ?? null,
    receipts: () => (state === 'done' ? [{action: 'luma.ask', evidence: {kind: 'text', ref: 'text_out'}}] : []),
    call: id => calls.find(call => call.call === id),
    activitySeq: () => 0,
    activity: () => []
  }
  return {view, run}
}

test('todayTurn is the one of the chatturn row where there is one, and else the same UUID each time', () => {
  const kept = '3f2b9c1e-0d4a-4b7e-9a11-5c6d7e8f9a0b'
  const rows = {['chatturn_' + 'a'.repeat(32)]: {text: JSON.stringify({v: 1, turn: kept, self: 'p1'})}}
  const stored = viewOf({rows})
  assert.equal(todayTurn(stored.view, stored.run), kept)
  assert.equal(turnOfRun(stored.view, stored.run).self, 'p1')

  const {view, run} = viewOf({})
  const made = todayTurn(view, run)
  assert.match(made, UUID)
  assert.equal(todayTurn(view, {...run}), made)
  assert.notEqual(made[14], '8')
})

test('turnOfRun of a run in each state, by the app, the portal and a phone: text, state, sender and a turn ID that today takes', () => {
  const states = {
    done: 'done',
    reported: 'done',
    running: 'running',
    waiting: 'waiting',
    failed: 'failed',
    blocked: 'failed',
    denied: 'failed',
    unavailable: 'failed',
    stopped: 'stopped',
    unknown: 'unknown'
  }
  const senders = [
    [{kind: 'coordinator', id: 'm1'}, 'mac'],
    [{kind: 'web', id: 'w1'}, 'w1'],
    [{kind: 'device', id: 'p1'}, 'p1']
  ]
  for (const [state, expected] of Object.entries(states)) {
    for (const [requester, self] of senders) {
      const {view, run} = viewOf({state, requester})
      const turn = turnOfRun(view, run)
      assert.deepEqual(turn.ask, {text: 'What is two and two?', cut: false, source: 'coordinator'})
      assert.equal(turn.answer?.text ?? null, state === 'done' ? 'Four.' : null)
      assert.deepEqual([turn.state, turn.self, turn.source, turn.was], [expected, self, 'coordinator', null])
      assert.match(turn.turn, UUID)
    }
  }
})

test('`turnOfRun`: `detail` holds no slot and no code. A call without counts or price is missingUsage and unpriced. A run without a call has `usage` and `execution` null', () => {
  const detail = reason => {
    const {view, run} = viewOf({state: 'unknown', reason})
    return turnOfRun(view, run).detail
  }
  assert.equal(
    detail('unknown_outcome'),
    'It is not known whether this took effect. It was not sent again. Check this request.'
  )
  assert.equal(detail(null), '')
  assert.equal(detail('no_such_word'), '')

  const call = {
    call: 'call_a',
    seq: 2,
    step: 0,
    at: 10,
    purpose: 'answer',
    attempt: 1,
    route: {provider: 'ollama', model: 'small', effort: null},
    settled: {at: 40, outcome: 'refused', usage: {}}
  }
  const {view, run} = viewOf({calls: [call]})
  const turn = turnOfRun(view, run)
  assert.deepEqual(turn.execution, {provider: 'ollama', model: 'small'})
  const {calls, missingUsage, unpriced, measured, failed, external, ms, input, cost} = turn.usage
  assert.deepEqual(
    {calls, missingUsage, unpriced, measured, failed, external, ms, input, cost},
    {calls: 1, missingUsage: 1, unpriced: 1, measured: 0, failed: 1, external: 1, ms: 30, input: 0, cost: 0}
  )

  const none = viewOf({})
  const bare = turnOfRun(none.view, none.run)
  assert.deepEqual([bare.usage, bare.execution], [null, null])
})
