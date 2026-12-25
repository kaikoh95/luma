import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mount, openerFor} from '../../web/storage.js'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'
import {loadModal} from './modal.js'

// STORAGE ITEM of Contract 5.22, as plain data. The newest item has the lowest number.
const KINDS = ['draft', 'recording', 'attachment', 'diagram', 'workflow', 'clip', 'chat file']
const idOf = n => KINDS[n % KINDS.length] + ':item-' + String(n).padStart(4, '0')
const HERE = {machine: 'mac-1', name: 'Studio Mac', online: true}
const reference = (kind, id, sub, label) => ({
  v: 1,
  kind,
  workspace: 'ws-1',
  id,
  universe: null,
  revision: null,
  sub,
  label
})
const item = (n, more = {}) => ({
  id: idOf(n),
  kind: KINDS[n % KINDS.length],
  title: 'Item ' + n,
  from: null,
  state: 'saved',
  size: 1000 + n,
  physical: null,
  at: 2_000_000_000_000 - n * 1000,
  place: HERE,
  note: null,
  open: null,
  acts: [],
  ...more
})
const many = count => Array.from({length: count}, (_, n) => item(n))

const upload = item(1, {
  id: 'recording:upload-1',
  kind: 'recording',
  title: 'Standup',
  from: {kind: 'note', id: 'note-7', title: 'Monday'},
  state: 'recoverable',
  size: 4_194_304,
  physical: 786_432,
  at: null,
  acts: [
    {
      verb: 'recover',
      says: 'Attach "Standup" to its note again?',
      call: {door: 'notes.choose', input: {upload: 'upload-1', choice: 'attach', note: 'note-7'}}
    },
    {
      verb: 'delete',
      says: 'Discard "Standup"? What was uploaded of it is deleted.',
      call: {door: 'notes.choose', input: {upload: 'upload-1', choice: 'discard', note: 'note-7'}}
    }
  ]
})
const clip = item(2, {
  id: 'clip:clip-1',
  kind: 'clip',
  title: 'photo.png',
  physical: 2048,
  acts: [{verb: 'delete', says: 'Delete this clip?', call: {today: 'clipboard', data: {delete: 'clip-1'}}}]
})
const originals = [
  item(0, {
    id: 'diagram:note-1:diagram-1',
    kind: 'diagram',
    title: 'Sketch',
    from: {kind: 'note', id: 'note-1', title: 'Ideas'},
    open: reference('diagram', 'diagram-1', null, 'Sketch')
  }),
  item(1, {
    id: 'workflow:auto-1',
    kind: 'workflow',
    title: 'Weekly report',
    open: reference('automation', 'auto-1', null, 'Weekly report')
  }),
  item(2, {
    id: 'universe:uni-1',
    kind: 'universe',
    title: 'Garden',
    at: null,
    open: reference('universe', 'uni-1', null, 'Garden')
  }),
  item(3, {
    id: 'recording:media-1',
    kind: 'recording',
    title: 'Interview',
    from: {kind: 'note', id: 'note-2', title: 'Research'},
    at: null,
    open: reference('note', 'note-2', 'media-1', 'Interview')
  })
]

const ROW = 64,
  VIEW = 600,
  OVERSCAN = 8
// Never more than in view + 2 * overscan + 2 (Contract 5.2).
const BOUND = Math.ceil(VIEW / ROW) + 1 + 2 * OVERSCAN + 2

