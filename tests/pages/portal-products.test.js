// What the portal does with the pages of v1. Failures give counts and names, and print no source.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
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

function recorded() {
  const calls = []
  const page = {
    class: 'providers',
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

test('a sign-out drops what was held', async () => {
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

test('each setting has one entry: the one Settings page has the five sections of the app. The portal types no key', () => {
  const page = html
    .split('data-page="settings" id="workspace-account"')[1]
    .split('<footer class="workspace-resources"')[0]
  const headings = [...page.matchAll(/<h2(?![^>]*methods)[^>]*>([^<]+)<\/h2>/g)].map(found => found[1])
  assert.deepEqual(headings, ['You', 'AI', 'Devices', 'Clipboard', 'Data'])
  for (const held of ['Agent task alerts', 'Saved destinations', 'Remove Constellation access for this account'])
    assert.equal(count(page, held), 1, held)
  for (const other of ['agent-provider', 'type="password"', '<input']) assert.equal(count(page, other), 0, other)
  assert.equal(count(html, 'id="agent-setup"'), 1)
  assert.equal(count(html, 'data-nav="usage"'), 1)
  // The page of Luma intelligence gets no form for keys here.
  assert.ok(String(pages['agent-setup'].load).includes('page.load()'))
  assert.equal(count(read('site/public/workspace-products.js'), 'keyForm'), 0)
})

test('with agents in the state a machine page mounts connected-agents and parks it when it is left. Without them the file is not requested. Each name in site/server.js has its file', async () => {
  const calls = []
  const shell = {
    mount: (name, host, load, seed) => calls.push(['mount', name, load, seed]),
    park: name => calls.push(['park', name])
  }
  const panel = {hidden: false}
  const element = {closest: () => panel}
  peopleAgents(shell, {engine: {agents: {}}, element, machine: 'm1', main: false})
  panel.hidden = true
  peopleAgents(shell, {engine: {agents: {}}, element})
  panel.hidden = false
  peopleAgents(shell, {engine: {}, element})
  peopleAgents(shell, {engine: {agents: {}}, element: null})
  assert.deepEqual(
    calls.map(([what, name]) => what + ' ' + name),
    ['mount connected-agents', 'park connected-agents', 'mount connected-agents', 'park connected-agents']
  )
  assert.ok(String(calls[0][2]).includes('/connected-agents.js'))
  assert.deepEqual(calls[0][3], {machine: 'm1', main: false})

  // assets() reads every listed file, so a name without its file throws here.
  const portal = assets()
  assert.ok(portal.pages.has('/workspace-products.js'))
})

test('the portal gives the pages that draw only the rows in sight a height', () => {
  const css = read('site/public/workspace.css')
  const rule = start => css.split('\n').find(line => line.startsWith(start)) ?? ''
  const page = rule('.page:has(>div>:is(.storage-page')
  const root = rule('.page>div>:is(.storage-page')
  for (const name of ['storage-page', 'clip-page', 'note-page-root']) {
    assert.ok(page.includes('.' + name), name + ' stands in a page that fills the window')
    assert.ok(root.includes('.' + name), name + ' fills that page')
  }
  assert.match(page, /min-height:\d+px/)
  assert.match(root, /flex:1 1 0/)
})

test('the app and the portal call the sections of Settings the same', () => {
  const heads = text => [...text.matchAll(/<h2(?![^>]*methods)[^>]*>([^<]+)<\/h2>/g)].map(found => found[1])
  const app = read('web/index.html').split('id="settings-index"')[1].split('</footer>')[0]
  const portal = html
    .split('data-page="settings" id="workspace-account"')[1]
    .split('<footer class="workspace-resources"')[0]
  assert.deepEqual(heads(portal), heads(app))
})
