// The transcript and its one scroll owner (Contract 5.14, 5), over a document whose layout is scripted: a row is
// as high as the test says, the rows stand one under the other, and the scroller holds its position inside them.
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import {test} from 'node:test'
import {TAIL_PX} from '../../web/chat-scroll.js'
import {createTranscript} from '../../web/chat-transcript.js'
import {clock} from '../support/clock.js'
import {fakeDocument} from './dom.js'

const FRAME = 16
const live = (i, more = {}) => ({turn: {id: `t${i}`, cards: [], ...more}, seq: 0, text: '', final: true})
const turns = (from, to) => Array.from({length: to - from}, (_, i) => live(from + i))

function stage({view = 600, height = id => 80 + ((Number(id.slice(1)) * 37) % 140)} = {}) {
  const document = fakeDocument(),
    window = document.defaultView
  window.ResizeObserver = window.IntersectionObserver
  // A row is as high as the test says, and a node that was given no height is as high as what it holds.
  const tall = node => node.height ?? node.childNodes.reduce((sum, child) => sum + tall(child), 0)
  let scroller = /** @type {any} */ (null),
    content = /** @type {any} */ (null),
    top = 0
  const all = () => content.childNodes.reduce((sum, row) => sum + tall(row), 0)
  // A row stands under the rows before it, and a part of a row as far below its row as the test says.
  document.box = node => {
    if (node === scroller) return {top: 0, height: view}
    let row = node
    while (row && row.parentNode !== content) row = row.parentNode
    if (!row) return {top: 0, height: tall(node)}
    const above = content.childNodes.slice(0, content.childNodes.indexOf(row)).reduce((sum, one) => sum + tall(one), 0)
    return {top: above - top + (node === row ? 0 : (node.top ?? 0)), height: tall(node)}
  }
  window.requestAnimationFrame = run => run()
  const host = document.createElement('div')
  document.body.append(host)
  const time = clock({at: 0}),
    sizes = new Map(),
    elements = new Map(),
    seen = {updates: 0, disposed: [], older: 0, writes: 0, said: 0}
  const heightOf = id => sizes.get(id) ?? height(id)
  const transcript = createTranscript(host, {
    row(turn) {
      const element = document.createElement('div'),
        button = document.createElement('button'),
        receipt = document.createElement('details'),
        text = document.createTextNode('words')
      receipt.dataset.fold = 'receipt'
      receipt.open = false
      element.append(button, receipt, text)
      element.height = heightOf(turn.turn.id)
      elements.set(turn.turn.id, element)
      return {
        element,
        update: () => seen.updates++,
        dispose: () => seen.disposed.push(turn.turn.id)
      }
    },
    older: async () => seen.older++,
    clock: time
  })
  scroller = host.querySelector('[data-part]')
  content = scroller.firstChild
  const status = host.childNodes[2]
  scroller.clientHeight = view
  const most = () => Math.max(0, all() - scroller.clientHeight)
  Object.defineProperty(scroller, 'scrollHeight', {get: () => Math.max(all(), scroller.clientHeight)})
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => top,
    set(value) {
      seen.writes++
      top = Math.max(0, Math.min(most(), value))
    }
  })
  let said = ''
  Object.defineProperty(status, 'textContent', {
    get: () => said,
    set(value) {
      seen.said++
      said = value
    }
  })
  const node = id => content.childNodes.find(row => row.firstChild === elements.get(id)) ?? null
  return {
    document,
    host,
    time,
    transcript,
    scroller,
    content,
    status,
    seen,
    most,
    node,
    element: id => elements.get(id),
    button: () => host.childNodes[1],
    // The person moves the view with the wheel.
    scroll(to) {
      scroller.dispatch('wheel', {deltaY: to - top})
      this.drift(to)
    },
    // The view moves with no hand on it, as WebKit does when the page around it changes.
    drift(to) {
      top = Math.max(0, Math.min(most(), to))
      scroller.dispatch('scroll')
    },
    // A row gets a new height, and the page tells every watcher.
    resize(id, px) {
      sizes.set(id, px)
      if (elements.get(id)) elements.get(id).height = px
      document.view()
    },
    async set(list, before = null) {
      transcript.set(list, before)
      await time.advance(FRAME)
    },
    // The first row that reaches into the view, and where its top stands in it.
    first() {
      const row = content.childNodes.find(one => one.getBoundingClientRect().top + tall(one) > 0)
      return {row, id: row.dataset.key, px: row.getBoundingClientRect().top}
    }
  }
}

