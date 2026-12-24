// Contract 5.13, part 9: the chats of today come into the new store. The folder is made up and holds nothing of a person.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir, symlink, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import test from 'node:test'
import * as chats from '../../hub/import-chats.js'
import {canonical} from '../../hub/engine-identity.js'
import {createIsolation} from '../../hub/engine-isolation.js'
import {retiredProof} from '../../hub/chat-history.js'
import {readToday} from '../../hub/workspace-import.js'
import {chatsHost} from '../support/chats-profile.js'
import {tempFolder} from '../support/temp.js'

const sha = value => createHash('sha256').update(value).digest('hex')
const uuid = (n, place = '4') => `00000000-0000-${place}000-8000-${String(n).padStart(12, '0')}`
const MACHINE = uuid(900),
  PHONE = uuid(901),
  PORTAL = uuid(902),
  REMOVED = uuid(903)
const devices = [
  {id: PHONE, platform: 'ios', accountId: 'owner'},
  {id: PORTAL, platform: 'web', accountId: 'owner', cloudPin: sha('pin')}
]

// Today's list is newest first.
const turn = (n, chat, more = {}) => ({
  chatId: uuid(chat),
  turnId: uuid(n),
  self: 'mac',
  account: 'owner',
  target: 'mac',
  requestedTarget: 'mac',
  text: 'Question ' + n,
  reply: 'Answer ' + n,
  state: 'complete',
  detail: 'Finished',
  updatedAt: `2026-01-01T00:${String(n).padStart(2, '0')}:00.000Z`,
  ...more
})

const record = (self, chat) => `${sha(self).slice(0, 32)}-${sha(JSON.stringify([self, uuid(chat)]))}.json`

async function imported(t, data, folders = {}) {
  const dir = tempFolder(t)
  await writeFile(join(dir, 'luma.json'), JSON.stringify({devices, ...data}))
  for (const [folder, files] of Object.entries(folders)) {
    await mkdir(join(dir, folder))
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, folder, name), text)
  }
  return {dir, ...(await readToday({dir, machine: MACHINE, workspace: 'w1', importers: [chats]}))}
}
const values = (got, table) => got.rows.filter(row => row.table === table).map(row => JSON.parse(row.text))
const chatOf = (got, chat) => values(got, 'chats').find(row => row.id === uuid(chat))
const textOf = (got, id) => values(got, 'texts').find(row => row.id === id)

test('each old chat becomes one chat with every turn it had anywhere, oldest first', async t => {
  const got = await imported(t, {
    chatRuns: [turn(3, 1, {self: PHONE}), turn(2, 2), turn(1, 1, {reply: 'x'.repeat(10000)})]
  })
  assert.deepEqual(
    values(got, 'chats').map(row => row.id),
    [uuid(1), uuid(2)]
  )
  const row = chatOf(got, 1)
  assert.deepEqual(
    row.body.turns.map(old => [old.turn, old.self, old.source, old.at]),
    [
      [uuid(1), 'mac', 'coordinator', 1767225660000],
      [uuid(3), PHONE, 'coordinator', 1767225780000]
    ]
  )
  assert.deepEqual(row.body.turns[0].ask, {text: 'Question 1', cut: false, source: 'coordinator'})
  assert.equal(row.body.turns[0].answer.cut, true)
  assert.equal(row.body.turns[1].answer.cut, false)
  assert.equal(row.body.turns[0].machine, MACHINE)
  assert.equal(row.body.turns[0].was.target, MACHINE)
  assert.deepEqual(
    row.body.rows.map(said => said.text.slice(0, 10)),
    ['Question 1', 'xxxxxxxxxx', 'Question 3', 'Answer 3']
  )
  assert.deepEqual([row.account, row.workspace, row.revision, row.title], ['owner', 'w1', 1, null])
  assert.deepEqual(got.unresolved, [])
})

test('a second reading of the same folder gives the same rows, byte for byte', async t => {
  const got = await imported(t, {chatRuns: [turn(2, 1), turn(1, 1)], chatArchives: {mac: [uuid(1)]}, retiredTurns: []})
  const again = await readToday({dir: got.dir, machine: MACHINE, workspace: 'w1', importers: [chats]})
  assert.deepEqual(again.rows, got.rows)
})

