import {test} from 'node:test'
import assert from 'node:assert/strict'
import {projectGraph} from '../../hub/universe-rows.js'

const universe = '11111111-1111-4111-8111-111111111111'
const owner = {kind: 'owner', id: 'account_1', label: 'none'}

const authorOf = fields => {
  const {rows} = projectGraph({
    graph: {id: universe, entries: [{id: 'entry_1', title: 'Tea', text: 'Green tea', ...fields}]},
    version: 1,
    origin: 'local',
    scope: `luma-local:${universe}`,
    account: 'account_1',
    workspace: 'workspace_1',
    machine: 'machine_1',
    was: () => null,
    credential: () => false,
    digest: () => 'digest'
  })
  return rows.find(row => row.id === 'entry_1').author
}

const learning = {event: 'event_1', action: 'add', date: 1}

test('the author of a learned entry that no person edited is Luma learning', () => {
  assert.deepEqual(authorOf({learning}), {kind: 'luma', id: 'learning', label: 'Luma'})
})

test('the author of an entry that a person edited or wrote is the owner', () => {
  assert.deepEqual(authorOf({learning: {...learning, edited: true}}), owner)
  assert.deepEqual(authorOf({}), owner)
})

const projected = (graph, was = () => null) =>
  projectGraph({
    graph: {id: universe, entries: [], ...graph},
    version: 1,
    origin: 'local',
    scope: `luma-local:${universe}`,
    account: 'account_1',
    workspace: 'workspace_1',
    machine: 'machine_1',
    was,
    credential: () => false,
    digest: () => 'digest'
  }).rows
const spaces = rows => rows.filter(row => row.kind === 'universe')
const second = '22222222-2222-4222-8222-222222222222'

test('an unnamed first Universe is Personal, is first and is the default until another is chosen', () => {
  const work = {id: second, name: 'Work', entries: [], colour: 'no such'}
  const [first, other] = spaces(projected({universes: [work]}))
  assert.equal(first.title, 'Personal')
  assert.deepEqual([first.body.first, first.body.default, first.body.colour, first.body.shape], [true, true, 'sea', 2])
  assert.deepEqual([other.body.first, other.body.default, other.body.colour], [false, undefined, 'sea'])
  const chosen = spaces(projected({home: second, universes: [work]}))
  assert.deepEqual(
    chosen.map(row => row.body.default),
    [undefined, true]
  )
})

test('Use everywhere is on the row and its guidance only where on, and narrows nothing by itself', () => {
  const entry = {
    id: 'e1',
    title: 'Short',
    text: 'Keep answers short',
    use: 'instruction',
    apply: 'always',
    global: true
  }
  const make = more => projected({members: ['mac'], entries: [{...entry, ...more}]})
  const on = make({everywhere: true}),
    off = make({})
  assert.equal(on[0].body.everywhere, true)
  assert.equal(on.at(-1).body.guidance[0].everywhere, true)
  assert.equal('everywhere' in off[0].body, false)
  assert.equal('everywhere' in off.at(-1).body.guidance[0], false)
  assert.deepEqual(on[0].restrictedTo, ['machine_1'])
})
