// Contract 5.11, 6: the list of notes over a scripted store. The list, the search field and today's preview are the
// real ones. The renderer of a note's text is a double that writes the text.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'
import {loadModal} from './modal.js'

const file = name => new URL('../../web/' + name, import.meta.url).href
const double = source => 'data:text/javascript,' + encodeURIComponent(source)
const served = {
  '/note-rich.js': double(
    'export async function notePreview(body, text) { body.textContent = text }\n' +
      'export const longNotePreview = () => false'
  ),
  '/note-lines.js': file('note-lines.js')
}
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})
const {noteList} = await import('../../web/note-list.js')

// HEAD of Contract 5.11, 3, as plain data. The newest note has the lowest number.
const idOf = n => 'note-' + String(n).padStart(4, '0')
const head = (n, more = {}) => ({
  id: idOf(n),
  revision: 1,
  title: null,
  line: 'Note ' + n,
  tags: [],
  pinned: false,
  draft: false,
  published: true,
  shared: false,
  files: 0,
  recordings: 0,
  tasks: {open: 0, done: 0},
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  author: {kind: 'owner'},
  draftedBy: null,
  deleted: false,
  ...more
})
const many = count => Array.from({length: count}, (_, n) => head(n))

const ROW = 96,
  VIEW = 600,
  OVERSCAN = 8,
  PAGE = 60
// Never more than in view + 2 * overscan + 2 (Contract 5.2).
const BOUND = Math.ceil(VIEW / ROW) + 1 + 2 * OVERSCAN + 2