test('no turn of the import reads as running. The pairs of the retired list stand in chatretired byte for byte, in no mark', async t => {
  const states = ['running', 'queued', 'waiting', 'review', 'complete', 'failed', 'stopped']
  const pairs = [
    [sha('a'), 4102444800000],
    [sha('b'), 1]
  ]
  const got = await imported(t, {
    chatRuns: states.map((state, i) => turn(i + 1, 1, {state, detail: 'Working on your request'})).reverse(),
    retiredTurns: pairs
  })
  const {turns} = chatOf(got, 1).body
  assert.deepEqual(
    turns.map(old => old.state),
    ['unknown', 'unknown', 'unknown', 'unknown', 'done', 'failed', 'stopped']
  )
  assert.deepEqual(
    turns.map(old => old.detail),
    ['', '', '', '', 'Working on your request', 'Working on your request', 'Working on your request']
  )
  assert.equal(textOf(got, 'chatretired').text, canonical({v: 1, pairs}))
  assert.deepEqual(
    values(got, 'texts').map(row => row.id),
    ['chatretired']
  )
})

test('a chat is archived where the dashboard or the web workspace has it so, or a sender whose own every turn of it is', async t => {
  const got = await imported(t, {
    chatRuns: [turn(1, 1), turn(2, 2), turn(3, 3, {self: PHONE}), turn(4, 4), turn(5, 5), turn(6, 5, {self: PHONE})],
    chatArchives: {mac: [uuid(1)], [PORTAL]: [uuid(2), uuid(77)], [PHONE]: [uuid(3), uuid(5), uuid(78)]}
  })
  const marks = values(got, 'texts').filter(row => row.id.startsWith('chatmark_'))
  // An archived ID of an owner surface without a turn here keeps its mark: its turns can still come from a browser.
  assert.deepEqual(
    marks.map(row => row.id).sort(),
    [1, 2, 3, 77].map(chat => 'chatmark_' + uuid(chat))
  )
  assert.equal(marks[0].text, canonical({v: 1, title: null, archived: true, deleted: null, gone: null}))
})

test('a damaged value of luma.json is named at its place and the rest comes in', async t => {
  const pair = [sha('a'), 4102444800000]
  const got = await imported(t, {
    chatRuns: [turn(1, 1)],
    chatArchives: {mac: [uuid(1), 'no chat', 7], [PORTAL]: uuid(2)},
    retiredTurns: [pair, [sha('b'), 'later'], 'pair']
  })
  assert.deepEqual(
    got.unresolved.map(row => [row.place, row.code]),
    [
      ['luma.json/chatArchives/mac/1', 'invalid_input'],
      ['luma.json/chatArchives/mac/2', 'invalid_input'],
      ['luma.json/chatArchives/' + PORTAL, 'invalid_input'],
      ['luma.json/retiredTurns/1', 'invalid_input'],
      ['luma.json/retiredTurns/2', 'invalid_input']
    ]
  )
  assert.equal(got.files.length, 5)
  assert.equal(textOf(got, 'chatretired').text, canonical({v: 1, pairs: [pair]}))
  assert.deepEqual(
    values(got, 'texts').map(row => row.id),
    ['chatmark_' + uuid(1), 'chatretired']
  )
})

test('a key of chats that has another form than today gives it is named whole and stops nothing', async t => {
  const got = await imported(t, {chatRuns: {}, chatArchives: [], retiredTurns: null})
  assert.deepEqual(got.rows, [])
  assert.deepEqual(
    got.unresolved.map(row => [row.place, row.code]),
    ['chatRuns', 'chatArchives', 'retiredTurns'].map(key => ['luma.json/' + key, 'invalid_input'])
  )
})

