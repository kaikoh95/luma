// Contract 5.11, 3: the entries of notes at the door of Contract 5.1, over a real host in a temporary folder.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openEngine} from '../../hub/cutover.js'
import {createProducts} from '../../hub/engine-products.js'
import {hostSecrets} from '../../hub/host-secrets.js'
import {createNotesDoors, notesDoors} from '../../hub/notes-door.js'
import {spanOf} from '../../hub/workspace-texts.js'
import * as vault from '../../web/workspace-crypto.js'
import {noteWireBytes} from '../../web/note-lines.js'
import {clock as scripted, random} from '../support/clock.js'
import {tempFolder} from '../support/temp.js'

const account = '11111111-1111-4111-8111-111111111111',
  workspace = '22222222-2222-4222-8222-222222222222',
  pairing = 'pair_1',
  app = 'app-1'
const owner = Object.freeze({kind: 'owner', id: 'none', label: 'none'})
const RELAY_ANSWER = 786_432

async function world(t) {
  const dir = tempFolder(t),
    clock = scripted({at: 1_800_000_000_000})
  const opened = await openEngine({
    dir,
    engine: {
      classes: {notes: 'v1'},
      account,
      workspace,
      program: 'test',
      ports: {products: createProducts({kinds: []}), clock, random: random('notes-door')},
      secrets: hostSecrets({dir, wrapKey: random('wrap')(32)}),
      doors: createNotesDoors({now: clock.now})
    }
  })
  t.after(() => opened.close())
  assert.equal(opened.fault, null)
  const {door, host} = opened

  const ask = surface => async (entry, input) => {
    const peer = surface === 'portal' ? {id: pairing} : null
    return (await door.handle({surface, peer, body: {entry, input}})).value
  }
  const inApp = ask('app'),
    inPortal = ask('portal')
  const put = (...changes) => host.parts.journal.transact(() => ({changes, value: true}), {lane: 'owner', flush: true})
  return {host, door, clock, inApp, inPortal, put}
}

async function enrolled(world, {device = app, ask = world.inApp} = {}) {
  const pair = await vault.deviceKeys({extractable: true})
  const answer = await ask('notes.enrol', {device, publicKey: pair.publicKey})
  assert.equal(answer.ok, true)
  return {...pair, answer}
}

let operations = 0
const edit = (id, change, extra = {}) => ({
  operation: 'op_' + ++operations,
  kind: 'note',
  id,
  base: null,
  change,
  on: null,
  line: 'first',
  ...extra
})
const create = (id, text) => edit(id, {op: 'create', fields: {text}})
const submit = (world, made, device = app, ask = world.inApp) => ask('notes.submit', {device, edit: made, parts: null})

// A row of notes as the coordinator keeps it, for the tests that need many or marked ones.
function noteRow(id, text, {pinned = false, draft, updated = 0, ...marks} = {}) {
  // ISO times that sort as their numbers do.
  const at = `2026-01-01T00:00:00.${String(updated).padStart(6, '0')}Z`
  return {
    table: 'notes',
    id,
    value: {
      kind: 'note',
      id,
      revision: 1,
      title: null,
      account,
      workspace,
      author: owner,
      draftedBy: null,
      withheld: false,
      restrictedTo: 'none',
      draftOf: 'none',
      ownerOfChat: 'none',
      universe: 'none',
      status: 'known',
      operation: null,
      digest: null,
      body: {
        text,
        diagrams: [],
        published: null,
        files: [],
        pinned,
        ...(draft === undefined ? {} : {draft}),
        createdAt: at,
        updatedAt: at
      },
      ...marks
    }
  }
}
function mediaRow(id, note, {kind = 'audio', name = id, sound = null, transcript = null, size = 5, withheld} = {}) {
  return {
    table: 'media',
    id,
    value: {
      kind: 'media',
      id,
      revision: 1,
      title: name,
      account,
      workspace,
      author: owner,
      draftedBy: null,
      withheld: withheld ?? false,
      restrictedTo: 'none',
      draftOf: 'none',
      ownerOfChat: 'none',
      universe: 'none',
      status: 'known',
      operation: null,
      digest: null,
      body: {
        type: kind === 'image' ? 'image/png' : kind + '/webm',
        kind,
        name,
        size,
        raw: 'a'.repeat(64),
        pieces: 1,
        note,
        anchor: null,
        sound,
        duration: sound === null ? null : 3,
        transcript,
        sha: 'a'.repeat(64),
        was: null
      }
    }
  }
}
const withFiles = (row, ...files) => ({...row, value: {...row.value, body: {...row.value.body, files}}})

