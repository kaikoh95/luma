// A file of a chat that came in pieces: it is its account's alone, and it goes with the chat.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {notesDoors} from '../../hub/notes-door.js'
import {MACHINE, account, chatsHost, uuid, workspace} from '../support/chats-profile.js'
import {chatRow, old} from '../support/today-chats.js'

const CHAT = 'chat_owner'

test('a file of a chat is read by its account alone and goes with the chat', async t => {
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
    member = who('web', uuid(960), uuid(950), 'member')
  const said = {text: 'made up', cut: false, source: 'coordinator'}
  await h.host.parts.journal.transact(() => ({changes: [chatRow(CHAT, [old('t', {ask: said})])], value: true}), {
    lane: 'owner',
    flush: true
  })

  const upload = (name, {channel, requester}, input) =>
    notesDoors[name].run({
      view: h.view,
      host: h.host,
      channel: {...channel, account: requester.account, workspace},
      requester,
      input
    })
  const bytes = Buffer.from('89504e470d0a1a0a0001', 'hex')
  const raw = createHash('sha256').update(bytes).digest('hex')
  const begin = {upload: 'up_1', file: uuid(1), chat: CHAT, name: 'a.png', mime: 'image/png'}
  const sized = {...begin, size: bytes.length, raw, pieces: 1}
  assert.equal((await upload('notes.begin', owner, sized)).ok, true)
  await upload('notes.piece', owner, {upload: 'up_1', index: 0, data: bytes.toString('base64')})
  assert.equal((await upload('notes.finish', owner, {upload: 'up_1'})).ok, true)

  const asked = {chat: CHAT, file: uuid(1), index: 0}
  assert.equal((await h.entry('chats.file', owner, asked)).data, bytes.toString('base64'))
  await assert.rejects(async () => h.entry('chats.file', member, asked), {code: 'not_found'})
  await assert.rejects(async () => h.entry('chats.attached', member, {chat: CHAT}), {code: 'not_found'})

  await h.entry('chats.remove', owner, {chat: CHAT})
  await assert.rejects(async () => h.entry('chats.file', owner, asked), {code: 'not_found'})
  assert.equal(await h.host.uploads.pieces(uuid(1)).then(found => found?.pieces ?? 0), 0)
})