test('every entry of the two folders that is not taken is named, with its bytes where there are some', async t => {
  const dir = tempFolder(t),
    box = sha('linked') + '.json'
  await writeFile(join(dir, 'luma.json'), '{}')
  for (const folder of ['agent-workspaces', 'web-workspaces']) {
    await mkdir(join(dir, folder))
    await mkdir(join(dir, folder, 'inner'))
    await writeFile(join(dir, folder, 'left.tmp'), 'half')
    await symlink(join(dir, 'luma.json'), join(dir, folder, box))
  }
  const got = await readToday({dir, importers: [chats]})
  assert.deepEqual(got.rows, [])
  assert.deepEqual(
    got.unresolved.map(row => [row.place, row.code]).sort(),
    ['agent-workspaces', 'web-workspaces']
      .flatMap(folder => [box, 'inner', 'left.tmp'].map(name => [folder + '/' + name, 'invalid_input']))
      .sort()
  )
  assert.equal(got.files.length, 2)
})

test('a turn that was cleared from the history comes into no chat and is named', async t => {
  const got = await imported(t, {chatRuns: [turn(1, 1, {historyCleared: true})]})
  assert.deepEqual(values(got, 'chats'), [])
  assert.deepEqual(got.unresolved, [{table: 'chats', id: uuid(1), place: 'luma.json/chatRuns/0', code: 'deleted'}])
  assert.equal(got.files.length, 1)
})

test('a box comes out byte for byte, stands in unresolved as needs_browser and has its row chatbox_ at waiting', async t => {
  const name = sha('device') + '.json'
  const bytes = JSON.stringify({pool: 'p'.repeat(32), access: 'a', revision: 1, box: 'sealed'}) + '\n'
  const got = await imported(t, {}, {'web-workspaces': {[name]: bytes}})
  assert.deepEqual(got.unresolved, [{table: 'chats', id: null, place: name, code: 'needs_browser'}])
  assert.equal(got.files.length, 1)
  assert.equal(String(await got.files[0].read(0)), bytes)
  const row = textOf(got, 'chatbox_' + sha(name).slice(0, 32))
  assert.equal(row.text, canonical({v: 1, box: name, state: 'waiting', counts: null}))
})

test('the delegates and files of an old turn come over by their IDs, with nothing inferred from a path and nothing started', async t => {
  const parent = turn(1, 1, {reply: 'See /tmp/luma/child.txt'})
  const child = turn(2, 2, {parentChatId: uuid(1), parentTurnId: uuid(1), target: PHONE})
  const got = await imported(
    t,
    {chatRuns: [child, parent]},
    {'agent-workspaces': {[record('mac', 1)]: JSON.stringify({files: [{name: 'a.txt', text: 'A'}]})}}
  )
  const [made] = chatOf(got, 1).body.turns,
    [delegated] = chatOf(got, 2).body.turns
  assert.deepEqual(made.delegates, [{chat: uuid(2), turn: uuid(2)}])
  assert.equal(made.parent, null)
  assert.deepEqual(delegated.parent, {chat: uuid(1), turn: uuid(1)})
  assert.deepEqual(delegated.delegates, [])
  const [file] = values(got, 'files')
  assert.deepEqual(chatOf(got, 1).body.files, [file.id])
  assert.deepEqual(chatOf(got, 2).body.files, [])
  assert.deepEqual([file.body.chat, file.body.name, file.body.text], [uuid(1), 'a.txt', 'A'])
  assert.deepEqual([...new Set(got.rows.map(row => row.table))].sort(), ['chats', 'files'])
})

