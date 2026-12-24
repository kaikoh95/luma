// Contract 6.5, ROWS: a chat is its account's alone, at every entry of the chat door and behind the product port.
// A real host in a temporary folder. All of it is made up.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {canonical} from '../../hub/engine-identity.js'
import {chatsKind} from '../../hub/products-chats.js'
import {MACHINE, account, chatsHost, uuid, workspace} from '../support/chats-profile.js'
import {chatRow, old, textRow} from '../support/today-chats.js'

const MEMBER = uuid(950),
  MEMBER_WEB = uuid(951),
  OTHER = uuid(960)
const OWNED = 'chat_owner',
  THEIRS = 'chat_member',
  MISSING = 'chat_missing'
const said = text => ({text, cut: false, source: 'coordinator'})
const author = id => ({kind: 'member', id, label: 'none'})

async function world(t) {
  const h = await chatsHost(t)
  const who = (kind, id, of, standing) => ({
    channel: {via: kind === 'web' ? 'portal' : 'app', handle: kind === 'web' ? id : null},
    requester: {
      kind,
      id,
      account: {id: of, standing},
      constellation: h.constellation,
      workspace,
      machine: kind === 'web' ? 'none' : MACHINE,
      grant: 'none',
      origin: 'none',
      author: {kind: standing, id, label: 'none'}
    }
  })
  const owner = who('coordinator', MACHINE, account, 'owner'),
    member = who('web', MEMBER_WEB, MEMBER, 'member'),
    other = who('web', uuid(961), OTHER, 'member')
  await h.host.parts.journal.transact(
    () => ({
      changes: [
        chatRow(OWNED, [old('turn_o', {ask: said('the owner asks about plums')})]),
        chatRow(THEIRS, [old('turn_m', {self: MEMBER_WEB, ask: said('the member asks about plums')})], {
          account: MEMBER,
          author: author(MEMBER)
        })
      ],
      value: true
    }),
    {lane: 'owner', flush: true}
  )
  const code = promise =>
    promise.then(
      value => (value?.ok === false ? value.code : null),
      error => [error.code, error.status]
    )
  return {h, owner, member, other, code}
}

