// Remote desktop with nobody at the Mac: the grant, a restarted linked computer, and the viewer's clicks. All doubles.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Assistance} from '../../hub/assist.js'
import {Hub} from '../../hub/core.js'
import {assistancePanel, desktopBlocked} from '../../web/assist.js'
import {fakeDocument, flush} from '../pages/dom.js'
import {desktop} from '../support/desktop.js'

// A delay of the stand-in coordinator, on the mocked timers.
const sleep = ms => new Promise(done => globalThis.setTimeout(done, ms))
// 2030-01-01T00:00:00Z, the start of the viewer's mocked clock.
const start = 1893456000000

// The viewer reads the global timers and both clocks: all three move together, in small steps.
function scripted(t) {
  let passed = 0
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: start})
  t.mock.method(globalThis.performance, 'now', () => passed)
  const advance = async ms => {
    for (const end = passed + ms; passed < end; ) {
      passed += 10
      t.mock.timers.tick(10)
      await flush()
    }
  }
  return {
    advance,
    passed: () => passed,
    async until(met, limit = 9000) {
      const end = passed + limit
      while (!met()) {
        assert.ok(passed < end, 'timed out')
        await advance(10)
      }
    }
  }
}
const request = (world, self = 'web-1') => world.assist.handle(self, {op: 'request', target: 'mac'})
const grant = (world, requestId) => world.assist.setTrust({deviceId: 'web-1', enabled: true, agent: false, requestId})

test('a grant is saved where its request has expired, and the next request of that device needs no press', async () => {
  const world = desktop(Assistance, {trusted: false})
  await request(world)
  const id = world.assist.session.id
  await world.time.advance(61_000)
  grant(world, id)
  assert.equal(world.hub.data.devices[0].screenStopped, undefined)
  await request(world)
  assert.equal(world.assist.session.trusted, true)
  await world.assist.confirmIndicator(world.assist.session.id)
  assert.equal(world.assist.session.active, true)
  world.assist.stop()
  await request(world, 'web-2')
  assert.equal(world.assist.session.trusted, false)
  await assert.rejects(world.assist.confirmIndicator(world.assist.session.id), {status: 403})
})

test('a grant given during another share is saved and leaves that share and its trust as they are', async () => {
  const world = desktop(Assistance, {trusted: false})
  await request(world, 'web-2')
  const other = world.assist.session
  grant(world, 'stale')
  assert.equal(world.hub.data.devices[0].screenStopped, undefined)
  assert.equal(world.assist.session, other)
  assert.equal(other.trusted, false)
  assert.equal(world.hub.data.devices[1].screenStopped, true)
})

test('the panel rows say what a web pairing is and when it was made', () => {
  const world = desktop(Assistance)
  const [first, second] = world.hub.data.devices
  Object.assign(first, {cloudPin: 'pin', pairedAt: '2026-12-25T10:00:00.000Z'})
  const [a, b] = world.assist.trustList().devices
  assert.deepEqual([a.kind, a.paired], ['workspace', first.pairedAt])
  assert.equal(b.kind, 'link')
  assert.equal('paired' in b, false)
  assert.equal(second.pairedAt, undefined)
})