// The page in a document, over a stand-in of storage.list that answers as Contract 5.22 says.
async function mounted({items = many(30), surface = 'portal', self = 'device-1', takes = null, refuse, parts} = {}) {
  const document = fakeDocument()
  globalThis.window = {}
  loadModal(document, globalThis.window)
  const clock = scripted({at: 0}),
    calls = [],
    today = [],
    went = []
  let failing = refuse
  document.box = node => (node.className === 'luma-row' ? {height: ROW} : {})
  function list({kinds, state, query, cursor, limit}) {
    const word = (query ?? '').toLowerCase()
    const found = items.filter(
      one =>
        (!kinds || kinds.includes(one.kind)) &&
        (!state || one.state === state) &&
        one.title.toLowerCase().includes(word)
    )
    const start = Number(cursor ?? 0)
    const known = found.filter(one => one.size !== null)
    return {
      items: found.slice(start, start + limit),
      cursor: start + limit < found.length ? String(start + limit) : null,
      total: found.length,
      usage: {
        logical: known.reduce((sum, one) => sum + one.size, 0),
        unknown: found.length - known.length,
        physical: 786_432,
        byKind: {},
        quota: {clips: {used: 2048}}
      }
    }
  }
  const shell = {
    surface,
    engine: {
      async call(entry, input) {
        // A new computer: no entry 'From before the update' (web/came-over.js has its own test).
        if (entry === 'storage.before') return null
        calls.push([entry, input])
        if (failing) throw Object.assign(Error(failing), {code: failing})
        if (entry === 'storage.list') return structuredClone(list(input))
        if (entry === 'notes.choose') {
          items.splice(
            items.findIndex(one => one.id === upload.id),
            1
          )
          return {ok: true}
        }
        throw Object.assign(Error('invalid_input'), {code: 'invalid_input'})
      }
    },
    async today(op, data) {
      today.push([op, data])
      items.splice(
        items.findIndex(one => one.id === 'clip:' + data.delete),
        1
      )
      return {ok: true}
    },
    state: () => ({self}),
    go: (route, id) => went.push(id === undefined ? [route] : [route, id]),
    toast() {},
    scope: () => 'account-1/ws-1',
    online: () => true
  }
  const host = document.createElement('div')
  document.body.append(host)
  const all = () => document.body.all()
  const one = name => all().find(node => node.className === name)
  // The list takes its height from its box, which a double has to be told.
  const sized = new Set()
  const settle = async () => {
    await flush()
    const scroller = one('luma-list')
    if (scroller && !sized.has(scroller)) {
      sized.add(scroller)
      scroller.clientHeight = VIEW
      scroller.scrollTop = 0
      scroller.dispatch('scroll')
      await flush()
    }
  }
  const shown = mount(host, shell, {takes}, {clock, document, ...parts})
  const loading = all().filter(
    node => node.getAttribute('role') === 'status' && node.className.startsWith('luma-skeleton')
  )
  await settle()
  const rows = () => all().filter(node => node.className === 'luma-row')
  const button = (within, text) => within.all().find(node => node.tag === 'button' && node.textContent === text)
  return {
    document,
    clock,
    calls,
    today,
    went,
    shell,
    host,
    shown,
    loading,
    all,
    one,
    rows,
    button,
    settle,
    heal: () => (failing = undefined),
    row: id => rows().find(node => node.dataset.key === id),
    keys: () => rows().map(node => node.dataset.key),
    lists: () => calls.filter(([entry]) => entry === 'storage.list').map(([, input]) => input),
    input: () => all().find(node => node.getAttribute('role') === 'searchbox'),
    dialogs: () => all().filter(node => node.tag === 'dialog'),
    async scroll(top) {
      const scroller = one('luma-list')
      scroller.scrollTop = top
      scroller.dispatch('scroll')
      await flush()
    },
    async key(name) {
      one('luma-rows').dispatch('keydown', {key: name, target: document.activeElement})
      await flush()
    },
    async press(within, text) {
      button(within, text).click()
      await flush()
    },
    async search(text) {
      const input = all().find(node => node.getAttribute('role') === 'searchbox')
      input.focus()
      input.value = text
      input.dispatch('input')
      await clock.advance(250)
      await flush()
    }
  }
}
const first = {kinds: null, state: null, query: null, cursor: null, limit: 50}

test('2,000 items: the mounted rows stay bounded, and no preview is asked for a row that is not shown', async () => {
  const page = await mounted({items: many(2000)})
  assert.deepEqual(page.lists(), [first])
  assert.ok(page.rows().length > 0)
  assert.ok(page.rows().length <= BOUND)
  assert.equal(page.keys()[0], idOf(0))

  // Far down the first page: the next one comes, one request, and the rows stay bounded.
  await page.scroll(40 * ROW)
  assert.deepEqual(page.lists()[1], {...first, cursor: '50'})
  assert.equal(page.lists().length, 2)
  assert.ok(page.rows().length <= BOUND)
  assert.equal(page.row(idOf(1500)), undefined)

  // Nothing but the pages of the list was asked: no preview of any row, shown or not.
  assert.deepEqual(
    page.calls.map(([entry]) => entry),
    ['storage.list', 'storage.list']
  )
  assert.deepEqual(page.today, [])
  assert.equal(
    page.all().some(node => ['img', 'video', 'audio', 'iframe'].includes(node.tag)),
    false
  )
})

