import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createIsolation} from '../../hub/engine-isolation.js'
import {allows, borrowed, screenOn} from '../../hub/people.js'
import {universesKind} from '../../hub/products-universes.js'
import {clock} from '../support/clock.js'
import {engineOf} from '../support/today-chats.js'

const hubOf = access => ({
  data: {accounts: [{id: 'sam', role: 'member', access}], shares: [], devices: [], assistAccounts: []}
})
const start = (action, input = {}) => ({action, input, key: 'k'})

test('the owner’s things open level by level, by a closed table', () => {
  const tried = [
    ['notes.open', {}],
    ['workflows.run', {}],
    ['knowledge.list', {}],
    ['knowledge.map', {}],
    ['start', start('universe.read')],
    ['notes.submit', {edit: {change: {op: 'edit'}}}],
    // As the pages send it.
    ['start', {...start('workflows.save'), base: 1, universe: 'u', wait: 20, review: false}],
    ['start', start('schedules.change', {op: 'edit'})],
    // Never, at any level.
    ['chats.list', {}],
    ['clipboard.page', {}],
    ['storage.list', {}],
    ['providers.list', {}],
    ['providers.choose', {}],
    ['notes.speech', {}],
    ['workflows.recordings', {}],
    ['notes.submit', {edit: {change: {op: 'publish'}}}],
    ['notes.begin', {chat: 'c'}],
    ['start', start('tasks.run')],
    ['start', start('workflows.activate')],
    ['start', start('workflows.save', {draft: 'd'})],
    ['start', start('schedules.change', {op: 'review'})],
    ['start', start('goals.change', {op: 'start'})],
    ['start', start('goals.change', {op: 'create', references: [{kind: 'chat', id: 'c'}]})],
    ['start', {...start('universe.read'), automation: 'a'}]
  ]
  const opens = level => {
    const hub = hubOf({on: true, level})
    return tried.map(([entry, input]) => allows(hub, 'sam', entry, input))
  }
  const only = count => tried.map((_, index) => index < count)
  assert.deepEqual(opens('off'), only(0))
  assert.deepEqual(opens('view'), only(5))
  assert.deepEqual(opens('edit'), only(8))
  assert.equal(allows(hubOf({on: false, level: 'edit'}), 'sam', 'notes.open', {}), false)
  assert.equal(allows(hubOf({on: true, level: 'edit'}), 'someone', 'notes.open', {}), false)
  assert.equal(allows(hubOf(undefined), 'sam', 'notes.open', {}), false)
})

test('a member’s tools read the owner’s notes and never a chat, a chat’s file or a withheld row', () => {
  let shared = 'me'
  const isolation = createIsolation({access: {rights: () => ({shared, universes: 'all'})}})
  const view = {row: () => null}
  const requester = {kind: 'web', account: {id: 'sam', standing: 'member'}, origin: 'none'}
  const row = more => ({
    kind: 'note',
    id: 'n',
    account: 'me',
    author: {kind: 'owner', id: 'me'},
    status: 'known',
    withheld: false,
    restrictedTo: 'none',
    draftOf: 'none',
    ownerOfChat: 'none',
    universe: 'none',
    body: {},
    ...more
  })
  const reads = more => isolation.mayRead(view, requester, row(more), []) === true
  assert.equal(reads({}), true)
  for (const more of [
    {kind: 'chat'},
    {kind: 'draft'},
    {kind: 'file'},
    {kind: 'media', body: {chat: 'c'}},
    {withheld: true},
    {account: 'kim'},
    {author: {kind: 'member', id: 'kim'}}
  ])
    assert.equal(reads(more), false, JSON.stringify(more))
  shared = undefined
  assert.equal(reads({}), false)
})

test('an answer about the owner’s things names no chat and holds no text of one', () => {
  const told = borrowed({
    steps: [{reply: {text: 'Done', rest: {chat: 'c', text: 'more'}}}],
    holds: {chats: 3, notes: 1},
    now: {chat: 'c'},
    sources: [
      {kind: 'chat', id: 'c'},
      {kind: 'note', id: 'n'}
    ]
  })
  assert.deepEqual(told, {
    steps: [{reply: {text: 'Done'}}],
    holds: {chats: 0, notes: 1},
    now: {},
    sources: [{kind: 'note', id: 'n'}]
  })
})

test('screen and terminal are for a person who has them, on a ticked machine alone', () => {
  const hub = hubOf({on: true, level: 'off'})
  hub.data.devices = [{id: 'desk', accountId: 'owner', platform: 'macos'}]
  hub.data.shares = [{deviceId: 'desk', accountId: 'sam', capabilities: []}]
  assert.equal(screenOn(hub, 'sam', 'desk'), false)
  hub.data.assistAccounts = ['sam', 'owner']
  assert.deepEqual(
    [screenOn(hub, 'sam', 'desk'), screenOn(hub, 'sam', 'mac'), screenOn(hub, 'owner', 'desk')],
    [true, false, false]
  )
  hub.data.accounts[0].access.on = false
  assert.equal(screenOn(hub, 'sam', 'desk'), false)
})

test('a search of the owner’s Universes answers in the answer of its start, so nothing needs inspect', async t => {
  const member = {id: 'sam', role: 'member', access: {on: true, level: 'view'}}
  const made = {hub: {data: {accounts: [member], devices: [], shares: []}}}
  const {opened} = await engineOf(t, {kinds: [universesKind({clock: clock({at: 1_800_000_000_000})})], made})
  const peer = {id: 'web_sam', account: 'sam'}
  const ask = body => opened.door.handle({surface: 'portal', peer, body: {...body, of: 'owner'}})
  const {result} = await ask({
    entry: 'start',
    input: {action: 'universe.search', input: {text: 'owl'}, key: 'k'.repeat(21)}
  })
  assert.deepEqual([result.state, result.data], ['done', []])
  await assert.rejects(ask({entry: 'inspect', input: {operation: result.ids.run}}), {code: 'not_owner'})
})