test('pairing stores the date it was made', () => {
  const hub = {
    invite: {code: 'code', expires: Number.MAX_SAFE_INTEGER, browser: true, accountId: 'owner'},
    data: {devices: []},
    seen: new Map(),
    account: () => ({id: 'owner'}),
    refuseWatched() {},
    save() {}
  }
  Hub.prototype.pair.call(hub, {name: 'Web', platform: 'web', capabilities: [], code: 'code'}, true)
  assert.match(hub.data.devices[0].pairedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
})

async function linked(offer = {}) {
  const world = desktop(Assistance, {trusted: false})
  const state = {arrived: false}
  world.hub.data.ownLink = 'peer'
  world.assist.link = {
    enabled: true,
    link: {info: {id: 'peer'}},
    isOwnerLink: () => state.arrived,
    end() {},
    get current() {
      return world.assist.session
    }
  }
  await world.assist.incoming({
    id: 'offer',
    upstream: 'peer',
    ownerRequest: true,
    until: world.time.now() + 60_000,
    ...offer
  })
  return {world, state}
}

test('a waiting request of a restarted linked computer goes on once its owner link arrives', async () => {
  const {world, state} = await linked()
  assert.equal(world.assist.session.trusted, false)
  state.arrived = true
  world.assist.expire()
  await flush()
  assert.equal(world.assist.session.trusted, true)
  assert.equal(world.assist.session.permissionRequired, false)
})

test('trust is not read again for a manual request or a guest', async () => {
  for (const offer of [{manual: true}, {ownerRequest: false}]) {
    const {world, state} = await linked(offer)
    state.arrived = true
    world.assist.expire()
    assert.equal(world.assist.session.trusted, false, JSON.stringify(offer))
  }
})

// The viewer as the page builds it, with stand-ins for the elements its markup would make.
function viewer(t, {frameDelay = 0, check = 0} = {}) {
  const time = scripted(t)
  const world = {time, sent: [], asked: [], frameDelay, refuse: 0, frames: 0, listeners: {}, pages: {}, width: 100}
  const document = fakeDocument()
  document.addEventListener = () => {}
  const saved = {document: globalThis.document, window: globalThis.window}
  Object.assign(globalThis, {
    document,
    window: {addEventListener: (type, run) => (world.pages[type] = run)},
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    Image: class {
      decode() {}
    }
  })
  let src = ''
  const classes = new Set()
  world.stale = () => classes.has('stale')
  const image = {
    isConnected: true,
    complete: true,
    get naturalWidth() {
      return world.width
    },
    naturalHeight: 50,
    parentElement: {},
    set src(value) {
      src = value
    },
    getAttribute: () => src,
    removeAttribute: () => {
      src = ''
    },
    addEventListener: (type, run) => {
      world.listeners[type] = run
    },
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name)
    },
    getBoundingClientRect: () => ({left: 0, top: 0, width: 100, height: 50}),
    focus() {},
    setPointerCapture() {}
  }
  const nodes = {
    '#live-frame': image,
    '#live-keyboard': {},
    '#live-key': {},
    '#live-feedback': {textContent: ''}
  }
  const session = {id: 'first', sender: 'web-1', target: 'mac', active: true, started: start}
  session.until = start + 60_000
  world.state = {
    self: 'web-1',
    assistance: {targets: [{id: 'mac', platform: 'macos', canRequest: true, trusted: false}], session}
  }
  let host
  world.panel = assistancePanel({
    relay: true,
    chatId: () => 'chat',
    state: () => world.state,
    refresh: async () => {},
    esc: String,
    icon: () => '',
    button: () => '',
    before: {
      before: node => {
        host = node
        host.getClientRects = () => [1]
      }
    },
    $: selector => (selector === 'main' ? {} : (nodes[selector] ?? null)),
    api: async (path, data, guard) => {
      if (data.op === 'stop' || data.op === 'request') {
        world.asked.push(data.op)
        return {ok: true}
      }
      if (data.op === 'frame') {
        world.frames++
        await sleep(world.frameDelay)
        if (world.refuse) throw Object.assign(new Error('Slow down.'), {status: world.refuse})
        return {image: 'data:image/jpeg;base64,AAAA'}
      }
      await sleep(check)
      if (guard && !guard()) throw new Error('refused')
      world.sent.push(data.input)
      return {ok: true}
    }
  })
  world.host = () => host
  world.image = () => src
  world.feedback = () => nodes['#live-feedback'].textContent
  world.fire = (type, event = {}) =>
    world.listeners[type]({
      pointerId: 1,
      isPrimary: true,
      isTrusted: true,
      button: 0,
      buttons: 0,
      pointerType: 'touch',
      clientX: 10,
      clientY: 10,
      ...event
    })
  world.tap = () => {
    world.fire('pointerdown')
    world.fire('pointerup')
  }
  world.close = () => {
    world.state = {self: 'web-1', assistance: {}}
    world.panel.status()
  }
  t.after(() => {
    world.close()
    Object.assign(globalThis, saved)
  })
  world.panel.status()
  return world
}
const clicks = world => world.sent.filter(input => input.op === 'click').length

test('a share that a lock ended does not come back by itself, one lost to a silence does', async t => {
  for (const [reason, asked] of [
    ['locked', []],
    ['lost', ['request']]
  ]) {
    await t.test(reason, async t => {
      const world = viewer(t)
      await world.time.until(() => world.image())
      world.state.assistance.targets[0].trusted = true
      delete world.state.assistance.session
      world.state.assistance.ended = {id: 'first', target: 'mac', reason}
      world.panel.status()
      await world.time.advance(100)
      assert.deepEqual(world.asked, asked)
    })
  }
})

test('a page that goes away for good ends its share, one kept for return does not', async t => {
  const world = viewer(t)
  await world.time.until(() => world.image())
  world.pages.pagehide({persisted: true})
  assert.deepEqual(world.asked, [])
  world.panel.status()
  world.pages.pagehide({persisted: false})
  assert.deepEqual(world.asked, ['stop'])
})

