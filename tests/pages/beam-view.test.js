import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import test from 'node:test'
import {clock} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

// The page imports by the paths the server serves. The sidebar and the browser review are not under test.
const stub = source => `data:text/javascript,${encodeURIComponent(source)}`
const served = {
  '/icons.js': new URL('../../web/icons.js', import.meta.url).href,
  '/chat-remotes.js': new URL('../../web/chat-remotes.js', import.meta.url).href,
  '/sidebar.js': stub(
    'export const remoteHeader=()=>document.createElement("header"),libraryHeader=remoteHeader,libraryBlank=remoteHeader,remoteDesktops=()=>()=>{}'
  ),
  '/browser-review.js': stub('export const mountBrowsers=()=>({update(){},dispose(){}}),publicStart=()=>false')
}
registerHooks({resolve: (specifier, context, next) => next(served[specifier] ?? specifier, context)})
const {mountBeams} = await import('../../web/beam-view.js')

const AT = 1_000_000
const OPS = ['delete', 'refresh', 'openBrowser', 'again', 'from']
const profile = {id: 'p1', name: 'Work', browser: 'Chrome', connected: true, default: true}
const inventory = (more = {}) => ({
  machine: 'Mac',
  beams: [],
  tabs: [],
  workflows: [],
  browsers: [{id: 'chrome', name: 'Chrome', supported: true}],
  preferredBrowser: 'Chrome',
  ops: OPS,
  enrollment: null,
  ...more
})
const offer = (code, expires) => ({browser: 'Chrome', code, expires, folder: '/synthetic/beam/'})

const tests = new WeakMap()

async function world(t, {list = inventory(), answers = {}, ...options} = {}) {
  const document = fakeDocument()
  const confirms = []
  let worlds = tests.get(t)
  if (!worlds) {
    // One teardown for a test: every panel stops while its document stands, then the globals go back.
    worlds = {stops: [], restores: []}
    tests.set(t, worlds)
    t.after(() => {
      for (const stop of worlds.stops) stop()
      for (const restore of worlds.restores.reverse()) restore()
    })
  }
  const set = {
    document,
    window: {confirm: text => confirms.push(text) > 0},
    Option: function (label, value) {
      return Object.assign(document.createElement('option'), {textContent: label, value})
    }
  }
  for (const [name, value] of Object.entries(set)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true})
    worlds.restores.push(() => (before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]))
  }
  const host = document.createElement('div')
  document.body.append(host)
  const time = clock({at: AT})
  const sent = []
  const w = {document, host, time, sent, confirms, list, answers, down: false}
  const send = async data => {
    sent.push(data)
    if (w.down) throw Error('The coordinator is not reachable.')
    if (data.op === 'list') return structuredClone(w.list)
    return w.answers[data.op]?.(data) ?? {}
  }
  const mounted = mountBeams(host, {send, go() {}, clock: time, ...options})
  worlds.stops.push(mounted.stop)
  await flush()
  w.all = tag => host.querySelectorAll(tag)
  w.find = label => w.all('button,a').find(node => node.textContent === label)
  w.press = async label => {
    const node = w.find(label)
    assert.ok(node, label)
    node.click()
    await flush()
  }
  w.pass = async ms => {
    await time.advance(ms)
    await flush()
  }
  w.text = () => host.textContent
  w.ops = () => sent.map(data => data.op).filter(op => op !== 'list' && op !== 'state')
  return w
}

test('no profile, and a profile with no attached tab: each is named, with one next action', async t => {
  const none = await world(t, {embedded: true, chat: 'c1'})
  assert.match(none.text(), /No browser profile connected\./)
  assert.deepEqual(
    none.all('button,a').map(node => node.textContent),
    ['Connect browser profile']
  )
  assert.doesNotMatch(none.text(), /Active tabs/)

  const one = await world(t, {embedded: true, chat: 'c1', list: inventory({beams: [profile]})})
  assert.match(one.text(), /No tab is attached to this chat\./)
  assert.ok(one.find('Open in Beam'))
  assert.doesNotMatch(one.text(), /Active tabs/)
  assert.equal(one.find('Connect browser profile'), undefined)
})

