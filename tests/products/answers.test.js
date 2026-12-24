// Contract 6.7, ONE ANSWER WHERE TWO WERE BUILT. Row 18 here: the bound of a take at the upload. Row 14 stands in
// tests/products/notes-aside.test.js, row 25 in tests/products/drawn-schedule.test.js and row 27 in
// tests/products/universe-learning.test.js.
import assert from 'node:assert/strict'
import test from 'node:test'
import {openJournal} from '../../hub/engine-journal.js'
import {chunkSize, createUploads, maxFile, takeBytes} from '../../hub/workspace-uploads.js'
import {clock as scripted, random} from '../support/clock.js'
import {createStore} from '../support/store.js'
import {tempFolder} from '../support/temp.js'

const ada = 'account-ada',
  workspace = 'workspace-1'
const key = random('take-key')(32)
const keys = {current: async () => ({version: 1, key}), at: async () => key}

test('a take of more than 32 MiB and at most 55 MiB is taken by the upload, and another file of that size is refused', async t => {
  const time = scripted({at: 1_800_000_000_000})
  const journal = openJournal({store: createStore({clock: time}), clock: time, moves: {}, versions: [1]})
  t.after(() => journal.close())
  const uploads = createUploads({journal, clock: time, workspace, account: ada, folder: tempFolder(t), keys})
  const note = {
    kind: 'note',
    id: 'note-1',
    revision: 1,
    title: 'A note',
    account: ada,
    workspace,
    author: {kind: 'owner', id: 'none', label: 'none'},
    draftedBy: null,
    withheld: false,
    restrictedTo: 'none',
    draftOf: 'none',
    ownerOfChat: 'none',
    universe: 'none',
    status: 'known',
    operation: null,
    digest: null,
    body: {text: 'A note', diagrams: [], published: null, files: []}
  }
  await journal.transact(() => ({changes: [{table: 'notes', id: note.id, value: note}]}), {flush: true})
  const channel = {device: 'mac', account: ada, workspace, local: true}
  const begin = (upload, size, more) =>
    uploads.begin(channel, {
      upload,
      file: 'file-' + upload,
      note: note.id,
      name: 'take.webm',
      mime: 'audio/webm',
      size,
      raw: 'ab'.repeat(32),
      pieces: Math.ceil(size / chunkSize),
      ...more
    })

  assert.equal(takeBytes, 57_671_680)
  assert.equal((await begin('take', takeBytes, {sound: true, duration: 7200})).ok, true)
  assert.equal((await begin('longer', takeBytes + 1, {sound: true, duration: 7200})).code, 'invalid_input')
  assert.equal((await begin('other', maxFile + 1)).code, 'invalid_input')
  assert.equal((await begin('plain', maxFile)).ok, true)
})
