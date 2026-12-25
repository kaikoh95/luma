// The transcript and its one scroll owner (Contract 5.14, 5), over a document whose layout is scripted: a row is
// as high as the test says, and the scroller holds its position inside what the rows give it.
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import {test} from 'node:test'
import {OVERSCAN, TAIL_PX} from '../../web/chat-scroll.js'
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
  document.box = node => ({top: node.top ?? 0, height: tall(node)})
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
  const scroller = host.querySelector('[data-part]'),
    content = scroller.firstChild,
    status = host.childNodes[2]
  scroller.clientHeight = view
  const most = () => Math.max(0, parseFloat(content.style.height || '0') - scroller.clientHeight)
  let top = 0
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
    mounted: () => content.childNodes.length,
    // The person moves the view.
    scroll(to) {
      top = Math.max(0, Math.min(most(), to))
      scroller.dispatch('scroll')
    },
    key: name => scroller.dispatch('keydown', {key: name, target: scroller}),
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
      const rows = [...content.childNodes].sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top))
      const row = rows.find(one => parseFloat(one.style.top) + one.getBoundingClientRect().height > top)
      return {row, id: row.dataset.key, px: parseFloat(row.style.top) - top}
    }
  }
}

const near = (a, b) => assert.ok(Math.abs(a - b) <= 1, `${a} is within 1 px of ${b}`)

test('1,000 turns: mounted rows stay under the bound at the top, in the middle and at the tail, and while a row grows', async () => {
  const s = stage(),
    list = turns(0, 1000)
  // The rows in view at the lowest height, the overscan on both sides, and the focused, selected and running one.
  const bound = Math.ceil(600 / 80) + 1 + 2 * OVERSCAN + 3
  await s.set(list)
  assert.equal(s.scroller.scrollTop, s.most(), 'it opens at its end')
  assert.ok(s.node('t999'))
  assert.ok(s.mounted() <= bound, `${s.mounted()} at the tail`)
  s.scroll(s.most() / 2)
  assert.ok(s.mounted() <= bound, `${s.mounted()} in the middle`)
  s.scroll(0)
  assert.ok(s.node('t0'))
  assert.ok(s.mounted() <= bound, `${s.mounted()} at the top`)
  s.key('End')
  for (let px = 300; px <= 3000; px += 900) {
    s.resize('t999', px)
    assert.ok(s.mounted() <= bound, `${s.mounted()} while a row grows`)
    assert.equal(s.scroller.scrollTop, s.most())
  }
  assert.equal(s.content.getAttribute('role') ?? s.scroller.getAttribute('role'), 'log')
  assert.ok(s.content.childNodes.every(row => row.getAttribute('role') === 'article'))
})

test('scrolled up: 50 polls, a growing answer, a resize, 20 older turns above, a row that leaves and returns. The first visible row moves by at most 1 px, and node, selection, focus and open receipts stay', async () => {
  const s = stage()
  let list = turns(100, 300)
  list[199] = {...list[199], final: false}
  await s.set(list)
  s.scroll(s.most() / 2 + 13)
  const at = s.first(),
    i = Number(at.id.slice(1))
  assert.ok(at.px < 0, 'the row is scrolled past its top')
  // An open receipt in the first visible row, the focus two rows on and a selection three rows on.
  const receipt = s.element(at.id).childNodes[1]
  receipt.open = true
  s.content.dispatch('toggle', {target: receipt})
  const focused = s.element(`t${i + 2}`).childNodes[0],
    picked = s.element(`t${i + 3}`).childNodes[2]
  s.document.activeElement = focused
  s.document.getSelection = () => ({rangeCount: 1, isCollapsed: false, anchorNode: picked})
  const holds = step => {
    const now = s.first()
    assert.equal(now.id, at.id, step)
    near(now.px, at.px)
    assert.equal(now.row, at.row, `${step}: the node`)
    assert.equal(s.document.activeElement, focused, `${step}: the focus`)
    assert.equal(s.element(at.id).childNodes[1].open, true, `${step}: the receipt`)
    assert.ok(picked.isConnected, `${step}: the selection`)
  }

  s.seen.writes = 0
  for (let poll = 0; poll < 50; poll++) await s.set([...list])
  holds('50 polls')
  assert.equal(s.seen.writes, 0, 'a poll writes no position')
  assert.equal(s.seen.updates, 0, 'a turn that did not change is not drawn again')

  for (let px = 200; px <= 1400; px += 400) {
    list = [...list.slice(0, 199), {...list[199], text: 'x'.repeat(px)}]
    await s.set(list)
    s.resize('t299', px)
  }
  holds('a growing answer')
  assert.ok(s.seen.updates >= 4, 'the answer is updated in place')
  assert.ok(s.node('t299'), 'the running row stays mounted')

  s.scroller.clientHeight = 380
  for (const row of [...s.content.childNodes]) s.resize(row.dataset.key, row.firstChild.height * 1.4)
  holds('a resize')

  list = [...turns(80, 100), ...list]
  await s.set(list)
  holds('20 older turns above')

  // Far away the row leaves. The focused row and the one with the selection stay where they are.
  s.scroll(0)
  assert.equal(s.node(at.id), null, 'the row left')
  assert.ok(s.seen.disposed.includes(at.id))
  assert.ok(focused.isConnected && picked.isConnected)
  assert.equal(s.document.activeElement, focused)
  s.transcript.reveal(at.id)
  s.scroll(parseFloat(s.node(at.id).style.top) - at.px)
  const again = s.first()
  assert.equal(again.id, at.id)
  near(again.px, at.px)
  assert.equal(s.element(at.id).childNodes[1].open, true, 'its receipt is open again')
  assert.equal(s.document.activeElement, focused)

  // The place goes out as plain data and comes back.
  const place = JSON.parse(JSON.stringify(s.transcript.place()))
  assert.deepEqual(place.folds, [[at.id, 'receipt', true]])
  assert.equal(place.turn, at.id)
  s.key('End')
  s.transcript.restore(place)
  near(s.first().px, at.px)
  assert.equal(s.first().id, at.id)
})

