// Contract 5.16, 4: the one index of authored drawings and its two doors, over a view of plain maps.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createDiagramIndex, diagramDoors} from '../../hub/diagram-index.js'
import {findSource, sourceSha, workflowSource} from '../../hub/diagram-source.js'
import {createIsolation} from '../../hub/engine-isolation.js'
import {noteDiagram} from '../../hub/products-diagrams.js'
import {notesKind} from '../../hub/products-notes.js'
import {clock as scripted} from '../support/clock.js'
import {account, drawing, noteRow, tables, workspace, world} from '../support/drawing-notes.js'

const isolation = createIsolation({access: {rights: () => ({universes: 'all'})}})
const requester = {kind: 'coordinator', account: {id: account, standing: 'owner'}, origin: 'none'}
const stranger = {...requester, account: {id: 'another', standing: 'owner'}}
const asked = (more = {}) => ({account, isolation, requester, ...more})

const one = drawing('A box 40 40 132 64 "One"')
const two = drawing('A box 40 40 132 64 "Two"')

const flow = {
  nodes: [
    {id: 'A', kind: 'human', x: 0, y: 0, text: ''},
    {id: 'B', kind: 'luma', x: 0, y: 160, text: ''},
    {id: 'C', kind: 'rectangle', x: 0, y: 320, text: 'Do it', instructions: 'Do the thing'},
    {id: 'D', kind: 'result', x: 0, y: 480, text: ''}
  ],
  edges: [
    {id: 'E1', from: 'A', to: 'B', label: ''},
    {id: 'E2', from: 'B', to: 'C', label: ''},
    {id: 'E3', from: 'C', to: 'D', label: ''}
  ]
}
const workflow = (id, title, extra = {}) => ({
  ...noteRow(id, ''),
  kind: 'automation',
  title,
  body: {mode: 'drawn', drawn: flow},
  ...extra
})

function store(notes = [], automations = []) {
  const made = tables()
  made.apply([
    ...notes.map(row => ({table: 'notes', id: row.id, value: row})),
    ...automations.map(row => ({table: 'automations', id: row.id, value: row}))
  ])
  return made
}
const listed = (index, view, more) => index.page(view, asked(more))
const open = (index, view, row, more = {}) =>
  index.open(view, asked({kind: row.kind, owner: row.owner, diagram: row.diagram, ...more}))

test('ten links to one drawing: one row. A held note, a draft and an answer: none. Without a right: not_found', () => {
  const owning = noteRow('n1', 'Plan\n\n' + one + '\n')
  const linking = Array.from({length: 10}, (_, i) =>
    noteRow('link' + i, 'See [the drawing](luma:note/n1#' + owning.body.diagrams[0].id + ')\n')
  )
  const {view, apply} = store([owning, ...linking])
  apply([
    {table: 'held', id: 'h1', value: {id: 'h1', account, change: {op: 'create', fields: {text: one}}}},
    {table: 'drafts', id: 'd1', value: {...noteRow('d1', one), kind: 'draft'}}
  ])
  const index = createDiagramIndex()
  const found = listed(index, view)
  assert.equal(found.total, 1)
  assert.equal(found.items[0].owner, 'n1')
  assert.equal(open(index, view, found.items[0]).title, 'Plan')
  const denied = {requester: stranger}
  assert.equal(listed(index, view, denied).total, 0)
  assert.equal(open(index, view, found.items[0], denied), null)
  assert.equal(open(index, view, {...found.items[0], owner: 'missing'}), null)
})

test('1,000 notes with 200 drawings: the second page is made without reading a text again', () => {
  let reads = 0
  const notes = Array.from({length: 1000}, (_, i) => {
    const row = noteRow(
      'n' + String(i).padStart(4, '0'),
      i % 5 ? 'Note ' + i : 'Note ' + i + '\n\n' + drawing('A box 40 40 132 64 "' + i + '"') + '\n'
    )
    const {text} = row.body
    Object.defineProperty(row.body, 'text', {get: () => (reads++, text), enumerable: true})
    return row
  })
  const {view} = store(notes)
  const index = createDiagramIndex()
  const first = listed(index, view)
  assert.deepEqual([first.total, first.items.length], [200, 50])
  assert.ok(reads > 0)
  reads = 0
  const second = listed(index, view, {cursor: first.cursor})
  assert.equal(second.items.length, 50)
  assert.notEqual(second.items[0].owner, first.items[0].owner)
  assert.equal(reads, 0)
})

