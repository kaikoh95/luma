import {test} from 'node:test'
import assert from 'node:assert/strict'
import {drawSession, sessionFeed, sessionWords} from '../../web/run-preview.js'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

const CONTROLS = {
  working: ['watch', 'take_over', 'stop'],
  held: ['continue', 'take_over', 'watch', 'stop'],
  yours: ['hand_back', 'private', 'watch', 'stop'],
  ended: []
}
const view = (more = {}) => ({
  id: 'session_1',
  operation: 'op_1',
  run: 'run_1',
  step: 0,
  kind: 'tab',
  target: {machine: 'machine_1', title: 'Chromium', place: 'https://example.invalid', profile: null},
  asks: true,
  state: 'working',
  reason: null,
  at: {index: 1, count: 4, label: null},
  say: null,
  private: false,
  blocked: null,
  frames: true,
  revision: 1,
  seenAt: 0,
  ...more,
  controls: more.controls ?? CONTROLS[more.state ?? 'working']
})
const item = (operation = 'op_1', action = 'browser.act') => ({
  kind: 'session',
  id: operation,
  value: {run: 'run_1', step: 0, operation, action}
})
const frame = (seq, more = {}) => ({
  seq,
  at: 0,
  type: 'image/jpeg',
  data: 'AAAA',
  width: 800,
  height: 600,
  revision: 1,
  ...more
})

// A page with one client. The held reads (sessions, frame) stay out until the test answers them.
function world({surface = 'app', runAction = 'luma.ask', replies = {}} = {}) {
  const document = fakeDocument()
  const clock = scripted({at: 1_000})
  const calls = []
  const held = []
  let online = true
  const went = []
  const client = {
    call(entry, input, options = {}) {
      calls.push({entry, input, options})
      if (entry === 'browser.sessions' || entry === 'browser.frame')
        return new Promise((resolve, reject) => {
          held.push({entry, input, resolve, reject})
          options.signal?.addEventListener('abort', () => reject(Object.assign(Error('aborted'), {code: 'closed'})))
        })
      if (entry === 'inspect')
        return Promise.resolve({ids: {operation: 'op_run'}, steps: [{index: 0, action: runAction}]})
      const reply = replies[entry]
      if (typeof reply === 'function') return reply(input)
      if (reply instanceof Error) return Promise.reject(reply)
      return Promise.resolve(reply ?? {ok: true})
    }
  }
  const shell = {surface, engine: client, online: () => online, go: (...args) => went.push(args)}
  const answer = async (entry, value) => {
    const at = held.findLastIndex(one => one.entry === entry)
    assert.ok(at >= 0, `no ${entry} is out`)
    const [one] = held.splice(at, 1)
    if (value instanceof Error) one.reject(value)
    else one.resolve(value)
    await flush()
  }
  return {
    document,
    clock,
    calls,
    held,
    went,
    shell,
    answer,
    setOnline: value => (online = value),
    count: entry => calls.filter(call => call.entry === entry).length,
    sessions: (...views) => answer('browser.sessions', {sessions: views, after: calls.length}),
    async advance(ms) {
      await clock.advance(ms)
      await flush()
    },
    async block(which = item()) {
      const host = document.createElement('div')
      document.body.append(host)
      const dispose = drawSession(host, which, shell, {clock})
      await flush()
      const nodes = () => host.all()
      const buttons = () => nodes().filter(node => node.tag === 'button' && !node.closest('form') && !node.hidden)
      const find = word => buttons().find(node => node.textContent === word)
      return {
        host,
        dispose,
        nodes,
        words: () => buttons().map(node => node.textContent),
        button: find,
        text: () =>
          nodes()
            .filter(node => !node.hidden && !node.closest('[data-off]'))
            .map(node => node.own)
            .join(' '),
        image: () => nodes().find(node => node.tag === 'img'),
        async press(word) {
          assert.ok(find(word), `no button ${word}`)
          find(word).click()
          await flush()
        }
      }
    }
  }
}

// A block that has its session, watching, with a first picture.
async function watching(more = {}, options = {}) {
  const w = world(options)
  const b = await w.block()
  await w.sessions(view(more))
  await b.press('Watch')
  await w.answer('browser.frame', frame(1, {revision: more.revision ?? 1}))
  return {w, b}
}

