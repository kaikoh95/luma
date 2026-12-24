import assert from 'node:assert/strict'
import test from 'node:test'
import {notesStore, publicNoteResponse} from '../../site/lib/public-notes.js'
import {format} from '../../web/references.js'

const fence = '```'
const origin = 'https://example.invalid'
const template = '<title>__TITLE__</title><meta content="__DESCRIPTION__"><link href="__URL__">'
const drawing = (...rows) => [fence + 'luma-diagram', 'canvas 960 600', ...rows, fence].join('\n')
const box = 'A box 10 10 100 50 "Start" instructions "OWNER ONLY"'
const block = (info, body) => fence + info + '\n' + body + '\n' + fence

const universe = '@Universe[11111111-2222-3333-4444-555555555555;Harbour;Work]'
const note = '@Note[Plan;v=' + 'n'.repeat(43) + ']'
const standup = {
  v: 1,
  kind: 'chat',
  workspace: null,
  id: 'private-id',
  universe: null,
  revision: null,
  sub: null,
  label: 'Standup'
}
const link = format(standup)

// One storage that two stores can share, as when a switch is turned on later.
function memory() {
  const rows = new Map()
  const slugs = new Map()
  return {
    rows,
    read: id => rows.get(id),
    find: source => slugs.get(source),
    write(id, source, row) {
      slugs.set(source, id)
      rows.set(id, row)
    },
    remove(id, source) {
      slugs.delete(source)
      rows.delete(id)
    }
  }
}
const answer = (store, id, part, revision) => publicNoteResponse(store, {slug: id, part, revision}, {origin, template})
const publish = (store, text) => store.manage('sharePublicNote', 'source', text).slug
function read(store, id) {
  const parts = []
  for (let part = 0; ; part++) {
    const body = JSON.parse(answer(store, id, part).body)
    parts.push(body.text)
    if (!body.next) return parts.join('')
  }
}

test('with publicBlocks list, only what the list names is in the answer', () => {
  const store = notesStore(memory(), {publicBlocks: 'list'})
  const table = '| a | b |\n| - | - |\n| 1 | 2 |'
  const text = [
    'Words ' + universe + ' and ' + note + ' and ' + link,
    table,
    block('js', 'run()'),
    drawing('A box 10 10 100 50 "Start"'),
    block('luma-take', 'HELD recording'),
    block('luma-diagram extra', 'HELD drawing'),
    'After'
  ].join('\n')
  const id = publish(store, text)
  assert.equal(
    read(store, id),
    [
      'Words Harbour and Plan and Standup',
      table,
      block('js', 'run()'),
      drawing('A box 10 10 100 50 "Start"'),
      'After'
    ].join('\n')
  )
})

test('title, description and picture come from the export and from nothing else of the note', () => {
  const store = notesStore(memory(), {publicBlocks: 'list'})
  const id = publish(store, block('luma-take', 'HELD') + '\nShown ' + note + '\nMore words')
  assert.equal(
    answer(store, id).body,
    '<title>Shown Plan</title><meta content="More words"><link href="' + origin + '/workspace/public/notes/' + id + '">'
  )
})

test('ended: the page and every part answer 404, also a part whose revision was read before', () => {
  const store = notesStore(memory(), {publicBlocks: 'list'})
  const id = publish(store, 'Words')
  const {revision} = JSON.parse(answer(store, id, 0).body)
  store.manage('revokePublicNote', 'source')
  assert.deepEqual(
    [answer(store, id).status, answer(store, id, 0).status, answer(store, id, 0, revision).status],
    [404, 404, 404]
  )
})

test('diagramReader labels: no node text beyond the label and no instruction', () => {
  const store = notesStore(memory(), {diagramReader: 'labels'})
  const id = publish(store, drawing(box))
  const body = JSON.parse(answer(store, id, 0).body)
  assert.equal(body.text, drawing('A box 10 10 100 50 "Start"'))
  assert.equal(body.labels, true)
  assert.doesNotMatch(answer(store, id).body, /OWNER ONLY/)
})

test('diagramReader labels: a drawing that cannot be read goes out without its rows', () => {
  const store = notesStore(memory(), {diagramReader: 'labels'})
  const id = publish(store, 'Words\n' + drawing(box, 'OWNER ONLY row') + '\n' + fence + 'luma-diagram\n' + box)
  assert.equal(read(store, id), 'Words\n' + fence + 'luma-diagram\n' + fence + '\n')
})

test('a snapshot that was shared before a switch was turned on is cut down when it is read', () => {
  const storage = memory()
  const id = publish(notesStore(storage), '# Name\n' + drawing(box) + '\n' + block('luma-take', 'HELD') + '\n' + note)
  const store = notesStore(storage, {publicBlocks: 'list', diagramReader: 'labels'})
  assert.equal(read(store, id), drawing('A box 10 10 100 50 "Start"') + '\nPlan')
  assert.match(answer(store, id).body, /<title>Name<\/title>/)
  assert.doesNotMatch(answer(store, id).body, /OWNER ONLY|HELD/)
})

test('with both settings at today the answers hold the note as it was before', () => {
  const storage = memory()
  const store = notesStore(storage)
  const rest = [drawing(box), block('luma-take', 'kept'), note].join('\n')
  const id = publish(store, '# Name\n' + universe + '\n' + rest)
  const {revision} = storage.rows.get(id)
  assert.equal(
    answer(store, id, 0).body,
    JSON.stringify({text: '[Universe reference]\n' + rest, revision, next: false})
  )
  assert.deepEqual(Object.keys(storage.rows.get(id)), ['title', 'description', 'revision', 'parts'])
})

test('under every setting a v1 reference goes out as its label, also from a snapshot stored before', () => {
  const to = label => format({...standup, label})
  const address = link.slice(link.indexOf('(') + 1, -1)
  const row = 'A box 10 10 100 50 ' + JSON.stringify(to('Say "hi"'))
  const text = ['# ' + to('Head'), 'Met at ' + to('Text'), block('js', to('Code')), drawing(row)].join('\n')
  const out = ['Met at Text', block('js', 'Code'), drawing('A box 10 10 100 50 ' + JSON.stringify('[Say "hi"]'))].join(
    '\n'
  )
  const clean = (store, id) => {
    assert.equal(read(store, id), out)
    const page = answer(store, id).body
    assert.match(page, /<title>Head<\/title>/)
    for (const body of [page, answer(store, id, 0).body]) {
      assert.ok(!body.includes('luma:ref/'))
      assert.ok(!body.includes(address.slice('luma:ref/1/'.length, 40)))
    }
  }
  for (const publicBlocks of ['today', 'list'])
    for (const diagramReader of ['whole', 'labels']) {
      const storage = memory()
      const store = notesStore(storage, {publicBlocks, diagramReader})
      clean(store, publish(store, text))
      // As an earlier build stored it: the form in the parts and, cut short, in title and description.
      const id = 'a'.repeat(24)
      storage.write(id, 'old', {
        title: 'Head',
        description: 'Met at [a\\]b](' + address.slice(0, 60),
        revision: '0'.repeat(16),
        parts: [text.slice(text.indexOf('\n') + 1)]
      })
      clean(store, id)
    }
})

test('a switch with a value that is not named is refused', () => {
  assert.throws(() => notesStore(memory(), {publicBlocks: 'all'}), /invalid_switch/)
})
