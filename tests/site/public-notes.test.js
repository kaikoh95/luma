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

// A storage in memory, whose rows a test can also write as an earlier build stored them.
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

test('what a public reader gets for each kind of block, as written cases', () => {
  const store = notesStore(memory())
  const table = '| a | b |\n| - | - |\n| 1 | 2 |'
  const text = [
    'Words ' + universe + ' and ' + note + ' and ' + link,
    table,
    block('js', 'run()'),
    drawing(box),
    block('luma-take', 'HELD recording'),
    block('luma-diagram extra', 'HELD drawing'),
    drawing(box, 'OWNER ONLY row'),
    'After',
    fence + 'luma-diagram\n' + box
  ].join('\n')
  const id = publish(store, text)
  assert.equal(
    read(store, id),
    [
      'Words Harbour and Plan and Standup',
      table,
      block('js', 'run()'),
      drawing('A box 10 10 100 50 "Start"'),
      fence + 'luma-diagram\n' + fence,
      'After',
      ''
    ].join('\n')
  )
})

test('no answer holds a hidden instruction, a fingerprint or an internal ID', () => {
  const storage = memory()
  const store = notesStore(storage)
  const text = ['# Name ' + note, universe + ' ' + link, drawing(box), block('luma-take', 'HELD')].join('\n')
  const id = publish(store, text)
  const address = link.slice(link.indexOf('(') + 1, -1)
  const hidden = ['OWNER ONLY', 'HELD', 'n'.repeat(43), '11111111-2222', 'luma:ref/', address.slice(11, 40)]
  for (const body of [answer(store, id).body, answer(store, id, 0).body, JSON.stringify(storage.rows.get(id))])
    for (const word of hidden) assert.ok(!body.includes(word), word)
})

test('a note published before v1 opens at its old address with the same text', () => {
  const storage = memory()
  const id = 'a'.repeat(24)
  const words = 'Met on the quay\n' + block('js', 'run()') + '\n'
  const row = {title: 'Name', description: 'Met on the quay', revision: '0'.repeat(16)}
  storage.write(id, 'old', {...row, parts: [words, drawing(box) + '\n' + block('luma-take', 'HELD') + '\n' + note]})
  const store = notesStore(storage)
  assert.equal(read(store, id), words + drawing('A box 10 10 100 50 "Start"') + '\nPlan')
  assert.match(answer(store, id).body, /<title>Name<\/title>/)
  assert.equal(JSON.parse(answer(store, id, 0, row.revision).body).revision, row.revision)
})

test('an ended share stays ended', () => {
  const store = notesStore(memory())
  const id = publish(store, 'Words')
  const {revision} = JSON.parse(answer(store, id, 0).body)
  store.manage('revokePublicNote', 'source')
  assert.deepEqual(
    [answer(store, id).status, answer(store, id, 0).status, answer(store, id, 0, revision).status],
    [404, 404, 404]
  )
  assert.equal(store.manage('publicNoteStatus', 'source').slug, null)
})
