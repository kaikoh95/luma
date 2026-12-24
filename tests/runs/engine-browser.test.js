// Contract 3B: the shipped tabs of hub/engine-browser.js over a browser in memory.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fakeTabs, owner, portal, shop, Socket, workspace} from '../support/tab.js'

const turn = () => new Promise(done => setImmediate(done))
const refused = portal + '/settings'

function connectTo(world, host) {
  const client = new Socket()
  world.server.emit('connect', {url: host + ':443'}, client, Buffer.alloc(0))
  return client
}

test('An address that is refused starts no browser', async () => {
  const world = fakeTabs()
  const answer = await world.tabs.open({address: refused, workspace, actor: owner})
  assert.deepEqual(answer, {ok: false, code: 'unsupported'})
  assert.equal(world.starts(), 0)
  assert.equal(world.pages.length, 0)
})

test('An opened tab has generation 1 and the address that it reached', async () => {
  const reached = 'https://shop.example.com/cart/1'
  const world = fakeTabs({
    goto: page => {
      page.state.url = reached
      page.emit('framenavigated', page.mainFrame())
    }
  })
  const opened = await world.open()
  assert.equal(opened.ok, true)
  assert.equal(opened.revision, 1)
  assert.equal(opened.address, reached)
})

test('Two tabs on one address have two handles', async () => {
  const world = fakeTabs()
  const one = await world.open(),
    two = await world.open()
  assert.notEqual(one.tab, two.tab)
  assert.deepEqual(
    world.tabs.list().map(tab => tab.tab),
    [one.tab, two.tab]
  )
})

test('A page that ends on a refused address after a redirect answers unsupported and leaves no tab', async () => {
  const world = fakeTabs({
    goto: page => {
      page.state.url = refused
    }
  })
  const answer = await world.tabs.open({address: shop, workspace, actor: owner})
  assert.deepEqual(answer, {ok: false, code: 'unsupported'})
  assert.equal(world.pages[0].state.closed, true)
  assert.deepEqual(world.tabs.list(), [])
})

test('A page that cannot be loaded answers busy and leaves no tab', async () => {
  const world = fakeTabs({
    goto: () => {
      throw new Error('net::ERR_NAME_NOT_RESOLVED')
    }
  })
  const answer = await world.tabs.open({address: shop, workspace, actor: owner})
  assert.deepEqual(answer, {ok: false, code: 'busy'})
  assert.equal(world.pages[0].state.closed, true)
  assert.deepEqual(world.tabs.list(), [])
})

test('A page that moves to another address raises the generation of its tab', async () => {
  const world = fakeTabs()
  const one = await world.open()
  one.page.navigate('https://shop.example.com/next')
  assert.equal(world.tabs.show(one.tab).revision, 2)
  // A frame inside the page is not the page.
  one.page.emit('framenavigated', {})
  assert.equal(world.tabs.show(one.tab).revision, 2)
})

test('A tab whose page crashes is gone at once', async () => {
  const world = fakeTabs()
  const one = await world.open()
  const held = world.tabs.held(one.tab)
  one.page.emit('crash')
  assert.equal(held.live(), false)
  assert.equal(world.tabs.held(one.tab), null)
  assert.deepEqual(world.tabs.list(), [])
})

test('A window that a page opens is closed, a dialog dismissed and a download cancelled', async () => {
  const world = fakeTabs()
  const one = await world.open()
  const done = []
  const other = one.page.openWindow()
  one.page.emit('dialog', {dismiss: async () => done.push('dismissed')})
  one.page.emit('download', {cancel: async () => done.push('cancelled')})
  assert.equal(other.closed, true)
  assert.deepEqual(done, ['dismissed', 'cancelled'])
  assert.equal(one.page.state.closed, false)
  assert.equal(world.tabs.held(one.tab).live(), true)
})