test("an imported chat of a phone, of the portal and of a removed device is not_found for a connection with owner_chats:read, its files too. One of the app's dashboard is found", async t => {
  const senders = ['mac', PHONE, PORTAL, REMOVED]
  const got = await imported(
    t,
    {chatRuns: senders.map((self, i) => turn(i + 1, i + 1, {self}))},
    {
      'agent-workspaces': Object.fromEntries(
        senders.map((self, i) => [record(self, i + 1), JSON.stringify({files: [{name: 'a.txt', text: 'A'}]})])
      )
    }
  )
  assert.deepEqual(
    senders.map((_, i) => chatOf(got, i + 1).ownerOfChat),
    [
      'none',
      {kind: 'device', id: PHONE, account: 'owner', machine: 'none', grant: 'none', origin: 'none'},
      {kind: 'web', id: PORTAL, account: 'owner', machine: 'none', grant: 'none', origin: 'none'},
      {kind: 'device', id: REMOVED, account: 'owner', machine: 'none', grant: 'none', origin: 'none'}
    ]
  )
  const rights = {
    scopes: new Set(['owner_chats:read']),
    targets: new Map([['owner_chats:read', 'all']]),
    universes: 'all'
  }
  const {mayRead} = createIsolation({access: {rights: () => rights}})
  const connection = {kind: 'connection', account: {id: 'owner'}, origin: {connection: 'conn_1', grant: 1}}
  const found = item => mayRead({row: () => null}, connection, item, [])
  for (const table of ['chats', 'files']) {
    const rows = values(got, table)
    assert.equal(rows.length, 4)
    const of = chat => rows.find(row => (row.body.chat ?? row.id) === uuid(chat))
    assert.deepEqual(
      [1, 2, 3, 4].map(chat => found(of(chat))),
      [true, 'not_found', 'not_found', 'not_found']
    )
  }
})

test("a member's chats and goals go to that member alone, and no archive of one account moves a chat of another", async t => {
  const MEMBER = uuid(950),
    WEB = uuid(951)
  const mine = {self: WEB, account: MEMBER}
  const got = await imported(t, {
    devices: [...devices, {id: WEB, platform: 'web', accountId: MEMBER, cloudPin: sha('pin 2')}],
    chatRuns: [turn(4, 4, {account: 7}), turn(3, 3, {...mine, goalId: uuid(70)}), turn(2, 2, mine), turn(1, 1)],
    chatArchives: {[WEB]: [uuid(1), uuid(2), uuid(88)]}
  })
  assert.deepEqual(
    values(got, 'chats').map(row => [row.id, row.account, row.author.kind, row.author.id, row.ownerOfChat.account]),
    [
      [uuid(1), 'owner', 'owner', 'owner', undefined],
      [uuid(2), MEMBER, 'member', MEMBER, MEMBER],
      [uuid(3), MEMBER, 'member', MEMBER, MEMBER]
    ]
  )
  assert.deepEqual(
    values(got, 'texts').map(row => row.id),
    ['chatmark_' + uuid(2)]
  )
  assert.deepEqual(
    got.unresolved.map(row => [row.place, row.code]),
    [['luma.json/chatRuns/0', 'invalid_input']]
  )
})

test('a retired turn ID is refused by the import. The hand-over of a browser takes what its list still holds', async t => {
  const pairs = [
    [retiredProof(PHONE, uuid(2)), 1],
    [retiredProof('mac', uuid(3)), 1]
  ]
  const got = await imported(t, {chatRuns: [turn(2, 1, {self: PHONE}), turn(1, 1)], retiredTurns: pairs})
  assert.deepEqual(
    chatOf(got, 1).body.turns.map(old => old.turn),
    [uuid(1)]
  )
  assert.deepEqual(got.unresolved, [{table: 'chats', id: uuid(2), place: 'luma.json/chatRuns/0', code: 'deleted'}])
  assert.equal(textOf(got, 'chatretired').text, canonical({v: 1, pairs}))

  const h = await chatsHost(t)
  await h.fill(got.rows.filter(row => row.table === 'texts'))
  const old = n => ({turn: uuid(n), at: n, ask: {text: 'Question ' + n, cut: false}, answer: null, state: 'done'})
  const batch = {source: 'app', chat: uuid(1), title: null, archived: null, turns: [old(3), old(5)]}
  const answer = await h.door.handle({
    surface: 'app',
    body: {entry: 'chats.handover', input: {source: 'app', box: null, batch, last: true}}
  })
  // 0.6.76 also retired what its window pushed out, and the list of the app still shows it.
  assert.deepEqual(answer.value.refused, [])
  assert.deepEqual(
    h.view.row('chats', uuid(1)).body.turns.map(turn => turn.turn),
    [uuid(3), uuid(5)]
  )
})
