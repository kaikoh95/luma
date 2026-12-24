import assert from 'node:assert/strict'
import test from 'node:test'
import {loadingShell} from '../../web/loading-shell.js'
import {fakeDocument} from './dom.js'

test('the loader between pages is the skeleton and gives its place to the content', () => {
  const document = fakeDocument(),
    host = document.createElement('div'),
    content = document.createElement('p')
  const loading = loadingShell(host, {label: 'Loading notes', document})
  assert.equal(host.childNodes.length, 1)
  assert.equal(host.childNodes[0].className, 'luma-skeleton page-load')
  assert.equal(host.childNodes[0].getAttribute('aria-label'), 'Loading notes')
  assert.equal(host.childNodes[0].childNodes.length, 0)
  loading.ready(content)
  assert.deepEqual([...host.childNodes], [content])
})
