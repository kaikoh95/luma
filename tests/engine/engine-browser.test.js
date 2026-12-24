import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fakeTabs, portal, shop, Socket} from '../support/tab.js'

const turn = () => new Promise(done => setImmediate(done))

// One CONNECT of a browser at the gate.
function ask(world, host) {
  const client = new Socket()
  world.server.emit('connect', {url: host + ':443'}, client, Buffer.alloc(0))
  return client
}

test('a public name that leads to this machine or the local network gets 403, and no connection is opened', async () => {
  const opened = []
  const world = fakeTabs({
    resolve: async () => {
      throw new Error('Unavailable address')
    },
    connect: (...to) => opened.push(to)
  })
  await world.open()
  const client = ask(world, 'private.example.com')
  await turn()
  assert.match(client.written[0], /^HTTP\/1.1 403/)
  assert.deepEqual(opened, [])
  client.destroy()
})

test('without resolve the gate refuses every connection', async () => {
  const opened = []
  const world = fakeTabs({connect: (...to) => opened.push(to)})
  await world.open()
  assert.match(ask(world, 'shop.example.com').written[0], /^HTTP\/1.1 403/)
  assert.deepEqual(opened, [])
})

test('the gate connects to the address that the look-up answered', async () => {
  const opened = [],
    upstream = new Socket()
  const world = fakeTabs({
    resolve: async () => '93.184.216.34',
    connect: (...to) => {
      opened.push(to)
      return upstream
    }
  })
  await world.open()
  const client = ask(world, 'shop.example.com')
  await turn()
  upstream.emit('connect')
  assert.deepEqual(opened, [[443, '93.184.216.34']])
  assert.match(client.written[0], /^HTTP\/1.1 200/)
  client.destroy()
})

test('a far server that never answers: both sockets are gone after 15 s', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const upstream = new Socket()
  const world = fakeTabs({resolve: async () => '93.184.216.34', connect: () => upstream})
  await world.open()
  const client = ask(world, 'shop.example.com')
  await turn()
  t.mock.timers.tick(14_999)
  assert.equal(client.destroyed || upstream.destroyed, false)
  t.mock.timers.tick(1)
  assert.equal(client.destroyed && upstream.destroyed, true)
})

test('a far server that never answers: both sockets are gone at once when the browser gives up', async () => {
  const upstream = new Socket()
  const world = fakeTabs({resolve: async () => '93.184.216.34', connect: () => upstream})
  await world.open()
  const client = ask(world, 'shop.example.com')
  await turn()
  client.emit('end')
  assert.equal(client.destroyed && upstream.destroyed, true)
})

test('a look-up that answers after the browser has gone opens nothing', async () => {
  const opened = []
  let answer
  const world = fakeTabs({
    resolve: () => new Promise(done => (answer = done)),
    connect: (...to) => opened.push(to)
  })
  await world.open()
  const client = ask(world, 'shop.example.com')
  client.destroy()
  answer('93.184.216.34')
  await turn()
  assert.deepEqual(opened, [])
})

test('closeTab ends one of two tabs: the other goes on, and held, show and list no longer know the closed one', async () => {
  const world = fakeTabs()
  const one = await world.open(),
    two = await world.open()
  const held = world.tabs.held(one.tab)
  assert.equal(world.tabs.closeTab(one.tab), true)
  assert.equal(held.live(), false)
  assert.equal(one.page.state.closed, true)
  assert.equal(two.page.state.closed, false)
  assert.equal(world.tabs.held(one.tab), null)
  assert.equal(world.tabs.show(one.tab), null)
  assert.deepEqual(world.tabs.takeover(one.tab, {account: 'account_1'}), {ok: false, code: 'not_found'})
  assert.deepEqual(world.tabs.list(), [{tab: two.tab, revision: 1, origin: 'https://shop.example.com', live: true}])
  assert.equal(world.tabs.closeTab(one.tab), false)
})

test('a tab that its page closed leaves the map at once', async () => {
  const world = fakeTabs()
  const one = await world.open()
  one.page.emit('close')
  assert.equal(world.tabs.held(one.tab), null)
  assert.deepEqual(world.tabs.list(), [])
})

test('a frame stays below its limit on a page full of noise, with less quality and then less size', async () => {
  const world = fakeTabs()
  const one = await world.open()
  one.page.state.picture = ({quality, clip}) => 'x'.repeat(Math.round(quality * clip.scale * 50_000))
  const frame = await world.tabs.frame(one.tab)
  assert.ok(frame.data.length <= 144_000)
  assert.deepEqual([frame.width, frame.height], [320, 200])
})

test('a refused address and a tab that is gone give no frame', async () => {
  const world = fakeTabs()
  const one = await world.open()
  assert.ok(await world.tabs.frame(one.tab))
  one.page.navigate(portal + '/')
  assert.equal(await world.tabs.frame(one.tab), null)
  one.page.navigate(shop)
  world.tabs.closeTab(one.tab)
  assert.equal(await world.tabs.frame(one.tab), null)
})

test('touch sends one input of the holder, once, at the points of the page, and nothing for a stale target', async () => {
  const world = fakeTabs()
  const one = await world.open()
  const stale = world.tabs.held(one.tab).lease.target()
  world.tabs.takeover(one.tab, {account: 'account_1', viewer: 'app'})
  const target = world.tabs.held(one.tab).lease.target()
  const click = {target, seq: 0, input: {op: 'click', x: 0.5, y: 0.5}}
  assert.deepEqual(await world.tabs.touch(one.tab, click), {ok: true, applied: true})
  assert.deepEqual(await world.tabs.touch(one.tab, click), {ok: true, applied: false})
  assert.deepEqual(await world.tabs.touch(one.tab, {...click, target: stale, seq: 1}), {
    ok: false,
    code: 'stale_revision'
  })
  assert.deepEqual(one.page.state.log, ['click 640,400'])
})