const near = (a, b) => assert.ok(Math.abs(a - b) <= 1, `${a} is within 1 px of ${b}`)

test('every loaded turn stands in the flow. 10 px up from the end stays there, and growth below a reader writes nothing', async () => {
  const s = stage()
  let list = turns(0, 200)
  list[199] = {...list[199], final: false}
  await s.set(list)
  assert.equal(s.content.childNodes.length, 200)
  assert.equal(s.scroller.scrollTop, s.most(), 'it opens at its end')
  assert.ok(s.content.childNodes.every(row => row.getAttribute('role') === 'article' && !row.style.position))
  assert.equal(s.scroller.getAttribute('role'), 'log')

  // At the end a growing answer stays in view.
  s.resize('t199', 900)
  assert.equal(s.scroller.scrollTop, s.most())

  // A move that nobody made does not end the following.
  s.drift(0)
  s.resize('t199', 920)
  assert.equal(s.scroller.scrollTop, s.most())

  s.scroll(s.most() - 10)
  const at = s.scroller.scrollTop
  s.seen.writes = 0
  for (let px = 1; px <= 50; px++) {
    list = [...list.slice(0, 199), {...list[199], text: 'x'.repeat(px)}]
    await s.set(list)
    s.resize('t199', 900 + px * 20)
  }
  assert.equal(s.scroller.scrollTop, at)
  assert.equal(s.seen.writes, 0)
  assert.equal(s.seen.updates, 50, 'the running row alone is drawn again')
  assert.equal(s.button().textContent, 'Jump to latest')

  // Down again to within reach of the end, and it follows.
  s.scroll(s.most() - TAIL_PX + 2)
  s.resize('t199', 2400)
  assert.equal(s.scroller.scrollTop, s.most())
})

test('older turns are asked for near the top, once for a cursor, and 20 of them above move the reader by one write', async () => {
  const s = stage()
  let list = turns(100, 200)
  await s.set(list, 'cursor_a')
  assert.equal(s.seen.older, 0)
  s.scroll(400)
  await s.time.advance(0)
  s.scroll(300)
  await s.time.advance(0)
  assert.equal(s.seen.older, 1)
  const at = s.first()
  s.seen.writes = 0
  list = [...turns(80, 100), ...list]
  await s.set(list, 'cursor_b')
  assert.equal(s.seen.writes, 1)
  assert.equal(s.first().row, at.row)
  near(s.first().px, at.px)
})

test('a receipt that was opened and the place of a reader come back', async () => {
  const s = stage()
  await s.set(turns(0, 100))
  s.scroll(s.most() / 2 + 13)
  const at = s.first()
  const receipt = s.element(at.id).childNodes[1]
  receipt.open = true
  s.content.dispatch('toggle', {target: receipt})
  const place = JSON.parse(JSON.stringify(s.transcript.place()))
  assert.deepEqual(place.folds, [[at.id, 'receipt', true]])
  assert.equal(place.turn, at.id)
  s.scroll(s.most())
  s.transcript.restore(place)
  assert.equal(s.first().id, at.id)
  near(s.first().px, at.px)
})

