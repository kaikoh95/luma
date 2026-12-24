// What the app's page does for chats where the class chat stands at v1 (Contracts 5.2, 5.13 and 5.14, 9). The
// chat page, the popup and the hand-over are doubles that record. Failures give counts and names, and print no
// source.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {appChats, chatAt, chatPages, OUTBOX} from '../../web/app-chats.js'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

const app = readFileSync(new URL('../../web/app.js', import.meta.url), 'utf8')
const conductor = readFileSync(new URL('../../web/conductor.js', import.meta.url), 'utf8')
const count = (text, part) => text.split(part).length - 1

// A store that records, with the turns that a test gives a chat.
function storeOf(calls) {
  const turns = new Map(),
    drafts = new Map(),
    listeners = new Set()
  return {
    turns,
    drafts,
    tell: () => [...listeners].forEach(listener => listener(null)),
    chat: id => ({head: null, turns: turns.get(id) ?? [], sending: []}),
    send: async (id, draft) => void calls.push(['send', id, draft]),
    draft: async (id, draft) => void (calls.push(['draft', id, draft]), drafts.set(id, draft)),
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

function world({on = true, stored = {}} = {}) {
  const calls = [],
    store = storeOf(calls),
    kept = new Map(Object.entries(stored)),
    time = scripted({at: 1000})
  let made = 0,
    uses = 0
  const session = {
    store,
    newChat: () => 'new-' + ++made,
    retain() {
      uses++
      return session
    },
    release: () => void uses--
  }
  const shell = {
    surface: 'app',
    engine: {call: async (entry, input) => (calls.push(['call', entry, input]), {})},
    scope: () => 'one'
  }
  const reports = []
  const chats = appChats({
    shell,
    on: () => on,
    navigate: (page, id) => calls.push(['navigate', page, id]),
    storage: {getItem: key => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value)},
    list: () => [{id: 'old', items: [{text: 'a', reply: 'b'}]}],
    clock: time,
    page: async () => (
      calls.push(['page']),
      {chatSession: (given, outbox) => (calls.push(['session', given === shell, outbox]), session)}
    ),
    popupOf: async () => ({
      chatPopup: (host, options) => {
        calls.push(['popup', options.chat, options.store === store])
        return {focus() {}, dispose: () => calls.push(['popup-gone', options.chat])}
      }
    }),
    handoverOf: async () => ({
      handover: given => ({
        async run() {
          const read = await given.read()
          calls.push(['handover', given.surface, read.box, read.list.length, read.mark])
          await given.client.call('chats.handover', {})
          await given.write({v: 1, done: true})
          const report = reports.shift() ?? {busy: [], waiting: false, done: true}
          return report
        }
      })
    })
  })
  const names = () => calls.map(call => call[0])
  return {calls, names, chats, store, session, kept, reports, time, uses: () => uses}
}

test("pages gets 'chat' and 'chats' of class chat, and nothing of the chat page is asked for before the shell loads one", async () => {
  let asked = 0
  const pages = chatPages(async () => (asked++, {load: () => ({mount: () => 'mounted'})}))
  assert.deepEqual(Object.keys(pages).sort(), ['chat', 'chats'])
  assert.deepEqual([pages.chat.class, pages.chats.class], ['chat', 'chat'])
  assert.equal(asked, 0)
  assert.equal((await pages.chats.load()).mount(), 'mounted')
  assert.equal(asked, 1)
})

test("the ID of 'chat' may be '<chat>/<turn>', and that turn goes into the seed with the outbox of the one scope 'app'", () => {
  assert.deepEqual(chatAt('c1/t9'), {chat: 'c1', turn: 't9'})
  assert.deepEqual(chatAt('c1'), {chat: 'c1', turn: null})
  assert.equal(chatAt(''), null)
  assert.equal(chatAt(undefined), null)
  assert.deepEqual(OUTBOX, {scope: 'app', scopes: null})
  const {chats} = world()
  assert.deepEqual(chats.open('c1/t9'), {chat: 'c1', turn: 't9'})
  assert.deepEqual(chats.seed('chat'), {chat: 'c1', turn: 't9', draft: null, outbox: OUTBOX})
  assert.deepEqual(chats.seed('chats'), {chat: null, turn: null, draft: null, outbox: OUTBOX})
  assert.equal(chats.seed('usage'), null)
})

test('with the class at today no chat is opened and no page gets a seed', () => {
  const {chats, names} = world({on: false})
  assert.equal(chats.open('c1'), null)
  assert.equal(chats.opened(), null)
  assert.equal(chats.seed('chat'), null)
  assert.equal(chats.popup({panel: null, frame: null, keep: [], open: true}), false)
  assert.deepEqual(names(), [])
})

test('an old link, which holds the chat alone, and a link of the new page give the ID that navigate takes', () => {
  const {chats} = world()
  assert.equal(chats.fromRoute({chat: 'c1'}), 'c1')
  assert.equal(chats.fromRoute({chat: 'c1', turn: 't2'}), 'c1/t2')
  assert.equal(chats.fromRoute(null), null)
  chats.open('c1/t2')
  assert.deepEqual(chats.route(), {chat: 'c1', turn: 't2'})
  chats.open('c3')
  assert.deepEqual(chats.route(), {chat: 'c3'})
  chats.open(null)
  assert.equal(chats.opened(), null)
})

test('the composer of Home opens a new chat with its draft and sends it, once the draft of Home was taken', async () => {
  const {chats, calls, names} = world()
  const order = []
  const sent = await chats.send({text: 'hello', machine: 'mini', more: false}, () => order.push(names().length))
  assert.deepEqual(sent, {chat: 'new-1', sent: true})
  assert.deepEqual(names(), ['page', 'session', 'navigate', 'send'])
  assert.deepEqual(calls[1], ['session', true, OUTBOX])
  assert.deepEqual(calls[2], ['navigate', 'chat', 'new-1'])
  assert.deepEqual(calls[3], [
    'send',
    'new-1',
    {text: 'hello', references: [], files: [], machine: 'mini', answer_only: false, local_only: false}
  ])
  // Home is emptied before the page changes, so the text does not come back as a draft of Home.
  assert.deepEqual(order, [2])
})

test('a draft of Home with references or files of today is not sent: its text stands in the new chat as a draft, and Home keeps what it holds', async () => {
  const {chats, names, store} = world()
  let taken = 0
  const sent = await chats.send({text: 'see this', machine: null, more: true}, () => taken++)
  assert.deepEqual(sent, {chat: 'new-1', sent: false})
  assert.deepEqual(names(), ['page', 'session', 'draft', 'navigate'])
  assert.equal(store.drafts.get('new-1').text, 'see this')
  assert.equal(taken, 0)
})

test('the popup draws the chat of the page from the same store, once, and hides the parts of today in its panel', async () => {
  const {chats, calls, names, uses} = world()
  const document = fakeDocument()
  const panel = document.createElement('section'),
    head = document.createElement('header'),
    body = document.createElement('div'),
    form = document.createElement('form'),
    frame = document.createElement('div')
  form.hidden = true
  panel.append(head, frame, body, form)
  chats.open('c1')
  const held = {panel, frame, keep: [head], open: true}
  assert.equal(chats.popup(held), true)
  assert.equal(chats.popup(held), true)
  await flush()
  assert.deepEqual(
    calls.filter(call => call[0] === 'popup'),
    [['popup', 'c1', true]]
  )
  assert.equal(uses(), 1)
  assert.deepEqual([head.hidden, frame.hidden, body.hidden, form.hidden].map(Boolean), [false, false, true, true])
  // What the panel hid comes back before today's code draws, and what was hidden before stays so.
  chats.release()
  assert.deepEqual([body.hidden, form.hidden].map(Boolean), [false, true])
  chats.popup({...held, open: false})
  assert.deepEqual(names().at(-1), 'popup-gone')
  assert.equal(uses(), 0)
  assert.equal(Boolean(frame.hidden), true)
})

test('away from a chat the popup shows the chat that was open last, and a new chat where none was', async () => {
  const {chats, calls} = world()
  const document = fakeDocument()
  const panel = document.createElement('section'),
    frame = document.createElement('div')
  panel.append(frame)
  const held = {panel, frame, keep: [], open: true}
  chats.popup(held)
  await flush()
  chats.open('c7')
  chats.popup(held)
  await flush()
  chats.open(null)
  chats.popup(held)
  await flush()
  assert.deepEqual(
    calls.filter(call => call[0].startsWith('popup')),
    [
      ['popup', 'new-1', true],
      ['popup-gone', 'new-1'],
      ['popup', 'c7', true]
    ]
  )
})

test('the hand-over runs once, after the first page stands, with the list of today and a mark in a place of its own', async () => {
  const {chats, calls, kept} = world()
  chats.open('c1')
  chats.stood()
  chats.stood()
  await flush()
  await flush()
  chats.stood()
  await flush()
  assert.deepEqual(
    calls.filter(call => call[0] === 'handover'),
    [['handover', 'app', null, 1, null]]
  )
  assert.deepEqual([...kept.keys()], ['luma-chat-handover'])
  assert.equal(kept.has('chats'), false)
})

test('the hand-over sends nothing while a turn streams, and goes on when it has ended', async () => {
  const {chats, calls, store} = world()
  chats.open('c1')
  store.turns.set('c1', [{turn: {state: 'running'}}])
  chats.stood()
  await flush()
  await flush()
  assert.equal(calls.filter(call => call[0] === 'call').length, 0)
  store.turns.set('c1', [{turn: {state: 'done'}}])
  store.tell()
  await flush()
  await flush()
  assert.equal(calls.filter(call => call[0] === 'call').length, 1)
})

test('a hand-over that a chat with an open card held back runs again when a page stands later', async () => {
  const {chats, calls, reports, time} = world({stored: {'luma-chat-handover': JSON.stringify({v: 1, sent: [0]})}})
  reports.push({busy: ['old'], waiting: false, done: false})
  chats.open('c1')
  chats.stood()
  await flush()
  await flush()
  chats.stood()
  await flush()
  assert.equal(calls.filter(call => call[0] === 'handover').length, 1)
  await time.advance(60000)
  chats.stood()
  await flush()
  await flush()
  const runs = calls.filter(call => call[0] === 'handover')
  assert.equal(runs.length, 2)
  assert.deepEqual(runs[0][4], {v: 1, sent: [0]})
})

test('the app hands the chats to the shell behind the class: one loader, one hook in each place, and no import at the head', () => {
  assert.equal(count(app, "import('./app-chats.js')"), 1)
  assert.equal(count(app, "engineShell.on('chat')"), 1)
  assert.equal(count(app, 'from ./app-chats.js'), 0)
  assert.equal(count(app, "from './app-chats.js'"), 0)
  assert.equal(count(app, "from './chat-page.js'"), 0)
  // The page gets its seed, the route its chat, Home its send, and the first page starts the hand-over.
  assert.equal(count(app, 'chats?.seed(name)'), 1)
  assert.equal(count(app, 'chats?.open('), 1)
  assert.equal(count(app, 'chats?.fromRoute(history.state)'), 1)
  assert.equal(count(app, 'chats.send('), 1)
  assert.equal(count(app, 'chats?.stood()'), 1)
  assert.equal(count(app, 'chatFrame:()=>chats'), 1)
  // The seed of every other page is left as the shell makes it.
  assert.equal(count(app, 'chats?.seed(name)??seed'), 1)
  assert.equal(count(app, 'workflowId='), 0)
})

test('the conductor draws no chat of its own where the app hands it a frame, and imports nothing of the chat', () => {
  assert.equal(count(conductor, 'chatFrame'), 3)
  assert.equal(count(conductor, '.popup({panel,frame,'), 1)
  assert.equal(count(conductor, '.release()'), 1)
  assert.equal(count(conductor, 'chat-page'), 0)
  assert.equal(count(conductor, 'chat-popup'), 0)
  assert.equal(count(conductor, 'app-chats'), 0)
})

test('the block session is drawn in its turn alone: the app adds it to the shell and draws it nowhere itself', () => {
  const results = readFileSync(new URL('../../web/chat-results.js', import.meta.url), 'utf8')
  assert.equal(count(app, 'blocks.draw'), 0)
  assert.equal(count(conductor, 'blocks.draw'), 0)
  assert.equal(count(results, "shell.blocks.draw(root, {kind: 'session'"), 1)
})