test('one line at first, no request for a picture before Watch, and the room of the picture is kept before the first one', async () => {
  const w = world()
  const b = await w.block()
  await w.sessions(view())
  assert.match(b.text(), /Chromium · https:\/\/example\.invalid/)
  assert.match(b.text(), /Luma is working/)
  assert.match(b.text(), /Step 2 of 4/)
  assert.equal(w.count('browser.frame'), 0)
  assert.equal(b.image(), undefined)
  await b.press('Watch')
  const room = b.nodes().find(node => node.className === 'luma-session-view')
  assert.equal(room.hidden, false)
  assert.equal(b.image(), undefined)
  assert.equal(w.count('browser.frame'), 1)
  await w.answer('browser.frame', frame(1))
  assert.equal(b.image().src, 'data:image/jpeg;base64,AAAA')
  assert.ok(room.contains(b.image()))
})

test('each state shows its words and exactly the controls of its VIEW. Steer only for a turn', async () => {
  const w = world()
  const b = await w.block()
  await w.sessions(view())
  assert.deepEqual(b.words(), ['Watch', 'Steer', 'Take over', 'Stop'])
  await w.advance(1_000)
  await w.sessions(view({state: 'held', reason: 'page_changed', revision: 2}))
  assert.match(b.text(), /Luma needs you/)
  assert.ok(b.text().includes(sessionWords.reason.page_changed))
  assert.deepEqual(b.words(), ['Continue', 'Take over', 'Watch', 'Steer', 'Stop'])
  await w.advance(1_000)
  await w.sessions(view({state: 'yours', revision: 3}))
  assert.match(b.text(), /You have control/)
  assert.deepEqual(b.words(), ['Hand back', 'Private step', 'Watch', 'Steer', 'Stop'])
  await w.advance(1_000)
  await w.sessions(view({state: 'ended', reason: 'expired', revision: 4}))
  assert.match(b.text(), /Ended/)
  assert.ok(b.text().includes(sessionWords.reason.expired))
  assert.deepEqual(b.words(), [])

  const typed = world({runAction: 'browser.act'})
  const other = await typed.block()
  await typed.sessions(view())
  assert.deepEqual(other.words(), ['Watch', 'Take over', 'Stop'])
})

test('a press is one entry: a control names the session and revision, Stop and Steer name the run', async () => {
  const w = world({replies: {'browser.control': {ok: true, view: view({state: 'yours', revision: 2})}}})
  const b = await w.block()
  await w.sessions(view())
  await b.press('Take over')
  assert.deepEqual(w.calls.find(call => call.entry === 'browser.control').input, {
    session: 'session_1',
    revision: 1,
    op: 'take_over'
  })
  assert.match(b.text(), /You have control/)
  await b.press('Stop')
  assert.deepEqual(w.calls.find(call => call.entry === 'stop').input, {operation: 'op_run'})
  await b.press('Steer')
  const form = b.nodes().find(node => node.className === 'luma-session-steer')
  form.querySelector('input').value = 'Only the first page'
  form.dispatch('submit')
  await flush()
  const steer = w.calls.find(call => call.entry === 'steer').input
  assert.deepEqual([steer.operation, steer.text, typeof steer.key], ['op_run', 'Only the first page', 'string'])
})

test('a click in a letterboxed picture lands on the right point at three sizes. No input goes out unless the state is yours', async () => {
  const idle = await watching()
  idle.b.image().getBoundingClientRect = () => ({left: 0, top: 0, width: 800, height: 600})
  idle.b.image().dispatch('click', {clientX: 400, clientY: 300})
  await flush()
  assert.equal(idle.w.count('browser.input'), 0)

  const {w, b} = await watching({state: 'yours'})
  const cases = [
    [{left: 10, top: 20, width: 800, height: 600}, [210, 170], [0.25, 0.25], null],
    [{left: 0, top: 0, width: 1000, height: 600}, [300, 450], [0.25, 0.75], [50, 300]],
    [{left: 0, top: 0, width: 400, height: 600}, [300, 225], [0.75, 0.25], [200, 100]]
  ]
  for (const [box, [clientX, clientY], [x, y], bar] of cases) {
    b.image().getBoundingClientRect = () => box
    const before = w.count('browser.input')
    if (bar) b.image().dispatch('click', {clientX: bar[0], clientY: bar[1]})
    b.image().dispatch('click', {clientX, clientY})
    await flush()
    assert.equal(w.count('browser.input'), before + 1)
    const sent = w.calls.filter(call => call.entry === 'browser.input').at(-1)
    assert.deepEqual(sent.input.input, {op: 'click', x, y})
    assert.equal(sent.input.revision, 1)
    assert.equal(sent.options.once, true)
  }
  const seqs = w.calls.filter(call => call.entry === 'browser.input').map(call => call.input.seq)
  assert.ok(seqs[0] < seqs[1] && seqs[1] < seqs[2])
})

