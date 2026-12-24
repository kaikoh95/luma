// The store port of Contract J, on the store of the product.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {test} from 'node:test'
import {tableNames} from '../../hub/engine-journal.js'
import {openStore} from '../../hub/engine-store.js'
import {clock, random} from '../support/clock.js'
import {conformance, createStore} from '../support/store.js'
import {tempFolder} from '../support/temp.js'

// Every store that a test made is closed before its folder goes.
function stores(t) {
  const made = []
  const folder = tempFolder(t)
  t.after(() => {
    for (const store of made) store.close()
  })
  const options = {
    key: Buffer.alloc(32, 7),
    id: 'store_1',
    machine: 'machine_1',
    program: 'program_1'
  }
  return (name = 'store') => {
    const store = openStore({...options, file: join(folder, name), random: random(name)})
    made.push(store)
    return store
  }
}

const entry = seq => ({v: 1, seq, at: seq, type: 'event', name: 'synthetic', value: seq})
const put = (id, revision) => ({table: 'notes', id, value: {id, revision}})
const rows = (opened, table = 'notes') => [...opened.tables[table]]

test('a new store opens empty with every named table', t => {
  const opened = stores(t)().open()
  assert.deepEqual(opened.entries, [])
  assert.deepEqual(Object.keys(opened.tables).sort(), [...tableNames].sort())
  assert.ok(Object.values(opened.tables).every(table => table.size === 0))
})

test('a store that was closed and opened gives back every entry in order and the newest row of each ID', async t => {
  const store = stores(t)()
  store.open()
  await store.append({entries: [entry(1), entry(2)], changes: [put('a', 1), put('b', 1)], flush: true})
  await store.append({entries: [entry(3)], changes: [put('a', 2)], flush: false})
  store.close()

  const opened = store.open()
  assert.deepEqual(opened.entries, [entry(1), entry(2), entry(3)])
  assert.deepEqual(rows(opened), [
    ['a', {id: 'a', revision: 2}],
    ['b', {id: 'b', revision: 1}]
  ])
})

test('a row that was taken away is gone after the next opening', async t => {
  const store = stores(t)()
  store.open()
  await store.append({changes: [put('a', 1), put('b', 1)], flush: true})
  await store.append({changes: [{table: 'notes', id: 'a', value: null}], flush: true})
  store.close()
  assert.deepEqual(rows(store.open()), [['b', {id: 'b', revision: 1}]])
})

test('an append that fails in the middle keeps neither its rows nor its entries', async t => {
  const store = stores(t)()
  store.open()
  await store.append({entries: [entry(1)], changes: [put('a', 1)], flush: true})
  // The first row is written before the second is refused: JSON has no form for a BigInt.
  await assert.rejects(
    store.append({
      entries: [entry(2)],
      changes: [put('a', 2), {table: 'notes', id: 'b', value: {id: 'b', revision: 1n}}],
      flush: true
    }),
    TypeError
  )
  store.close()

  const opened = store.open()
  assert.deepEqual(opened.entries, [entry(1)])
  assert.deepEqual(rows(opened), [['a', {id: 'a', revision: 1}]])
})

test('a second handle on an open store gets writer_held, and opens once the first is closed', t => {
  const make = stores(t)
  const first = make()
  const second = make()
  first.open()
  assert.throws(() => second.open(), {message: 'writer_held'})
  first.close()
  assert.deepEqual(second.open().entries, [])
})

test('a closed store refuses every append', async t => {
  const store = stores(t)()
  store.open()
  store.close()
  await assert.rejects(store.append({entries: [entry(1)], flush: true}), {message: 'store_closed'})
  await assert.rejects(store.append({changes: [put('a', 1)], flush: false}), {message: 'store_closed'})
  await assert.rejects(store.append({}), {message: 'store_closed'})
})

test('a copy is a closed store with the same content, and a later write to the original does not reach it', async t => {
  const store = stores(t)()
  store.open()
  await store.append({entries: [entry(1)], changes: [put('a', 1)], flush: true})
  const copy = store.copy()
  t.after(() => copy.close())
  await assert.rejects(copy.append({entries: [entry(2)]}), {message: 'store_closed'})
  await store.append({entries: [entry(2)], changes: [put('a', 2)], flush: true})

  const opened = copy.open()
  assert.deepEqual(opened.entries, [entry(1)])
  assert.deepEqual(rows(opened), [['a', {id: 'a', revision: 1}]])
})

test('the store of the tests and the store of the product pass the same steps of the store port', async t => {
  const make = stores(t)
  let count = 0
  await conformance(() => createStore({clock: clock({at: 1})}))
  await conformance(() => make('conformance-' + count++))
})
