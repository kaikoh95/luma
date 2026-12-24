// What came across (Contract 6.1, the report; 6.6, WHERE THE KEY LIES; 6.9, row 19), over stand-ins of the entries.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {askHandover, cameOverNotice, cameOverPanel} from '../../web/came-over.js'
import {fakeDocument, flush} from './dom.js'

const BOX = 'a'.repeat(64) + '.json'
const PLACE = '/synthetic/Luma/before-v1-2026-12-25'
const BEFORE = {
  at: 1_900_000_000_000,
  counts: {notes: 12, chats: 3, texts: 40},
  left: [
    {class: 'notes', id: 'note-7', place: 'notes/note-7', code: 'invalid_input'},
    {class: 'chats', id: null, place: BOX, code: 'needs_browser'},
    {class: 'texts', id: null, place: 'later-2026-12-26.json/pins', code: 'written_later'}
  ],
  waiting: [BOX],
  bytes: 123456,
  folder: PLACE
}

function memory() {
  const held = new Map()
  return {getItem: key => held.get(key) ?? null, setItem: (key, value) => void held.set(key, value)}
}
// The hub's side: the place of the folder goes to the owner in the app alone.
function shellOf({surface = 'app', before = BEFORE, backup = null} = {}) {
  const went = []
  return {
    went,
    surface,
    go: (...to) => went.push(to),
    engine: {
      async call(entry) {
        if (entry === 'storage.before') return before && {...before, folder: surface === 'app' ? before.folder : null}
        if (entry === 'backup.state' && backup) return backup
        throw Object.assign(Error('not_owner'), {code: 'not_owner'})
      }
    }
  }
}
const buttons = root => root.all().filter(node => node.tag === 'button')
const button = (root, text) => buttons(root).find(node => node.textContent === text)

test('the notice shows once after an import and never on a new computer', async () => {
  const document = fakeDocument(),
    store = memory()
  const fresh = cameOverNotice(shellOf({before: null}), {document, store})
  await flush()
  assert.equal(fresh.element.hidden, true)

  const shell = shellOf()
  const notice = cameOverNotice(shell, {document, store})
  await flush()
  assert.equal(notice.element.hidden, false)
  assert.match(notice.element.textContent, /came across.*3 items stayed behind/)
  button(notice.element, 'See what came across').click()
  assert.deepEqual(shell.went, [['storage']])

  const again = cameOverNotice(shellOf(), {document, store})
  await flush()
  assert.equal(again.element.hidden, true)
})

test('each item left behind has its kind, a reason in words, and the sentence that it exists only in the folder of before', async () => {
  const document = fakeDocument()
  const panel = cameOverPanel(shellOf(), {document, store: memory()})
  await flush()
  const text = panel.element.textContent
  assert.match(text, /Notes: 12/)
  assert.match(text, /Note notes\/note-7 Luma could not read it\. It exists only in the folder of before\./)
  assert.match(text, /An older Luma wrote it after the update\. It exists only in the folder of before\./)
  assert.match(text, /123,456 bytes\. Things you delete later in Luma are still in it\./)
  // The locked box stands once, under the chats that wait.
  assert.match(text, /Stayed behind: 2/)
  assert.match(text, /Open Luma’s portal in the browser where you wrote them/)
})

test('only the owner, in the app, sees the place of the folder, and no button removes it', async () => {
  const document = fakeDocument()
  const owner = cameOverPanel(shellOf(), {document, store: memory()})
  const portal = cameOverPanel(shellOf({surface: 'portal'}), {document, store: memory()})
  await flush()
  assert.equal(owner.element.textContent.includes(PLACE), true)
  assert.equal(portal.element.hidden, false)
  assert.equal(portal.element.textContent.includes(PLACE), false)
  assert.deepEqual(buttons(owner.element), [])
})

test('a locked web chat says in which browser to unlock it, and without a clear yes there no turn leaves that browser', async () => {
  const document = fakeDocument(),
    store = memory()
  let runs = 0
  const run = async () => ++runs
  const asked = askHandover({box: BOX, run, host: document.body, document, store})
  await flush()
  assert.equal(runs, 0)
  button(document.body, 'No, leave them here').click()
  assert.equal(await asked, null)
  // It asks once: a later visit neither asks nor sends, and the entry of Storage says so.
  assert.equal(await askHandover({box: BOX, run, host: document.body, document, store}), null)
  assert.deepEqual(buttons(document.body), [])
  assert.equal(runs, 0)
  const panel = cameOverPanel(shellOf({surface: 'portal'}), {document, store})
  await flush()
  assert.match(panel.element.textContent, /In this browser you said no/)

  const other = memory()
  const second = askHandover({box: BOX, run, host: document.body, document, store: other})
  button(document.body, 'Yes, bring them in').click()
  assert.equal(await second, 1)
  assert.equal(await askHandover({box: BOX, run, host: document.body, document, store: other}), 2)
})

test('Save a recovery key is offered where the key is in the keychain, and closing it is respected', async () => {
  const document = fakeDocument(),
    store = memory()
  const backup = {on: false, folder: null, last: null, keyIn: 'keychain', fault: null}
  const shell = shellOf({backup})
  const notice = cameOverNotice(shell, {document, store})
  await flush()
  assert.ok(button(notice.element, 'Save a recovery key'))
  assert.equal(button(notice.element, 'See what came across'), undefined)

  button(notice.element, 'Close').click()
  assert.equal(notice.element.hidden, true)
  assert.deepEqual(shell.went, [])
  const again = cameOverNotice(shellOf({backup}), {document, store})
  await flush()
  assert.equal(again.element.hidden, true)

  const inFile = cameOverNotice(shellOf({backup: {...backup, keyIn: 'file'}}), {document, store: memory()})
  await flush()
  assert.equal(button(inFile.element, 'Save a recovery key'), undefined)
})