// The list in a document, over a store that answers heads as notes.heads does and records what it is asked.
async function mounted({notes = many(30), texts = {}, draft, whole = false} = {}) {
  const document = fakeDocument(),
    clock = scripted({at: 0}),
    asked = [],
    requests = [],
    did = [],
    listeners = new Set()
  globalThis.document = document
  globalThis.window = {getSelection: () => null}
  loadModal(document, globalThis.window)
  document.box = node => (node.className === 'luma-row' ? {height: ROW} : {})
  const store = {
    async heads({query, filter, cursor, signal}) {
      asked.push({query, filter, cursor})
      assert.ok(signal)
      const word = query.toLowerCase()
      // Pinned before the rest, as notes.heads gives them.
      const ordered = [...notes.filter(note => note.pinned), ...notes.filter(note => !note.pinned)]
      const found = ordered.filter(note => {
        if (note.deleted !== (filter.deleted === true)) return false
        if (filter.pinned && !note.pinned) return false
        if (filter.drafts && !note.draft) return false
        if (filter.tag && !note.tags.includes(filter.tag)) return false
        if (filter.files && !note.files) return false
        if (filter.recordings && !note.recordings) return false
        return !word || ((note.title ?? '') + '\n' + (texts[note.id] ?? '')).toLowerCase().includes(word)
      })
      const start = Number(cursor ?? 0)
      return structuredClone({
        items: found.slice(start, start + PAGE),
        next: start + PAGE < found.length ? String(start + PAGE) : null,
        total: found.length
      })
    },
    async request(data) {
      requests.push(data)
      const note = notes.find(one => one.id === data.id)
      if (data.op === 'draft') return draft(data)
      if (data.op === 'restore') note.deleted = false
      if (data.op === 'remove') notes.splice(notes.indexOf(note), 1)
      if (data.op === 'pin') note.pinned = data.pinned
      return {saved: {id: data.id}}
    },
    async open(id) {
      if (!notes.some(note => note.id === id)) throw Object.assign(Error('gone'), {status: 404})
      return {id, version: 'r:1:0', ...(whole && {text: texts[id] ?? 'Words of ' + id})}
    },
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  const host = document.createElement('div')
  document.body.append(host)
  const shown = noteList(host, {store, open: id => did.push(['open', id]), clock, document})
  const all = () => document.body.all()
  const one = name => all().find(node => node.className === name)
  const scroller = one('luma-list')
  scroller.clientHeight = VIEW
  scroller.scrollTop = 0
  await flush()
  const rows = () => all().filter(node => node.className === 'luma-row')
  const row = n => rows().find(node => node.dataset.key === idOf(n))
  const button = (within, text) =>
    within
      .all()
      .find(node => node.tag === 'button' && [node.textContent, node.getAttribute('aria-label')].includes(text))
  return {
    document,
    clock,
    asked,
    requests,
    did,
    shown,
    one,
    rows,
    row,
    button,
    keys: () => rows().map(node => node.dataset.key),
    input: () => all().find(node => node.getAttribute('role') === 'searchbox'),
    dialogs: () => all().filter(node => node.tag === 'dialog'),
    async emit(event = {}) {
      for (const listener of listeners) listener(event)
      await flush()
    },
    async press(within, text) {
      button(within, text).click()
      await flush()
    }
  }
}

// The body of a preview and what stands in it.
const bodies = dialog => dialog.all().filter(node => node.className.split(' ').includes('nl-read'))
const statuses = dialog => dialog.all().filter(node => node.getAttribute('role') === 'status')
// One request for a text that a test answers when it chooses.
function slow() {
  const waiting = []
  const draft = data => new Promise((resolve, reject) => waiting.push({id: data.id, resolve, reject}))
  const answer = (at, text) => waiting[at].resolve({note: {id: waiting[at].id, text, version: 'r:1:0'}})
  return {waiting, draft, answer}
}

test('5,000 heads: mounted rows stay within the bound, and the first request asks for one page', async () => {
  const page = await mounted({notes: many(5000)})
  assert.deepEqual(page.asked, [{query: '', filter: {}, cursor: null}])
  assert.ok(page.rows().length > 0)
  assert.ok(page.rows().length <= BOUND)
  assert.equal(page.keys()[0], idOf(0))
  assert.equal(page.one('nl-summary').textContent, '5000 notes')
})

test('a word that stands only in a note that is not loaded is found', async () => {
  const page = await mounted({notes: many(5000), texts: {[idOf(4000)]: 'Stir the marmalade until it sets'}})
  assert.equal(page.row(4000), undefined)
  const input = page.input()
  input.value = 'marmalade'
  input.dispatch('input')
  await flush()
  assert.equal(page.asked.length, 1)
  await page.clock.advance(250)
  await flush()

  // The store is asked: the loaded rows are never filtered.
  assert.deepEqual(page.asked[1], {query: 'marmalade', filter: {}, cursor: null})
  assert.deepEqual(page.keys(), [idOf(4000)])
  assert.match(page.row(4000).textContent, /Note 4000/)
})

test('pin, tag, drafts, files, recordings and deleted filter as today does, and a note taken away leaves the list', async () => {
  const notes = many(12)
  Object.assign(notes[1], {pinned: true})
  Object.assign(notes[2], {draft: true, published: false})
  Object.assign(notes[3], {files: 2, tags: ['#garden']})
  Object.assign(notes[4], {files: 1, recordings: 1, tags: ['#garden']})
  Object.assign(notes[5], {deleted: true})
  const page = await mounted({notes})
  const filters = page.one('nl-filters')
  assert.deepEqual(
    filters.childNodes.map(node => [node.textContent, node.getAttribute('aria-pressed')]),
    [
      ['All', 'true'],
      ['Drafts', 'false'],
      ['Pinned', 'false'],
      ['Files', 'false'],
      ['Recordings', 'false'],
      ['Deleted', 'false']
    ]
  )
  assert.equal(page.row(5), undefined)

  const cases = [
    ['Pinned', {pinned: true}, [1]],
    ['Drafts', {drafts: true}, [2]],
    ['Files', {files: true}, [3, 4]],
    ['Recordings', {recordings: true}, [4]],
    ['Deleted', {deleted: true}, [5]]
  ]
  for (const [name, filter, found] of cases) {
    await page.press(filters, name)
    assert.deepEqual(page.asked.at(-1), {query: '', filter, cursor: null})
    assert.deepEqual(page.keys(), found.map(idOf))
    assert.equal(page.button(filters, name).getAttribute('aria-pressed'), 'true')
  }

  // A press on a tag of a card asks for that tag, and a press on the tag among the filters ends it.
  await page.press(filters, 'All')
  await page.press(page.row(3), '#garden')
  assert.deepEqual(page.asked.at(-1), {query: '', filter: {tag: '#garden'}, cursor: null})
  assert.deepEqual(page.keys(), [idOf(3), idOf(4)])
  await page.press(filters, 'Stop filtering by #garden')
  assert.deepEqual(page.asked.at(-1), {query: '', filter: {}, cursor: null})
  assert.equal(page.keys().length, 11)

  // Taken away: the store no longer has it for this reader, and says that something changed.
  notes.splice(3, 1)
  await page.emit()
  assert.equal(page.row(3), undefined)
  assert.equal(page.keys().length, 10)
  // And by a word of the page, which asks for nothing.
  const before = page.asked.length
  page.shown.remove(idOf(4))
  assert.equal(page.row(4), undefined)
  assert.equal(page.asked.length, before)
})

test('Edit in the footer of the preview opens the note, and the sheet is gone', async () => {
  const page = await mounted({notes: many(3)})
  await page.press(page.row(1), 'View note')
  const [dialog] = page.dialogs()
  const footer = dialog.all().find(node => node.tag === 'footer')
  await page.press(footer, 'Edit note')
  assert.deepEqual(page.did, [['open', idOf(1)]])
  assert.equal(page.dialogs().length, 0)
})

test('a slow preview: one body skeleton, one status, no visible placeholder. Close, reopen and switch: only the newest shows. A failure stands in the body alone. No motion where that is asked', async () => {
  const texts = slow()
  const page = await mounted({notes: many(3), draft: texts.draft})
  await page.press(page.row(0), 'View note')
  const [first] = page.dialogs()
  assert.equal(first.open, true)
  const frame = first.childNodes.length
  assert.deepEqual(page.requests, [{op: 'draft', kind: 'notes', id: idOf(0)}])

  // One skeleton of the shared class, which stands still where reduced motion is asked, and no words.
  const [body] = bodies(first)
  assert.equal(bodies(first).length, 1)
  assert.deepEqual(
    body.childNodes.map(node => node.className),
    ['luma-skeleton']
  )
  assert.equal(body.textContent.trim(), '')
  assert.equal(statuses(first).length, 1)
  assert.equal(statuses(first)[0], body.firstChild)
  assert.equal(body.firstChild.getAttribute('aria-label'), 'Loading note')

  // Closed and opened again while the first read is out: the late answer shows nowhere.
  await page.press(first, 'Close preview')
  assert.equal(page.dialogs().length, 0)
  await page.press(page.row(0), 'View note')
  const [second] = page.dialogs()
  texts.answer(0, 'late')
  await flush()
  assert.equal(first.isConnected, false)
  assert.equal(bodies(second)[0].firstChild.className, 'luma-skeleton')
  texts.answer(1, 'The newest text')
  await flush()
  assert.equal(bodies(second).length, 1)
  assert.equal(bodies(second)[0].textContent, 'The newest text')
  assert.equal(statuses(second).length, 0)
  assert.equal(second.childNodes.length, frame)

  // Another note while the read of the first is out: only the other one appears.
  await page.press(second, 'Close preview')
  await page.press(page.row(1), 'View note')
  await page.press(page.dialogs()[0], 'Close preview')
  await page.press(page.row(2), 'View note')
  const [third] = page.dialogs()
  texts.answer(3, 'The text of note 2')
  texts.answer(2, 'The text of note 1')
  await flush()
  assert.equal(page.dialogs().length, 1)
  assert.equal(bodies(third)[0].textContent, 'The text of note 2')

  // A failure: the frame stays, and the body alone says so.
  await page.press(third, 'Close preview')
  await page.press(page.row(0), 'View note')
  const [failing] = page.dialogs()
  texts.waiting[4].reject(Error('unreachable'))
  await flush()
  assert.equal(failing.open, true)
  assert.equal(failing.childNodes.length, frame)
  assert.equal(bodies(failing).length, 1)
  assert.equal(bodies(failing)[0].childNodes.length, 0)
  assert.ok(bodies(failing)[0].textContent.length > 0)
  assert.equal(bodies(failing)[0].getAttribute('role'), 'alert')
  assert.equal(statuses(failing).length, 0)

  // Edit in the dialog opens the note of the page.
  await page.press(failing, 'Edit note')
  assert.deepEqual(page.did, [['open', idOf(0)]])
  assert.equal(page.dialogs().length, 0)
})

test('another Universe is asked from the start', async () => {
  const notes = many(3)
  const {shown, asked} = await mounted({notes})
  const before = asked.length
  notes.splice(0, 3, head(7))
  shown.renew()
  await flush()
  assert.equal(asked.length, before + 1)
  assert.equal(asked.at(-1).cursor, null)
})

test('Restore brings back the note under its ID', async () => {
  const notes = many(4)
  Object.assign(notes[2], {deleted: true, title: 'Winter plans'})
  const page = await mounted({notes})
  const filters = page.one('nl-filters')
  await page.press(filters, 'Deleted')
  assert.deepEqual(page.keys(), [idOf(2)])
  assert.match(page.row(2).textContent, /Winter plans/)
  assert.equal(page.button(page.row(2), 'View note'), undefined)

  await page.press(page.row(2), 'Restore')
  assert.deepEqual(page.requests, [{kind: 'notes', op: 'restore', id: idOf(2)}])
  assert.deepEqual(page.keys(), [])
  await page.press(filters, 'All')
  assert.deepEqual(page.keys(), [0, 1, 2, 3].map(idOf))
})

test('a pin reads the version of the note first, and a note that is gone at the press leaves the list', async () => {
  const notes = many(3)
  const page = await mounted({notes})
  await page.press(page.row(2), 'Pin')
  assert.deepEqual(page.requests, [{kind: 'notes', op: 'pin', id: idOf(2), version: 'r:1:0', pinned: true}])
  assert.deepEqual(page.keys(), [2, 0, 1].map(idOf))
  assert.equal(page.button(page.row(2), 'Unpin').getAttribute('aria-pressed'), 'true')

  notes.splice(1, 1)
  await page.press(page.row(1), 'Pin')
  assert.equal(page.requests.length, 1)
  assert.deepEqual(page.keys(), [2, 0].map(idOf))
})

test('Delete on a card asks first: Cancel removes nothing, Delete removes that note once', async () => {
  const page = await mounted({notes: many(2), whole: true})
  const removals = () => page.requests.filter(data => data.op === 'remove')
  await page.press(page.row(1), 'Delete')
  await page.press(page.dialogs()[0], 'Cancel')
  assert.deepEqual(removals(), [])
  assert.equal(page.dialogs().length, 0)

  await page.press(page.row(1), 'Delete')
  await page.press(page.dialogs()[0], 'Delete')
  assert.deepEqual(removals(), [{kind: 'notes', op: 'remove', id: idOf(1), version: 'r:1:0'}])
  assert.equal(page.row(1), undefined)
})
