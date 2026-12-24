// Contract 5.16, 4, in the page: the Existing diagram rows of web/workflows.js over diagrams.list and diagrams.open.
// The two doors and the kind of notes are the real ones, over a view of plain maps.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {diagramDoors} from '../../hub/diagram-index.js'
import {createIsolation} from '../../hub/engine-isolation.js'
import {noteDiagram} from '../../hub/products-diagrams.js'
import {notesKind} from '../../hub/products-notes.js'
import {format} from '../../web/references.js'
import {clock as scripted} from '../support/clock.js'
import {account, drawing, noteRow, workspace, world} from '../support/drawing-notes.js'

import {fakeDocument, flush} from './dom.js'

globalThis.document = fakeDocument({markup: true})
globalThis.requestAnimationFrame = run => setImmediate(run)
globalThis.cancelAnimationFrame = () => {}
const {drawingRows, mentionField} = await import('../../web/workflows.js')

const isolation = createIsolation({access: {rights: () => ({universes: 'all'})}})
const requester = {kind: 'coordinator', account: {id: account, standing: 'owner'}, origin: 'none'}
const boxed = label => drawing(`A box 40 40 132 64 "${label}"`)

// A CLIENT whose call goes through the two doors, and that keeps what was asked and what came back.
function opened(notes) {
  const clock = scripted({at: 1_800_000_000_000})
  const w = world(notesKind({clock, diagram: noteDiagram}), clock)
  w.put(...notes)
  const doors = diagramDoors()
  const host = {machine: 'mac', parts: {isolation}}
  const calls = []
  const engine = {
    async call(entry, input) {
      const value = doors[entry].run({
        view: w.view,
        host,
        channel: {via: 'app', account: {id: account}},
        requester,
        input
      })
      calls.push({entry, input, value})
      return value
    }
  }
  return {w, engine, calls}
}
const identity = item => [item.row.kind, item.row.workspace, item.row.owner, item.row.diagram].join(' ')

test('the picker lists each drawing once with its note and place, by pages, and reads no whole note', async () => {
  const notes = Array.from({length: 60}, (_, at) => {
    const id = 'n' + String(at).padStart(2, '0')
    return {...noteRow(id, `Plan ${at}\n\n${boxed('Step ' + at)}\n`), title: 'Plan ' + at}
  })
  notes.push({...noteRow('two', `Two\n\n${boxed('First')}\n\nBetween\n\n${boxed('Second')}\n`), title: 'Two'})
  const {engine, calls} = opened(notes)
  const picker = drawingRows(engine)
  const first = await picker.first('')
  assert.equal(first.length, 50)
  assert.equal(picker.more(), true)
  const rest = await picker.next()
  assert.equal(picker.more(), false)
  const rows = [...first, ...rest]
  assert.equal(rows.length, 62)
  assert.equal(new Set(rows.map(identity)).size, 62)
  assert.equal(calls[0].value.total, 62)
  for (const row of rows) assert.deepEqual([row.kind, row.name, row.detail], ['Diagram', row.row.title, row.row.place])
  assert.deepEqual(
    rows.filter(row => row.row.owner === 'two').map(row => row.detail),
    ['Two, Diagram 1', 'Two, Diagram 2']
  )
  // Two calls of the list and nothing else: no note was opened, and no answer holds a text or a source.
  assert.deepEqual(
    calls.map(call => [call.entry, Object.keys(call.input).sort().join()]),
    [
      ['diagrams.list', 'limit,query'],
      ['diagrams.list', 'cursor,limit,query']
    ]
  )
  for (const call of calls)
    for (const row of call.value.items)
      assert.deepEqual([row.text, row.source, row.body], [undefined, undefined, undefined])
  const found = await drawingRows(engine).first('two diagram 2')
  assert.deepEqual(
    found.map(row => row.detail),
    ['Two, Diagram 2']
  )
})