test('rows of notes and drawn workflows carry their kind, type and place, and a list of more adds rows', () => {
  const note = noteRow('n1', 'Release plan\n\n' + one + '\n\n' + two + '\n')
  const {view} = store(
    [note, noteRow('gone', one, {status: 'deleted'}), noteRow('theirs', one, {author: {kind: 'member', id: 'm'}})],
    [workflow('w1', 'Ship it'), workflow('w2', 'Words', {body: {mode: 'instructions'}})]
  )
  const graph = {
    kind: 'universe',
    workspace,
    owner: 'u1',
    diagram: 'main',
    revision: 3,
    title: 'Locked',
    place: 'Locked',
    type: 'graph',
    from: null
  }
  const index = createDiagramIndex({more: [() => [graph]]})
  const [first, second] = note.body.diagrams.map(held => held.id)
  const row = (owner, diagram, more) => ({kind: 'note', workspace, owner, diagram, revision: 1, from: null, ...more})
  const noteOne = row('n1', first, {title: 'Release plan', place: 'Release plan, Diagram 1', type: 'drawing'})
  const noteTwo = row('n1', second, {title: 'Release plan', place: 'Release plan, Diagram 2', type: 'drawing'})
  const made = {
    ...row('w1', 'main', {title: 'Ship it', place: 'Ship it', type: 'workflow'}),
    kind: 'workflow'
  }
  assert.deepEqual(listed(index, view).items, [noteOne, noteTwo, made, graph])
  assert.deepEqual(listed(index, view, {query: 'ship'}).items, [made])
})

test('open gives the present drawing, and none for a drawing that is gone or for a graph', () => {
  const notes = notesKind({clock: scripted({at: 1_800_000_000_000}), diagram: noteDiagram})
  const w = world(notes)
  w.put(noteRow('n1', one + '\n'))
  const [id] = w.note('n1').body.diagrams.map(held => held.id)
  w.edit('n1', text => text.replace('"One"', '"Once"'))
  const index = createDiagramIndex()
  const ref = {kind: 'note', owner: 'n1', diagram: id}
  const [row] = listed(index, w.view).items
  assert.deepEqual(open(index, w.view, ref), {source: one.replace('"One"', '"Once"'), revision: 2, title: row.title})
  assert.equal(open(index, w.view, {...ref, diagram: 'gone'}), null)
  assert.equal(open(index, w.view, {kind: 'universe', owner: 'u1', diagram: 'main'}), null)
})

test('diagrams.open of a workflow gives the source that findSource finds again after it was put into a note', () => {
  const clock = scripted({at: 1_800_000_000_000})
  const w = world(notesKind({clock, diagram: noteDiagram}), clock)
  w.apply([{table: 'automations', id: 'w1', value: workflow('w1', 'Ship it')}])
  w.put(noteRow('n1', 'Copy\n'))
  const index = createDiagramIndex()
  const {source} = open(index, w.view, {kind: 'workflow', owner: 'w1', diagram: 'main'})
  assert.equal(source, workflowSource(flow))
  const found = () => findSource(w.view, {account, sha: sourceSha(source), mayRead: () => true})
  const from = {kind: 'workflow', owner: 'w1', diagram: 'main', revision: 1}
  assert.deepEqual(found(), from)
  const drafted = w.draft('n1', [{op: 'append', text: source + '\n'}])
  assert.equal(w.save(drafted.draft).ok, true)
  assert.deepEqual(w.note('n1').body.diagrams[0].from, from)
  const rows = listed(index, w.view).items
  assert.deepEqual(rows.find(row => row.kind === 'note').from, from)
})

