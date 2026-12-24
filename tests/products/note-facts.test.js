// Contract 5.25, WHERE THE FACTS COME FROM: noteFacts over the rows of a real workspace in a temporary folder.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {noteFacts} from '../../hub/products-notes.js'
import {actorRef, reserved, runOpened} from '../support/journal-entries.js'
import {account, notesWorld, workspace} from '../support/notes-world.js'

const MINE = 'conn_a',
  OTHER = 'conn_b'
const drafter = id => ({kind: 'connection', id, label: 'none'})

test('noteFacts over the real workspace: a public mark, a member share and an edit of the owner by submit are each seen. A save of this connection is no owner edit, one of another connection is. A note that is not there and a text that cannot be read give null', async t => {
  const w = await notesWorld(t)
  const {host, clock} = w
  const view = host.view
  let made = 0

  // A note as a save of a connection leaves it: the row says who drafted it, and the row of edits carries the
  // operation that the journal reserved for that connection.
  async function savedBy(connection, id, more) {
    // addNote takes the next operation of the world, and no other call here takes one.
    const operation = 'op_id' + ++made
    await w.addNote(id, 'A note of an agent', more)
    const requester = {...actorRef, id: connection, account, origin: {connection, grant: 2}}
    const head = {operation, run: 'run_' + made, requester, workspace, account}
    await host.parts.journal.transact(
      () => ({
        entries: [runOpened(head), reserved({...head, target: {kind: 'note', id, revision: 1}})],
        changes: [{table: 'notes', id, value: {...w.row('notes', id), draftedBy: drafter(connection)}}],
        value: true
      }),
      {lane: 'owner', flush: true}
    )
    assert.equal(view.row('edits', operation).item, id)
    assert.equal(view.operation(operation).requester.id, connection)
  }
  // 1. A draft that this connection saved, with no mark and no published copy.
  await savedBy(MINE, 'n1', {draft: true})
  assert.deepEqual(noteFacts(view, 'n1', MINE), {author: drafter(MINE), share: false, ownerEditAt: null})

  // 2. The same save, asked for another connection, is an owner edit for that one.
  const savedAt = view.row('edits', 'op_id1').at
  assert.deepEqual(noteFacts(view, 'n1', OTHER), {author: drafter(MINE), share: false, ownerEditAt: savedAt})

  // 3. An edit of the owner by submit.
  await clock.advance(5000)
  const edit = {op: 'edit', fields: {text: 'The owner wrote this'}}
  const edited = await host.workspace.submitLocal({
    account,
    device: 'mac',
    operation: 'op_owner_edit',
    kind: 'note',
    id: 'n1',
    base: 1,
    change: edit,
    on: {text: 'A note of an agent'}
  })
  assert.equal(edited.outcome, 'applied')
  assert.equal(noteFacts(view, 'n1', MINE).ownerEditAt, savedAt + 5000)
  assert.equal(noteFacts(view, 'n1', MINE).share, false)

  // 4. A later save of another connection is the newest owner edit, and one of this connection is none.
  await savedBy(OTHER, 'n2', {draft: true})
  assert.equal(noteFacts(view, 'n2', MINE).ownerEditAt, savedAt + 5000)
  assert.equal(noteFacts(view, 'n2', OTHER).ownerEditAt, null)
  assert.deepEqual(noteFacts(view, 'n2', MINE).author, drafter(OTHER))

  // 5. A public mark in the text 'shared_notes'.
  await savedBy(MINE, 'n3', {draft: true})
  assert.equal(noteFacts(view, 'n3', MINE).share, false)
  await host.workspace.aside({account, id: 'shared_notes', change: () => JSON.stringify(['n3'])})
  assert.equal(noteFacts(view, 'n3', MINE).share, true)
  assert.equal(noteFacts(view, 'n1', MINE).share, false)

  // 6. Published alone is no share: a note that is no draft. A share with a member has no fact in the rows of v1, so
  // none can be shown here.
  await savedBy(MINE, 'n4')
  assert.notEqual(w.row('notes', 'n4').body.draft, true)
  assert.deepEqual(noteFacts(view, 'n4', MINE), {author: drafter(MINE), share: false, ownerEditAt: null})

  // A publish by the owner ends the grant as an owner edit, and leaves share as it was.
  await savedBy(MINE, 'n5', {draft: true})
  await clock.advance(1000)
  const published = await host.workspace.submitLocal({
    account,
    device: 'mac',
    operation: 'op_owner_publish',
    kind: 'note',
    id: 'n5',
    base: 1,
    change: {op: 'publish', fields: {text: 'A note of an agent', draft: false}},
    on: {text: 'A note of an agent', draft: true}
  })
  assert.equal(published.outcome, 'applied')
  assert.deepEqual(noteFacts(view, 'n5', MINE), {
    author: drafter(MINE),
    share: false,
    ownerEditAt: view.row('edits', 'op_owner_publish').at
  })
  assert.equal(view.row('edits', 'op_owner_publish').at, savedAt + 6000)

  // 7. The author of a row that nobody drafted is its author.
  await w.addNote('n6', 'The owner alone')
  made++
  assert.equal(w.row('notes', 'n6').draftedBy, null)
  assert.equal(w.row('notes', 'n6').author.kind, 'owner')
  assert.deepEqual(noteFacts(view, 'n6', MINE).author, w.row('notes', 'n6').author)

  // 8. A note that is not there, and a text that cannot be read.
  assert.equal(noteFacts(view, 'n9', MINE), null)
  await host.workspace.aside({account, id: 'shared_notes', change: () => '{"n3"'})
  assert.equal(noteFacts(view, 'n3', MINE), null)
  assert.equal(noteFacts(view, 'n2', MINE), null)
  await host.workspace.aside({account, id: 'shared_notes', change: () => '{"n3":true}'})
  assert.equal(noteFacts(view, 'n3', MINE), null)
})
