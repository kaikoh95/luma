import {test} from 'node:test'
import assert from 'node:assert/strict'
import {projectGraph} from '../../hub/universe-rows.js'
import {createIndex} from '../../hub/universe-index.js'
import {walk} from '../../hub/universe-walk.js'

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