test('typing goes out in order, one request at a time, and input of an old picture is dropped', async () => {
  const waiting = []
  const {w, b} = await watching(
    {state: 'yours'},
    {replies: {'browser.input': () => new Promise(resolve => waiting.push(resolve))}}
  )
  const room = b.nodes().find(node => node.className === 'luma-session-view')
  for (const key of ['a', 'b', 'c', 'Enter']) room.dispatch('keydown', {key})
  room.dispatch('keydown', {key: 'Tab'})
  await flush()
  assert.equal(w.count('browser.input'), 1)
  waiting.shift()({ok: true})
  await flush()
  assert.deepEqual(w.calls.filter(call => call.entry === 'browser.input').at(-1).input.input, {op: 'type', text: 'bc'})
  await w.advance(1_000)
  await w.answer('browser.frame', frame(2, {revision: 2, width: 700}))
  waiting.shift()({ok: true})
  await flush()
  assert.equal(w.count('browser.input'), 2, 'Enter was typed at the picture of revision 1')
})

test('close, a hidden page and a parked one end the asking, and no image element and no blob is left', async () => {
  const {w, b} = await watching()
  const ended = async () => {
    assert.equal(b.image(), undefined)
    const frames = w.count('browser.frame'),
      sessions = w.count('browser.sessions')
    await w.advance(30_000)
    assert.equal(w.count('browser.frame'), frames)
    return sessions
  }
  await b.press('Stop viewing')
  await ended()
  assert.equal(w.document.activeElement, b.button('Watch'))

  await b.press('Watch')
  await w.answer('browser.frame', frame(2))
  w.document.hidden = true
  w.document.dispatch('visibilitychange')
  await flush()
  const hidden = await ended()
  assert.equal(w.count('browser.sessions'), hidden)
  w.document.hidden = false
  w.document.dispatch('visibilitychange')
  await flush()
  await w.sessions(view())
  await w.answer('browser.frame', frame(3))
  assert.ok(b.image())

  b.host.remove()
  await w.advance(500)
  const parked = await ended()
  assert.equal(w.count('browser.sessions'), parked)
  w.document.body.append(b.host)
  await w.advance(500)
  assert.equal(w.count('browser.sessions'), parked + 1)

  b.dispose()
  await flush()
  assert.equal(b.host.childNodes.length, 0)
})

test('a lost link turns every control off, and a late reply changes nothing', async () => {
  let reply
  const {w, b} = await watching({}, {replies: {'browser.control': () => new Promise(resolve => (reply = resolve))}})
  await b.press('Take over')
  w.setOnline(false)
  await w.advance(500)
  assert.match(b.text(), /Not connected/)
  assert.ok(b.words().length && b.words().every(word => b.button(word).disabled))
  reply({ok: true, view: view({state: 'yours', revision: 2})})
  await flush()
  assert.match(b.text(), /Not connected/)
  assert.doesNotMatch(b.text(), /You have control/)
  w.setOnline(true)
  await w.advance(10_000)
  await w.sessions(view())
  assert.match(b.text(), /Luma is working/)
  assert.equal(b.button('Take over').disabled, false)
  await w.advance(500)
  await w.answer('browser.sessions', Object.assign(Error('unreachable'), {status: 0}))
  assert.match(b.text(), /Not connected/)
  await w.advance(2_000)
  await w.sessions(view())
  assert.doesNotMatch(b.text(), /Not connected/)
})

test('two blocks share one held read. window.open is never called and no tab appears', async t => {
  const opened = []
  const before = globalThis.open
  globalThis.open = (...args) => opened.push(args)
  t.after(() => (globalThis.open = before))
  const w = world()
  const one = await w.block(),
    two = await w.block(item('op_2'))
  assert.equal(w.count('browser.sessions'), 1)
  await w.sessions(view(), view({id: 'session_2', operation: 'op_2', target: {machine: 'm', title: 'Second'}}))
  assert.match(two.text(), /Second/)
  await one.press('Watch')
  assert.deepEqual(opened, [])
  assert.equal(w.document.body.all().filter(node => node.tag === 'a').length, 0)
  const feed = sessionFeed(w.shell, {clock: w.clock})
  assert.deepEqual(
    feed.items('run_1').map(one => one.id),
    ['session_1', 'session_2']
  )
  feed.close()
  one.dispose()
  await w.advance(1_000)
  assert.equal(w.held.filter(call => call.entry === 'browser.sessions').length, 1)
  two.dispose()
  await w.advance(30_000)
  assert.equal(w.count('browser.sessions'), 2)
})