test('at the tail it follows. Scrolled up it stays and one button jumps. A new card is announced once, takes no focus and, on the newest turn, is scrolled to, also at 100 repeated polls', async () => {
  const s = stage()
  let list = turns(0, 60)
  await s.set(list)
  assert.equal(s.host.querySelectorAll('button').length - s.content.querySelectorAll('button').length, 1)
  assert.equal(s.button().hidden, true)

  // At the tail, and a little above it.
  list = [...list, live(60)]
  await s.set(list)
  assert.equal(s.scroller.scrollTop, s.most())
  assert.ok(s.node('t60'))
  s.scroll(s.most() - TAIL_PX + 2)
  list = [...list, live(61)]
  await s.set(list)
  assert.equal(s.scroller.scrollTop, s.most())

  s.scroll(s.most() - 900)
  const at = s.first()
  const field = s.document.createElement('textarea')
  s.host.append(field)
  field.focus()
  s.seen.writes = 0
  list = [...list, live(62)]
  await s.set(list)
  assert.equal(s.first().id, at.id)
  near(s.first().px, at.px)
  assert.equal(s.seen.writes, 0)
  assert.equal(s.button().hidden, false)
  assert.equal(s.button().textContent, 'Jump to latest')

  // A card on a turn below the view.
  list = [...list.slice(0, -1), live(62, {cards: ['handoff_a']})]
  for (let poll = 0; poll < 100; poll++) await s.set([...list])
  assert.equal(s.seen.said, 1, 'announced once')
  assert.equal(s.status.getAttribute('role'), 'status')
  assert.equal(s.document.activeElement, field, 'the caret stays in the draft')
  assert.equal(s.scroller.scrollTop, s.most(), 'it scrolls to it')
  assert.ok(s.node('t62'), 'the request is in view')
  s.scroll(0)
  assert.equal(s.button().textContent, 'Jump to latest')
  s.button().click()
  assert.equal(s.scroller.scrollTop, s.most())
  assert.equal(s.button().hidden, true)
  for (let poll = 0; poll < 100; poll++) await s.set([...list])
  assert.equal(s.seen.said, 1)
})

test('a new streaming turn brings the chat to the latest message', async () => {
  const s = stage()
  const list = turns(0, 60)
  await s.set(list)
  s.scroll(s.most() / 2)
  const running = {...live(60), final: false}
  await s.set([...list, running])
  assert.equal(s.scroller.scrollTop, s.most())
  s.resize('t60', 500)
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
    row = s.node(id),
    part = s.document.createElement('div')
  const ask = focus => part.dispatchEvent(new CustomEvent('chat-reveal', {bubbles: true, detail: {focus}}))
  const top = () => parseFloat(row.style.top) + part.top - s.scroller.scrollTop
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

test('keyboard, 320 px, touch events, reduced motion', async () => {
  const s = stage()
  s.document.defaultView.matchMedia = () => ({matches: true})
  let list = turns(0, 300)
  await s.set(list, 'cursor_a')
  assert.equal(s.scroller.tabIndex, 0)
  assert.equal(s.seen.older, 0)

  // Keyboard: a page up and down, the start and the end. A field in a row keeps its own keys.
  const top = s.first()
  s.key('PageUp')
  near(parseFloat(top.row.style.top) - s.scroller.scrollTop, top.px + 540)
  s.key('PageDown')
  assert.equal(s.scroller.scrollTop, s.most())
  s.scroller.dispatch('keydown', {key: 'Home', target: s.document.createElement('textarea')})
  assert.equal(s.scroller.scrollTop, s.most())
  s.key('Home')
  assert.equal(s.scroller.scrollTop, 0)
  await s.time.advance(0)
  assert.equal(s.seen.older, 1, 'at the top the older turns are asked for')
  for (let poll = 0; poll < 5; poll++) await s.set([...list], 'cursor_a')
  assert.equal(s.seen.older, 1, 'once for a cursor')
  s.key('End')
  assert.equal(s.scroller.scrollTop, s.most())

  // 320 px: every row wraps to twice its height, and the row at the top of the view stays.
  s.scroll(s.most() / 3)
  const at = s.first()
  for (const row of [...s.content.childNodes]) s.resize(row.dataset.key, row.firstChild.height * 2)
  assert.equal(s.first().id, at.id)
  near(s.first().px, at.px)

  // Touch: a finger holds the transcript at the tail, and it follows again when the finger is lifted.
  s.key('End')
  s.scroller.dispatch('touchstart')
  const held = s.first()
  list = [...list, live(300)]
  await s.set(list, 'cursor_a')
  assert.equal(s.first().id, held.id)
  near(s.first().px, held.px)
  assert.ok(s.scroller.scrollTop < s.most(), 'the new turn stands below the view')
  s.scroller.dispatch('touchend')
  assert.equal(s.scroller.scrollTop, s.most())

  // Reduced motion: no move is animated, under any style of the page.
  assert.equal(s.scroller.style.scrollBehavior, 'auto')
  assert.equal(s.scroller.style.overflowAnchor, 'none')
  s.transcript.dispose()
  assert.equal(s.host.childNodes.length, 0)
})