test('a made-up clock passes the expiry with the tab away: the code leaves the page before Refresh code shows, and no refresh shows before. Pressed twice: one request. An enrolment that succeeded, and a host that is not there, show their own state', async t => {
  const waiting = expires => ({browser: 'chrome', state: 'waiting', expires})
  const w = await world(t, {
    answers: {install: () => offer('11112222', AT + 300_000), refresh: () => offer('33334444', AT + 900_000)}
  })
  w.list.enrollment = waiting(AT + 300_000)
  await w.press('Manual setup')
  assert.match(w.text(), /11112222/)
  await w.pass(298_000)
  assert.match(w.text(), /11112222/)
  assert.equal(w.find('Refresh code'), undefined)

  w.document.hidden = true
  await w.pass(5_000)
  assert.doesNotMatch(w.text(), /11112222/)
  assert.match(w.text(), /Code expired/)
  assert.match(w.text(), /Load the extension/)
  assert.equal(w.find('Refresh code'), undefined)

  w.list.enrollment = {...waiting(AT + 300_000), state: 'expired'}
  w.document.hidden = false
  await w.pass(1_800)
  const refresh = w.find('Refresh code')
  assert.ok(refresh)
  w.list.enrollment = waiting(AT + 900_000)
  refresh.click()
  refresh.click()
  await flush()
  assert.deepEqual(
    w.sent.filter(data => data.op === 'refresh'),
    [{op: 'refresh', browser: 'chrome'}]
  )
  assert.match(w.text(), /33334444/)
  assert.equal(w.find('Refresh code'), undefined)

  w.down = true
  await w.pass(1_800)
  assert.match(w.text(), /33334444/)
  assert.match(w.text(), /not reachable/)
  await w.pass(900_000)
  assert.doesNotMatch(w.text(), /33334444/)
  assert.match(w.text(), /Code expired.*not reachable/)
  assert.equal(w.find('Refresh code'), undefined)

  w.down = false
  w.list.enrollment = {...waiting(AT + 900_000), state: 'connected'}
  await w.pass(1_800)
  assert.match(w.text(), /Browser profile connected/)
  assert.doesNotMatch(w.text(), /Code expired/)
  assert.equal(w.find('Refresh code'), undefined)
})

test('manual setup shows and focuses the instructions, and sends no openBrowser', async t => {
  const w = await world(t, {answers: {install: () => offer('11112222', AT + 300_000)}})
  await w.press('Manual setup')
  assert.match(w.document.activeElement.textContent, /Load the extension.*11112222/)
  assert.deepEqual(w.ops(), ['install'])
  // The panel outlives a redraw of the list.
  const panel = w.document.activeElement
  w.list.beams = [profile]
  await w.pass(1_800)
  assert.equal(panel.isConnected, true)
  assert.equal(w.document.activeElement, panel)
})

test('Open <browser> is an act of its own: one openBrowser, for the browser of the setup', async t => {
  const w = await world(t, {answers: {install: () => offer('11112222', AT + 300_000)}})
  await w.press('Manual setup')
  await w.press('Open Chrome')
  assert.deepEqual(
    w.sent.filter(data => data.op === 'openBrowser'),
    [{op: 'openBrowser', browser: 'chrome'}]
  )
})

const flows = [
  {id: 'w1', name: 'Check the board', revision: 2},
  {id: 'w2', name: 'Open the report', revision: 1}
]