const rejects = (promise, code) => assert.rejects(promise, error => error.code === code)

test('each entry through the door of 5a with a real host in a temporary folder, and each that writes names the way notes', async t => {
  const w = await world(t)
  const writes = ['enrol', 'submit', 'part', 'acknowledge', 'begin', 'piece', 'finish', 'choose']
  const reads = ['feed', 'status', 'heads', 'open', 'file', 'manifest']
  assert.deepEqual(Object.keys(notesDoors).sort(), [...writes, ...reads].map(name => 'notes.' + name).sort())
  assert.ok(Object.isFrozen(notesDoors))
  for (const name of writes) {
    const {read, through} = notesDoors['notes.' + name]
    assert.deepEqual([name, read, through], [name, false, 'notes'])
  }
  for (const name of reads) {
    const entry = notesDoors['notes.' + name]
    assert.deepEqual([name, entry.read, entry.through, entry.lane({note: 'n'})], [name, true, null, null])
  }
  for (const name of ['submit', 'part', 'piece'])
    assert.equal(w.door.traits({entry: 'notes.' + name, input: {}}).long, 'file')
  assert.equal(w.door.traits({entry: 'notes.submit', input: {edit: {id: 'n1'}}}).lane, 'note:n1')
  assert.equal(w.door.traits({entry: 'notes.enrol', input: {}}).lane, 'notes')
  assert.equal(w.door.traits({entry: 'notes.begin', input: {note: 'n1'}}).lane, 'note:n1')

  await enrolled(w)
  assert.equal((await submit(w, create('n1', 'hello'))).outcome, 'applied')
  const feed = await w.inApp('notes.feed', {device: app, cursor: 0, line: 'first', more: null})
  assert.deepEqual([feed.ok, feed.rows.map(row => row.id)], [true, ['n1']])
  assert.deepEqual(await w.inApp('notes.acknowledge', {device: app, cursor: feed.next}), {ok: true})

  const bytes = Buffer.from('not really a png, only bytes')
  const upload = {
    device: app,
    upload: 'up_1',
    file: 'file_1',
    note: 'n1',
    name: 'a.txt',
    mime: 'text/plain',
    size: bytes.length,
    raw: await vault.raw(bytes),
    pieces: 1,
    anchor: null,
    sound: null,
    duration: null,
    block: null
  }
  assert.equal((await w.inApp('notes.begin', upload)).state, 'open')
  const piece = {device: app, upload: 'up_1', index: 0, data: bytes.toString('base64')}
  assert.equal((await w.inApp('notes.piece', piece)).ok, true)
  assert.equal((await w.inApp('notes.status', {device: app, upload: 'up_1'})).state, 'open')
  assert.equal((await w.inApp('notes.finish', {device: app, upload: 'up_1'})).ok, true)
  assert.deepEqual(await w.inApp('notes.file', {file: 'file_1', index: 0}), {
    index: 0,
    pieces: 1,
    raw: upload.raw,
    data: piece.data
  })
  await w.inApp('notes.begin', {...upload, upload: 'up_2', file: 'file_2'})
  const discard = await w.inApp('notes.choose', {device: app, upload: 'up_2', choice: 'discard', note: null})
  assert.equal(discard.state, 'discarded')
  assert.equal((await w.inApp('notes.heads', {query: '', filter: {}, cursor: null, limit: 60})).total, 1)
  assert.equal((await w.inApp('notes.open', {note: 'n1', revision: null, from: null, to: null})).text, 'hello')
  assert.equal((await w.inApp('notes.manifest', {note: 'n1', revision: null})).items[0].kind, 'text')
  await rejects(w.inApp('notes.piece', {...piece, data: '!!'}), 'invalid_input')
})

