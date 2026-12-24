// Contract 5.22, STORAGE: one item for one thing, over a view of plain maps. Rows of Universes and clips are handed in.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createDiagramIndex} from '../../hub/diagram-index.js'
import {createIsolation} from '../../hub/engine-isolation.js'
import {notesDoors} from '../../hub/notes-door.js'
import {createStorageCatalogue, storageDoors} from '../../hub/storage-catalogue.js'
import {account, drawing, noteRow, tables, workspace} from '../support/drawing-notes.js'

const isolation = createIsolation({access: {rights: () => ({universes: 'all'})}})
const requester = {kind: 'coordinator', account: {id: account, standing: 'owner'}, origin: 'none'}
const portal = {...requester, kind: 'web'}
const memberId = '33333333-3333-4333-8333-333333333333'
const member = {kind: 'device', account: {id: memberId, standing: 'member'}, origin: 'none'}
const places = () => ({
  mac: {name: 'Studio', here: true, online: true},
  far: {name: 'Laptop', here: false, online: false}
})
const here = {machine: 'mac', name: 'Studio', online: true}
const limit = 256 * 1024 * 1024

const one = drawing('A box 40 40 132 64 "One"')
const at = (row, updatedAt) => ({...row, body: {...row.body, updatedAt}})

const media = (id, note, body, marks = {}) => ({
  ...noteRow(id, ''),
  kind: 'media',
  title: body.name,
  body: {transcript: null, sha: 'raw_' + id, raw: 'raw_' + id, pieces: 1, note, anchor: null, sound: null, ...body},
  ...marks
})
const upload = (id, more) => ({
  id,
  workspace,
  account,
  device: 'app-1',
  note: 'n1',
  file: 'file_' + id,
  name: 'Cut take.m4a',
  mime: 'audio/mp4',
  size: 500_000,
  raw: 'raw',
  pieces: 2,
  got: ['raw0', null],
  state: 'paused',
  reason: null,
  anchor: null,
  sound: true,
  duration: null,
  block: null,
  ...more
})
const clip = (id, more = {}) => ({
  form: 'clip',
  id,
  revision: 1,
  account,
  workspace,
  device: 'phone',
  kind: 'image',
  text: null,
  name: id + '.png',
  mime: 'image/png',
  size: 100,
  fingerprint: 'f',
  file: {id, name: id + '.png', size: 100, raw: 'r', pieces: 1},
  createdAt: '2026-02-01T00:00:00.000Z',
  ...more
})
const graph = (owner, title, more = {}) => ({
  kind: 'universe',
  workspace,
  owner,
  diagram: owner,
  revision: 1,
  title,
  place: title,
  type: 'graph',
  from: null,
  ...more
})
const workflow = (id, title) => ({
  ...noteRow(id, ''),
  kind: 'automation',
  title,
  body: {
    mode: 'drawn',
    drawn: {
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
  }
})

// A store of rows by table, and a catalogue over it with what is handed in.
function world(rows = {}, {universes = [], clips = []} = {}) {
  const made = tables()
  const put = (table, ...values) => made.apply(values.map(value => ({table, id: value.id, value})))
  for (const [table, values] of Object.entries(rows)) put(table, ...values)
  const catalogue = createStorageCatalogue({
    index: createDiagramIndex(),
    universes: [() => universes],
    clips: (_view, who) => clips.filter(held => held.account === who),
    isolation,
    places
  })
  const page = (more = {}) => catalogue.page(made.view, {account, isolation, requester, ...more})
  return {...made, put, catalogue, page, clips}
}
const ids = found => found.items.map(item => item.id)

test('a recording in a note, on two replicas and named by a chat: one item, its size once', () => {
  const note = {...noteRow('n1', 'Meeting\n'), title: 'Meeting'}
  note.body.files = ['f1']
  const take = media('f1', 'n1', {type: 'audio/mp4', name: 'Take.m4a', kind: 'audio', size: 5000, sound: true})
  const replica = id => ({id, workspace, account, publicKey: 'k', via: 'relay', cursor: 0, state: 'active'})
  const chat = {...noteRow('c1', ''), kind: 'chat', body: {rows: [{author: 'owner', text: 'See f1', at: 1}], turns: []}}
  const w = world({
    notes: [note, noteRow('n2', 'It is in [Take](luma:note/n1#f1)\n')],
    media: [take],
    replicas: [replica('r1'), replica('r2')],
    chats: [chat]
  })
  const found = w.page()
  assert.deepEqual(found.items, [
    {
      id: 'recording:f1',
      kind: 'recording',
      title: 'Take.m4a',
      from: {kind: 'note', id: 'n1', title: 'Meeting'},
      state: 'saved',
      size: 5000,
      physical: 5000,
      at: null,
      note: null,
      open: {
        v: 1,
        kind: 'note',
        workspace,
        id: 'n1',
        universe: null,
        revision: null,
        sub: 'f1',
        label: 'Take.m4a'
      },
      acts: [],
      place: here
    }
  ])
  assert.equal(found.total, 1)
  assert.deepEqual(found.usage, {
    logical: 5000,
    unknown: 0,
    physical: 5000,
    byKind: {recording: {count: 1, logical: 5000}},
    quota: {clips: {used: 0, limit}}
  })
})

test('A owns a drawing, B refers to it, and both link each other: one item, owned by A', () => {
  const a = {...noteRow('note-a', 'Plan\n\n' + one + '\n\nSee [B](luma:note/note-b)\n'), title: 'Plan'}
  const b = noteRow('note-b', 'See [the drawing](luma:note/note-a#' + a.body.diagrams[0].id + ')\n')
  const found = world({notes: [a, b]}).page()
  assert.equal(found.total, 1)
  const [item] = found.items
  assert.equal(item.id, 'diagram:note-a:' + a.body.diagrams[0].id)
  assert.deepEqual(item.from, {kind: 'note', id: 'note-a', title: 'Plan'})
  assert.equal(item.size, Buffer.byteLength(one))
  assert.deepEqual([item.open.kind, item.open.id], ['diagram', a.body.diagrams[0].id])
})

test('a copy in B: two items. After the right to A is gone its item is gone and the one of B names nothing of A', () => {
  const a = {...noteRow('note-a', 'Secret plan\n\n' + one + '\n'), title: 'Secret plan'}
  const b = {...noteRow('note-b', 'Copy\n\n' + one + '\n'), title: 'Copy'}
  b.body.diagrams[0].from = {kind: 'note', owner: 'note-a', diagram: a.body.diagrams[0].id, revision: 1}
  const w = world({notes: [a, b]})
  const both = w.page()
  assert.deepEqual(both.items.map(item => item.from.id).sort(), ['note-a', 'note-b'])
  assert.equal(both.usage.logical, 2 * Buffer.byteLength(one))

  w.put('notes', {...a, restrictedTo: ['another-machine']})
  const left = w.page()
  assert.deepEqual(ids(left), ['diagram:note-b:' + b.body.diagrams[0].id])
  assert.deepEqual(left.items[0].from, {kind: 'note', id: 'note-b', title: 'Copy'})
  assert.equal(/note-a|Secret/.test(JSON.stringify(left)), false)
})

test('a draft, a saved take and an upload that was cut each have their state, and only the second is saved', () => {
  const note = at({...noteRow('n1', 'Words\n'), title: 'Words'}, '2026-03-01T00:00:00.000Z')
  note.body.draft = true
  note.body.files = ['f1']
  const w = world({
    notes: [note],
    media: [media('f1', 'n1', {type: 'audio/mp4', name: 'Saved.m4a', kind: 'audio', size: 900, sound: false})],
    // One that is done is the media row and no second item.
    uploads: [upload('up1'), upload('up0', {file: 'f1', state: 'done'}), upload('up2', {state: 'discarded'})]
  })
  const found = w.page()
  assert.deepEqual(
    found.items.map(item => [item.id, item.state, item.size]),
    [
      ['draft:n1', 'draft', 6],
      ['recording:f1', 'saved', 900],
      ['recording:up1', 'recoverable', 500_000]
    ]
  )
  assert.equal(found.items[2].physical, 384 * 1024)
  assert.deepEqual(ids(w.page({state: 'saved'})), ['recording:f1'])
  assert.deepEqual(ids(w.page({state: 'recoverable'})), ['recording:up1'])
})

test('a machine that is offline: unknown, counted in usage.unknown, and never 0', () => {
  const w = world({}, {universes: [graph('u-far', 'Far graph', {machine: 'far'}), graph('u-here', 'Near graph')]})
  const found = w.page()
  const [far, near] = found.items
  assert.deepEqual(
    [far.id, far.state, far.size, far.note, far.place],
    ['universe:u-far', 'unknown', null, 'offline', {machine: 'far', name: 'Laptop', online: false}]
  )
  assert.deepEqual([near.state, near.size, near.note, near.place], ['saved', null, 'locked', here])
  assert.deepEqual([found.usage.unknown, found.usage.logical], [2, 0])
  assert.deepEqual(found.usage.byKind, {universe: {count: 2, logical: 0}})
  assert.deepEqual(ids(w.page({state: 'unknown'})), ['universe:u-far'])
})

test('a member sees the own items alone, no Universe and no physical size. A withheld one is not there over the relay', () => {
  const theirs = {account: memberId, author: {kind: 'member', id: memberId, label: 'none'}}
  const draft = (id, marks) => {
    const row = noteRow(id, 'Draft of ' + id + '\n', marks)
    row.body.draft = true
    return row
  }
  const w = world(
    {
      notes: [draft('own', theirs), draft('owners'), draft('held', {withheld: true})],
      media: [media('f-own', 'own', {type: 'image/png', name: 'Own.png', kind: 'image', size: 70}, theirs)]
    },
    {universes: [graph('u1', 'Graph')], clips: [clip('c-own', {account: memberId}), clip('c-owners')]}
  )
  const seen = w.page({account: memberId, requester: member})
  assert.deepEqual(ids(seen), ['clip:c-own', 'attachment:f-own', 'draft:own'])
  assert.equal(
    seen.items.some(item => item.physical !== null),
    false
  )
  assert.equal(seen.usage.physical, null)
  assert.deepEqual(seen.usage.quota, {clips: {used: 100, limit}})
  assert.deepEqual(ids(w.page()), ['clip:c-owners', 'draft:held', 'draft:owners', 'universe:u1'])

  const doors = storageDoors({catalogue: w.catalogue})
  const over = (via, who) =>
    doors['storage.list'].run({
      view: w.view,
      host: {machine: 'mac', parts: {isolation}},
      channel: {via, account: {id: account, standing: 'owner'}},
      requester: who,
      input: {kinds: ['draft']}
    })
  assert.deepEqual(ids(over('app', requester)), ['draft:held', 'draft:owners'])
  assert.deepEqual(ids(over('portal', portal)), ['draft:owners'])
})

test('2,000 items: 50 in an answer, the search finds the last one, and an item that came in between moves no page', () => {
  const start = 1_767_225_600_000
  const clips = Array.from({length: 2000}, (_, i) =>
    clip('c' + String(i).padStart(4, '0'), {
      createdAt: start + (2000 - i) * 60_000,
      ...(i === 1999 ? {name: 'needle.png'} : {})
    })
  )
  const w = world({}, {clips})
  const first = w.page()
  assert.deepEqual([first.items.length, first.total], [50, 2000])
  assert.deepEqual([first.items[0].id, first.items[49].id], ['clip:c0000', 'clip:c0049'])
  assert.deepEqual([first.usage.logical, first.usage.byKind.clip.count], [200_000, 2000])
  assert.deepEqual(ids(w.page({query: 'NEEDLE'})), ['clip:c1999'])

  w.clips.push(clip('newest', {createdAt: start + 3000 * 60_000}))
  const second = w.page({cursor: first.cursor})
  assert.deepEqual([second.items[0].id, second.items[49].id, second.total], ['clip:c0050', 'clip:c0099', 2001])
  assert.throws(() => w.page({limit: 51}), {code: 'invalid_input', status: 400})
  assert.throws(() => w.page({cursor: 'x'}), {code: 'invalid_input', status: 400})
})

test('an act with door names an entry that exists in the doors of its product, with an input that this entry takes but for device. A clip has the act of today for the app and none for the portal. Every other kind has none', async () => {
  const note = {...noteRow('n1', 'Words\n'), title: 'Words'}
  note.body.draft = true
  const w = world(
    {notes: [note, noteRow('n2', one + '\n')], uploads: [upload('up1')]},
    {universes: [graph('u1', 'Graph')], clips: [clip('c1')]}
  )
  const found = w.page()
  const byKind = Object.fromEntries(found.items.map(item => [item.kind, item]))
  assert.deepEqual(Object.keys(byKind).sort(), ['clip', 'diagram', 'draft', 'recording', 'universe'])

  const taken = []
  const host = {uploads: {choose: (channel, input) => (taken.push([channel.device, input]), {ok: true})}}
  const channel = {via: 'app', account: {id: account, standing: 'owner'}, workspace}
  assert.deepEqual(
    byKind.recording.acts.map(act => act.verb),
    ['recover', 'delete']
  )
  for (const act of byKind.recording.acts) {
    assert.equal(typeof act.says, 'string')
    assert.equal(Object.hasOwn(act.call.input, 'device'), false)
    const entry = notesDoors[act.call.door]
    assert.ok(entry)
    await entry.run({view: w.view, host, channel, input: {...act.call.input, device: 'app-1'}})
  }
  assert.deepEqual(taken, [
    ['app-1', {upload: 'up1', choice: 'attach', note: 'n1'}],
    ['app-1', {upload: 'up1', choice: 'discard', note: 'n1'}]
  ])

  assert.deepEqual(
    byKind.clip.acts.map(act => [act.verb, act.call]),
    [['delete', {today: 'clipboard', data: {delete: 'c1'}}]]
  )
  assert.equal(byKind.clip.open, null)
  assert.deepEqual(w.page({requester: portal, kinds: ['clip']}).items[0].acts, [])
  for (const kind of ['diagram', 'draft', 'universe']) assert.deepEqual(byKind[kind].acts, [])
})

test('each kind has its state, size, place and quota, and a kind, a state and a word narrow list and usage alike', () => {
  const note = {...noteRow('n1', 'Words\n'), title: 'Words'}
  note.body.files = ['f1']
  const chat = {...noteRow('c1', ''), kind: 'chat', title: 'Trip', body: {rows: [], turns: [], files: ['file_1']}}
  const file = {...noteRow('file_1', ''), kind: 'file', body: {chat: 'c1', name: 'list.txt', text: 'bread', sha: 's'}}
  const stored = {...noteRow('u1', ''), kind: 'universe', body: {files: [{id: 'g', name: 'graph.json', size: 300}]}}
  const w = world(
    {
      notes: [note],
      media: [media('f1', 'n1', {type: 'image/png', name: 'Photo.png', kind: 'image', size: 70})],
      automations: [workflow('w1', 'Ship it')],
      chats: [chat],
      files: [file, {...file, id: 'file_gone', status: 'deleted'}],
      universes: [stored]
    },
    {universes: [graph('u1', 'Graph')], clips: [clip('c1'), clip('words', {kind: 'text', text: 'hello', file: null})]}
  )
  const found = w.page()
  assert.deepEqual(
    found.items.map(item => [item.id, item.state, item.size, item.place.machine]),
    [
      ['clip:c1', 'saved', 100, 'mac'],
      ['attachment:f1', 'saved', 70, 'mac'],
      ['chat file:file_1', 'saved', 5, 'mac'],
      ['universe:u1', 'saved', 300, 'mac'],
      ['workflow:w1', 'saved', found.items[4].size, 'mac']
    ]
  )
  assert.ok(found.items[4].size > 0)
  assert.deepEqual(found.items[2].from, {kind: 'chat', id: 'c1', title: 'Trip'})
  assert.deepEqual(
    found.items.map(item => item.open?.kind ?? null),
    [null, 'note', 'file', 'universe', 'automation']
  )
  assert.deepEqual(found.usage.quota, {clips: {used: 100, limit}})
  assert.equal(found.usage.physical, 470)

  const narrowed = w.page({kinds: ['attachment', 'universe'], query: 'photo'})
  assert.deepEqual(ids(narrowed), ['attachment:f1'])
  assert.deepEqual(narrowed.usage.byKind, {attachment: {count: 1, logical: 70}})
  assert.deepEqual(ids(w.page({query: 'trip'})), ['chat file:file_1'])
  assert.throws(() => w.page({kinds: ['note']}), {code: 'invalid_input'})
  assert.throws(() => w.page({state: 'gone'}), {code: 'invalid_input'})
})

test('the door reads and takes no lane, takes no other field, and is not there for a connection', () => {
  const w = world({}, {clips: [clip('c1')]})
  const entry = storageDoors({catalogue: w.catalogue})['storage.list']
  assert.deepEqual([entry.read, entry.lane({}), entry.long, entry.through], [true, null, false, null])
  const run = (input, who = requester) =>
    entry.run({
      view: w.view,
      host: {machine: 'mac', parts: {isolation}},
      channel: {via: 'app', account: {id: account, standing: 'owner'}},
      requester: who,
      input
    })
  assert.deepEqual(ids(run({})), ['clip:c1'])
  assert.deepEqual(ids(run({kinds: null, state: null, query: null, cursor: null, limit: 10})), ['clip:c1'])
  assert.throws(() => run({account: 'x'}), {code: 'invalid_input', status: 400})
  assert.throws(() => run({limit: 51}), {code: 'invalid_input', status: 400})
  const connection = {...requester, kind: 'connection', origin: {connection: 'con_1', grant: 1}}
  assert.throws(() => run({}, connection), {code: 'not_found', status: 404})
})