test('delete asks once, takes the row away after the answer, and puts nothing back on a refresh. An error leaves it with its reason', async t => {
  let answer
  const w = await world(t, {
    workflows: true,
    list: inventory({workflows: flows}),
    answers: {
      delete: data => {
        if (data.id === 'w2') throw Error('A replay of this workflow runs.')
        return new Promise(resolve => (answer = resolve))
      }
    }
  })
  const rows = () => w.all('.beam-profile').map(row => row.textContent)
  const remove = name =>
    w
      .all('.beam-profile')
      .find(row => row.textContent.includes(name))
      .querySelectorAll('button')
      .find(b => b.textContent === 'Delete')
  remove('Check the board').click()
  await flush()
  assert.equal(w.confirms.length, 1)
  assert.deepEqual(
    w.sent.filter(data => data.op === 'delete'),
    [{op: 'delete', id: 'w1', revision: 2}]
  )
  assert.equal(rows().length, 2)
  answer({deleted: 'w1'})
  await flush()
  assert.equal(rows().length, 1)
  // The host answers with an old list once more.
  w.list.workflows = [...flows, {id: 'w3', name: 'New one', revision: 1}]
  await w.pass(1_800)
  assert.equal(rows().length, 2)
  assert.doesNotMatch(w.text(), /Check the board/)

  remove('Open the report').click()
  await flush()
  assert.match(
    rows().find(row => row.includes('Open the report')),
    /A replay of this workflow runs\./
  )
  await w.pass(1_800)
  assert.match(
    rows().find(row => row.includes('Open the report')),
    /A replay of this workflow runs\./
  )
})

const tab = {key: 't1', beam: 'p1', chat: 'c1', controller: 'agent', private: false, waiting: [], windowWaiting: []}
const stopped = (more = {}) => ({tab, index: 1, paused: true, message: 'The expected control changed.', ...more})

async function replaying(t, {kind = 'click', result = stopped(), list = {}} = {}) {
  const w = await world(t, {
    embedded: true,
    chat: 'c1',
    list: inventory({beams: [profile], workflows: [flows[0]], ...list}),
    answers: {
      replay: data => (data.key ? {tab, done: true} : result),
      state: () => ({tab}),
      workflow: () => ({workflow: {steps: [{op: 'visit'}, {op: kind}]}})
    }
  })
  await w.press('Replay')
  w.replays = () => w.sent.filter(data => data.op === 'replay').slice(1)
  return w
}

test('Continue on a stopped replay sends one replay with again or verified and no message of the chat', async t => {
  const click = await replaying(t)
  const go = click.find('Continue')
  go.click()
  go.click()
  await flush()
  assert.deepEqual(click.replays(), [{op: 'replay', id: 'w1', key: 't1', again: true}])
  assert.deepEqual(click.ops(), ['replay', 'workflow', 'replay'])

  const manual = await replaying(t, {kind: 'manual'})
  await manual.press('Continue')
  assert.deepEqual(manual.replays(), [{op: 'replay', id: 'w1', key: 't1', verified: true}])
})

test('a host with today’s answers, without ops: no Delete and no Refresh code, a stopped replay goes on with verified true, and no op that it does not know is sent', async t => {
  const w = await replaying(t, {list: {ops: undefined, enrollment: undefined}})
  assert.equal(w.find('Delete'), undefined)
  await w.press('Continue')
  assert.deepEqual(w.replays(), [{op: 'replay', id: 'w1', key: 't1', verified: true}])
  assert.deepEqual(w.ops(), ['replay', 'replay'])

  const setup = await world(t, {
    list: inventory({ops: undefined, enrollment: undefined}),
    answers: {install: () => offer('11112222', AT + 300_000)}
  })
  await setup.press('Manual setup')
  assert.equal(setup.find('Open Chrome'), undefined)
  await setup.pass(302_000)
  assert.doesNotMatch(setup.text(), /11112222/)
  assert.match(setup.text(), /Code expired/)
  assert.equal(setup.find('Refresh code'), undefined)
  assert.deepEqual(setup.ops(), ['install'])
})

test('uncertain on a stopped replay: the page says that the click may have arrived and offers only to take it as made', async t => {
  const w = await replaying(t, {result: stopped({uncertain: true})})
  assert.match(w.text(), /The click may have arrived/)
  assert.equal(w.find('Continue'), undefined)
  await w.press('Take the step as made')
  assert.deepEqual(w.replays(), [{op: 'replay', id: 'w1', key: 't1', verified: true}])
})