test('another device in the input, a member and a removed device are refused', async t => {
  const w = await world(t)
  await enrolled(w, {device: pairing, ask: w.inPortal})
  await submit(w, create('n1', 'x'), pairing, w.inPortal)
  for (const [entry, input] of [
    ['notes.enrol', {device: 'pair_2', publicKey: 'k'}],
    ['notes.feed', {device: 'pair_2', cursor: 0, line: null, more: null}],
    ['notes.status', {device: 'pair_2', upload: 'up_1'}],
    ['notes.heads', {device: 'pair_2', query: ''}]
  ])
    await rejects(w.inPortal(entry, input), 'invalid_input')

  const member = {
    via: 'portal',
    account: {id: '33333333-3333-4333-8333-333333333333', standing: 'member'},
    workspace,
    handle: pairing
  }
  for (const [name, entry] of Object.entries(notesDoors))
    await assert.rejects(
      async () => entry.run({view: w.host.view, host: w.host, channel: member, input: {}}),
      error => error.code === 'not_owner',
      name
    )

  await w.host.workspace.remove(pairing)
  const gone = {ok: false, code: 'not_connected'}
  assert.deepEqual(await w.inPortal('notes.feed', {device: pairing, cursor: 0, line: null, more: null}), gone)
  assert.deepEqual(await submit(w, create('n2', 'y'), pairing, w.inPortal), gone)
  await rejects(w.inPortal('notes.heads', {query: ''}), 'not_connected')
  await rejects(w.inPortal('notes.open', {note: 'n1'}), 'not_connected')
  await rejects(w.inPortal('notes.manifest', {note: 'n1'}), 'not_connected')
  await rejects(w.inPortal('notes.file', {file: 'file_1', index: 0}), 'not_connected')
  await rejects(w.inPortal('notes.part', {operation: 'op_9', index: 0, count: 1, text: ''}), 'not_connected')
})

test('a SPAN on the present text and on an earlier one. An unknown one: need text, no row written, and the whole one then counts once', async t => {
  const w = await world(t)
  await enrolled(w)
  const texts = ['one\n\ntwo\n\nthree\n', 'one\n\nTWO\n\nthree\n', 'one\n\nTWO\n\nTHREE\n']
  await submit(w, create('n1', texts[0]))
  const change = (before, after) =>
    edit('n1', {op: 'edit', fields: {text: spanOf(before, after)}}, {on: {text: spanOf(before, before)}})
  assert.equal((await submit(w, change(texts[0], texts[1]))).outcome, 'applied')
  // on names the first text, which is now an earlier one: the change is merged over the second.
  const earlier = await submit(w, change(texts[0], 'ONE\n\ntwo\n\nthree\n'))
  assert.equal(earlier.outcome, 'merged')
  assert.equal(w.host.view.row('notes', 'n1').body.text, 'ONE\n\nTWO\n\nthree\n')

  const rows = () => w.host.view.rows('edits').length
  const before = rows()
  const unknown = change('never stored\n', 'never stored, changed\n')
  assert.deepEqual(await submit(w, unknown), {need: 'text'})
  assert.equal(rows(), before)
  const whole = {
    ...unknown,
    change: {op: 'edit', fields: {text: 'never stored, changed\n'}},
    on: {text: 'never stored\n'}
  }
  const first = await submit(w, whole)
  assert.equal(first.ok, true)
  assert.deepEqual(await submit(w, whole), first)
  assert.equal(rows(), before + 1)
})

