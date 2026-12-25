import {test} from 'node:test'
import assert from 'node:assert/strict'
import {linesOf, pairOf, themeFor} from '../../hub/relations.js'
import {createIndex} from '../../hub/universe-index.js'
import {walk} from '../../hub/universe-walk.js'

const row = (id, title, text, more = {}) => ({
  id,
  kind: 'universe-entry',
  revision: 1,
  status: 'known',
  title,
  author: {kind: 'owner', id: 'a', label: 'none'},
  draftedBy: null,
  withheld: false,
  restrictedTo: 'none',
  body: {text, apply: 'found', tags: [], themes: [], sources: [], next: [], scope: []},
  ...more
})
const themed = (id, title) => {
  const made = row(id, title, 'x')
  made.body.themes = ['Sailing']
  return made
}
function viewOf(rows, settings = {}) {
  return {
    heads: table => (table === 'universes' ? rows : []),
    row: (_, id) => rows.find(one => one.id === id),
    setting: name => settings[name]
  }
}
const lines = (rows, id, settings) => {
  const view = viewOf(rows, settings)
  const index = createIndex()
  index.fresh(view)
  return linesOf({view, index, id}).map(one => [one.row.id, one.sure])
}

const rows = [
  row('a', 'Regatta', 'Bring the Harbour checklist and see @Universe[00000000-0000-4000-8000-000000000001]'),
  row('b', 'Harbour checklist', 'Moorings.'),
  row('00000000-0000-4000-8000-000000000001', 'Tides', 'High at noon.'),
  row('w', 'Secret berth', 'x', {withheld: true}),
  row('m', 'Asked only', 'The Harbour checklist.', {body: {text: 'The Harbour checklist.', apply: 'named'}})
]

test('a mention is sure and a name is likely, kept makes it sure, and a removed one never returns', () => {
  assert.deepEqual(lines(rows, 'a').sort(), [
    ['00000000-0000-4000-8000-000000000001', true],
    ['b', false]
  ])
  assert.deepEqual(lines(rows, 'b'), [['a', false]])
  assert.deepEqual(lines(rows, 'b', {'lines.kept': [pairOf('a', 'b')]}), [['a', true]])
  assert.deepEqual(lines(rows, 'b', {'lines.removed': [pairOf('b', 'a')]}), [])
})

test('the walk follows a line one step, behind a match, never to a withheld or mention-only entry', () => {
  const view = viewOf([...rows, row('s', 'Skipper', 'Ask about the Secret berth and the Asked only page.')])
  const found = walk({index: createIndex(), view, request: 'regatta skipper', machine: 'desk', allowed: () => true})
  const hows = Object.fromEntries(found.items.map(one => [one.row.id, one.how]))
  assert.deepEqual(hows, {a: 'match', s: 'match', b: 'line', '00000000-0000-4000-8000-000000000001': 'line'})
  assert.equal(found.items.at(-1).how, 'line')
})

test('a theme that two lines share is suggested for an item that is not in it', () => {
  const near = [themed('b', 'Harbour checklist'), themed('c', 'Mooring ropes')]
  assert.equal(
    themeFor(
      row('a', 'x', 'x'),
      near.map(one => ({row: one}))
    ),
    'Sailing'
  )
  assert.equal(themeFor(row('a', 'x', 'x'), [{row: near[0]}]), null)
})