test('When the browser goes every tab is gone, and the next open starts another browser', async () => {
  const world = fakeTabs()
  const one = await world.open(),
    two = await world.open()
  assert.equal(world.starts(), 1)
  world.browsers[0].disconnect()
  assert.equal(world.tabs.held(one.tab), null)
  assert.equal(world.tabs.held(two.tab), null)
  assert.deepEqual(world.tabs.list(), [])
  assert.equal(world.server.closed, true)
  const next = await world.open()
  assert.equal(next.ok, true)
  assert.equal(world.starts(), 2)
})

test('A browser that does not start answers busy, and the next open starts another', async () => {
  const world = fakeTabs({failStarts: 1})
  const first = await world.tabs.open({address: shop, workspace, actor: owner})
  assert.deepEqual(first, {ok: false, code: 'busy'})
  assert.equal(world.server.closed, true)
  const second = await world.open()
  assert.equal(second.ok, true)
  assert.equal(world.starts(), 2)
})

test('Closing the tabs ends the browser that was started', async () => {
  const world = fakeTabs()
  const one = await world.open()
  const held = world.tabs.held(one.tab)
  await world.tabs.close()
  assert.equal(world.browsers[0].closed, true)
  assert.equal(world.server.closed, true)
  assert.equal(held.live(), false)
})

test('After close a tab is refused with busy and no browser starts', async () => {
  const world = fakeTabs()
  await world.tabs.close()
  const answer = await world.tabs.open({address: shop, workspace, actor: owner})
  assert.deepEqual(answer, {ok: false, code: 'busy'})
  assert.equal(world.starts(), 0)
})

test('An unknown tab is not held, not shown and cannot be taken over', async () => {
  const world = fakeTabs()
  await world.open()
  assert.equal(world.tabs.held('tab_none'), null)
  assert.equal(world.tabs.show('tab_none'), null)
  assert.deepEqual(world.tabs.takeover('tab_none', owner), {ok: false, code: 'not_found'})
})

test('A request of a page to a refused address is failed, and one to another address goes on', async () => {
  const world = fakeTabs()
  await world.open()
  const [browser] = world.browsers
  browser.replies.length = 0
  browser.pause('r1', refused)
  browser.pause('r2', 'https://cdn.example.org/a.js')
  assert.deepEqual(browser.replies, [
    ['Fetch.failRequest', {requestId: 'r1', errorReason: 'BlockedByClient'}],
    ['Fetch.continueRequest', {requestId: 'r2'}]
  ])
})

test('A request is failed when judging its address fails', async () => {
  const world = fakeTabs({
    surfaces: real => ({
      address(value) {
        if (value.includes('fault')) throw new Error('fault')
        return real.address(value)
      }
    })
  })
  await world.open()
  const [browser] = world.browsers
  browser.replies.length = 0
  browser.pause('r1', 'https://fault.example.com/')
  assert.deepEqual(browser.replies, [['Fetch.failRequest', {requestId: 'r1', errorReason: 'BlockedByClient'}]])
})

test('A fault while a connection is judged or opened is answered with 403', async () => {
  const world = fakeTabs({
    surfaces: real => ({
      address(value) {
        if (value.includes('fault')) throw new Error('fault')
        return real.address(value)
      }
    }),
    resolve: async () => '93.184.216.34',
    connect: () => {
      throw new Error('fault')
    }
  })
  await world.open()
  const judged = connectTo(world, 'fault.example.com')
  const opened = connectTo(world, 'shop.example.com')
  await turn()
  assert.match(judged.written.join(''), /^HTTP\/1.1 403/)
  assert.match(opened.written.join(''), /^HTTP\/1.1 403/)
  judged.destroy()
  opened.destroy()
})

test('A plain HTTP request of the browser is closed without an answer', async () => {
  const world = fakeTabs()
  await world.open()
  const socket = new Socket()
  world.server.emit('request', {method: 'GET', url: shop, socket})
  assert.equal(socket.destroyed, true)
  assert.deepEqual(socket.written, [])
})