test('an edit of 480,000 bytes on 480,000 bytes in parts, with a part sent twice and one lost', async t => {
  const w = await world(t)
  await enrolled(w)
  const text = letter => (letter.repeat(79) + '\n').repeat(6000).slice(0, 479_998 - 6000)
  const old = text('a'),
    next = text('b')
  assert.ok(noteWireBytes(old) <= 480_000 && noteWireBytes(old) > 470_000)

  const send = async (made, {lose = -1, twice = -1} = {}) => {
    const json = JSON.stringify(made)
    const parts = []
    for (let at = 0; at < json.length; at += 380_000) parts.push(json.slice(at, at + 380_000))
    const part = index => ({device: app, operation: made.operation, index, count: parts.length, text: parts[index]})
    for (let index = 0; index < parts.length; index++) {
      if (index === lose) continue
      await w.inApp('notes.part', part(index))
      if (index === twice) assert.deepEqual(await w.inApp('notes.part', part(index)), {got: index + 1})
    }
    return {
      parts: parts.length,
      part,
      submit: () => w.inApp('notes.submit', {device: app, edit: {operation: made.operation}, parts: parts.length})
    }
  }
  assert.equal((await (await send(create('n1', old))).submit()).outcome, 'applied')

  const made = edit('n1', {op: 'edit', fields: {text: next}}, {on: {text: old}})
  const sent = await send(made, {lose: 1, twice: 0})
  assert.ok(sent.parts >= 3)
  assert.deepEqual(await sent.submit(), {need: 'text'})
  await w.inApp('notes.part', sent.part(1))
  assert.equal((await sent.submit()).outcome, 'applied')
  assert.equal(w.host.view.row('notes', 'n1').body.text, next)

  // Parts are held for 5 minutes and no longer, and no more than 8 MB of them for one device.
  const stale = await send(edit('n1', {op: 'edit', fields: {text: 'x'}}, {on: {text: next}}))
  await w.clock.advance(5 * 60_000 + 1)
  assert.deepEqual(await stale.submit(), {need: 'text'})
  const big = 'x'.repeat(380_000)
  const fill = async () => {
    for (let index = 0; index < 30; index++)
      await w.inApp('notes.part', {device: app, operation: 'op_full', index, count: 40, text: big})
  }
  await rejects(fill(), 'too_large')
})

test('a feed of 1,000 notes with each answer below 786,432 characters', async t => {
  const w = await world(t)
  await enrolled(w)
  await w.put(...Array.from({length: 1000}, (_, i) => noteRow('n' + i, 'x'.repeat(i === 7 ? 400_000 : 500))))
  const seen = new Set()
  let more = null,
    pages = 0
  do {
    const answer = await w.inApp('notes.feed', {device: app, cursor: 0, line: null, more})
    assert.equal(answer.ok, true)
    assert.ok(JSON.stringify({value: answer}).length < RELAY_ANSWER)
    for (const row of answer.rows) seen.add(row.id)
    more = answer.more
  } while (more && ++pages < 100)
  assert.equal(seen.size, 1000)
})

test('heads: 1,000 notes, search in whole texts, filters, 60 at most, and a withheld note is not there for the portal', async t => {
  const w = await world(t)
  await enrolled(w, {device: pairing, ask: w.inPortal})
  const deep = 'filler line\n'.repeat(39_000) + 'needleword at the end\n'
  const rows = Array.from({length: 1000}, (_, i) => noteRow('n' + i, `note ${i}\n`, {updated: i}))
  rows[1] = noteRow('n1', deep, {updated: 1})
  rows[2] = noteRow('n2', 'two #Trip\n- [ ] pack\n- [x] book\n', {updated: 2, pinned: true})
  rows[3] = noteRow('n3', 'three', {updated: 3, draft: true})
  rows[4] = withFiles(noteRow('n4', 'four', {updated: 4}), 'f1', 'f2')
  rows[5] = noteRow('n5', 'five secretword', {updated: 5, withheld: true})
  rows[6] = noteRow('n6', '', {updated: 6, status: 'deleted'})
  await w.put(...rows, mediaRow('f1', 'n4', {kind: 'audio', sound: true}), mediaRow('f2', 'n4', {kind: 'image'}))
  await w.host.workspace.aside({account, id: 'shared_notes', change: () => '["n3"]'})
  const heads = (input = {}, ask = w.inApp) => ask('notes.heads', {query: '', filter: {}, cursor: null, ...input})
  const ids = async (input, ask) => (await heads(input, ask)).items.map(head => head.id)

  const first = await heads({limit: 500})
  assert.equal(first.items.length, 60)
  assert.equal(first.total, 999)
  assert.deepEqual(
    first.items.slice(0, 2).map(head => head.id),
    ['n2', 'n999']
  )
  const second = await heads({cursor: first.next})
  assert.equal(second.items[0].id, 'n940')
  assert.equal(new Set([...first.items, ...second.items].map(head => head.id)).size, 120)

  assert.deepEqual(await ids({query: 'needleword'}), ['n1'])
  assert.equal((await heads({query: 'needleword'})).items[0].line, 'filler line')
  assert.deepEqual(await ids({query: 'secretword'}), ['n5'])
  assert.deepEqual(await ids({query: 'secretword'}, w.inPortal), [])
  assert.equal((await heads({}, w.inPortal)).total, 998)

  assert.deepEqual(await ids({filter: {pinned: true}}), ['n2'])
  assert.deepEqual(await ids({filter: {drafts: true}}), ['n3'])
  assert.deepEqual(await ids({filter: {tag: 'trip'}}), ['n2'])
  assert.deepEqual(await ids({filter: {files: true}}), ['n4'])
  assert.deepEqual(await ids({filter: {recordings: true}}), ['n4'])
  assert.deepEqual(await ids({filter: {deleted: true}}), ['n6'])

  const [two] = (await heads({filter: {pinned: true}})).items
  assert.deepEqual(two.tasks, {open: 1, done: 1})
  assert.deepEqual(two.tags, ['#Trip'])
  assert.equal(two.text, undefined)
  const [four] = (await heads({filter: {files: true}})).items
  assert.deepEqual([four.files, four.recordings], [2, 1])
  const [three] = (await heads({filter: {drafts: true}})).items
  assert.deepEqual([three.shared, three.published, three.draft], [true, false, true])
  assert.ok(JSON.stringify({value: first}).length < RELAY_ANSWER)
  await rejects(heads({query: 'q'.repeat(121)}), 'invalid_input')
  await rejects(heads({cursor: 'nonsense'}), 'invalid_input')
})