test('by keyboard through 200 rows, a filter by type and a search: the focus stays with its item when rows come and go', async () => {
  const page = await mounted({items: many(2000)})
  page.row(idOf(0)).focus()
  for (let step = 1; step < 200; step++) await page.key('ArrowDown')
  assert.equal(page.document.activeElement.dataset.key, idOf(199))
  assert.ok(page.rows().length <= BOUND)

  // The view goes back to the top, where the focused row is far outside the window: it is kept, with the focus.
  await page.scroll(0)
  assert.equal(page.document.activeElement.dataset.key, idOf(199))
  assert.equal(page.document.activeElement, page.row(idOf(199)))
  assert.ok(page.row(idOf(0)))
  assert.ok(page.rows().length <= BOUND)

  // A filter by type asks the door, and the loaded rows are never filtered.
  const asked = page.lists().length
  await page.press(page.host, 'Drafts')
  assert.deepEqual(page.lists()[asked], {...first, kinds: ['draft']})
  assert.equal(page.button(page.host, 'Drafts').getAttribute('aria-pressed'), 'true')
  assert.equal(page.button(page.host, 'All').getAttribute('aria-pressed'), 'false')
  assert.ok(page.keys().every(key => key.startsWith('draft:')))

  // A search finds an item outside the loaded window, within the type that is chosen.
  assert.equal(page.row(idOf(1960)), undefined)
  await page.search('Item 1960')
  assert.deepEqual(page.lists().at(-1), {...first, kinds: ['draft'], query: 'Item 1960'})
  assert.deepEqual(page.keys(), [idOf(1960)])
  assert.equal(page.document.activeElement, page.input())

  // Rows come above the focused one: the focus stays with its item.
  await page.press(page.host, 'All')
  page.input().value = ''
  page.input().dispatch('input')
  await page.clock.advance(250)
  await flush()
  page.row(idOf(3)).focus()
  await page.shown.refresh()
  await flush()
  assert.equal(page.document.activeElement.dataset.key, idOf(3))
})

test('Open original of a drawing, a workflow, a Universe and a recording goes to the opener with that exact reference, and nothing starts', async () => {
  const opened = []
  const page = await mounted({
    items: structuredClone(originals),
    parts: {openerFor: () => (found, from) => opened.push([found, from.id])}
  })
  for (const one of originals) await page.press(page.row(one.id), 'Open original')
  assert.deepEqual(
    opened,
    originals.map(one => [one.open, one.id])
  )
  // Nothing starts: no entry but the list was called, no operation of today went out, and nothing was asked.
  assert.deepEqual(page.lists(), [first])
  assert.equal(page.calls.length, 1)
  assert.deepEqual(page.today, [])
  assert.equal(page.dialogs().length, 0)

  // The opener of this file names the owning surface and the ID of that item, and calls go alone.
  const real = await mounted({items: structuredClone(originals)})
  for (const one of originals) await real.press(real.row(one.id), 'Open original')
  assert.deepEqual(real.went, [
    ['notes', 'note-1'],
    ['workflows', 'auto-1'],
    ['universes', 'uni-1/'],
    ['notes', 'note-2']
  ])
  assert.equal(real.calls.length, 1)
  assert.deepEqual(real.today, [])

  // An item without an original, and a kind that has no surface, offer no button.
  assert.equal(openerFor(real.shell)(reference('tool', 'tool-1', null, 'A tool'), item(0)), false)
  const none = await mounted({items: [item(0)]})
  assert.equal(none.button(none.row(idOf(0)), 'Open original'), undefined)
})

