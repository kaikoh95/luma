// The class chat alone moves into the new store (Contract 5.4, PROOF, and Contract 5.13, part 9): the made-up profile
// of tests/support/chats-profile.js from its three sources. The hand-over goes one way, so there is no way back.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join as path} from 'node:path'
import test from 'node:test'
import {join} from '../../hub/chat-join.js'
import {readMark} from '../../hub/chat-marks.js'
import {canonical} from '../../hub/engine-identity.js'
import * as chats from '../../hub/import-chats.js'
import {proveMigration} from '../../hub/migration-proof.js'
import {handover} from '../../web/chat-handover.js'
import {
  ALL,
  APP,
  ARCHIVED,
  BOX,
  BOXED,
  CLEARED,
  browser,
  chatsHost,
  imported,
  item,
  list,
  minute,
  planted,
  plantedRetired,
  profileFolder,
  said,
  sha,
  uuid
} from '../support/chats-profile.js'
import {tempFolder} from '../support/temp.js'

const hashed = text => (text === null ? null : sha(text))

test("the synthetic profile: turns, archives and the retired list from the coordinator, the list of the app's browser, a box of the portal opened with its key. Counts, IDs, order and the hash of each text are those that the test planted, the longer text where they differ", async t => {
  const profile = await profileFolder(t),
    w = await chatsHost(t)
  const got = await imported(profile.dir)
  await w.fill(got.rows)
  assert.deepEqual(got.unresolved, [
    {table: 'chats', id: uuid(51), place: 'luma.json/chatRuns/0', code: 'deleted'},
    {table: 'chats', id: null, place: BOX, code: 'needs_browser'}
  ])

  const app = w.page('app'),
    portal = w.page('portal')
  const fromApp = await handover({
    client: app.client,
    surface: 'app',
    ...browser('app', {raw: JSON.stringify(list)}),
    clock: w.clock
  }).run()
  const fromBox = await handover({
    client: portal.client,
    surface: 'portal',
    ...browser('portal', {raw: await readFile(profile.box), key: profile.key}),
    clock: w.clock
  }).run()
  assert.deepEqual(fromApp, {added: 23, joined: 2, longer: 0, refused: [], busy: [], waiting: false, done: true})
  assert.deepEqual(fromBox, {added: 3, joined: 3, longer: 1, refused: [], busy: [], waiting: false, done: true})
  assert.deepEqual([app.calls.length, portal.calls.length], [3, 2])

  const rows = new Map(w.view.rows('chats').map(row => [row.id, row]))
  assert.deepEqual([...rows.keys()].sort(), [ALL, APP, ARCHIVED, BOXED])
  assert.equal(rows.has(CLEARED), false)
  for (const [chat, turns] of Object.entries(planted)) {
    const stands = rows.get(chat).body.turns
    assert.deepEqual(
      stands.map(turn => [turn.turn, hashed(turn.ask?.text ?? null), hashed(turn.answer?.text ?? null)]),
      turns.map(([turn, ask, answer], at) => [turn ?? stands[at]?.turn, hashed(ask), hashed(answer)])
    )
  }
  assert.match(rows.get(APP).body.turns[0].turn, /^old-[0-9a-f]{32}$/)

  // The chat that all three have: the title of the app, the whole reply of the box in place of the cut one.
  const all = rows.get(ALL)
  assert.equal(all.title, 'A planted title')
  const byId = new Map(all.body.turns.map(turn => [turn.turn, turn]))
  assert.deepEqual([byId.get(uuid(13)).answer.source, byId.get(uuid(13)).answer.cut], ['portal', false])
  assert.deepEqual(byId.get(uuid(13)).other, [])
  assert.deepEqual([byId.get(uuid(12)).answer.source, byId.get(uuid(12)).answer.cut], ['coordinator', true])
  assert.deepEqual(
    all.body.turns.map(turn => turn.source),
    ['coordinator', 'coordinator', 'app', 'coordinator', 'portal']
  )

  assert.equal(readMark(w.view, ARCHIVED).archived, true)
  assert.equal(readMark(w.view, ALL).archived, false)
  assert.equal(w.view.text('chatretired').text, canonical({v: 1, pairs: plantedRetired}))

  // What a page reads: the chat of all three once, each turn once with its whole text, and the box as done.
  const shown = await app.client.call('chats.page', {chat: ALL})
  const read = async part => (part ? hashed((await app.client.call('chats.text', {id: part.id})).text) : null)
  assert.deepEqual(
    await Promise.all(shown.turns.map(async turn => [turn.id, await read(turn.ask), await read(turn.answer)])),
    planted[ALL].map(([turn, ask, answer]) => [turn, hashed(ask), hashed(answer)])
  )
  assert.deepEqual((await app.client.call('chats.list', {})).boxes, [{box: BOX, state: 'done'}])
})

