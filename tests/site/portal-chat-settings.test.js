// The portal's name for the dialog of chat. Failures give counts, and print no source.
import assert from 'node:assert/strict'
import test from 'node:test'
import {assets} from '../../site/server.js'

const count = (text, part) => text.split(part).length - 1

test('the row in Settings and its dialog are both called Chat and profile', () => {
  const pages = assets().pages
  const html = pages.get('/workspace').files.identity.toString('utf8')
  const row = html.split('id="workspace-chat-profile"')[1].split('</button>')[0]
  assert.equal(count(row, '<span>Chat and profile<small>'), 1)
  assert.equal(count(html, 'id="workspace-preferences-title">Chat and profile</h2>'), 1)
})