test('open gives the first 64,000 characters at a block. A media note names its files. heads and open give author and draftedBy of a note that a connection drafted (gate list 65)', async t => {
  const w = await world(t)
  await enrolled(w)
  const paragraph = 'word '.repeat(99) + 'end.\n\n'
  const long = paragraph.repeat(400)
  const author = {kind: 'connection', id: 'c1', label: 'Claude'}
  const draftedBy = {kind: 'connection', id: 'c1', label: 'Claude'}
  await submit(w, create('n1', long))
  await w.put(
    withFiles(noteRow('n2', 'recorded', {author, draftedBy}), 'f1'),
    mediaRow('f1', 'n2', {sound: true, transcript: 'spoken words', name: 'Standup'})
  )
  const open = (input = {}) => w.inApp('notes.open', {note: 'n1', revision: null, from: null, to: null, ...input})

  const first = await open()
  assert.equal(first.from, 0)
  assert.equal(first.length, long.length)
  assert.equal(first.text, long.slice(0, first.to))
  assert.ok(first.to <= 64_000 && first.to > 60_000)
  assert.equal(first.blocks.at(-1).start + first.blocks.at(-1).length, first.to)
  assert.equal(first.body.text, undefined)
  assert.deepEqual(first.held, [])

  const part = await open({from: 100_100, to: 101_000})
  assert.ok(part.from <= 100_100 && part.to >= 101_000)
  assert.equal(part.text, long.slice(part.from, part.to))
  assert.equal(part.blocks[0].start, part.from)

  // One paragraph without a line end is one block: it is cut inside it at a word end.
  await w.put(noteRow('n3', 'word '.repeat(30_000)))
  const huge = await w.inApp('notes.open', {note: 'n3', revision: null, from: null, to: null})
  assert.ok(huge.to <= 64_000 && huge.to > 40_000 && huge.text.endsWith(' '))

  const media = await w.inApp('notes.open', {note: 'n2', revision: null, from: null, to: null})
  assert.deepEqual(
    media.files.map(file => [file.id, file.name, file.kind]),
    [['f1', 'Standup', 'audio']]
  )
  assert.deepEqual([media.head.author, media.head.draftedBy], [author, draftedBy])
  const [head] = (await w.inApp('notes.heads', {query: 'recorded'})).items
  assert.deepEqual([head.author, head.draftedBy], [author, draftedBy])

  const manifest = await w.inApp('notes.manifest', {note: 'n2', revision: null})
  assert.deepEqual(
    manifest.items.map(item => [item.kind, item.sends]),
    [
      ['text', 'text'],
      ['recording', 'when picked'],
      ['transcript', 'text']
    ]
  )
  assert.equal(manifest.bytes, 'recorded'.length + 'spoken words'.length)

  await submit(w, edit('n1', {op: 'edit', fields: {text: 'short now'}}, {on: {text: long}}))
  assert.equal((await open({revision: 1})).length, long.length)
  await rejects(open({revision: 9}), 'not_found')
  await rejects(open({from: 5, to: 2}), 'invalid_input')
})