test('proof 1 of Contract 5.4 holds for the profile with import-chats.js, and there is no way back', async t => {
  const {dir} = await profileFolder(t)
  const got = await proveMigration({
    importers: [chats],
    from: dir,
    scratch: path(tempFolder(t), 'scratch'),
    // Chats never go back, so no code of another version loads the folders of the proof.
    today: async () => ({prune: async () => {}})
  })
  const proof = name => got.proofs.find(each => each.name === name)
  assert.deepEqual(proof('read-back'), {name: 'read-back', ok: true, places: []})
  assert.deepEqual(got.counts, {chats: 2, texts: 3})
  assert.deepEqual(
    got.unresolved.map(entry => [entry.class, entry.place, entry.code]),
    [
      ['chats', 'luma.json/chatRuns/0', 'deleted'],
      ['chats', BOX, 'needs_browser']
    ]
  )
  const none = {class: 'chats', table: null, id: null, what: 'no_way_back'}
  assert.deepEqual(proof('way-back').places, [none])
  assert.deepEqual(proof('after-writes').places, [none])
})

test('the class chat alone: every turn, archive, retired pair and box of the source is in a row or is named, and nothing else is read', async t => {
  const {dir} = await profileFolder(t)
  const source = JSON.parse(await readFile(path(dir, 'luma.json'), 'utf8'))
  const got = await imported(dir)
  const value = row => JSON.parse(row.text)
  const of = table => got.rows.filter(row => row.table === table).map(value)
  assert.deepEqual([...new Set(got.rows.map(row => row.table))].sort(), ['chats', 'texts'])

  const turns = of('chats').flatMap(row => row.body.turns.map(turn => turn.turn))
  const named = got.unresolved.filter(entry => entry.place.startsWith('luma.json/chatRuns/')).map(entry => entry.id)
  assert.deepEqual([...turns, ...named].sort(), source.chatRuns.map(row => row.turnId).sort())

  const marks = of('texts').filter(row => row.id.startsWith('chatmark_'))
  assert.deepEqual(
    marks.filter(row => JSON.parse(row.text).archived).map(row => row.id),
    Object.values(source.chatArchives)
      .flat()
      .map(chat => 'chatmark_' + chat)
  )
  assert.deepEqual(JSON.parse(of('texts').find(row => row.id === 'chatretired').text).pairs, source.retiredTurns)

  const boxes = of('texts').filter(row => row.id.startsWith('chatbox_'))
  assert.deepEqual(
    boxes.map(row => JSON.parse(row.text)),
    [{v: 1, box: BOX, state: 'waiting', counts: null}]
  )
  assert.deepEqual(
    got.unresolved.filter(entry => entry.code === 'needs_browser').map(entry => entry.place),
    [BOX]
  )
  assert.equal(got.unresolved.length, 2)
  assert.equal(of('texts').length, marks.length + boxes.length + 1)
})

test('A deleted chat does not come back by any of the three ways', async t => {
  const profile = await profileFolder(t),
    w = await chatsHost(t)
  const got = await imported(profile.dir)
  await w.fill(got.rows)
  const app = w.page('app'),
    portal = w.page('portal')
  const turns = w.view.row('chats', ARCHIVED).body.turns
  await app.client.call('chats.remove', {chat: ARCHIVED})
  const row = w.view.row('chats', ARCHIVED),
    mark = w.view.text('chatmark_' + ARCHIVED).text
  assert.deepEqual([row.status, row.body.turns], ['deleted', []])
  const deleted = ids => ids.map(turn => ({turn, code: 'deleted'}))

  // The import: the coordinator's own turns again.
  const again = join(row, readMark(w.view, ARCHIVED), {
    source: 'coordinator',
    chat: ARCHIVED,
    title: null,
    archived: null,
    turns
  })
  assert.deepEqual([again.changed, again.row, again.report.refused], [false, row, deleted([uuid(31), uuid(32)])])

  // The app's list, with a turn that the coordinator never had.
  const fromApp = await handover({
    client: app.client,
    surface: 'app',
    ...browser('app', {raw: JSON.stringify([{id: ARCHIVED, title: 'Back again', items: [item(31), item(33)]}])}),
    clock: w.clock
  }).run()
  assert.deepEqual([fromApp.added, fromApp.refused, fromApp.done], [0, deleted([uuid(31), uuid(33)]), true])

  // The box of the portal.
  const fromBox = await handover({
    client: portal.client,
    surface: 'portal',
    read: async () => ({box: BOX, rows: [said(ARCHIVED, uuid(34), 'user', 'Question 34', minute(34))], mark: null}),
    write() {},
    clock: w.clock
  }).run()
  assert.deepEqual([fromBox.added, fromBox.refused, fromBox.done], [0, deleted([uuid(34)]), true])

  assert.deepEqual(w.view.row('chats', ARCHIVED), row)
  assert.equal(w.view.text('chatmark_' + ARCHIVED).text, mark)
  await assert.rejects(app.client.call('chats.page', {chat: ARCHIVED}), {code: 'not_found'})
})
