import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createProducts} from '../../hub/engine-products.js'

// A kind file that says which of them was asked.
function file(name, kinds, actions, answer) {
  const asked = []
  return {
    name,
    kinds,
    actions,
    asked,
    readBack: (_view, {operation}) => {
      asked.push(operation)
      return answer
    }
  }
}

test('files.write is read back by the files kind although its target is a chat, an operation whose file gives null is asked of no other file, and one whose action no file names goes by the kind of its target', () => {
  const files = file('files', ['file'], ['files.write'], {revision: 1, sha: 'sha256:a'})
  const notes = file('notes', ['note'], ['notes.save'], null)
  const chats = file('chats', ['chat'], ['chats.read.own'], {revision: 2, sha: 'sha256:b'})
  const products = createProducts({kinds: [files, notes, chats]})
  const actions = {op_write: 'files.write', op_save: 'notes.save', op_other: 'chats.manage'}
  const view = {operation: id => ({action: actions[id]})}
  const back = (operation, kind) => products.readBack(view, {operation, target: {kind, id: 'x'}})

  assert.deepEqual(back('op_write', 'chat'), {revision: 1, sha: 'sha256:a'})
  assert.equal(back('op_save', 'chat'), null)
  assert.deepEqual(back('op_other', 'chat'), {revision: 2, sha: 'sha256:b'})
  assert.deepEqual([files.asked, notes.asked, chats.asked], [['op_write'], ['op_save'], ['op_other']])
})
