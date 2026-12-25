// A window keeps its Universe, one that is gone gives way to the default one, and no account sees another's.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createUniverseNow, homeWork, sendable, usedWords} from '../../web/universe-now.js'
import {flush} from './dom.js'

const storage = () => {
  const held = new Map()
  return {getItem: name => held.get(name) ?? null, setItem: (name, value) => held.set(name, value)}
}
const one = (id, more = {}) => ({id, name: id, colour: 'sea', first: false, default: false, state: 'open', ...more})

function world({local = storage(), session = storage()} = {}) {
  const at = {
    account: 'one',
    items: [one('a', {first: true}), one('b', {default: true}), one('c'), one('away', {state: 'away', name: null})],
    fail: null,
    kept: new Map()
  }
  const now = createUniverseNow({
    call: async () => {
      if (at.fail) throw at.fail
      return {items: at.items, cursor: null}
    },
    ready: () => true,
    member: () => false,
    key: () => at.account,
    clock: {now: () => 0, sleep: () => new Promise(() => {})},
    document: {hidden: false},
    session,
    local,
    kept: {read: async name => at.kept.get(name) ?? null, write: async (name, list) => at.kept.set(name, list)}
  })
  return {at, now, local, session}
}

test('a window starts in the default Universe and keeps its choice; the next window starts in the last one', async () => {
  const {now, local} = world()
  assert.equal(now.api.id(), null)
  await now.start()
  assert.equal(now.api.id(), 'b')
  assert.deepEqual(
    now.api.all().map(item => item.id),
    ['a', 'b', 'c']
  )
  const other = world({local})
  await other.now.start()
  other.now.api.choose('c')
  assert.equal(now.api.id(), 'b')
  const next = world({local})
  await next.now.start()
  assert.equal(next.now.api.id(), 'c')
})

test('a Universe that is gone gives way to the default one', async () => {
  const {at, now} = world()
  await now.start()
  let changes = 0
  now.api.on(() => changes++)
  now.api.choose('c')
  at.items = at.items.filter(item => item.id !== 'c')
  await now.api.refresh()
  assert.equal(now.api.id(), 'b')
  assert.equal(changes, 2)
})

test('another account sees nothing of the one before, and the kept list stands in when nothing answers', async () => {
  const {at, now} = world()
  await now.start()
  await flush()
  at.account = 'two'
  now.reset()
  assert.equal(now.api.id(), null)
  assert.deepEqual(now.api.all(), [])
  at.fail = Error('unreachable')
  await now.api.refresh()
  assert.deepEqual(now.api.all(), [])
  at.account = 'one'
  now.reset()
  await now.api.refresh()
  assert.equal(now.api.id(), 'b')
})

test('what a turn used is counted by its kind', () => {
  assert.equal(
    usedWords([
      {kind: 'note', how: 'match'},
      {kind: 'note', how: 'line'},
      {kind: 'note', out: 'long'}
    ]),
    '2 notes'
  )
  assert.equal(usedWords([{kind: 'universe-entry', how: 'match'}]), '1 entry')
  assert.equal(
    usedWords([
      {kind: 'note', how: 'match'},
      {kind: 'universe-entry', how: 'match'}
    ]),
    '2 things'
  )
  assert.equal(usedWords([]), null)
})

test('Home counts the goals and schedules of the chosen Universe alone', async () => {
  const shell = {
    universe: {id: () => 'work', all: () => [{id: 'work'}]},
    engine: {call: async entry => ({items: [{id: entry === 'workflows.goals' ? 'g1' : 's2'}], next: null})}
  }
  let drawn = 0
  const numbers = homeWork(shell, () => drawn++)
  const state = {goals: [{id: 'g1'}, {id: 'g2'}], schedules: [{id: 's1'}, {id: 's2'}], linkedWork: {}}
  numbers.narrow(state)
  await flush()
  const seen = numbers.narrow(state)
  assert.deepEqual([drawn, seen.goals, seen.schedules, seen.linkedWork], [1, [{id: 'g1'}], [{id: 's2'}], undefined])
})

test('a computer that knows no Universes gets none chosen, and its list is not kept', async () => {
  const {at, now} = world()
  at.items = [{id: 'a', name: 'a', state: 'open'}]
  await now.start()
  await flush()
  assert.deepEqual([now.api.id(), now.api.all(), now.state().items], [null, [], []])
  assert.deepEqual([now.api.old(), sendable({universe: now.api}, 'a'), at.kept.size], [true, null, 0])
  // An empty list may be a new computer's: the first one is named all the same.
  at.items = []
  await now.api.refresh()
  assert.deepEqual([now.api.old(), now.state().items.map(item => item.name)], [false, ['Personal']])
})

test('the kept list is known before the computer answers, and not_found for a moment does not drop it', async () => {
  const {at, now} = world()
  at.kept.set('luma-universe:one', [one('k', {first: true})])
  at.fail = Object.assign(Error('starting'), {code: 'not_found'})
  const read = now.start()
  await flush()
  assert.equal(now.api.id(), 'k')
  await read
  assert.equal(now.api.id(), 'k')
  at.fail = null
  await now.api.refresh()
  assert.equal(now.api.id(), 'b')
})
