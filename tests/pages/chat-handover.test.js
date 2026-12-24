// Contract 5.13, part 9, HAND-OVER BY THE PAGE: web/chat-handover.js over the client of a page, the door of a real
// host in a temporary folder and the made-up profile of tests/support/chats-profile.js.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {handover} from '../../web/chat-handover.js'
import {BOX, browser, chatsHost, imported, list, profileFolder, uuid} from '../support/chats-profile.js'

// The profile comes in from its three sources. With interrupt each run of a page ends when its second batch has
// been written and before its answer is there, and a new page starts again.
async function handedOver(t, interrupt) {
  const profile = await profileFolder(t),
    w = await chatsHost(t)
  const got = await imported(profile.dir)
  await w.fill(got.rows)
  const raw = {app: JSON.stringify(list), portal: await readFile(profile.box)}
  const stores = {app: browser('app', {raw: raw.app}), portal: browser('portal', {raw: raw.portal, key: profile.key})}
  const runs = {app: 0, portal: 0}
  for (const surface of ['app', 'portal'])
    for (;;) {
      const page = w.page(surface)
      if (interrupt) page.after = calls => calls === 2 && page.client.close()
      runs[surface]++
      try {
        await handover({client: page.client, surface, ...stores[surface], clock: w.clock}).run()
        break
      } catch (error) {
        assert.equal(error.code, 'closed')
      }
    }
  return {w, profile, got, raw, stores, runs}
}

test('interrupted after each batch and started again: the same end. The second run changes nothing', async t => {
  const straight = await handedOver(t, false),
    broken = await handedOver(t, true)
  assert.deepEqual(straight.runs, {app: 1, portal: 1})
  // Three batches of the app and two of the box: every one but the first of each was written twice.
  assert.deepEqual(broken.runs, {app: 3, portal: 2})
  assert.deepEqual(broken.w.state({counts: false}), straight.w.state({counts: false}))

  for (const {w, stores, raw} of [straight, broken]) {
    const before = w.state()
    for (const surface of ['app', 'portal']) {
      const page = w.page(surface)
      const report = await handover({client: page.client, surface, ...stores[surface], clock: w.clock}).run()
      assert.deepEqual(report, {added: 0, joined: 0, longer: 0, refused: [], busy: [], waiting: false, done: true})
      assert.equal(page.calls.length, 0)
      assert.deepEqual(stores[surface].store.today, raw[surface])
    }
    assert.deepEqual(w.state(), before)
  }
})

test("a box without its key stays as it was, byte for byte, and is listed as waiting. The browser's store has the same bytes at the end", async t => {
  const profile = await profileFolder(t),
    w = await chatsHost(t)
  const bytes = await readFile(profile.box)
  const got = await imported(profile.dir)
  await w.fill(got.rows)
  const held = await Promise.all(got.files.map(file => file.read(0)))
  assert.equal(held.filter(file => bytes.equals(file)).length, 1)

  const before = w.state(),
    page = w.page('portal'),
    tab = browser('portal', {raw: bytes})
  const report = await handover({client: page.client, surface: 'portal', ...tab, clock: w.clock}).run()
  assert.deepEqual(report, {added: 0, joined: 0, longer: 0, refused: [], busy: [], waiting: true, done: false})
  assert.equal(page.calls.length, 0)
  assert.deepEqual((await page.client.call('chats.list', {})).boxes, [{box: BOX, state: 'waiting'}])
  assert.deepEqual(w.state(), before)
  assert.deepEqual(await readFile(profile.box), bytes)
  assert.deepEqual(tab.store, {today: bytes, mark: null})
})

test('a chat with an open card is left for the next run, and last goes with the batch that ends the hand-over', async () => {
  const chat = n => ({id: 'chat_' + n, title: null, items: [{turnId: uuid(n), text: 'Question ' + n}]})
  const store = {mark: null}
  const sent = []
  let busy = 'chat_1'
  const client = {
    async call(entry, input, options) {
      assert.deepEqual([entry, options], ['chats.handover', {long: true}])
      if (input.batch.chat === busy) throw Object.assign(Error('busy'), {code: 'busy', status: 409})
      sent.push([input.batch.chat, input.last])
      return {added: 1, joined: 0, longer: 0, refused: []}
    }
  }
  const made = handover({
    client,
    surface: 'app',
    read: async () => ({box: null, list: [chat(1), chat(2)], mark: store.mark}),
    write: mark => void (store.mark = mark),
    clock: {now: () => 5}
  })
  const first = await made.run()
  assert.deepEqual([first.added, first.busy, first.done], [1, ['chat_1'], false])
  assert.deepEqual([store.mark.sent, store.mark.done], [[1], false])
  busy = null
  const second = await made.run()
  assert.deepEqual([second.added, second.busy, second.done], [1, [], true])
  assert.deepEqual(sent, [
    ['chat_2', false],
    ['chat_1', true]
  ])
  assert.deepEqual([store.mark.sent, store.mark.done, store.mark.at], [[1, 0], true, 5])
})

test('a batch is closed before 400,000 bytes, a turn that is too large goes alone without what it was made from, and a batch the door refuses holds back no other one and is not marked', async () => {
  const item = (n, text) => ({turnId: uuid(n), text})
  // Two turns of 100,000 characters of two bytes each are too much for one batch, with their `was`.
  const half = 'é'.repeat(60_000)
  const list = [
    {id: 'chat_1', title: null, items: [item(1, half), item(2, half), item(3, 'é'.repeat(250_000)), item(4, 'last')]}
  ]
  const store = {mark: null}
  const sent = []
  const client = {
    async call(_entry, input) {
      const turns = input.batch.turns
      sent.push(turns.map(turn => [turn.turn, turn.was === null]))
      if (turns[0].turn === uuid(2)) throw Object.assign(Error('too_large'), {status: 413})
      return {added: turns.length, joined: 0, longer: 0, refused: []}
    }
  }
  const report = await handover({
    client,
    surface: 'app',
    read: async () => ({box: null, list, mark: store.mark}),
    write: mark => void (store.mark = mark),
    clock: {now: () => 5}
  }).run()
  assert.deepEqual(sent, [[[uuid(1), false]], [[uuid(2), false]], [[uuid(3), true]], [[uuid(4), false]]])
  assert.deepEqual([report.added, report.done], [3, false])
  assert.deepEqual([store.mark.sent, store.mark.done], [[0, 2, 3], false])
})

test('a box with no row ends with one batch that has no turns and last true: the box is done and no chat is made', async t => {
  const profile = await profileFolder(t),
    w = await chatsHost(t)
  await w.fill((await imported(profile.dir)).rows)
  const chats = w.view.rows('chats'),
    page = w.page('portal'),
    store = {mark: null}
  const report = await handover({
    client: page.client,
    surface: 'portal',
    read: async () => ({box: BOX, rows: [], mark: store.mark}),
    write: mark => void (store.mark = mark),
    clock: w.clock
  }).run()
  assert.deepEqual(report, {added: 0, joined: 0, longer: 0, refused: [], busy: [], waiting: false, done: true})
  assert.deepEqual(
    page.calls.map(({input}) => [input.box, input.batch.turns, input.last]),
    [[BOX, [], true]]
  )
  assert.equal(store.mark.done, true)
  assert.deepEqual((await page.client.call('chats.list', {})).boxes, [{box: BOX, state: 'done'}])
  assert.deepEqual(w.view.rows('chats'), chats)
  assert.equal(w.view.text('chatmark_none'), null)
})
