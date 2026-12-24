import assert from 'node:assert/strict'
import test from 'node:test'
import {loadingShell} from '../../web/loading-shell.js'
import {clock} from '../support/clock.js'
import {fakeDocument} from './dom.js'

test('the one loader says Waking Luma and gives its place to the content', () => {
  const document = fakeDocument(),
    host = document.createElement('div'),
    content = document.createElement('p')
  const loading = loadingShell(host, {label: 'Loading notes', document, clock: clock({at: 0})})
  assert.equal(host.childNodes.length, 1)
  assert.equal(host.childNodes[0].getAttribute('aria-label'), 'Loading notes')
  assert.match(host.childNodes[0].textContent, /Waking Luma…/)
  loading.ready(content)
  assert.deepEqual([...host.childNodes], [content])
})
