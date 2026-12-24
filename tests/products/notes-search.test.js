// Contract 5.12: the search of notes, over the rows of a real workspace in a temporary folder.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {notesKind} from '../../hub/products-notes.js'
import {notesWorld} from '../support/notes-world.js'

test('A word of two letters finds its note', async t => {
  const w = await notesWorld(t)
  await w.addNote('n1', 'Hi')
  const request = {action: 'notes.search', input: {text: 'hi'}, allowed: () => true}
  const found = notesKind({clock: w.clock}).read(w.host.view, request)
  assert.deepEqual(
    found.data.map(row => row.value.title),
    ['Hi']
  )
})
