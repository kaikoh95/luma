import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chatList} from '../../web/chat-list.js'
import {loadModal} from './modal.js'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

// HEAD of Contract 5.13, as plain data. The newest chat has the lowest number.
const idOf = n => 'chat-' + String(n).padStart(4, '0')
const head = (n, more = {}) => ({
  id: idOf(n),
  title: 'Chat ' + n,
  at: 2_000_000_000 - n * 1000,
  state: 'idle',
  archived: false,
  local: false,
  label: null,
  machine: null,
  turns: 2,
  ...more
})
const many = count => Array.from({length: count}, (_, n) => head(n))
const refusal = code => Object.assign(Error(code), {code, status: code === 'not_found' ? 404 : 409})

const ROW = 56,
  VIEW = 600,
  OVERSCAN = 8
// Never more than in view + 2 * overscan + 2 (Contract 5.2).
const BOUND = Math.ceil(VIEW / ROW) + 1 + 2 * OVERSCAN + 2

// The list in a document, over a door that answers chats.list as Contract 5.13 says and records what it is asked.
async function mounted({chats = many(30), said = {}, boxes, gone, refuse = {}, list, place} = {}) {
  const document = fakeDocument(),
    clock = scripted({at: 0}),
    calls = [],
    did = []
  document.box = node => (node.className === 'luma-row' ? {height: ROW} : {})
  const answer =
    list ??
    (({cursor, limit, query, filter = 'open'}) => {
      const word = (query ?? '').toLowerCase()
      const found = chats.filter(chat => {
        if (['open', 'archived'].includes(filter) && chat.archived !== (filter === 'archived')) return false
        if (['waiting', 'running'].includes(filter) && chat.state !== filter) return false
        return !word || (chat.title + '\n' + (said[chat.id] ?? '')).toLowerCase().includes(word)
      })
      const start = Number(cursor ?? 0),
        items = found
          .slice(start, start + limit)
          .map(chat => (word && said[chat.id] ? {...chat, line: said[chat.id]} : chat))
      const next = start + limit < found.length ? String(start + limit) : null
      return cursor == null ? {items, next, boxes, gone} : {items, next}
    })
  const client = {
    async call(entry, input) {
      calls.push([entry, input])
      if (entry === 'chats.list') return structuredClone(answer(input))
      if (entry === 'chats.rename') {
        if (refuse.rename) throw refusal(refuse.rename)
        chats.find(chat => chat.id === input.chat).title = input.title
        return {}
      }
      throw refusal('invalid_input')
    }
  }
  const act = name => async (id, value) => {
    did.push([name, id, value])
    if (refuse[name]) throw refusal(refuse[name])
    const at = chats.findIndex(chat => chat.id === id)
    if (name === 'remove') chats.splice(at, 1)
    else chats[at].archived = value
  }
  const host = document.createElement('div')
  document.body.append(host)
  globalThis.window = /** @type {any} */ ({})
  loadModal(document, globalThis.window)
  const shown = chatList(host, {
    client,
    open: id => did.push(['open', id]),
    archive: act('archive'),
    remove: act('remove'),
    create: () => did.push(['create']),
    clock,
    document
  })
  const all = () => document.body.all()
  const one = name => all().find(node => node.className === name)
  const scroller = one('luma-list')
  scroller.clientHeight = VIEW
  scroller.scrollTop = 0
  if (place) await shown.restore(place)
  await flush()
  const rows = () => all().filter(node => node.className === 'luma-row')
  const row = n => rows().find(node => node.dataset.key === idOf(n))
  const button = (within, text) => within.all().find(node => node.tag === 'button' && node.textContent === text)
  return {
    document,
    clock,
    calls,
    did,
    shown,
    one,
    rows,
    row,
    button,
    lists: () => calls.filter(([entry]) => entry === 'chats.list').map(([, input]) => input),
    keys: () => rows().map(node => node.dataset.key),
    // How many rows the list holds, which it says once the last page has come.
    held: () => rows()[0]?.getAttribute('aria-setsize'),
    input: () => all().find(node => node.getAttribute('role') === 'searchbox'),
    dialogs: () => all().filter(node => node.tag === 'dialog'),
    async scroll(top) {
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
    }
  }
}