test('keyboard, focus back, a label for a screen reader at each change, 320 px, reduced motion', async () => {
  const {w, b} = await watching()
  const status = b.nodes().find(node => node.getAttribute('role') === 'status')
  assert.equal(status.textContent, 'Luma is working')
  const room = b.nodes().find(node => node.className === 'luma-session-view')
  assert.equal(room.tabIndex, 0)
  assert.equal(b.image().alt, 'Live picture of Chromium')
  room.dispatch('keydown', {key: 'Escape'})
  await flush()
  assert.equal(room.hidden, true)
  assert.equal(w.document.activeElement, b.button('Watch'))
  b.button('Take over').focus()
  await w.advance(1_000)
  await w.sessions(view({state: 'held', reason: 'lost', revision: 2}))
  assert.equal(status.textContent, `Luma needs you. ${sessionWords.reason.lost}`)
  assert.equal(w.document.activeElement, b.button('Take over'), 'a control that stays keeps the focus')
  await w.advance(1_000)
  await w.sessions(view({state: 'yours', revision: 3}))
  assert.equal(status.textContent, 'You have control')
  assert.equal(w.document.activeElement, b.button('Hand back'), 'a control that went hands the focus on')
})

test('blocked names the missing grant or permission in place of the picture. A block of kind screen shows Use this connection only at other_session. A block of beam.manage has Open setup, which calls go once', async () => {
  const w = world()
  const b = await w.block()
  await w.sessions(
    view({kind: 'screen', frames: false, blocked: 'target_not_granted', controls: ['stop'], asks: false})
  )
  assert.match(b.text(), /Screen access is not granted/)
  assert.match(b.text(), /This version cannot ask you/)
  assert.equal(b.button('Watch'), undefined)
  await w.advance(1_000)
  await w.sessions(view({kind: 'app', frames: false, blocked: 'screen_recording', controls: ['stop'], revision: 2}))
  assert.match(b.text(), /screen recording/)

  const mac = {machine: 'machine_1', title: 'Studio', place: null, profile: null}
  await w.advance(1_000)
  await w.sessions(view({kind: 'screen', target: mac, state: 'held', reason: 'person_step', revision: 3}))
  assert.match(b.text(), /Connect to Studio in Remotes/)
  assert.ok(b.button('Continue'))
  assert.equal(b.button('Use this connection'), undefined)
  await w.advance(1_000)
  await w.sessions(view({kind: 'screen', target: mac, state: 'held', reason: 'other_session', revision: 4}))
  assert.match(b.text(), /A connection to Studio is open/)
  assert.ok(b.button('Use this connection'))
  assert.equal(b.button('Continue'), undefined)

  const beam = world()
  const setup = await beam.block(item('op_1', 'beam.manage'))
  await beam.sessions(
    view({kind: 'beam', target: {machine: 'm', title: 'Chrome'}, state: 'held', reason: 'person_step', frames: false})
  )
  assert.match(setup.text(), /Finish the setup of Beam in Chrome/)
  await setup.press('Open setup')
  assert.deepEqual(beam.went, [['beams']])
})

test('a private session has no picture and takes no input', async () => {
  const {w, b} = await watching({state: 'yours'})
  await w.advance(1_000)
  await w.sessions(
    view({state: 'yours', private: true, frames: false, controls: ['hand_back', 'private', 'stop'], revision: 2})
  )
  assert.equal(b.image(), undefined)
  assert.match(b.text(), /Private/)
  const room = b.nodes().find(node => node.className === 'luma-session-view')
  room.dispatch('keydown', {key: 'a'})
  await flush()
  assert.equal(w.count('browser.input'), 0)
})

test('over the relay a picture is asked for at most once a second', async () => {
  const {w} = await watching({}, {surface: 'portal'})
  assert.equal(w.count('browser.frame'), 1)
  await w.advance(900)
  assert.equal(w.count('browser.frame'), 1)
  await w.advance(100)
  assert.equal(w.count('browser.frame'), 2)
  assert.equal(w.calls.filter(call => call.entry === 'browser.frame').at(-1).input.after, 1)
})