test('insert gives a copy with a new ID that names where it came from. A link to it makes no row', async () => {
  const source = boxed('One')
  const {w, engine, calls} = opened([
    {...noteRow('n1', `Plan\n\n${source}\n`), title: 'Plan'},
    {...noteRow('n2', 'Copy\n'), title: 'Copy'}
  ])
  const picker = drawingRows(engine)
  const [row] = await picker.first('plan')
  const item = await picker.open(row)
  assert.deepEqual(calls.at(-1).input, {kind: 'note', owner: 'n1', diagram: row.row.diagram})
  assert.deepEqual([item.kind, item.id, item.text, item.revision], ['Diagram', row.row.diagram, source, 1])
  // The note editor puts item.text into the note as it stands, and the coordinator gives the new block its ID.
  const drafted = w.draft('n2', [{op: 'append', text: item.text + '\n'}])
  assert.equal(w.save(drafted.draft).ok, true)
  const [copy] = w.note('n2').body.diagrams
  assert.notEqual(copy.id, row.row.diagram)
  assert.deepEqual(copy.from, {kind: 'note', owner: 'n1', diagram: row.row.diagram, revision: 1})
  const listed = await drawingRows(engine).first('')
  assert.deepEqual(listed.map(identity).sort(), [
    `note ${workspace} n1 ${row.row.diagram}`,
    `note ${workspace} n2 ${copy.id}`
  ])
  assert.deepEqual(listed.find(one => one.row.owner === 'n2').row.from, copy.from)
  // A reference to the copy in a third note is a link, and the index gets no row for it.
  const link = format({
    v: 1,
    kind: 'diagram',
    workspace,
    id: copy.id,
    universe: null,
    revision: null,
    sub: null,
    label: 'Copy, Diagram 1'
  })
  w.put({...noteRow('n3', `See ${link}\n`), title: 'Links'})
  assert.equal((await drawingRows(engine).first('')).length, 2)
  // A drawing that is gone is not found, and the picker then says so in place of an insert.
  w.put({...noteRow('n1', 'Plan\n', {revision: 2}), title: 'Plan'})
  await assert.rejects(picker.open(row), {code: 'not_found'})
})

// The search field of the dialog Existing diagram, as the note editor mounts it.
function menuOf(t, options) {
  t.mock.timers.enable({apis: ['setTimeout']})
  const field = document.createElement('input')
  document.body.append(field)
  const chosen = []
  const references = Object.assign(() => [], {notes: async (...asked) => (references.asked.push(asked), []), asked: []})
  const picker = mentionField(field, {
    references,
    inlineSearch: true,
    searchKind: 'Diagram',
    chooseReference: (_from, _to, _value, item) => chosen.push(item),
    ...options
  })
  document.body.append(picker.element)
  const rows = () => picker.element.querySelectorAll('[role=option]')
  const open = async () => {
    picker.open('Diagram')
    t.mock.timers.tick(220)
    await flush()
  }
  return {field, picker, references, chosen, rows, open}
}

test('the menu shows a page of the index, turns the page at its last row, and hands the opened drawing on', async t => {
  const notes = Array.from({length: 51}, (_, at) => {
    const id = 'n' + String(at).padStart(2, '0')
    return {...noteRow(id, `Plan ${at}\n\n${boxed('Step ' + at)}\n`), title: 'Plan ' + at}
  })
  const {engine, calls} = opened(notes)
  const menu = menuOf(t, {engine})
  await menu.open()
  assert.equal(menu.rows().length, 50)
  assert.deepEqual(menu.references.asked, [])
  for (let step = 0; step < 49; step++)
    menu.field.dispatchEvent(Object.assign(new Event('keydown', {cancelable: true}), {key: 'ArrowDown'}))
  await flush()
  assert.equal(menu.rows().length, 51)
  assert.equal(menu.rows()[49].getAttribute('aria-selected'), 'true')
  menu.rows()[50].click()
  await flush()
  const last = calls.at(-1)
  assert.equal(last.entry, 'diagrams.open')
  assert.deepEqual(menu.chosen, [
    {
      kind: 'Diagram',
      id: last.input.diagram,
      name: last.value.title,
      detail: last.value.title,
      text: last.value.source,
      revision: 1
    }
  ])
})

test('without the client the menu asks the notes of today for drawings, as it does now', async t => {
  const menu = menuOf(t, {})
  await menu.open()
  assert.equal(menu.references.asked.length, 1)
  assert.deepEqual([menu.references.asked[0][0], menu.references.asked[0][2]], ['', true])
  assert.equal(menu.rows().length, 0)
})
