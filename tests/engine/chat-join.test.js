import assert from 'node:assert/strict'
import {test} from 'node:test'
import {join, todayTurn} from '../../hub/chat-join.js'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const run = {id: 'run_a', operation: 'op_' + 'a'.repeat(32), turn: 'turn_' + 'b'.repeat(32)}

test('todayTurn is the one of the chatturn row where there is one, and else the same UUID each time', () => {
  const kept = '3f2b9c1e-0d4a-4b7e-9a11-5c6d7e8f9a0b'
  const rows = {['chatturn_' + 'a'.repeat(32)]: {text: JSON.stringify({v: 1, turn: kept, self: 'mac'})}}
  assert.equal(todayTurn({text: id => rows[id] ?? null}, run), kept)

  const none = {text: () => null}
  const made = todayTurn(none, run)
  assert.match(made, UUID)
  assert.equal(todayTurn(none, {...run}), made)
  // Place 15 holds the 8 of a portal box's reply, so a made ID never does.
  assert.notEqual(made[14], '8')
})

const HOUR = 3600000
const old = (turn, at, source = 'coordinator') => ({
  turn,
  at,
  source,
  self: 'mac',
  ask: {text: 'ask ' + turn, cut: false},
  answer: null,
  other: [],
  state: 'done',
  detail: '',
  machine: null,
  parent: null,
  delegates: [],
  usage: null,
  execution: null,
  was: null
})
const chatRow = turns => ({kind: 'chat', id: 'c1', revision: 1, title: null, body: {rows: [], turns, files: []}})
const MARK = {v: 1, title: null, archived: false, deleted: null, gone: null}
const batch = (source, turns) => ({source, chat: 'c1', title: null, archived: null, turns})
const ids = out => out.row.body.turns.map(turn => turn.turn)

test('the order of each source holds with a browser clock that is an hour wrong', () => {
  const row = chatRow([old('t1', 1000), old('t2', 2000), old('t4', 4000)])
  const slow = [old('t2', 2000 - HOUR, 'app'), old('t3', 3000 - HOUR, 'app'), old('t4', 4000 - HOUR, 'app')]
  assert.deepEqual(ids(join(row, MARK, batch('app', slow), [])), ['t1', 't2', 't3', 't4'])
  const fast = [old('t1', 1000 + HOUR, 'portal'), old('t2', 2000 + HOUR, 'portal')]
  assert.deepEqual(ids(join(row, MARK, batch('portal', fast), [])), ['t1', 't2', 't4'])
})

test('a deleted chat is refused, also in part', () => {
  const row = chatRow([])
  const mark = {...MARK, deleted: {at: 5, turns: ['t1']}}
  const out = join(row, mark, batch('app', [old('t1', 1, 'app'), old('t9', 9, 'app')]), [])
  assert.equal(out.changed, false)
  assert.equal(out.row, row)
  assert.deepEqual(out.report.refused, [
    {turn: 't1', code: 'deleted'},
    {turn: 't9', code: 'deleted'}
  ])
})

test('a turn that ran on the engine and comes again in a batch, with its reply with the 8 at place 15: not added, and named under kept', () => {
  const asked = '11111111-2222-4333-a444-555555555555',
    reply = '11111111-2222-8333-a444-555555555555'
  const out = join(chatRow([]), MARK, batch('portal', [old(asked, 1, 'portal'), old(reply, 2, 'portal')]), [asked])
  assert.deepEqual(ids(out), [])
  assert.deepEqual(out.report.kept, [asked, reply])
  assert.equal(out.changed, false)
})
