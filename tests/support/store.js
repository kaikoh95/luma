// The simulated store of Contract J: the store port over an in-memory log, with its faults.
import assert from 'node:assert/strict'
import {tableNames} from '../../hub/engine-journal.js'

export function createStore({clock, latencyMs = 0, flushMs = 0} = {}) {
  return build({clock, latencyMs, flushMs}, [])
}

function build(options, records) {
  const {clock, latencyMs, flushMs} = options
  let held = false,
    fault = null,
    writer = 0
  const counts = {appends: 0, flushes: 0, bytes: 0}
  const flushAll = () => {
    for (const record of records) record.flushed = true
  }
  const wait = async ms => {
    if (ms > 0) await clock.sleep(ms)
  }

  function read() {
    const entries = [],
      tables = Object.fromEntries(tableNames.map(name => [name, new Map()]))
    for (const {line} of records) {
      const record = JSON.parse(line)
      entries.push(...record.entries)
      for (const {table, id, value} of record.changes) {
        tables[table] ??= new Map()
        if (value === null) tables[table].delete(id)
        else tables[table].set(id, value)
      }
    }
    return {entries, tables}
  }

  function keep(entries, changes) {
    const line = JSON.stringify({entries, changes}) + '\n'
    const record = {line, flushed: false, lost: false}
    records.push(record)
    counts.appends++
    counts.bytes += Buffer.byteLength(line)
    return record
  }

  // The fault that this append meets, if any. `at` counts from the call of fault().
  function due(changes) {
    if (!fault || (fault.holds && !changes.some(change => change.table === fault.holds))) return null
    if (--fault.at > 0) return null
    const {when} = fault
    fault = null
    return when
  }

  async function append({entries = [], changes = [], flush = false}) {
    // The number of the writer that asked. What it left in flight does nothing under the next one.
    const mine = writer
    const still = () => {
      if (!held || writer !== mine) throw new Error('closed')
    }
    still()
    const when = due(changes)
    await wait(latencyMs)
    still()
    const failed = () => new Error('fault: ' + when)
    if (when === 'before') throw failed()
    if (when === 'after-changes') {
      // Two halves apart: the rows landed for good and their entries never did.
      keep([], changes).flushed = true
      throw failed()
    }
    const record = keep(entries, changes)
    record.lost = when === 'lost-unflushed'
    if (when === 'after-entries') throw failed()
    if (flush) {
      await wait(flushMs)
      still()
      flushAll()
      counts.flushes++
    }
    if (when === 'after-flush') throw failed()
    return {seq: entries.at(-1)?.seq ?? null}
  }

  return {
    open() {
      if (held) throw new Error('writer_held')
      held = true
      writer++
      return read()
    },
    append,
    close() {
      if (!held) return
      flushAll()
      held = false
    },
    copy: () =>
      build(
        options,
        records.map(record => ({...record, flushed: true, lost: false}))
      ),
    fault({at = 1, holds = null, when}) {
      fault = {at, holds, when}
    },
    counts: () => ({...counts}),
    bytes: () => Buffer.from(records.map(record => record.line).join('')),
    crash() {
      // A lost record was reported as flushed and was not.
      for (let i = records.length - 1; i >= 0; i--) if (!records[i].flushed || records[i].lost) records.splice(i, 1)
      held = false
    }
  }
}

// What any later container must pass. It uses the store port alone. makeStore() answers a new empty store.
export async function conformance(makeStore) {
  const store = makeStore()
  const empty = store.open()
  assert.deepEqual(empty.entries, [])
  assert.deepEqual(
    Object.values(empty.tables).flatMap(map => [...map]),
    []
  )
  assert.throws(() => store.open(), /writer_held/)

  const entry = seq => ({v: 1, seq, at: seq, type: 'event', name: 'synthetic', value: seq})
  const row = value => ({table: 'notes', id: 'note-1', value})
  await store.append({
    entries: [entry(1), entry(2)],
    changes: [row({id: 'note-1', revision: 1})],
    flush: true
  })
  await store.append({entries: [entry(3)], changes: [], flush: false})
  await store.append({entries: [], changes: [row({id: 'note-1', revision: 2})], flush: false})
  store.close()

  const read = from => {
    const {entries, tables} = from.open()
    from.close()
    return {entries, rows: [...(tables.notes ?? [])]}
  }
  const expected = {
    entries: [entry(1), entry(2), entry(3)],
    rows: [['note-1', {id: 'note-1', revision: 2}]]
  }
  assert.deepEqual(read(store), expected)
  const backup = store.copy()
  assert.deepEqual(read(backup), expected)

  store.open()
  await store.append({entries: [entry(4)], changes: [row(null)], flush: true})
  store.close()
  assert.deepEqual(read(store), {entries: [...expected.entries, entry(4)], rows: []})
  assert.deepEqual(read(backup), expected)
  await assert.rejects(async () => store.append({entries: [entry(5)], changes: [], flush: true}))
}
