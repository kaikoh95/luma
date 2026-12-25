import {test} from 'node:test'
import assert from 'node:assert/strict'
import {drawable} from '../../web/universe-relations.js'

const line = (id, sure = false) => ({id, kind: 'universe-entry', title: id, sure, kept: false})

test('lines are drawn only between things in view, each once, and a kept or sure one is solid', () => {
  const known = new Map([
    ['a', [line('b'), line('gone', true)]],
    ['b', [line('a', true)]],
    ['gone', [line('a', true)]]
  ])
  assert.deepEqual(
    drawable(known, new Set(['a', 'b'])).map(one => [one.key, one.sure]),
    [['a|b', true]]
  )
})

test('no more are drawn than can be read, those of the pressed item first and then the sure ones', () => {
  const ids = Array.from({length: 200}, (_, at) => 'n' + at)
  const known = new Map(ids.slice(1).map((id, at) => [id, [line(ids[at], at === 7)]]))
  const rows = drawable(known, new Set(ids), 'n150', 4)
  assert.equal(rows.length, 4)
  assert.deepEqual(
    rows.slice(0, 2).map(one => one.near),
    [true, true]
  )
  assert.equal(rows[2].sure, true)
})