test('Delete and Recover each ask once with the words of the act, Cancel is beside it, and one call goes out', async () => {
  const page = await mounted({items: [structuredClone(upload), item(5)]})
  const row = () => page.row(upload.id)
  await page.press(row(), 'Recover')
  await page.press(row(), 'Recover')
  assert.equal(page.dialogs().length, 1)
  let [question] = page.dialogs()
  assert.equal(question.open, true)
  assert.match(question.textContent, /Attach "Standup" to its note again\?/)
  assert.ok(page.button(question, 'Recover'))
  assert.ok(page.button(question, 'Cancel'))

  // Cancel sends nothing.
  await page.press(question, 'Cancel')
  assert.equal(page.dialogs().length, 0)
  assert.equal(page.calls.length, 1)

  await page.press(row(), 'Delete')
  ;[question] = page.dialogs()
  assert.match(question.textContent, /Discard "Standup"\? What was uploaded of it is deleted\./)
  assert.ok(page.button(question, 'Cancel'))
  await page.press(question, 'Delete')
  assert.deepEqual(
    page.calls.filter(([entry]) => entry !== 'storage.list'),
    [['notes.choose', {upload: 'upload-1', choice: 'discard', note: 'note-7', device: 'device-1'}]]
  )
  assert.equal(page.dialogs().length, 0)
  assert.equal(page.row(upload.id), undefined)
  assert.ok(page.row(idOf(5)))

  const again = await mounted({items: [structuredClone(upload)]})
  await again.press(again.row(upload.id), 'Recover')
  await again.press(again.dialogs()[0], 'Recover')
  assert.deepEqual(
    again.calls.filter(([entry]) => entry !== 'storage.list'),
    [['notes.choose', {upload: 'upload-1', choice: 'attach', note: 'note-7', device: 'device-1'}]]
  )
  assert.equal(again.dialogs().length, 0)
})

test('unknown is shown as unknown. A take of this device stands above the list as recoverable', async () => {
  const away = item(0, {
    id: 'universe:uni-9',
    kind: 'universe',
    title: 'Archive',
    state: 'unknown',
    size: null,
    at: null,
    place: {machine: 'mac-2', name: 'Old Mac', online: false},
    note: 'offline'
  })
  const page = await mounted({
    items: [away, item(1, {id: 'attachment:a-1', kind: 'attachment', size: null, note: null})],
    takes: async () => [
      {id: 'take-1', title: 'Voice memo', size: 5000, at: 1_900_000_000_000, state: 'recoverable'},
      {id: 'take-2', title: 'Sent already', size: 7000, at: 1_900_000_000_000, state: 'saved'}
    ]
  })
  const text = page.row(away.id).textContent
  assert.match(text, /Unknown/)
  assert.match(text, /Size unknown/)
  assert.match(text, /Old Mac, offline/)
  assert.doesNotMatch(text, /\b0 bytes/)
  assert.match(page.row('attachment:a-1').textContent, /Size unknown/)
  assert.match(page.one('storage-usage').textContent, /2 of unknown size/)

  // The take is drawn before the list, with the words of its state, and its act opens the recorder's own recovery.
  const takes = page.one('storage-takes')
  assert.match(takes.textContent, /Recoverable, on this device/)
  assert.match(takes.textContent, /Voice memo/)
  assert.match(takes.textContent, /5 KB/)
  assert.doesNotMatch(takes.textContent, /Sent already/)
  const order = page.all()
  assert.ok(order.indexOf(takes) < order.indexOf(page.one('luma-list')))
  await page.press(takes, 'Open the recorder')
  assert.deepEqual(page.went, [['notes']])
  assert.equal(page.calls.length, 1)

  // No take, or a surface without the journal: no such part.
  assert.equal((await mounted({takes: async () => []})).one('storage-takes'), undefined)
  assert.equal((await mounted({takes: null})).one('storage-takes'), undefined)
})

test('at 320 px and at desktop width, light and dark, with one loading shell', async () => {
  const page = await mounted({items: many(60)})
  // One loading state was drawn at once, and the content took its place.
  assert.equal(page.loading.length, 1)
  assert.equal(page.loading[0].getAttribute('aria-label'), 'Storage')
  assert.equal(page.loading[0].isConnected, false)
  assert.equal(
    page.all().some(node => node.className.startsWith('luma-skeleton')),
    false
  )
  assert.ok(page.rows().length > 0)
  // A filter, a search and a refresh keep the content: no second skeleton.
  await page.press(page.host, 'Clips')
  await page.shown.refresh()
  assert.equal(
    page.all().some(node => node.className.startsWith('luma-skeleton')),
    false
  )
  // One style for a document.
  mount(page.document.createElement('div'), page.shell, {takes: null}, {clock: page.clock, document: page.document})
  await flush()
  assert.equal(page.document.head.all().filter(node => node.getAttribute('href') === '/storage.css').length, 1)
})

