// The portal's name for the dialog of chat. Failures give counts, and print no source.
import assert from 'node:assert/strict'
import test from 'node:test'
import {assets} from '../../site/server.js'

const count = (text, part) => text.split(part).length - 1

test('the row in Settings and its dialog are both called Chat settings, and no page of the portal says Chat and profile', () => {
  const pages = assets().pages
  const html = pages.get('/workspace').files.identity.toString('utf8')
  const row = html.split('id="workspace-chat-profile"')[1].split('</button>')[0]
  assert.equal(count(row, '<span>Chat settings<small>'), 1)
  assert.equal(count(html, 'id="workspace-preferences-title">Chat settings</h2>'), 1)
  for (const [path, page] of pages)
    if (page.type === 'html' || page.type === 'js')
      assert.equal(count(page.files.identity.toString('utf8'), 'Chat and profile'), 0, path)
})
