// What the portal does with the pages of v1. Failures give counts and names, and print no source.
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import test from 'node:test'
import {assets} from '../../site/server.js'
import {openSetup, peopleAgents, productPages} from '../../site/public/workspace-products.js'
import {createShell} from '../../web/engine-shell.js'
import {fakeDocument, flush} from './dom.js'

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
const html = read('site/public/workspace.html')
const script = read('site/public/workspace.js')
const view = read('site/public/workspace-view.js')
const count = (text, part) => text.split(part).length - 1
const pages = productPages()
const added = ['/usage-page.js', '/usage-page.css', '/provider-settings.js', '/provider-settings.css']

function shellAt(state, scope = () => 'one') {
  const document = fakeDocument()
  const shell = createShell({
    surface: 'portal',
    send: async () => ({}),
    today: async () => ({}),
    state: () => state,
    go: () => {},
    toast: () => {},
    modal: () => () => {},
    scope,
    online: () => true,
    document
  })
  return {document, shell, host: document.createElement('div')}
}

const engine = (classes, more) => ({engine: {contract: 1, classes, ...more}})

function recorded(name = 'providers') {
  const calls = []
  const page = {
    class: name,
    load: async () => {
      calls.push('load')
      return {
        mount: () => {
          calls.push('mount')
          return {
            update: () => calls.push('update'),
            park: () => calls.push('park'),
            dispose: () => calls.push('dispose')
          }
        }
      }
    }
  }
  return {calls, page}
}

test('no Open in Luma in the menu. Each luma:// entry that is left opens its own route', () => {
  for (const text of [html, view, script]) {
    assert.equal(count(text, 'Open in Luma'), 0)
    assert.equal(count(text, 'open-desktop'), 0)
    assert.equal(count(text, 'luma://open/'), 0)
  }
  // The entries that are left stand in the other served pages. Each names a page that both desktop apps know.
  const mac = read('mac/Launcher/Navigation.swift')
  const windows = read('windows/ScreenLinks.cs')
  const names = new Set()
  for (const page of assets().pages.values())
    if (page.type === 'html' || page.type === 'js')
      for (const [, name] of page.files.identity.toString('utf8').matchAll(/luma:\/\/open\/([\w/-]+)/g)) names.add(name)
  assert.ok(names.size)
  for (const name of names) {
    assert.ok(new RegExp(`case [^\\n]*\\b${name}\\b|"${name}":`).test(mac), name)
    assert.ok(windows.includes(`"luma://open/${name}"`), name)
  }
})

test('the four new files are served with the revision and load only when the class stands at v1. Every static import of the four is in the list of site/server.js, read from their text', () => {
  const portal = assets()
  for (const path of added) {
    const served = portal.pages.get(path)
    assert.ok(served, path)
    assert.equal(served.versioned, path + '?v=' + portal.version)
    const text = read('web' + path)
    for (const [, name] of text.matchAll(/^import [^'"]*from ['"]\.?(\/[\w-]+\.js)['"]/gm))
      assert.ok(portal.pages.has(name), path + ' imports ' + name)
  }
  assert.equal(pages.usage.class, 'providers')
  assert.equal(pages['agent-setup'].class, 'providers')
  // Nothing but the entries names the pages, and the entries themselves load only with an engine.
  for (const name of ['usage-page', 'provider-settings', 'note-page', 'connected-agents'])
    for (const text of [html, script, view]) assert.equal(count(text, '/' + name + '.'), 0, name)
  assert.equal(count(script, "import('./workspace-products.js')"), 1)
  assert.equal(count(script, "from '/workspace-products.js'"), 0)
  const {shell} = shellAt(engine({providers: 'today'}))
  assert.equal(shell.on(pages.usage.class), false)
})

test("an old coordinator: today's two pages, unchanged. A sign-out drops what was held", async () => {
  for (const state of [{}, engine({providers: 'today'})]) {
    const {shell, document, host} = shellAt(state)
    const {calls, page} = recorded()
    assert.equal(openSetup(shell, page, {allowed: true, host, document}), false)
    assert.equal(shell.on(pages.usage.class), false)
    assert.deepEqual(calls, [])
  }
  // Today's usage is drawn unless the product stands in its place.
  assert.equal(count(view, 'if(todayUsage) usage(state.metrics)'), 1)
  assert.equal(count(script, 'todayUsage:!usageIsProduct()'), 2)
  assert.equal(count(script, 'if(!usageIsProduct()) view.sessions('), 1)

  let account = 'one'
  const state = engine({providers: 'v1'})
  const {shell, document, host} = shellAt(state, () => account)
  const {calls, page} = recorded()
  assert.equal(openSetup(shell, page, {allowed: false, host, document}), false)
  assert.equal(openSetup(shell, page, {allowed: true, host, document}), true)
  await flush()
  account = 'two'
  shell.update(state)
  assert.deepEqual(calls, ['load', 'mount', 'dispose'])
})

test('each setting has one entry: the chat dialog holds help, alerts, destinations and history. The portal types no key', () => {
  const dialog = html.split('<dialog id="workspace-preferences"')[1].split('</dialog>')[0]
  for (const heading of ['How chat works', 'Agent task alerts', 'Action destinations', 'Chat history'])
    assert.equal(count(dialog, heading), 1, heading)
  for (const other of ['agent-setup', 'agent-provider', 'type="password"', '<input'])
    assert.equal(count(dialog, other), 0, other)
  assert.equal(count(html, 'id="agent-setup"'), 1)
  assert.equal(count(html, 'data-nav="usage"'), 1)
  // The page of Luma intelligence gets no form for keys here.
  assert.ok(String(pages['agent-setup'].load).includes('page.load()'))
  assert.equal(count(read('site/public/workspace-products.js'), 'keyForm'), 0)
})

test('with agents in the state the People page mounts connected-agents and parks it when it is left, and with notes at v1 the page of notes loads note-page.js. Without them neither file is requested. Each name in site/server.js has its file', async () => {
  const calls = []
  const shell = {
    mount: (name, host, load) => calls.push(['mount', name, load]),
    park: name => calls.push(['park', name])
  }
  const panel = {hidden: false}
  const element = {closest: () => panel}
  peopleAgents(shell, {engine: {agents: {}}, element})
  panel.hidden = true
  peopleAgents(shell, {engine: {agents: {}}, element})
  panel.hidden = false
  peopleAgents(shell, {engine: {}, element})
  peopleAgents(shell, {engine: {agents: {}}, element: null})
  assert.deepEqual(
    calls.map(([what, name]) => what + ' ' + name),
    ['mount connected-agents', 'park connected-agents', 'park connected-agents', 'park connected-agents']
  )
  assert.ok(String(calls[0][2]).includes('/connected-agents.js'))

  assert.equal(pages.organizer.class, 'notes')
  assert.ok(String(pages.organizer.load).includes('/note-page'))
  const {calls: requested, page} = recorded('notes')
  const {shell: today, host} = shellAt(engine({notes: 'today'}))
  if (today.on(page.class)) await today.mount('organizer', host, page.load, null)
  assert.deepEqual(requested, [])

  // assets() reads every listed file, so a name without its file throws here.
  const portal = assets()
  assert.ok(portal.pages.has('/workspace-products.js'))
  assert.equal(portal.pages.has('/note-page.js'), existsSync(new URL('../../web/note-page.js', import.meta.url)))
})
