import {test} from 'node:test'
import assert from 'node:assert/strict'
import {projectGraph} from '../../hub/universe-rows.js'
import {createIndex} from '../../hub/universe-index.js'
import {clearlyElsewhere, walk} from '../../hub/universe-walk.js'

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const entry = (n, title, more = {}) => ({id: uuid(n), title, text: 'x', themes: [], tags: [], ...more})
const along = (entries, request) => {
  const {rows} = projectGraph({
    graph: {id: uuid(999), entries},
    version: '1',
    origin: 'local',
    scope: 'luma-local:x',
    account: uuid(1),
    workspace: uuid(2),
    machine: 'desk',
    was: () => null,
    credential: () => false,
    digest: () => 'digest'
  })
  const view = {heads: () => rows, row: (_, id) => rows.find(row => row.id === id)}
  return walk({index: createIndex(), view, request, machine: 'desk', allowed: () => true})
}
const titles = found => found.items.map(one => one.row.body.text)

test('what the run does not reach stands nowhere: not named, standing, found or near', () => {
  const found = walk({
    index: createIndex(),
    view: {heads: () => held, row: (_, id) => held.find(row => row.id === id)},
    request: 'the kestrel',
    machine: 'desk',
    references: [{kind: 'universe-entry', id: 'named'}],
    allowed: () => true,
    inside: row => row.id === 'own'
  })
  assert.deepEqual(
    found.items.map(one => one.row.id),
    ['own']
  )
  assert.deepEqual([found.standing, found.near, found.left], [[], [], []])
})

const held = ['own', 'named', 'other'].map(id => ({
  id,
  kind: 'universe-entry',
  revision: 1,
  status: 'known',
  title: 'kestrel ' + id,
  restrictedTo: 'none',
  body: {text: 'kestrel', apply: 'found', foundOn: null, scope: [], tags: [], themes: [], next: []}
}))

test('of two equal entries the newer comes first, and an old standing instruction still goes along', () => {
  const found = along(
    [
      entry(1, 'kestrel', {text: 'old', createdAt: '2025-01-01T00:00:00Z'}),
      entry(2, 'kestrel', {text: 'new', createdAt: '2026-01-01T00:00:00Z'}),
      entry(3, 'Rule', {use: 'instruction', apply: 'always', global: true, createdAt: '2001-01-01T00:00:00Z'})
    ],
    'the kestrel'
  )
  assert.deepEqual(titles(found), ['new', 'old'])
  assert.deepEqual(
    found.standing.map(row => row.id),
    [uuid(3)]
  )
})

test('every entry takes part, but not one kept to being mentioned, nor a lesson whose source is gone', () => {
  const found = along(
    [
      entry(1, 'kestrel', {text: 'editor default', apply: 'mention'}),
      entry(2, 'kestrel', {text: 'asked', apply: 'asked'}),
      entry(3, 'kestrel', {text: 'withdrawn', apply: 'mention', learning: {event: 'les_1'}}),
      entry(4, 'kestrel', {text: 'kept and edited', apply: 'mention', learning: {event: 'les_2', edited: true}})
    ],
    'the kestrel'
  )
  assert.deepEqual(titles(found).sort(), ['editor default', 'kept and edited'])
})

const note = (id, text, more = {}) => ({
  id,
  kind: 'note',
  revision: 1,
  status: 'known',
  title: '',
  author: {kind: 'owner', id: 'a', label: 'none'},
  draftedBy: null,
  withheld: false,
  restrictedTo: 'none',
  body: {text, files: [], updatedAt: '2026-01-01T00:00:00Z'},
  ...more
})
const notesAlong = (notes, request) =>
  walk({
    index: createIndex(),
    view: {
      heads: table => (table === 'notes' ? notes : []),
      row: (_, id) => notes.find(one => one.id === id),
      text: () => null
    },
    request,
    machine: 'desk',
    allowed: () => true
  })

test('a note goes along by itself, but not a withheld one and not one that a connection or an outside source wrote', () => {
  const found = notesAlong(
    [
      note('own', 'Kestrel nest'),
      note('held', 'Kestrel tax', {withheld: true}),
      note('drafted', 'Kestrel mail', {draftedBy: {kind: 'connection', id: 'c', label: 'x'}}),
      note('outside', 'Kestrel page', {author: {kind: 'external', id: 'w', label: 'x'}})
    ],
    'the kestrel'
  )
  assert.deepEqual([...found.items.map(one => one.row.id), ...found.near.map(one => one.id)], ['own'])
})

test('a long note goes along as the passages around the words, at most 4,000 bytes, marked as a part', () => {
  const filler = Array.from({length: 40}, (_, n) => 'Paragraph ' + n + ' ' + 'x '.repeat(150))
  filler[30] = 'The kestrel hunts over the meadow.'
  const found = notesAlong([note('long', ['Kestrel', ...filler].join('\n\n'))], 'kestrel')
  const [{value}] = found.items
  assert.match(value.text, /hunts over the meadow/)
  assert.ok(Buffer.byteLength(value.text) <= 4000)
  assert.deepEqual([value.part, value.id], [true, 'long'])
})

test('a learned preference goes along with a request that shares no word with it', () => {
  const found = along(
    [
      entry(1, 'Short', {text: 'Keep it short.', learning: {event: 'les_1', kind: 'preference'}}),
      entry(2, 'Harbour', {text: 'Moorings.', learning: {event: 'les_2', kind: 'way'}})
    ],
    'the kestrel'
  )
  assert.deepEqual(
    found.items.map(one => [one.row.title, one.how]),
    [['Short', 'lesson']]
  )
})

test('fits asks only when it is clear: two things elsewhere, none here and none in a third Universe', () => {
  const thing = (id, universe, title) => ({
    id,
    kind: 'universe-entry',
    universe,
    revision: 1,
    status: 'known',
    title,
    restrictedTo: 'none',
    body: {text: title, apply: 'found', foundOn: null, scope: [], tags: [], themes: [], next: []}
  })
  const asked = rows => {
    const view = {
      heads: table => (table === 'universes' ? rows : []),
      row: (_, id) => rows.find(row => row.id === id)
    }
    const given = {index: createIndex(), view, request: 'kestrel nest', here: 'work'}
    return clearlyElsewhere({...given, home: row => row.universe, may: () => true})
  }
  const two = [thing('a', 'home', 'kestrel'), thing('b', 'home', 'nest')]
  assert.equal(asked(two), 'home')
  assert.equal(asked(two.slice(0, 1)), null)
  assert.equal(asked([...two, thing('c', 'work', 'kestrel')]), null)
  assert.equal(asked([...two, thing('c', 'garden', 'kestrel')]), null)
  assert.equal(asked([two[0], {...two[1], body: {...two[1].body, everywhere: true}}]), null)
})