test('a text of 64 KB for notes.enrol is too_large', async t => {
  const w = await world(t)
  await rejects(w.inApp('notes.enrol', {device: app, publicKey: 'x'.repeat(65_536)}), 'too_large')
  assert.equal(w.host.view.row('replicas', app), null)
})

test('notes.enrol answers account and workspace. A note that is withheld after the portal had it is gone from feed, heads, open, file and manifest there', async t => {
  const w = await world(t)
  const {answer} = await enrolled(w, {device: pairing, ask: w.inPortal})
  assert.deepEqual([answer.account, answer.workspace], [account, workspace])
  await submit(w, create('n1', 'private soon'), pairing, w.inPortal)
  const bytes = Buffer.from('some bytes')
  const upload = {
    upload: 'up_1',
    file: 'file_1',
    note: 'n1',
    name: 'a.txt',
    mime: 'text/plain',
    size: bytes.length,
    raw: await vault.raw(bytes),
    pieces: 1
  }
  await w.inPortal('notes.begin', upload)
  await w.inPortal('notes.piece', {upload: 'up_1', index: 0, data: bytes.toString('base64')})
  await w.inPortal('notes.finish', {upload: 'up_1'})
  const feed = cursor => w.inPortal('notes.feed', {device: pairing, cursor, line: 'first', more: null})
  const had = await feed(0)
  assert.deepEqual(had.rows.map(row => row.id).sort(), ['file_1', 'n1'])

  await w.host.workspace.withhold({account, held: ['n1'], free: []})
  const after = await feed(had.next)
  assert.deepEqual(after.rows.map(row => [row.id, row.box]).sort(), [
    ['file_1', null],
    ['n1', null]
  ])
  assert.equal((await w.inPortal('notes.heads', {query: ''})).total, 0)
  await rejects(w.inPortal('notes.open', {note: 'n1'}), 'not_found')
  await rejects(w.inPortal('notes.file', {file: 'file_1', index: 0}), 'not_found')
  await rejects(w.inPortal('notes.manifest', {note: 'n1'}), 'not_found')
  assert.equal((await w.inApp('notes.heads', {query: ''})).total, 1)
})

test('one paragraph of 480,000 characters is read to its end, each time from the last to, and the parts joined are the text', async t => {
  const w = await world(t)
  const text = 'word '.repeat(96_000)
  await w.put(noteRow('n1', text))
  const parts = []
  for (let from = 0; from < text.length && parts.length < 20; ) {
    const answer = await w.inApp('notes.open', {note: 'n1', revision: null, from, to: null})
    assert.equal(answer.from, from)
    assert.ok(answer.to > from && answer.to - from <= 64_000)
    parts.push(answer.text)
    from = answer.to
  }
  assert.equal(parts.join(''), text)
})

test('a note with 8,192 blocks and three held rows of 480,000 characters: the answer stays below 786,432 characters', async t => {
  const w = await world(t)
  const text = ('x'.repeat(49) + '\n').repeat(8192)
  const row = noteRow('n1', text)
  row.value.body.blocks = Array.from({length: 8192}, (_, i) => ['b_' + String(i).padStart(22, '0'), 1, 50])
  const long = 'y'.repeat(480_000)
  const held = id => ({
    table: 'held',
    id,
    value: {
      id,
      workspace,
      account,
      item: 'n1',
      base: 1,
      change: {op: 'edit', fields: {text: long, pinned: true}},
      on: {text: long, pinned: false},
      device: app,
      at: 1,
      closed: null
    }
  })
  await w.put(row, held('h1'), held('h2'), held('h3'))
  const answer = await w.inApp('notes.open', {note: 'n1', revision: null, from: null, to: null})
  assert.ok(JSON.stringify({value: answer}).length < RELAY_ANSWER)
  assert.equal(answer.body.blocks, undefined)
  assert.equal(answer.blocks.length, answer.to / 50)
  assert.deepEqual(
    answer.held.map(one => [one.id, one.change, one.on]),
    ['h1', 'h2', 'h3'].map(id => [id, {op: 'edit', fields: {pinned: true}}, {pinned: false}])
  )
})