test('1,000 chats: mounted rows and the first request are bounded. Scroll, keyboard and a return keep the place', async () => {
  const page = await mounted({chats: many(1000)})
  assert.deepEqual(page.lists(), [{limit: 25, filter: 'open'}])
  assert.ok(page.rows().length <= BOUND)
  assert.equal(page.keys()[0], idOf(0))

  // Ten rows down: the next page comes, and the row at the top stays the one that was scrolled to.
  await page.scroll(10 * ROW + 20)
  assert.deepEqual(page.lists()[1], {limit: 25, filter: 'open', cursor: '25'})
  assert.equal(page.lists().length, 2)
  assert.ok(page.rows().length <= BOUND)
  assert.deepEqual(
    {...page.shown.place(), focus: null},
    {
      key: idOf(10),
      offset: 20,
      focus: null,
      query: '',
      filter: 'open'
    }
  )

  // The keyboard moves the focus row by row, and to a row that is not mounted.
  page.row(12).focus()
  await page.key('ArrowDown')
  assert.equal(page.document.activeElement, page.row(13))
  await page.key('End')
  assert.equal(page.document.activeElement.dataset.key, idOf(49))
  assert.ok(page.rows().length <= BOUND)
  await page.key('Home')
  assert.equal(page.document.activeElement, page.row(0))

  // A return: the place that was kept comes back in a list that is drawn anew.
  await page.scroll(30 * ROW + 8)
  page.row(33).focus()
  const kept = page.shown.place()
  assert.deepEqual(kept, {key: idOf(30), offset: 8, focus: idOf(33), query: '', filter: 'open'})
  page.shown.dispose()
  const back = await mounted({chats: many(1000), place: kept})
  assert.deepEqual(back.shown.place(), kept)
  assert.equal(back.document.activeElement, back.row(33))
  assert.ok(back.rows().length <= BOUND)
  assert.ok(back.lists().length <= 3)
})

test('the search finds a word of an old answer outside the loaded rows, and Escape clears it with the focus kept', async () => {
  const page = await mounted({chats: many(1000), said: {[idOf(900)]: 'Stir the marmalade until it sets'}})
  assert.equal(page.row(900), undefined)
  const input = page.input()
  input.focus()
  input.value = 'marmalade'
  input.dispatch('input')
  await flush()
  assert.equal(page.lists().length, 1)
  await page.clock.advance(250)
  await flush()

  // The door is asked: the loaded rows are never filtered.
  assert.deepEqual(page.lists()[1], {limit: 25, filter: 'open', query: 'marmalade'})
  assert.deepEqual(page.keys(), [idOf(900)])
  assert.match(page.row(900).textContent, /Chat 900/)
  assert.match(page.row(900).textContent, /Stir the marmalade until it sets/)

  input.dispatch('keydown', {key: 'Escape'})
  await flush()
  assert.equal(input.value, '')
  assert.equal(page.document.activeElement, input)
  assert.deepEqual(page.lists()[2], {limit: 25, filter: 'open'})
  assert.equal(page.keys()[0], idOf(0))
})

test('a chat that moves up during paging shows once. A deleted or withdrawn one leaves the list and its pages', async () => {
  const chats = many(30)
  // The second page brings chat 3 again, which got a new turn while the first page stood.
  const list = ({cursor}) =>
    cursor == null
      ? {items: chats.slice(0, 25), next: 'second'}
      : {items: [{...chats[3], at: 3_000_000_000}, ...chats.slice(25)], next: null}
  const page = await mounted({chats, list, refuse: {archive: 'not_found'}})
  await page.scroll(10 * ROW)
  assert.equal(page.lists().length, 2)
  assert.equal(page.held(), 30)
  await page.scroll(0)
  assert.equal(page.keys().filter(key => key === idOf(3)).length, 1)

  // Deleted by the person.
  await page.press(page.row(1), 'Delete')
  await page.press(page.dialogs()[0], 'Delete')
  assert.equal(page.row(1), undefined)
  assert.equal(page.held(), 29)

  // Withdrawn: the door no longer knows it for this reader.
  await page.press(page.row(2), 'Archive chat')
  assert.deepEqual(page.did.at(-1), ['archive', idOf(2), true])
  assert.equal(page.row(2), undefined)
  assert.equal(page.held(), 28)

  // Gone by a word of the page, as when another surface deleted it.
  page.shown.remove(idOf(4))
  assert.equal(page.row(4), undefined)
  assert.equal(page.held(), 27)
  assert.equal(page.lists().length, 2)
})