test('search finds each word in title or place, the order is that of the contract, and a row that comes in between two pages moves none twice', () => {
  const at = (row, updatedAt) => ({...row, body: {...row.body, updatedAt}})
  const old = at(noteRow('n-old', 'Release plan\n\n' + one + '\n\n' + two + '\n'), '2026-01-01T00:00:00.000Z')
  const fresh = at(noteRow('n-new', 'Rollout\n\n' + one + '\n'), '2026-03-01T00:00:00.000Z')
  const same = at(noteRow('n-also', 'Also\n\n' + one + '\n'), '2026-03-01T00:00:00.000Z')
  const made = store([old, fresh, same], [workflow('w-b', 'Beta flow'), workflow('w-a', 'Alpha flow')])
  const graph = {kind: 'universe', workspace, owner: 'u1', diagram: 'main', revision: 1}
  const index = createDiagramIndex({more: [() => [{...graph, title: 'Zed', place: 'Zed', type: 'graph', from: null}]]})
  const names = page => page.items.map(row => row.owner + (row.kind === 'note' ? ':' + row.place : ''))
  const order = [
    'n-also:Also',
    'n-new:Rollout',
    'n-old:Release plan, Diagram 1',
    'n-old:Release plan, Diagram 2',
    'w-a',
    'w-b',
    'u1'
  ]
  assert.deepEqual(names(listed(index, made.view)), order)
  const finds = query => names(listed(index, made.view, {query}))
  assert.deepEqual(finds('PLAN release'), order.slice(2, 4))
  assert.deepEqual(finds('diagram  2'), [order[3]])
  assert.deepEqual(finds('\uff22eta'), ['w-b'])
  assert.deepEqual(finds('release flow'), [])

  const first = listed(index, made.view, {limit: 3})
  assert.equal(first.total, 7)
  made.apply([
    {table: 'notes', id: 'n-top', value: at(noteRow('n-top', one), '2026-05-01T00:00:00.000Z')},
    {table: 'automations', id: 'w-0', value: workflow('w-0', 'Aardvark')}
  ])
  const second = listed(index, made.view, {limit: 3, cursor: first.cursor})
  const third = listed(index, made.view, {limit: 3, cursor: second.cursor})
  assert.deepEqual(names(second), ['n-old:Release plan, Diagram 2', 'w-0', 'w-a'])
  assert.deepEqual(names(third), ['w-b', 'u1'])
  assert.equal(third.cursor, null)
  assert.equal(second.total, 9)
})

test('the two doors list and open for the owner and say 404 alike, and take no other field', () => {
  const {view} = store([noteRow('n1', 'Plan\n\n' + one + '\n')])
  const host = {machine: 'mac', parts: {isolation}}
  const doors = diagramDoors()
  const run = (name, input, who = requester) =>
    doors[name].run({view, host, channel: {via: 'app', account: {id: account}}, requester: who, input})
  assert.ok(Object.isFrozen(doors))
  for (const name of ['diagrams.list', 'diagrams.open'])
    assert.deepEqual([doors[name].read, doors[name].lane({}), doors[name].long], [true, null, false])
  const [row] = run('diagrams.list', {}).items
  const ref = {kind: row.kind, owner: row.owner, diagram: row.diagram}
  assert.equal(run('diagrams.open', ref).source, one)
  const notFound = {code: 'not_found', status: 404}
  assert.throws(() => run('diagrams.open', ref, stranger), notFound)
  assert.throws(() => run('diagrams.open', {...ref, owner: 'none'}), notFound)
  const invalid = {code: 'invalid_input', status: 400}
  assert.throws(() => run('diagrams.list', {account: 'x'}), invalid)
  assert.throws(() => run('diagrams.list', {limit: 51}), invalid)
  assert.throws(() => run('diagrams.list', {cursor: 'x'}), invalid)
  assert.throws(() => run('diagrams.open', {...ref, kind: 'chat'}), invalid)
  assert.throws(() => run('diagrams.open', {...ref, revision: 1}), invalid)
})
