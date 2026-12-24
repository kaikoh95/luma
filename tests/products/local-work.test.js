// Contract 5.11, 4: local work over the rows of notes.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {baseId} from '../../hub/coordinator.js'
import {localInventory, localWorkStatus, markLocalWorkflow, markWritten, visibleNotes} from '../../hub/local-work.js'
import {adapter, fakeHub, note} from '../support/notes-hub.js'
import {tempFolder} from '../support/temp.js'

const held = more => ({chatIds: [], noteIds: [], workflowIds: [], goalIds: [], scheduleIds: [], ...more})

test('a note that only the new rows have is counted by localWorkStatus, stands in its digest, and keeps its ID in localInventory when another item is marked', t => {
  const hub = fakeHub(tempFolder(t), {workflows: [{id: 'w1'}]})
  const notes = adapter([note('n1', 'Only in the rows')])
  hub.adapters = {notes}
  Object.assign(hub.data.cloud, {signedOut: true, localWork: held({noteIds: ['n1']})})

  const first = localWorkStatus(hub, 'pool')
  assert.equal(first.notes, 1)
  notes.notes = [note('n1', 'Changed in the rows')]
  assert.notEqual(localWorkStatus(hub, 'pool').revision, first.revision)

  markLocalWorkflow(hub, baseId, 'w1')
  assert.deepEqual(hub.data.cloud.localWork.noteIds, ['n1'])
})

test('markWritten: signed out, a note that written names goes into the list at the next save, and at the save that signs in again. After it notesFrom is gone. With written null nothing changes', t => {
  const hub = fakeHub(tempFolder(t))
  let answer = {n: 4, ids: []}
  const asked = []
  const notes = adapter([note('n1', 'a'), note('n2', 'b')], {found: from => (asked.push(from), answer)})
  hub.adapters = {notes}
  Object.assign(hub.data.cloud, {signedOut: true, localWork: held({reviewed: true})})

  markWritten(hub)
  assert.equal(hub.data.cloud.notesFrom, 4)
  assert.deepEqual(hub.data.cloud.localWork.noteIds, [])

  answer = {n: 6, ids: ['n1']}
  markWritten(hub)
  assert.deepEqual(hub.data.cloud.localWork.noteIds, ['n1'])
  assert.equal(hub.data.cloud.localWork.reviewed, false)
  assert.equal(hub.data.cloud.notesFrom, 6)

  answer = null
  const before = structuredClone(hub.data.cloud)
  markWritten(hub)
  assert.deepEqual(hub.data.cloud, before)

  answer = {n: 7, ids: ['n2']}
  delete hub.data.cloud.signedOut
  markWritten(hub)
  assert.deepEqual(hub.data.cloud.localWork.noteIds, ['n1', 'n2'])
  assert.equal('notesFrom' in hub.data.cloud, false)
  assert.deepEqual(asked, [null, 4, 6, 6])

  markWritten(hub)
  assert.equal(asked.length, 4)
})

test('visibleNotes hides from a cloud device a note that the list names and one whose row is withheld, and shows both in the app', t => {
  const hub = fakeHub(tempFolder(t))
  hub.adapters = {
    notes: adapter([note('listed', 'a'), note('withheld', 'b', {withheld: true}), note('open', 'c')])
  }
  hub.data.cloud.localWork = held({noteIds: ['listed']})
  const ids = self => visibleNotes(hub, self).map(row => row.id)

  assert.deepEqual(ids('phone'), ['open'])
  assert.deepEqual(ids(baseId), ['listed', 'withheld', 'open'])
  hub.data.cloud.localWork = held()
  assert.deepEqual(ids('phone'), ['listed', 'open'])
})

test('with notes offline the inventory keeps the noted IDs as they stand', t => {
  const hub = fakeHub(tempFolder(t))
  hub.adapters = {notes: null, chat: chats([])}
  assert.deepEqual(localInventory(hub, held({noteIds: ['n1']})).noteIds, ['n1'])
  assert.deepEqual(localInventory(hub).noteIds, [])
})

const chats = (ids, gone = []) => ({
  localChats: () => ids.map(chatId => ({chatId, turns: []})),
  gone: id => gone.includes(id)
})

test('the list of held work takes notes and chats from their adapters, an adapter that is offline leaves the list as it is, and the relay sees none of them', t => {
  const hub = fakeHub(tempFolder(t))
  hub.adapters = {notes: adapter([note('n1', 'Held')]), chat: chats(['c1'])}
  const list = localInventory(hub)
  assert.deepEqual([list.noteIds, list.chatIds], [['n1'], ['c1']])
  hub.data.cloud.localWork = list
  assert.deepEqual(visibleNotes(hub, 'phone'), [])

  hub.adapters = {notes: {offline: true}, chat: {localChats: () => null}}
  const kept = localInventory(hub, list)
  assert.deepEqual([kept.noteIds, kept.chatIds], [['n1'], ['c1']])
})

test('an ID leaves the list only by the act of the owner or with its row', t => {
  const hub = fakeHub(tempFolder(t))
  hub.adapters = {notes: adapter([note('n1', 'a')]), chat: chats([])}
  const before = held({noteIds: ['n1', 'deleted'], chatIds: ['unlisted', 'gone']})
  hub.adapters.chat = chats([], ['gone'])
  const list = localInventory(hub, before)
  assert.deepEqual([list.noteIds, list.chatIds], [['n1'], ['unlisted']])
  assert.deepEqual(localInventory(hub, held()).noteIds, [])
})