test('a turn that the person sends brings the chat to the latest, another new turn or a card leaves a reader alone', async () => {
  const s = stage()
  let list = turns(0, 60)
  await s.set(list)
  assert.equal(s.button().hidden, true)
  s.scroll(s.most() - 900)
  const field = s.document.createElement('textarea')
  s.host.append(field)
  field.focus()
  s.seen.writes = 0
  list = [...list, {...live(60), final: false}]
  await s.set(list)
  list = [...list.slice(0, -1), {...live(60, {cards: ['handoff_a']}), final: false}]
  for (let poll = 0; poll < 20; poll++) await s.set([...list])
  assert.equal(s.seen.writes, 0)
  assert.equal(s.seen.said, 1, 'announced once')
  assert.equal(s.document.activeElement, field, 'the caret stays in the draft')
  assert.equal(s.button().textContent, 'Jump to the request')
  s.button().click()
  assert.equal(s.scroller.scrollTop, s.most())
  assert.equal(s.button().hidden, true)

  s.scroll(0)
  await s.set([...list, {...live(61, {state: 'sending'}), final: false}])
  assert.equal(s.scroller.scrollTop, s.most())

  // And the same at the send itself, before there is a turn.
  s.scroll(0)
  s.transcript.follow()
  assert.equal(s.scroller.scrollTop, s.most())
})

test('nothing outside chat-scroll.js sets scrollTop or calls scrollIntoView: the test searches the new chat files', () => {
  const names = ['turn-stream', 'chat-outbox', 'chat-store', 'chat-text', 'chat-transcript', 'chat-turn']
  names.push('chat-activity', 'chat-results', 'chat-present', 'chat-chart', 'chat-composer', 'chat-list')
  names.push('chat-call', 'chat-handover', 'chat-page', 'chat-popup')
  const moves = /scrollTop\s*[-+*/]?=(?!=)|scrollIntoView|\.scrollTo\(|\.scrollBy\(/
  const file = name => new URL(`../../web/${name}.js`, import.meta.url)
  const found = names.filter(name => existsSync(file(name)) && moves.test(readFileSync(file(name), 'utf8')))
  assert.deepEqual(found, [])
  assert.ok(existsSync(file('chat-transcript')))
  assert.match(readFileSync(file('chat-scroll'), 'utf8'), moves)
})

test('a row that dispatches chat-reveal on one of its elements has it shown by the smallest move, with the focus where it asks for it, and the row itself sets no scroll and no focus', async () => {
  const s = stage()
  await s.set(turns(0, 100))
  s.scroll(s.most() / 2)
  const id = `t${Number(s.first().id.slice(1)) + 1}`,
    part = s.document.createElement('div')
  const ask = focus => part.dispatchEvent(new CustomEvent('chat-reveal', {bubbles: true, detail: {focus}}))
  const top = () => part.getBoundingClientRect().top
  // The press opened a card of 900 px that begins 40 px into the row: the row is higher than the view now.
  Object.assign(part, {top: 40, height: 900})
  s.element(id).append(part)
  s.element(id).height = 940
  const field = s.document.createElement('textarea')
  s.host.append(field)
  field.focus()

  // It reaches below the view and is higher than the view: its top comes to the top.
  ask(false)
  near(top(), 0)
  assert.equal(s.document.activeElement, field, 'no focus where none is asked for')
  // In view already: nothing moves.
  part.height = 200
  s.element(id).height = 240
  s.document.view()
  s.seen.writes = 0
  ask(true)
  assert.equal(s.seen.writes, 0)
  near(top(), 0)
  assert.equal(s.document.activeElement, part)
  // Above the view: its top comes to the top. Below it: its end comes to the end.
  s.scroll(s.scroller.scrollTop + 300)
  ask(false)
  near(top(), 0)
  s.scroll(s.scroller.scrollTop - 500)
  ask(false)
  near(top() + 200, 600)
  assert.equal(s.document.activeElement, part)
})

test('a finger holds the transcript at its end, and it follows when the finger is lifted', async () => {
  const s = stage()
  let list = turns(0, 30)
  await s.set(list)
  s.scroller.dispatch('touchstart')
  s.seen.writes = 0
  list = [...list, live(30)]
  await s.set(list)
  assert.equal(s.seen.writes, 0)
  s.scroller.dispatch('touchend')
  assert.equal(s.scroller.scrollTop, s.most())
  s.transcript.dispose()
  assert.equal(s.host.childNodes.length, 0)
})