test('a click behind a 1.5 s frame and a 300 ms check is sent once', async t => {
  const world = viewer(t, {check: 300})
  await world.time.until(() => world.image())
  world.frameDelay = 1500
  const seen = world.frames
  await world.time.until(() => world.frames > seen)
  world.tap()
  await world.time.until(() => clicks(world) === 1)
  await world.time.advance(100)
  assert.equal(clicks(world), 1)
})

test('a click whose session changes while it waits is not sent', async t => {
  const world = viewer(t, {check: 300})
  await world.time.until(() => world.image())
  world.frameDelay = 700
  const seen = world.frames
  await world.time.until(() => world.frames > seen)
  world.tap()
  world.state.assistance.session = {...world.state.assistance.session, id: 'second'}
  world.panel.status()
  await world.time.advance(1300)
  assert.equal(world.sent.length, 0)
})

test('through the relay 50 pointer moves then a click send the newest place once and one click', async t => {
  const world = viewer(t)
  await world.time.until(() => world.image())
  await world.time.advance(20)
  for (let step = 0; step < 50; step++) world.fire('pointermove', {pointerType: 'mouse', clientX: step})
  await world.time.advance(150)
  world.fire('pointerdown', {pointerType: 'mouse'})
  world.fire('pointerup', {pointerType: 'mouse'})
  await world.time.until(() => clicks(world) === 1)
  assert.deepEqual(
    world.sent.map(input => input.op),
    ['move', 'click']
  )
})

test('a throttled frame keeps the picture until it is stale and asks more slowly', async t => {
  const world = viewer(t)
  await world.time.until(() => world.image())
  world.refuse = 429
  const at = world.time.passed()
  const seen = world.frames
  await world.time.until(() => world.frames > seen)
  await world.time.advance(100)
  assert.ok(world.image())
  await world.time.until(() => world.stale(), 9000)
  assert.ok(world.image(), 'the last picture stays, dimmed')
  assert.ok(world.time.passed() - at > 3500)
  assert.ok(world.frames - seen <= 4, String(world.frames - seen))
})

test('a press on a view that has changed says the click was not sent', async t => {
  const world = viewer(t)
  await world.time.until(() => world.image())
  world.fire('pointerdown')
  world.width = 120
  world.fire('pointerup')
  assert.equal(world.feedback(), 'The view changed. Click again.')
  assert.equal(world.sent.length, 0)
})

test('a waiting request, a locked Mac and a missing permission each say what to do', async t => {
  const world = viewer(t)
  const {session} = world.state.assistance
  world.state.assistance.session = {...session, active: false}
  world.panel.status()
  assert.match(world.host().textContent, /Allow this on .*full control/)
  world.host().replaceChildren()
  world.state.assistance.session = {...session, active: false, permissionRequired: true}
  world.panel.status()
  assert.doesNotMatch(world.host().textContent, /Allow this on/)
  assert.ok(
    world
      .host()
      .querySelectorAll('p')
      .some(tip => tip.textContent.length > 30)
  )
  assert.match(desktopBlocked('locked'), /unlock/i)
})

// The share of the viewer ends for a failed picture, and the page hears of it.
function lose(world, id) {
  delete world.state.assistance.session
  world.state.assistance.ended = {id, target: 'mac', reason: 'capture'}
  world.panel.status()
}

test('a computer whose every picture fails is asked for two minutes, and then the connection is lost', async t => {
  const world = viewer(t)
  await world.time.until(() => world.image())
  world.state.assistance.targets[0].trusted = true
  world.refuse = 500
  const session = {...world.state.assistance.session, until: start + 600_000}
  lose(world, 'first')
  assert.deepEqual(world.asked, ['request'])
  let answered = 0
  while (world.time.passed() < 140_000) {
    await world.time.advance(500)
    if (world.asked.length === answered) continue
    answered = world.asked.length
    world.state.assistance.session = {...session, id: 'again' + answered}
    delete world.state.assistance.ended
    world.panel.status()
    await world.time.advance(100)
    lose(world, 'again' + answered)
    // The next try waits its turn.
    assert.equal(world.asked.length, answered)
  }
  world.panel.status()
  assert.match(world.host().textContent, /Lost the connection/)
  assert.ok(answered > 3 && answered < 25, String(answered))
  await world.time.advance(20_000)
  assert.equal(world.asked.length, answered)
})

test('Dismiss stops the reconnecting', async t => {
  const world = viewer(t)
  await world.time.until(() => world.image())
  world.state.assistance.targets[0].trusted = true
  lose(world, 'first')
  const dismiss = world
    .host()
    .querySelectorAll('button')
    .find(button => button.textContent === 'Dismiss')
  dismiss.onclick()
  await world.time.advance(20_000)
  assert.deepEqual(world.asked, ['request'])
})
