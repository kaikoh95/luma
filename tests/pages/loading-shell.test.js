import assert from 'node:assert/strict'
import test from 'node:test'
import {readdirSync, readFileSync} from 'node:fs'
import {createShell} from '../../web/engine-shell.js'
import {PAGE_KINDS, kindOf, loadingShell} from '../../web/loading-shell.js'
import {enginePages, ownerScreens} from '../../web/routes.js'
import {createList} from '../../web/list-window.js'
import {fakeDocument, flush} from './dom.js'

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

/** A shell, a page that brings one sheet and says when it is mounted, and the links the document got. */
function sheetPage() {
  const document = fakeDocument(),
    host = document.createElement('div')
  document.holdSheets = true
  const {mount, park} = createShell({
    surface: 'app',
    state: () => ({engine: {contract: 1}}),
    scope: () => 'one',
    document
  })
  const load = async () => ({
    styles: ['/page.css'],
    mount(element) {
      element.append(document.createElement('article'))
      return {update() {}, park() {}, dispose() {}}
    }
  })
  return {document, host, park, mount: (name = 'usage') => mount(name, host, load)}
}
const tags = host => host.firstChild.childNodes.map(node => node.tagName)

for (const end of ['load', 'error'])
  test(`the skeleton stands until the sheet of the page ends with ${end}, and then the page stands`, async () => {
    const page = sheetPage()
    void page.mount()
    await flush()
    assert.deepEqual(tags(page.host), ['DIV'])
    assert.match(page.host.firstChild.firstChild.className, /luma-skeleton/)
    page.document.head.firstChild.dispatch(end)
    await flush()
    assert.deepEqual(tags(page.host), ['ARTICLE'])
  })

test('a second page with the same sheet adds no second link and is mounted without a wait', async () => {
  const page = sheetPage()
  void page.mount()
  await flush()
  page.document.head.firstChild.dispatch('load')
  await flush()
  await page.mount('goals')
  assert.equal(page.document.head.childNodes.length, 1)
  assert.deepEqual(tags(page.host), ['ARTICLE'])
})

test('a page that was left while its sheet was out is not mounted', async () => {
  const page = sheetPage()
  void page.mount()
  await flush()
  page.park('usage')
  page.document.head.firstChild.dispatch('load')
  await flush()
  assert.equal(page.host.childNodes.length, 0)
})

test('no web module adds a style sheet but through sheets()', () => {
  const web = new URL('../../web/', import.meta.url)
  for (const name of readdirSync(web).filter(name => name.endsWith('.js') && name !== 'loading-shell.js'))
    assert.doesNotMatch(readFileSync(new URL(name, web), 'utf8'), /['"`]stylesheet['"`]/, name)
})