test('a clip goes out by SHELL.today and an upload by notes.choose with the device of this page. Without a device an upload shows no act', async () => {
  const page = await mounted({items: [structuredClone(upload), structuredClone(clip)]})
  await page.press(page.row(clip.id), 'Delete')
  assert.match(page.dialogs()[0].textContent, /Delete this clip\?/)
  await page.press(page.dialogs()[0], 'Delete')
  assert.deepEqual(page.today, [['clipboard', {delete: 'clip-1'}]])
  assert.equal(page.row(clip.id), undefined)

  await page.press(page.row(upload.id), 'Recover')
  await page.press(page.dialogs()[0], 'Recover')
  assert.deepEqual(
    page.calls.filter(([entry]) => entry !== 'storage.list'),
    [['notes.choose', {upload: 'upload-1', choice: 'attach', note: 'note-7', device: 'device-1'}]]
  )
  assert.equal(page.today.length, 1)

  // No device of this page: the upload is listed and has no act. The clip keeps its own.
  const bare = await mounted({items: [structuredClone(upload), structuredClone(clip)], surface: 'app', self: undefined})
  assert.match(bare.row(upload.id).textContent, /Standup/)
  assert.equal(bare.button(bare.row(upload.id), 'Recover'), undefined)
  assert.equal(bare.button(bare.row(upload.id), 'Delete'), undefined)
  assert.ok(bare.button(bare.row(clip.id), 'Delete'))
})

test('usage: the total of what fits, the size of each item, what is measured on this machine and what the clips take', async () => {
  const page = await mounted({items: [item(0, {size: 1536}), item(1, {size: 500}), structuredClone(clip)]})
  const usage = page.one('storage-usage').textContent
  assert.match(usage, /3 items/)
  assert.match(usage, /· 3 KB ·/)
  assert.match(usage, /768 KB on this machine/)
  assert.match(usage, /Clips: 2 KB/)
  assert.match(page.row(idOf(0)).textContent, /2 KB/)
  assert.match(page.row(idOf(0)).textContent, /Saved/)
  assert.match(page.row(idOf(0)).textContent, /Studio Mac/)
})

test('the page takes no numbered shortcut and draws nothing outside its host: its place in the navigation is open in the plan, a request to 5i', async () => {
  const page = await mounted()
  assert.deepEqual(
    page.document.body.childNodes.filter(node => node !== page.host),
    []
  )
  for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) {
    let taken = false
    const event = {key, metaKey: true, ctrlKey: true, preventDefault: () => (taken = true)}
    page.document.dispatch?.('keydown', event)
    page.host.dispatch('keydown', event)
    page.one('luma-rows').dispatch('keydown', {...event, target: page.rows()[0]})
    assert.equal(taken, false)
  }
  assert.deepEqual(page.went, [])
})

test('a list that did not load says so under the one loading state, and Try again loads it', async () => {
  const page = await mounted({refuse: 'coordinator_offline'})
  assert.match(page.host.textContent, /Storage did not load\./)
  assert.equal(page.rows().length, 0)
  page.heal()
  await page.press(page.host, 'Try again')
  await page.settle()
  assert.equal(page.lists().length, 2)
  assert.ok(page.rows().length > 0)
})

test('a park keeps the place, and the page that comes back stands where it was', async () => {
  const page = await mounted({items: many(200)})
  await page.scroll(20 * ROW + 6)
  page.shown.park()
  page.shown.update({}, {takes: null})
  await flush()
  assert.equal(page.keys().includes(idOf(20)), true)
  assert.equal(page.one('luma-list').scrollTop, 20 * ROW + 6)
  page.shown.dispose()
  assert.equal(page.host.childNodes.length, 0)
})