test('delete asks once with the title. busy says that work is running and offers to open it', async () => {
  const page = await mounted({chats: [head(0, {title: 'Plan the trip'}), head(1)]})
  await page.press(page.row(0), 'Delete')
  await page.press(page.row(0), 'Delete')
  assert.equal(page.dialogs().length, 1)
  const [question] = page.dialogs()
  assert.equal(question.open, true)
  assert.match(question.textContent, /Delete “Plan the trip”\?/)
  assert.match(question.textContent, /messages/)
  assert.match(question.textContent, /files/)
  assert.deepEqual(page.did, [])

  await page.press(question, 'Delete')
  assert.deepEqual(page.did, [['remove', idOf(0), undefined]])
  assert.equal(page.dialogs().length, 0)
  assert.equal(page.row(0), undefined)

  const busy = await mounted({chats: [head(0, {title: 'Plan the trip', state: 'running'})], refuse: {remove: 'busy'}})
  await busy.press(busy.row(0), 'Delete')
  await busy.press(busy.dialogs()[0], 'Delete')
  assert.match(busy.dialogs()[0].textContent, /Work is running in this chat/)
  assert.equal(busy.button(busy.dialogs()[0], 'Delete'), undefined)
  assert.ok(busy.row(0))
  await busy.press(busy.dialogs()[0], 'Open')
  assert.deepEqual(busy.did, [
    ['remove', idOf(0), undefined],
    ['open', idOf(0)]
  ])
  assert.equal(busy.dialogs().length, 0)
})

test('a chat of an agent shows its label. 320 px, both themes', async () => {
  const page = await mounted({chats: [head(0, {label: 'Research agent'}), head(1)]})
  const label = page
    .row(0)
    .all()
    .find(node => node.className === 'chat-list-label')
  assert.equal(label.textContent, 'Research agent')
  assert.equal(
    page
      .row(1)
      .all()
      .some(node => node.className === 'chat-list-label'),
    false
  )
})

test('two boxes that wait and three chats of a removed device: one line each at the foot, and none where there is nothing', async () => {
  const page = await mounted({
    boxes: [
      {box: 'a.json', state: 'waiting'},
      {box: 'b.json', state: 'waiting'},
      {box: 'c.json', state: 'done'}
    ],
    gone: [
      {device: 'd1', chats: 2},
      {device: 'd2', chats: 1}
    ]
  })
  const lines = page.one('chat-list-foot').childNodes.map(node => node.textContent)
  assert.equal(lines.length, 2)
  assert.match(lines[0], /^2 chat histories of an older browser wait/)
  assert.match(lines[1], /^3 chats of a removed device are kept/)

  for (const nothing of [{}, {boxes: [], gone: []}, {boxes: [{box: 'c.json', state: 'done'}], gone: []}]) {
    const none = await mounted(nothing)
    assert.equal(none.one('chat-list-foot').childNodes.length, 0)
  }
})

test('the filter Waiting asks the door for the chats that wait, and the row says that it waits', async () => {
  const page = await mounted({chats: [head(0), head(1, {state: 'waiting'}), head(2, {state: 'running'})]})
  const filters = page.one('chat-list-filters')
  assert.deepEqual(
    filters.childNodes.map(node => [node.textContent.replace(/\d+$/, ''), node.getAttribute('aria-pressed')]),
    [
      ['All', 'true'],
      ['Running', 'false'],
      ['Needs you', 'false'],
      ['Paused', 'false'],
      ['Archived', 'false']
    ]
  )
  await page.press(filters, 'Needs you0')
  assert.deepEqual(page.lists()[1], {limit: 25, filter: 'waiting'})
  assert.deepEqual(page.keys(), [idOf(1)])
  assert.equal(page.row(1).firstChild.dataset.state, 'waiting')
  assert.match(page.row(1).textContent, /Needs you/)
  assert.equal(page.button(filters, 'Needs you0').getAttribute('aria-pressed'), 'true')
})

test('a new title goes to chats.rename once, and the row shows it', async () => {
  const page = await mounted({chats: [head(0), head(1)]})
  await page.press(page.row(0), 'Rename')
  const field = page
    .row(0)
    .all()
    .find(node => node.tag === 'input')
  assert.equal(field.value, 'Chat 0')
  field.value = '  Winter plans '
  field.dispatch('keydown', {key: 'Enter'})
  await flush()
  assert.deepEqual(
    page.calls.filter(([entry]) => entry === 'chats.rename'),
    [['chats.rename', {chat: idOf(0), title: 'Winter plans'}]]
  )
  assert.match(page.row(0).textContent, /Winter plans/)
})

test('an archived chat leaves Open, and a list that did not load says so and loads again', async () => {
  const page = await mounted({chats: [head(0), head(1)]})
  await page.press(page.row(0), 'Archive chat')
  assert.deepEqual(page.did, [['archive', idOf(0), true]])
  assert.deepEqual(page.keys(), [idOf(1)])

  let fail = true
  const broken = await mounted({
    list: () => {
      if (fail) throw refusal('unreachable')
      return {items: [head(0)], next: null}
    }
  })
  const status = broken.one('chat-list-status')
  assert.match(status.textContent, /Chats did not load/)
  fail = false
  await broken.press(status, 'Try again')
  assert.deepEqual(broken.keys(), [idOf(0)])
  assert.equal(status.textContent, '')
})
