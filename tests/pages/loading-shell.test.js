import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {PAGE_KINDS, kindOf, loadingShell} from '../../web/loading-shell.js'
import {enginePages, ownerScreens} from '../../web/routes.js'
import {createList} from '../../web/list-window.js'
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

test('every route of the app and of the portal has a shape of its own choosing', () => {
  const source = readFileSync(new URL('../../site/public/workspace-routes.js', import.meta.url), 'utf8')
  const portal = [...source.slice(0, source.indexOf('const names=')).matchAll(/\['([a-z]+)',/g)].map(found => found[1])
  assert.ok(portal.includes('clips') && portal.includes('organizer'))
  for (const name of [...ownerScreens, ...enginePages, ...portal]) assert.ok(name in PAGE_KINDS, name)
  assert.equal(kindOf('chat', null), 'welcome')
  assert.equal(kindOf('chat', {chat: 'one'}), 'chat')
  assert.equal(kindOf('notes', {id: 'one'}), 'note')
})

test('a list shows rows of a skeleton until its first page answers, and none on a later read', async () => {
  const document = fakeDocument(),
    host = document.createElement('div')
  const view = document.defaultView
  view.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  let answer = _page => {}
  const list = createList(host, {
    label: 'Chats',
    key: item => item,
    row: () => document.createElement('p'),
    height: 56,
    page: () => new Promise(done => (answer = done)),
    document
  })
  const skeletons = () => host.querySelectorAll('.luma-skeleton').length
  const first = list.search('')
  assert.equal(skeletons(), 1)
  answer({items: ['one'], next: null})
  await first
  assert.equal(skeletons(), 0)
  list.refresh()
  assert.equal(skeletons(), 0)
  list.dispose()
})