test('each account lists, searches, reads and changes its own chats, and another account gets not_found as for an ID that does not exist', async t => {
  const {h, owner, member, other, code} = await world(t)
  const listed = async (who, input = {}) => (await h.entry('chats.list', who, input)).items.map(head => head.id)
  assert.deepEqual(await listed(owner), [OWNED])
  assert.deepEqual(await listed(member), [THEIRS])
  assert.deepEqual(await listed(other), [])
  assert.deepEqual(await listed(owner, {query: 'plums'}), [OWNED])
  assert.deepEqual(await listed(member, {query: 'plums'}), [THEIRS])
  // The counts of the tabs hold no chat of another account.
  for (const [who, all] of [
    [owner, 1],
    [member, 1],
    [other, 0]
  ]) {
    const {counts} = await h.entry('chats.list', who, {})
    assert.deepEqual([counts.open, counts.total.open], [all, all])
  }

  // The member reads an earlier chat of its own.
  const page = await h.entry('chats.page', member, {chat: THEIRS})
  assert.equal(page.turns[0].ask.text, 'the member asks about plums')
  assert.equal((await h.entry('chats.text', member, {id: 'old:turn_m:ask'})).length, 27)

  const strangers = [
    [owner, THEIRS, 'old:turn_m:ask'],
    [member, OWNED, 'old:turn_o:ask'],
    [other, THEIRS, 'old:turn_m:ask']
  ]
  for (const [who, chat, text] of strangers) {
    const asks = at => [
      h.entry('chats.page', who, {chat: at}),
      h.entry('chats.head', who, {chat: at}),
      h.entry('chats.rename', who, {chat: at, title: 'Taken'}),
      h.entry('chats.archive', who, {chat: at, archived: true}),
      h.entry('chats.remove', who, {chat: at})
    ]
    const theirs = await Promise.all(asks(chat).map(code))
    assert.deepEqual(theirs, await Promise.all(asks(MISSING).map(code)))
    assert.deepEqual(theirs.slice(0, 2), [
      ['not_found', 404],
      ['not_found', 404]
    ])
    assert.deepEqual(theirs.slice(2), ['not_found', 'not_found', 'not_found'])
    assert.deepEqual(await code(h.entry('chats.text', who, {id: text})), ['not_found', 404])
    const files = {chat, items: [{id: 'file_' + 'a'.repeat(32), name: 'a.txt', text: 'A'}]}
    assert.deepEqual(await code(h.entry('chats.files', who, files)), ['not_found', 404])
  }
  // The owner goes on in no chat of a member.
  const send = {
    chat: THEIRS,
    key: 'k1',
    text: 'more',
    references: [],
    machine: null,
    answer_only: false,
    local_only: false
  }
  assert.deepEqual(await code(h.entry('chats.send', owner, send)), ['not_found', 404])
  assert.equal(h.view.chat(THEIRS).runs.length, 0)
  assert.equal(h.view.text('chatmark_' + THEIRS), null)
  assert.equal(h.view.text('chatmark_' + OWNED), null)

  // Behind the product port the row is judged by the same account.
  const kind = chatsKind({clock: h.clock, history: h.history})
  const read = (who, chat) =>
    kind.read(h.view, {
      action: 'chats.read.owner',
      input: {chat},
      requester: who.requester,
      allowed: row => h.host.parts.isolation.mayRead(h.view, who.requester, row, []) === true
    })
  assert.equal(read(member, THEIRS).data[0].value.text, 'the member asks about plums')
  assert.deepEqual(read(member, OWNED), read(member, MISSING))
  assert.deepEqual(read(owner, THEIRS), read(owner, MISSING))
  assert.equal(read(owner, MISSING).code, 'not_found')

  // What is its own, the member renames, archives and deletes. A deleted chat does not come back.
  assert.equal(await code(h.entry('chats.rename', member, {chat: THEIRS, title: 'Plums'})), null)
  assert.equal((await h.entry('chats.head', member, {chat: THEIRS})).title, 'Plums')
  assert.equal(await code(h.entry('chats.remove', member, {chat: THEIRS})), null)
  assert.deepEqual(await listed(member), [])
  assert.deepEqual(await code(h.entry('chats.page', member, {chat: THEIRS})), ['not_found', 404])
  assert.deepEqual(await listed(owner), [OWNED])
})

test("a removed device's chats leave every list while their texts stay, and the boxes and that count are the owner's alone", async t => {
  const {h, owner, member} = await world(t)
  const gone = (chat, device) =>
    textRow('chatmark_' + chat, canonical({v: 1, title: null, archived: false, deleted: null, gone: {device, at: 1}}))
  const box = textRow('chatbox_' + 'b'.repeat(32), canonical({v: 1, box: 'b.json', state: 'waiting', counts: null}))
  await h.host.parts.journal.transact(
    () => ({changes: [gone(THEIRS, MEMBER_WEB), gone(OWNED, 'phone_1'), box], value: true}),
    {
      lane: 'owner',
      flush: true
    }
  )
  const mine = await h.entry('chats.list', owner, {})
  assert.deepEqual(mine.items, [])
  assert.deepEqual(mine.gone, [{device: 'phone_1', chats: 1}])
  assert.deepEqual(mine.boxes, [{box: 'b.json', state: 'waiting'}])
  const theirs = await h.entry('chats.list', member, {})
  assert.deepEqual(
    [theirs.items, theirs.counts.total, theirs.gone, theirs.boxes],
    [[], {open: 0, archived: 0}, undefined, undefined]
  )
  await assert.rejects(async () => h.entry('chats.page', member, {chat: THEIRS}), {code: 'not_found'})
  assert.equal(h.view.row('chats', THEIRS).body.turns[0].ask.text, 'the member asks about plums')
})
